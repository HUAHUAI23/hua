import { taskKnowledgeFacts, withTargetKnowledge, knowledgeTargetKey } from '../../../core/runtime/knowledge-context'
/** 组装节点表单上下文并运行可校验、可应用的 AI 修订链。 */
import { z } from 'zod'
import { appendQualityReview } from '../../../core/runtime/quality-review'
import { parseStoryboardProtocol } from '@mina/contracts/modules/series/storyboard-protocol'
import { replaceStoryboardShot } from '@mina/contracts/modules/series/storyboard-edit'
import { storyboardInputBindings, storyboardNodeFingerprint } from '@mina/contracts/modules/series/storyboard-video-sync'
import { shotTimingErrors } from '../../../compiler/shot-timing'

import { applicationFailure, ClassifiedChatAssistantError, toClassification } from '../../../../chat/chat-error-classifier'
import {
  MAX_NODE_FORM_VISUAL_COUNT,
  MIN_NODE_FORM_VIDEO_FRAME_RESERVE,
} from '../../../../chat/video-frame-sampling'
import type { ChainModule } from '../../../core/chain-module'
import {
  buildChainContext,
  episodeScopedAssets,
  styleContextText,
} from '../../../core/context/chain-context'
import { videoGenerationContextText } from '../../../core/context/video-generation-context'
import { renderAssetManifest, selectAssetContext } from '../../../core/context/select-asset-context'
import { assetStyleRevision } from '@mina/contracts/modules/story-assets'
import { assembleSystemForChain } from '../../../core/prompting/assemble-prompt'
import { configuredChainModelMessages, latestUserMessage, latestUserText, runLocale } from '../../../core/runtime/messages'
import { runProtocolCompletion } from '../../../core/runtime/protocol-completion'
import { chainRunId } from '../../../core/runtime/step-events'
import { nodeFormRevisePrompts as prompts } from './prompt'
import { parseNodeFormResponse, streamedReplyText } from './schema'
import { boundShotVideoNode, shotRefOfNode } from '@mina/contracts/modules/canvas/shot-bindings'
import {
  compileNodeFormProposal,
  type NodeFormAssetMediaReference,
} from './validation'
import {
  nodeFormVisualCandidates,
  nodeFormVideoCandidates,
} from './visual-context'

const chainKey = 'production.node_form_revise' as const

