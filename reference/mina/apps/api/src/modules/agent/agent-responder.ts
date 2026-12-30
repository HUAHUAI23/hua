import type { AiChatModelBindingResolver } from '../chat/ai-chat-provider'

import type {
  AssistantChatResponder,
  GenerateAssistantMessageInput,
  GenerateAssistantMessageResult,
  StreamAssistantMessageDelta,
} from '../chat/assistant-responder'
import { applicationFailure } from '../chat/chat-error-classifier'
import { digestSource, sourceRoom } from './core/context/source-evidence'
import { latestUserMessage } from './core/runtime/messages'
import { chainRegistry } from './chains'
import { routeStoryboardRequest } from './chains/shared/storyboard-routing'
import { createStoryboardWritingExecutor } from './chains/writing/storyboard/chain'
import { createStoryboardVideoExecutor } from './chains/production/storyboard-to-video/chain'
import type { ChainRuntimeDeps } from './core/chain-module'
import { compiledPlanResponse } from './chains/shared/plan-result'
import { isPlanCheckpoint } from './core/runtime/plan-checkpoint'
import { publishStep as publishRuntimeStep } from './core/runtime/step-events'
import { resolveAssetScope } from './core/context/asset-scope'
import { routeAssetRequest } from './chains/assets/shared/asset-routing'
import { executeAssetImageEdit } from './chains/assets/edit/edit-image'
import { resolveQualityReviewRepair } from './core/runtime/quality-review-repair'
import { reviewAgain } from './core/runtime/quality-review-again'
import { knowledgeRuntimeForRun } from './core/runtime/knowledge-model'
import type { KnowledgeRunModelResolver, KnowledgeQueryEmbeddingResolver } from '../knowledge/providers/platform-knowledge-model'

/**
 * Thin dispatcher from the durable run's chain key to the registry's
 * executor map. Catalog membership and execution truth come from the
 * same chain module list.
 */
export class AgentResponder implements AssistantChatResponder {
  private readonly deps: ChainRuntimeDeps

  constructor(deps: ChainRuntimeDeps, private readonly modelBindingResolver?: AiChatModelBindingResolver, private readonly knowledgeModels?: KnowledgeRunModelResolver, private readonly knowledgeEmbeddings?: KnowledgeQueryEmbeddingResolver) {
    this.deps = deps
  }

  isEnabled(): boolean {
    return this.deps.modelFactory.isConfigured() || Boolean(this.modelBindingResolver)
  }

