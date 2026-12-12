import { createHash } from 'node:crypto'
import { defaultModelRequestLimits } from '@mina/contracts/schemas/model-call'
import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import { ClassifiedChatAssistantError } from '../../../chat/chat-error-classifier'
import { KnowledgeRetrievalAccountingError, type KnowledgeRuntimePort, type KnowledgeRunRetrievalModel } from '../../../knowledge/knowledge-runtime.port'
import type { KnowledgeRunModelResolver, KnowledgeQueryEmbeddingResolver } from '../../../knowledge/providers/platform-knowledge-model'
import { embedQueryForRun } from './knowledge-query-embedding'
import type { ChainRuntimeDeps } from '../chain-module'
import { streamChainText } from './llm-stream'

type ModelDeps = Pick<ChainRuntimeDeps, 'credentialBinding' | 'llmTrace' | 'modelFactory' | 'timeoutMs'>

/** Both dedicated and inherited retrieval calls use the same assistant billing path. */
export function knowledgeRuntimeForRun(runtime: KnowledgeRuntimePort, deps: ModelDeps, input: GenerateAssistantMessageInput, resolveDedicated?: KnowledgeRunModelResolver, resolveEmbedding?: KnowledgeQueryEmbeddingResolver): KnowledgeRuntimePort {
  if (!input.run?.assistantMessageId || !input.thread) return runtime
  const limits = deps.modelFactory.requestLimits?.() ?? defaultModelRequestLimits
  const models = new Map<string, ReturnType<KnowledgeRunModelResolver>>()
  const runModel: KnowledgeRunRetrievalModel = {
    assistantRunId: input.run.id, accountId: input.accountId,
    maxInputTokens: Math.max(0, Math.min(24000, limits.maxInputCharacters ?? Infinity, (limits.contextWindowTokens ?? Infinity) - Math.min(limits.maxOutputTokens ?? 4096, 4096)) - 2048),
    timeoutMs: Math.min(60000, deps.modelFactory.timeoutMs?.() ?? deps.timeoutMs),
    canUseModels: () => deps.llmTrace.canUseKnowledgeModels?.(input.accountId) ?? Promise.resolve(false),
    embedding: request => embedQueryForRun(deps.llmTrace, input, request, resolveEmbedding),
    async generate(request) {
      request.signal.throwIfAborted()
      let dedicated: Awaited<ReturnType<KnowledgeRunModelResolver>> | undefined
      if (request.profileVersionId) {
        if (!resolveDedicated) throw new Error('Dedicated retrieval models are unavailable.')
        const key = `${request.purpose}:${request.profileVersionId}`
        let pending = models.get(key)
        if (!pending) { pending = resolveDedicated(request.profileVersionId, request.purpose); models.set(key, pending) }
        dedicated = await pending
      }
      const bound = dedicated ? { ...deps, modelFactory: dedicated.modelFactory, credentialBinding: { source: 'system' as const } } : deps
      const deadlineAt = Math.min(input.control?.deadlineAt ?? Infinity, Date.now() + (dedicated?.modelFactory.timeoutMs?.() ?? runModel.timeoutMs))
      const signal = AbortSignal.any([request.signal, ...(input.control ? [input.control.signal] : [])])
      // The planning/ranking JSON contains private catalogue identifiers.
      const callInput: GenerateAssistantMessageInput = { ...input, control: { signal, deadlineAt, async assertActive() { signal.throwIfAborted(); await input.control?.assertActive() } },
        publishStep: step => { const { preview: _privatePreview, ...safe } = step; input.publishStep?.(safe) },
      }
      try {
        return await streamChainText(bound, callInput, {
          purpose: request.purpose === 'planning' ? 'knowledge_planning' : 'knowledge_reranking', kind: 'auxiliary', visibility: 'platform_restricted',
          stepId: `knowledge.${request.purpose}.${createHash('sha256').update(request.requestKey).digest('hex').slice(0, 16)}`,
          system: request.system, messages: [{ role: 'user', content: request.prompt }], maxAttempts: 1, maxOutputTokens: 4096,
          ...(dedicated ? { temperature: dedicated.temperature } : {}),
        })
      } catch (error) {
        if (error instanceof ClassifiedChatAssistantError && ['AI_BILLING_FAILED', 'AI_RESPONSE_PERSIST_FAILED'].includes(error.classification.code)) throw new KnowledgeRetrievalAccountingError(error)
        throw error
      }
    },
  }
  return {
    bindRun: value => runtime.bindRun(value), prepareBatch: value => runtime.prepareBatch(value),
    ...(runtime.assertUsable ? { assertUsable: value => runtime.assertUsable!(value) } : {}),
    ...(runtime.retrievalTimeoutMs ? { retrievalTimeoutMs: value => runtime.retrievalTimeoutMs!(value) } : {}),
    resolveTarget: value => runtime.resolveTarget({ ...value, runModel }),
  }
}
