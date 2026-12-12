import { boundShotVideoNode } from '@mina/contracts/modules/canvas/shot-bindings'
import type { ChatQualityReviewPart } from '@mina/contracts/modules/chat'
import { parseStoryboardProtocol, reviewShotText } from '@mina/contracts/modules/series/storyboard-protocol'
import type { GenerateAssistantMessageInput, GenerateAssistantMessageResult } from '../../../chat/assistant-responder'
import { ClassifiedChatAssistantError, toClassification } from '../../../chat/chat-error-classifier'
import type { ChainRuntimeDeps } from '../chain-module'
import { buildChainContext } from '../context/chain-context'
import { appendQualityReview, type QualityReviewSnapshot } from './quality-review'
import { assetReviewTargets, storyboardReviewSnapshot } from './quality-review-snapshots'

const unavailable = (reason: string): never => {
  throw new ClassifiedChatAssistantError({
    ...toClassification('CHAT_ASSISTANT_RESPONSE_FAILED', reason),
    messageKey: 'chat_error_quality_review_stale', origin: 'application', retryable: false, automaticRetryable: false,
  })
}

/**
 * Review an earlier result again, as it stands now, when its own review did not finish (the
 * upstream went silent, the budget ran out). Nothing is generated or written: the reply carries
 * only the new report, scoped to the same targets the first one had.
 */
export async function reviewAgain(deps: ChainRuntimeDeps, input: GenerateAssistantMessageInput): Promise<GenerateAssistantMessageResult> {
  const intent = input.run?.runIntent
  if (intent?.mode !== 'review_again' || !input.thread) return unavailable('Nothing to review again.')
  const source = deps.qualityReviewMessageReader
    ? await deps.qualityReviewMessageReader.findMessage(input.accountId, input.thread.id, intent.messageId)
    : input.history.find(message => message.id === intent.messageId)
  if (!source || source.accountId !== input.accountId || source.threadId !== input.thread.id || source.role !== 'assistant') {
    return unavailable('The reviewed reply is not in this conversation.')
  }
  const earlier = source.parts.find((part): part is ChatQualityReviewPart => part.type === 'quality_review' && part.reviewId === intent.reviewId)
  if (!earlier || earlier.subject === 'node_form') return unavailable('This review cannot be run again.')
  const documentPart = source.parts.find(part => part.type === 'document')
  const documentId = documentPart?.landing?.kind === 'committed' ? documentPart.landing.documentId : earlier.documentId
  const context = await buildChainContext(deps, input, {
    attachments: false, generationProfile: false, history: false, styleProfile: false,
    storyAssets: earlier.subject === 'assets', canvasNodes: earlier.subject === 'video_prompts',
    documents: { episodeScript: true, storyboard: true },
  })
  const storyboard = context.documents.storyboard
  const script = context.documents.episodeScript?.content ?? ''
  const targetIds = earlier.targets.map(target => target.id)
  let snapshot: QualityReviewSnapshot
  if (earlier.subject === 'assets') {
    const assets = await context.hydrateAssets(context.storyAssets
      .filter(asset => !context.episode || context.episodeAssetIds.includes(asset.id)).map(asset => asset.id))
    snapshot = { subject: 'assets', scope: earlier.scope,
      targets: assetReviewTargets(assets).filter(target => earlier.scope === 'full' || target.id === 'missing-assets' || targetIds.includes(target.id)),
      references: [
        { id: 'script', label: 'Extraction source', text: script },
        ...(storyboard ? [{ id: 'storyboard', label: 'Current storyboard reference', text: storyboard.content }] : []),
      ] }
  } else {
    if (!storyboard || (documentId && storyboard.id !== documentId)) return unavailable('The reviewed storyboard is no longer this episode\'s storyboard.')
    if (earlier.subject === 'storyboard') {
      snapshot = storyboardReviewSnapshot({ content: storyboard.content, before: storyboard.content, script,
        selection: earlier.scope === 'selection', targetIds })
    } else {
      // The prompts as they are on the canvas now, each beside the shot it was compiled from.
      const shots = parseStoryboardProtocol(storyboard.content).value ?? []
      const nodes = context.canvasNodes ?? []
      const bindings = context.canvasShotBindings ?? {}
      const targets = shots.flatMap(shot => {
        if (!shot.shotId || !targetIds.includes(shot.shotId)) return []
        const node = boundShotVideoNode(nodes, bindings, { documentId: storyboard.id, shotId: shot.shotId })
        const prompt = node?.data.nodeType === 'video_generation' ? node.data.config.task?.prompt : undefined
        return prompt ? [{ id: shot.shotId, label: String(shot.index), text: prompt, fingerprintText: reviewShotText(shot) }] : []
      })
      const reviewed = new Set(targets.map(target => target.id))
      snapshot = { subject: 'video_prompts', scope: earlier.scope, targets,
        references: shots.filter((shot, index) => reviewed.has(shot.shotId ?? '')
          || reviewed.has(shots[index - 1]?.shotId ?? '') || reviewed.has(shots[index + 1]?.shotId ?? ''))
          .map(shot => ({ id: `source:${shot.shotId ?? shot.index}`, label: String(shot.index), text: reviewShotText(shot) })) }
    }
  }
  // The person's request is the one the reviewed reply answered, not "review again".
  const sourceIndex = input.history.findIndex(message => message.id === source.id)
  const reviewInput = sourceIndex > 0 ? { ...input, history: input.history.slice(0, sourceIndex) } : input
  const zh = input.locale === 'zh-Hans'
  const result = await appendQualityReview(deps, reviewInput, { status: 'sent', parts: [{ type: 'text',
    text: zh ? '已按当前内容重新质检。' : 'Reviewed the current result again.' }] }, snapshot, undefined, { requested: true })
  if (!result.parts.some(part => part.type === 'quality_review')) {
    return { status: 'sent', parts: [{ type: 'text', text: zh ? '质检当前未开启，没有重新检查。' : 'Quality review is turned off; nothing was reviewed.' }] }
  }
  const ownDocument = earlier.subject === 'assets' ? undefined : storyboard?.id
  return { ...result, parts: result.parts.map(part => part.type === 'quality_review' && ownDocument ? { ...part, documentId: ownDocument } : part) }
}