export const nodeFormReviseChain: ChainModule = {
  definition: {
    accepts: ['node_form'],
    contextNeeds: {
      canvasNodes: true,
      documents: { storyboard: true },
      attachments: true,
      generationProfile: false,
      history: true,
      storyAssets: true,
      styleProfile: true,
    },
    descriptionMessageKey: 'agent_chain_production_node_form_revise_description',
    family: 'production',
    key: chainKey,
    resultKind: 'form_changes',
    titleMessageKey: 'agent_chain_production_node_form_revise_title',
  },
  prompts,
  createExecutor: (deps) => async (input, onDelta) => {
    const snapshot = input.run?.formTarget
    if (!snapshot) {
      throw applicationFailure(
        'CHAT_ASSISTANT_RESPONSE_FAILED',
        'The node form snapshot is missing.',
        { chainKey, runId: chainRunId(input) },
      )
    }
    const locale = runLocale(input)
    const system = await assembleSystemForChain(deps, input, chainKey, prompts)
    const chainContext = await buildChainContext(deps, input, nodeFormReviseChain.definition.contextNeeds)
    const requestText = latestUserText(input.history)
    const contextSettings = await deps.contextSettingsService.resolve(input.accountId, locale)
    const selectedAssets = selectAssetContext({
      assets: episodeScopedAssets(chainContext, `${requestText}\n\n${snapshot.prompt}`),
      focusText: `${requestText}\n\n${snapshot.prompt}`,
      limit: contextSettings.defaults.assetContextLimit,
      locale,
      mode: 'full',
      poolText: snapshot.prompt,
    })
    const hydratedAssets = await chainContext.hydrateAssets(selectedAssets.assets.map((asset) => asset.id))
    const assetManifestText = renderAssetManifest(hydratedAssets, locale, [], {
      episodeUsagesByAssetId: chainContext.episodeUsagesByAssetId,
      styleRevision: assetStyleRevision(chainContext.styleProfile?.image),
    })
    const assetMedia: NodeFormAssetMediaReference[] = hydratedAssets.flatMap((asset) => [
      ...asset.images.map((entry) => ({
        mediaKind: 'image' as const,
        mediaObjectId: entry.mediaObjectId,
        refKey: entry.refKey,
      })),
      ...asset.voices.map((entry) => ({
        mediaKind: 'audio' as const,
        mediaObjectId: entry.mediaObjectId,
        refKey: entry.refKey,
      })),
    ])
    const spec = deps.modelRegistry.get(snapshot.kind, snapshot.provider, snapshot.model)
    const compatibleModels = deps.modelRegistry.list()
      .filter((candidate) => candidate.key.kind === snapshot.kind)
      .map((candidate) => candidate.key)
    const styleText = styleContextText(chainContext.styleProfile, locale,
      snapshot.kind === 'image_generation' ? 'image' : 'video')
    const boundNode = chainContext.canvasNodes?.find(node => node.id === snapshot.nodeId)
    if (snapshot.nodeId && (!boundNode || boundNode.data.nodeType !== snapshot.kind)) {
      throw applicationFailure('CHAT_ASSISTANT_RESPONSE_FAILED',
        locale === 'zh-Hans' ? '节点已移除或类型已变化，请刷新后重试。' : 'The node was removed or changed type. Refresh and retry.')
    }
    const shotBindings = chainContext.canvasShotBindings ?? {}
    const boundShot = boundNode?.data.nodeType === 'video_generation' ? shotRefOfNode(shotBindings, boundNode.id) : undefined
    const shotRef = boundShot?.role === 'video' ? { documentId: boundShot.documentId, shotId: boundShot.shotId } : undefined
    const storyboard = chainContext.documents.storyboard
    const shots = shotRef?.documentId === storyboard?.id ? parseStoryboardProtocol(storyboard?.content ?? '').value : []
    const shotPosition = shots.findIndex(shot => shot.shotId === shotRef?.shotId)
    if (shotRef && (snapshot.kind !== 'video_generation' || !storyboard || shotPosition < 0
      || !parseStoryboardProtocol(storyboard.content).ok)) {
      throw applicationFailure('CHAT_ASSISTANT_RESPONSE_FAILED',
        locale === 'zh-Hans' ? '分镜绑定已失效，请刷新后重新生成建议。' : 'The storyboard binding is no longer valid. Refresh and regenerate the suggestion.')
    }
    const continuity = shotPosition >= 0 ? {
      target: shots[shotPosition],
      neighbors: shots.filter((_, index) => Math.abs(index - shotPosition) === 1).map(shot => ({
        ...shot,
        videoPrompt: storyboard && shot.shotId
          ? boundShotVideoNode(chainContext.canvasNodes ?? [], shotBindings, { documentId: storyboard.id, shotId: shot.shotId })?.data.config.task?.prompt
          : undefined,
      })),
    } : undefined
    const contextText = [
      locale === 'zh-Hans' ? '当前真实表单快照（当前节点状态以此为准）：' : 'Current real form snapshot (authoritative current node state):',
      JSON.stringify(snapshot),
      ...(continuity ? ['Storyboard continuity context: target is the only editable shot. Neighbors and their prompts are read-only references; never copy their dialogue or actions into this shot.', JSON.stringify(continuity)] : []),
      ...(continuity ? [
        'This node is bound to a storyboard shot. Propose one indivisible revision of its prose AND video prompt. In <proposal>, include storyboardBody (the complete revised body, without #shot or duration headers), and exactly one prompt change. Keep the current model, parameters, duration, media, shot identity and neighbors unchanged. You may recommend changing duration, model or other settings in the conversational explanation, with the proposed value and reason, but never claim to have applied them. For duration changes or shot splitting, direct the user to the storyboard entry. If the requested edit requires these settings to change, explain the recommendation and return null; do not disguise a setting change as a prompt edit. The body and prompt must describe the same action/dialogue; the prompt may add camera/lighting details. Return null for discussion without edits. Never claim the proposal is saved; it is applied only when the user accepts both together.',
      ] : []),
      ...(styleText ? [styleText] : []),
      ...(snapshot.kind === 'video_generation'
        ? [videoGenerationContextText({ model: snapshot.model, providerName: snapshot.provider }, locale)]
        : []),
      locale === 'zh-Hans' ? '当前模型参数 JSON Schema：' : 'Current model parameter JSON Schema:',
      JSON.stringify(z.toJSONSchema(spec.paramsSchema)),
      locale === 'zh-Hans' ? '同任务类型可选模型：' : 'Available models with the same task kind:',
      JSON.stringify(compatibleModels),
      ...(assetManifestText
        ? [locale === 'zh-Hans' ? '当前作用域可引用故事资产：' : 'Story assets available in the current scope:', assetManifestText]
        : []),
      locale === 'zh-Hans' ? `用户本轮要求：\n${requestText}` : `User request for this turn:\n${requestText}`,
    ].join('\n\n')
    const historyMessages = await configuredChainModelMessages(deps, input, {
      chainKey,
      defaultHistoryEnabled: true,
      excludeLatestUser: true,
      includeAttachments: false,
    })
    const videoCandidates = nodeFormVideoCandidates(snapshot, locale)
    const attachments = latestUserMessage(input.history)?.parts.filter(part => part.type === 'image' || part.type === 'file') ?? []
    const attachmentContent = attachments.length
      ? await deps.attachmentReader.toUserContent(input.accountId, attachments)
      : []
    // 有视频时先为时间采样预留三张，其余静态材料仍按既定优先级竞争预算。
    const visualLimit = videoCandidates.length > 0
      ? MAX_NODE_FORM_VISUAL_COUNT - MIN_NODE_FORM_VIDEO_FRAME_RESERVE
      : MAX_NODE_FORM_VISUAL_COUNT
    const visualCandidates = nodeFormVisualCandidates(snapshot, hydratedAssets, locale, visualLimit)
    const visualContent = visualCandidates.length > 0
      ? await deps.attachmentReader.labeledImagesToUserContent(input.accountId, visualCandidates, locale).catch(() => [])
      : []
    const videoFrameBudget = MAX_NODE_FORM_VISUAL_COUNT - visualCandidates.length
    const temporaryVideoFrames = videoCandidates.length > 0 && videoFrameBudget > 0
      ? await deps.attachmentReader.videoFramesToUserContent(
          input.accountId,
          videoCandidates.slice(0, 1),
          locale,
          {
            intervalSeconds: contextSettings.defaults.visualContext.videoFrameIntervalSeconds,
            maxFrames: videoFrameBudget,
          },
        )
      : []
    let streamed = ''
    let repairAttempts = 0
    const revisionDeps = await withTargetKnowledge(deps, input, taskKnowledgeFacts(input, { stage: snapshot.kind === 'image_generation' ? 'image_prompt' : 'video_prompt', targetKey: knowledgeTargetKey('form', `${snapshot.workflowId}:${snapshot.nodeId ?? snapshot.baseHash}:${snapshot.baseHash}`), sourceText: contextText, chainKey, modelId: snapshot.model, allowedFields: continuity ? ['prompt', 'storyboardBody'] : ['prompt', 'model', 'params', 'mediaSlots'], referenceAvailable: visualContent.length > 0,
      ...(typeof snapshot.params.durationSeconds === 'number' ? { durationSeconds: snapshot.params.durationSeconds } : {}),
      assetBindings: hydratedAssets.map(asset => ({ assetId: asset.id, referenceId: asset.refKey })),
    }), system + contextText + JSON.stringify(historyMessages))
    const completion = await runProtocolCompletion(revisionDeps, {
      data: { chainKey }, input, stepId: 'node_form_revise',
    }, {
      buildRepairPrompt: (raw, errors) => {
        repairAttempts += 1
        return [
          contextText,
          `Invalid framed output:\n${raw}`,
          `Validation errors:\n${errors.join('\n')}`,
          'Fix the listed format, binding or model-parameter errors, retaining the creative content and user request. Keep storyboardBody and prompt consistent. Do not alter neighboring shots, bindings, media, model, parameters or duration. Never claim an edit or video has already been applied or generated.',
          'Return a corrected <reply> and <proposal> pair. No other text.',
        ].join('\n\n')
      },
      content: [{ type: 'text', text: contextText }, ...visualContent, ...temporaryVideoFrames],
      historyMessages: [...historyMessages, ...(attachmentContent.length ? [{ role: 'user' as const, content: attachmentContent }] : [])],
      onText: async (_delta, raw) => {
        const reply = streamedReplyText(raw)
        if (reply.length <= streamed.length) return
        const delta = reply.slice(streamed.length)
        streamed = reply
        await onDelta({ delta, text: reply })
      },
      parse: raw => {
        const parsed = parseNodeFormResponse(raw)
        if (!parsed.ok || !continuity || !parsed.value.proposal) return parsed
        const proposed = parsed.value.proposal
        if (!proposed.storyboardBody || proposed.changes.length !== 1 || proposed.changes[0]?.field !== 'prompt'
          || !proposed.changes[0].after.trim()) return { ok: false, errors: ['A bound shot requires storyboardBody and exactly one nonempty prompt change, accepted together.'] }
        const replaced = replaceStoryboardShot(storyboard!.content, shotRef!.shotId, {
          body: proposed.storyboardBody, ...(continuity.target!.title ? { title: continuity.target!.title } : {}),
          ...(continuity.target!.duration?.kind === 'seconds' ? { durationSeconds: continuity.target!.duration.seconds } : {}),
        })
        if (!replaced.ok) return { ok: false, errors: replaced.errors.map(error => error.message) }
        const { duration, ...target } = continuity.target!
        const errors = [
          ...shotTimingErrors({ ...target, body: proposed.storyboardBody,
            ...(duration?.kind === 'seconds' && duration.seconds !== undefined ? { duration: { kind: 'seconds', seconds: duration.seconds } as const } : {}),
          }, snapshot.model, locale,
            typeof snapshot.params.durationSeconds === 'number' ? snapshot.params.durationSeconds : undefined),
        ]
        return errors.length ? { ok: false, errors } : parsed
      },
      system,
    })
    if (!completion.value) {
      const reason = completion.errors.join('; ').slice(0, 1_000)
      throw new ClassifiedChatAssistantError({
        ...toClassification('CHAT_ASSISTANT_RESPONSE_FAILED', reason, { chainKey, runId: chainRunId(input) }),
        origin: 'application', messageKey: 'chat_error_node_form_validation',
        params: { reason, repairAttempts }, retryable: true, automaticRetryable: false,
      })
    }
    const rawProposal = completion.value.proposal
    const promptChange = rawProposal?.changes[0]
    const proposal = continuity && rawProposal?.storyboardBody && promptChange?.field === 'prompt'
      ? (rawProposal.storyboardBody === continuity.target!.body && promptChange.after === snapshot.prompt ? undefined : {
          baseHash: snapshot.baseHash,
          summary: rawProposal.summary,
          changes: [{ ...promptChange, before: snapshot.prompt }],
          storyboardRevision: {
            documentId: storyboard!.id, workflowId: snapshot.workflowId, shotId: shotRef!.shotId,
            nodeId: boundNode!.id, baseVersion: storyboard!.version, fingerprint: storyboardNodeFingerprint(boundNode!),
            expectedAuxiliaryBindings: storyboardInputBindings(chainContext.canvasNodes ?? [], boundNode!),
            beforeBody: continuity.target!.body, body: rawProposal.storyboardBody, prompt: promptChange.after,
          },
        })
      : compileNodeFormProposal(deps.modelRegistry, snapshot, completion.value, assetMedia)
    const result = {
      parts: [
        { text: completion.value.reply, type: 'text' as const },
        ...(proposal ? [{ ...proposal, type: 'node_form_proposal' as const }] : []),
      ],
      status: 'sent' as const,
    }
    return proposal && snapshot.kind === 'video_generation' ? appendQualityReview(deps, input, result, {
      subject: 'node_form', scope: 'selection',
      targets: [{ id: shotRef?.shotId ?? snapshot.nodeId ?? 'node-form', label: continuity?.target?.title ?? 'Video prompt',
        text: JSON.stringify(proposal) }],
      references: [
        { id: 'current-form', label: 'Current form', text: JSON.stringify({ prompt: snapshot.prompt, params: snapshot.params }) },
        ...(continuity ? [{ id: 'storyboard-context', label: 'Source shot and neighbors', text: JSON.stringify(continuity) }] : []),
      ],
    }) : result
  },
}