  async streamAssistantMessage(
    input: GenerateAssistantMessageInput,
    onDelta: (delta: StreamAssistantMessageDelta) => void | Promise<void>,
  ): Promise<GenerateAssistantMessageResult> {
    input = await resolveQualityReviewRepair(this.deps, input)
    const chainKey = input.run?.chainKey ?? 'conversation.general'
    if (chainKey === 'style.bind' && input.run?.assistantMessageId) {
      await input.control?.assertActive()
      const scope = await resolveAssetScope(this.deps, input)
      const history = scope ? await this.deps.styleProfilesRepository.history({ accountId: input.accountId, scope }) : []
      const saved = history.find(revision => revision.sourceMessageId === input.run?.assistantMessageId)
      if (saved) {
        await input.control?.assertActive()
        publishRuntimeStep(input, 'style.persist', 'persist', 'complete', { data: { chainKey, reused: true, version: saved.version } })
        return { status: 'sent', parts: [
          { type: 'text', text: input.locale === 'zh-Hans' ? '已恢复本次保存的风格变更，可以查看变更或继续调整。'
            : 'Recovered the saved style change. Review the change or continue refining it.' },
          { type: 'style_change', profileId: saved.profileId, fromVersion: Math.max(0, saved.version - 1), toVersion: saved.version, changed: saved.changed },
        ] }
      }
    }
    if (input.run && input.run.runIntent?.mode !== 'revise' && (chainKey === 'production.single_shot' || (chainKey === 'production.storyboard_to_video' && !input.run.documentTarget))) {
      await input.control?.assertActive()
      const saved = await this.deps.agentPlansService.findPlanByAssistantRun(input.accountId, input.run.id)
      // A checkpoint is progress, not a result: the chain picks up from it instead of returning it.
      if (saved?.planGraph && !isPlanCheckpoint(saved) && saved.chainKey === chainKey && saved.threadId === input.thread?.id) {
        await input.control?.assertActive()
        publishRuntimeStep(input, 'plan.persist', 'persist', 'complete', { data: { chainKey, planId: saved.id, reused: true } })
        return compiledPlanResponse(saved, input)
      }
    }
    // This executor consumes the current saved analysis and performs no model call.
    if (chainKey === 'writing.episode_breakdown') return chainRegistry.createExecutors(this.deps).get(chainKey)!(input, onDelta)
    if (chainKey === 'conversation.free' || chainKey === 'conversation.compact' || chainKey === 'agent.turn') return this.streamFreeChat(input, chainKey, onDelta)
    const snapshot = await this.deps.promptModulesService.captureRuntimePackage(input.accountId, { trialListingId: input.thread?.marketTrialListingId })
    const promptModulesService = Object.create(this.deps.promptModulesService) as ChainRuntimeDeps['promptModulesService']
    promptModulesService.listActiveModules = async (_accountId, chainKey, locale) => ({ items: snapshot.modules(chainKey, locale) })
    const publishStep = input.publishStep
    input = { ...input, ...(input.run ? { run: { ...input.run, promptSource: snapshot.source } } : {}), publishStep: step => publishStep?.({ ...step, data: { ...step.data, promptSource: snapshot.source } }) }
    const binding = this.modelBindingResolver && input.run
      ? await this.modelBindingResolver.resolve({
          accountId: input.accountId,
          credentialSource: input.run.credentialSource ?? 'system',
          // The model this conversation chose; the account's default otherwise.
          ...(input.thread?.model ? { model: input.thread.model } : {}),
          ...(input.thread?.workflowId ? { workflowId: input.thread.workflowId } : {}),
          ...(input.thread?.projectId ? { projectId: input.thread.projectId } : {}),
        })
      : undefined
    const knowledgeBinding = input.run && this.deps.knowledgeRuntime && ['assets.extract', 'assets.curation', 'writing.storyboard', 'production.single_shot', 'production.storyboard_to_video', 'production.node_form_revise'].includes(chainKey)
      ? await this.deps.knowledgeRuntime.bindRun({ assistantRunId: input.run.id, accountId: input.accountId, actorIsAdmin: false, promptSource: snapshot.source, credentialSource: binding?.credentialSource ?? input.run.credentialSource ?? 'system', ...(input.control ? { signal: input.control.signal } : {}) }) : undefined
    // Work an agent handed to a chain (its runs carry an agent-only intent) thinks as the administrator set.
    const intent = input.run?.runIntent
    const agentWork = Boolean(intent && (('skipReview' in intent && intent.skipReview === true) || ['watch_media', 'review_shots', 'edit_asset_image'].includes(intent.mode)))
    const chainEffort = agentWork ? this.deps.agentReasoning?.().chain : undefined
    const executionDeps: ChainRuntimeDeps = {
      ...this.deps,
      ...(chainEffort && chainEffort !== 'default' ? { reasoningEffort: chainEffort } : {}),
      promptModulesService,
      ...(knowledgeBinding ? { knowledgeBinding } : {}),
      ...(binding ? {
        credentialBinding: { source: binding.credentialSource },
        modelFactory: binding.modelFactory,
        reviewModelFactory: async () => (await this.modelBindingResolver!.resolve({
          accountId: input.accountId, credentialSource: binding.credentialSource, role: 'review',
        })).modelFactory,
        // Only a model chosen for the role: without one, reference videos are read by the conversation's model.
        videoModelFactory: async () => this.modelBindingResolver!.resolve({
          accountId: input.accountId, credentialSource: binding.credentialSource, role: 'video',
        }).then(resolved => resolved.modelFactory, () => undefined),
        // Only a model chosen for the role: without one, the reference's words are read from its subtitles.
        audioModelFactory: async () => this.modelBindingResolver!.resolve({
          accountId: input.accountId, credentialSource: binding.credentialSource, role: 'audio',
        }).then(resolved => resolved.modelFactory, () => undefined),
      } : {}),
    }
    if (executionDeps.knowledgeRuntime) executionDeps.knowledgeRuntime = knowledgeRuntimeForRun(executionDeps.knowledgeRuntime, executionDeps, input, this.knowledgeModels, this.knowledgeEmbeddings)
    const caller = input.run?.callerContext
    if (caller && input.run) {
      const room = sourceRoom(executionDeps)
      if (caller.personWords && caller.personWords.length > room) {
        const { personWords, ...rest } = caller
        const analysis = await digestSource(executionDeps, input, personWords, room)
        input = { ...input, run: { ...input.run, callerContext: { ...rest, brief: [rest.brief, analysis].filter(Boolean).join('\n') } } }
      }
      const latest = latestUserMessage(input.history)
      const files = latest?.parts.filter(part => part.type === 'file') ?? []
      if (latest && files.length) {
        const parts: typeof latest.parts = []
        for (const part of latest.parts) {
          if (part.type === 'file' && (part.extractedRef || part.extracted)) {
            const content = await executionDeps.attachmentReader.toUserContent(input.accountId, [part])
            const text = typeof content === 'string' ? content : content.find(p => p.type === 'text')?.text
            const allowance = Math.floor(room / files.length)
            if (text && text.length > allowance) {
              parts.push({ type: 'text' as const, text: await digestSource(executionDeps, input, text, allowance, {}, caller.sourceScope, true) })
              continue
            }
          }
          parts.push(part)
        }
        input = { ...input, history: input.history.map(message => message === latest ? { ...message, parts } : message) }
      }
    }
    // A review run again reads the result as it is now and generates nothing.
    if (input.run?.runIntent?.mode === 'review_again') return reviewAgain(executionDeps, input)
    // An explicit edit of an asset image says exactly what to do: no classifier reads it again.
    if ((chainKey === 'assets.extract' || chainKey === 'assets.curation') && input.run?.runIntent?.mode === 'edit_asset_image') {
      return executeAssetImageEdit(executionDeps, input)
    }
    if (chainKey === 'assets.extract' || chainKey === 'assets.curation') {
      if (input.run?.runIntent?.mode === 'revise' && input.run.runIntent.qualityReview && input.assetIntent) {
        return chainRegistry.createExecutors(executionDeps).get('assets.curation')!(input, onDelta)
      }
      const routed = await routeAssetRequest(executionDeps, input, onDelta)
      if (routed.kind === 'result') return routed.result
      return chainRegistry.createExecutors(executionDeps).get(routed.chainKey)!(routed.input, onDelta)
    }
    if (chainKey === 'writing.storyboard' || chainKey === 'production.storyboard_to_video') {
      const routed = await routeStoryboardRequest(executionDeps, input, onDelta)
      if (routed.kind === 'result') return routed.result
      return routed.kind === 'write'
        ? createStoryboardWritingExecutor(executionDeps, routed.forceVideo, routed.initialCanvas, chainKey)(routed.input, onDelta)
        : createStoryboardVideoExecutor(executionDeps, undefined, routed.initialCanvas, chainKey)(routed.input, onDelta)
    }
    const executor = chainRegistry.createExecutors(executionDeps).get(chainKey)
    if (!executor) {
      chainRegistry.get(chainKey)
      throw applicationFailure(
        'CHAT_ASSISTANT_RESPONSE_FAILED',
        `Agent chain is not implemented yet: ${chainKey}.`,
        { chainKey },
      )
    }
    return executor(input, onDelta)
  }

  /**
   * Self-prompted chains (free chat, agent turns) carry their prompts in the conversation itself:
   * no prompt package snapshot, no knowledge binding. A compaction may run on its own model.
   */
  private async streamFreeChat(
    input: GenerateAssistantMessageInput,
    chainKey: 'conversation.free' | 'conversation.compact' | 'agent.turn',
    onDelta: (delta: StreamAssistantMessageDelta) => void | Promise<void>,
  ): Promise<GenerateAssistantMessageResult> {
    const promptSource = input.conversation?.promptSource ?? 'user'
    const publishStep = input.publishStep
    input = { ...input, ...(input.run ? { run: { ...input.run, promptSource } } : {}), publishStep: step => publishStep?.({ ...step, data: { ...step.data, promptSource } }) }
    const resolve = (model: string | undefined) => this.modelBindingResolver && input.run ? this.modelBindingResolver.resolve({
      accountId: input.accountId,
      credentialSource: input.run.credentialSource ?? 'system',
      ...(model ? { model } : {}),
    }) : undefined
    const binding = await resolve(input.thread?.model)
    const compactionModel = input.conversation?.kind === 'reply' ? input.conversation.compaction?.model : undefined
    const compaction = compactionModel ? await resolve(compactionModel) : undefined
    const turnEffort = chainKey === 'agent.turn' ? this.deps.agentReasoning?.().turn : undefined
    const deps: ChainRuntimeDeps = {
      ...this.deps,
      ...(turnEffort && turnEffort !== 'default' ? { reasoningEffort: turnEffort } : {}),
      ...(binding ? { credentialBinding: { source: binding.credentialSource }, modelFactory: binding.modelFactory } : {}),
      ...(compaction ? { compactionModel: { modelFactory: compaction.modelFactory, credentialBinding: { source: compaction.credentialSource } } } : {}),
    }
    return chainRegistry.createExecutors(deps).get(chainKey)!(input, onDelta)
  }
}
