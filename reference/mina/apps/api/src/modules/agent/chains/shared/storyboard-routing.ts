import { documentShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'
import { planItemIdentityKey } from '@mina/contracts/modules/agent/plan-graph'
import { parseStoryboardProtocol } from '@mina/contracts/modules/series/storyboard-protocol'
import type { GenerateAssistantMessageInput, GenerateAssistantMessageResult, StreamAssistantMessageDelta } from '../../../chat/assistant-responder'
import type { ChainRuntimeDeps, WorkflowCanvasView } from '../../core/chain-module'
import { buildChainContext } from '../../core/context/chain-context'
import { historyForChain } from '../../core/context/chain-history'
import { classifyStoryboardIntent, type StoryboardIntent, type StoryboardIntentState } from '../../core/context/storyboard-intent'
import { configuredChainModelMessages, effectiveHistoryPolicy, latestUserMessage, latestUserText } from '../../core/runtime/messages'
import { streamChainText } from '../../core/runtime/llm-stream'
import { publishStep } from '../../core/runtime/step-events'
import { shotSelectionPart } from './shot-selection'
import { storyboardImageMessages, storyboardRequestImages } from './storyboard-images'

type RoutedStoryboard =
  | { kind: 'result'; result: GenerateAssistantMessageResult }
  | { kind: 'write' | 'plan'; input: GenerateAssistantMessageInput; initialCanvas: WorkflowCanvasView; forceVideo: boolean }

/** One semantic gate shared by both chat surfaces, before either executor runs. */
export async function routeStoryboardRequest(deps: ChainRuntimeDeps, input: GenerateAssistantMessageInput,
  onDelta: (delta: StreamAssistantMessageDelta) => void | Promise<void>): Promise<RoutedStoryboard> {
  const videoSurface = input.run?.chainKey === 'production.storyboard_to_video'
  const context = await buildChainContext(deps, input, { attachments: false, canvasNodes: true,
    documents: { storyboard: true }, generationProfile: false, history: false, storyAssets: false, styleProfile: false })
  const document = context.documents.storyboard
  const parsed = parseStoryboardProtocol(document?.content ?? '')
  const shots = parsed.value
  const canvas: WorkflowCanvasView = { nodes: context.canvasNodes ?? [], shotBindings: context.canvasShotBindings ?? {} }
  // Bound videos of the shots this document still has; a binding left by a deleted shot is not a target.
  const shotIdSet = new Set(shots.flatMap(shot => shot.shotId ? [shot.shotId] : []))
  const bindings = document ? [...documentShotBindings(canvas.shotBindings, document.id).keys()].filter(shotId => shotIdSet.has(shotId)) : []
  const userText = latestUserText(input.history)
  const zh = input.locale === 'zh-Hans'
  const result = (text: string): RoutedStoryboard => ({ kind: 'result', result: { status: 'sent', parts: [{ type: 'text', text }] } })
  const documentTarget = { docType: 'storyboard' as const,
    ...(document ? { baseVersion: input.run?.documentTarget?.baseVersion ?? document.version } : {}),
    ...(context.episode ? { episodeId: context.episode.id } : {}) }
  const select = (question?: string): RoutedStoryboard => shots.length ? { kind: 'result', result: { status: 'sent', parts: [
    ...(question ? [{ type: 'text' as const, text: question }] : []),
    shotSelectionPart(shots, { text: userText, locale: input.locale ?? 'en', images: storyboardRequestImages(input), documentTarget,
      chainKey: videoSurface ? 'production.storyboard_to_video' : 'writing.storyboard' }),
  ] } } : result(zh ? '当前没有可修改的分镜。你可以上传参考图并描述要求，生成完整分镜表。'
    : 'There are no storyboard shots to revise. Attach references and describe the storyboard you want to create.')
  // A caller that reads its result from the workspace (the production agent) keeps its review skipped.
  const skip = input.run?.runIntent && 'skipReview' in input.run.runIntent && input.run.runIntent.skipReview ? { skipReview: true } : {}
  // A caller that compiles shots as its own step (the agent) keeps the video nodes out of a storyboard rewrite.
  const documentOnly = input.run?.runIntent && 'documentOnly' in input.run.runIntent && input.run.runIntent.documentOnly ? { documentOnly: true } : {}
  const route = (kind: 'write' | 'plan', mode: 'generate' | 'revise' | 'fill_gaps', targetIds?: string[], redivide = false, noReview = false): RoutedStoryboard => ({
    kind, forceVideo: videoSurface && kind === 'write' && Boolean(document?.content.trim()), initialCanvas: canvas,
    input: { ...input, ...(input.run ? { run: { ...input.run,
      chainKey: kind === 'write' ? 'writing.storyboard' : 'production.storyboard_to_video',
      runIntent: mode === 'fill_gaps' ? { mode, targetIds: targetIds ?? [], ...skip, ...(noReview ? { skipReview: true } : {}) } : mode === 'revise' ? { mode, ...(targetIds ? { targetIds } : {}),
        ...(input.run?.runIntent?.mode === 'revise' && input.run.runIntent.qualityReview ? { qualityReview: input.run.runIntent.qualityReview } : {}), ...skip,
        ...(kind === 'write' ? documentOnly : {}),
      } : { mode, ...skip, ...(redivide ? { redivide: true } : {}), ...(kind === 'write' ? documentOnly : {}) },
      ...(input.run.documentTarget ? { documentTarget: { ...documentTarget, ...input.run.documentTarget } } : document ? { documentTarget } : {}),
    } } : {}) },
  })
  // Row actions and selection confirmations already carry an explicit scope.
  // They are validated against current identities, never interpreted from words.
  const runIntent = input.run?.runIntent
  const requested = runIntent?.mode === 'revise' || runIntent?.mode === 'fill_gaps' ? runIntent.targetIds : undefined
  if (requested) {
    const targetIds = requested.map(id => shots.find(shot => shot.shotId === id || (document && shot.shotId
      && planItemIdentityKey({ kind: 'shot', documentId: document.id, shotId: shot.shotId }) === id))?.shotId)
    if (!targetIds.length || targetIds.some(id => !id) || new Set(targetIds).size !== targetIds.length) return select()
    // Adopted advice on compiled prompts recompiles those shots with the advice beside them; the storyboard
    // they come from stays as the person confirmed it, and the repair is not reviewed again.
    if (videoSurface && runIntent?.mode === 'revise' && runIntent.qualityReview) return route('plan', 'fill_gaps', targetIds as string[], false, true)
    return route(runIntent?.mode === 'fill_gaps' ? 'plan' : 'write', runIntent?.mode === 'fill_gaps' ? 'fill_gaps' : 'revise', targetIds as string[])
  }
  // A caller that already decided to write the whole storyboard says so; its words are the brief, not a question of scope.
  // A declared re-division travels with it (docs/design/agent-plaza/15).
  if (!videoSurface && runIntent?.mode === 'write_episode_storyboard') return route('write', 'generate', undefined, runIntent.redivide === true)
  // The workbench's "compile into video nodes" action names its own scope: every shot the storyboard has now.
  if (videoSurface && runIntent?.mode === 'compile_episode_videos') {
    if (!document) return route('plan', 'generate')
    const all = shots.flatMap(shot => shot.shotId ? [shot.shotId] : [])
    return all.length ? route('plan', 'fill_gaps', all) : result(zh
      ? '当前分镜表里没有可编排的镜头。请先生成或修复分镜表。本次没有修改。'
      : 'The storyboard has no shots to compile. Generate or repair it first. Nothing was changed.')
  }
  if (input.run?.documentTarget?.selection) return route('write', 'revise')

  const latest = latestUserMessage(input.history)
  const historyPolicy = effectiveHistoryPolicy(await deps.contextSettingsService.resolve(input.accountId, input.locale ?? 'en'),
    input.run?.chainKey ?? 'writing.storyboard', true)
  const recentHistory = historyPolicy.enabled && historyPolicy.limit > 0
    ? historyForChain(input.history, input.run?.chainKey ?? 'writing.storyboard')
      .filter(message => message.id !== latest?.id && message.role !== 'system').slice(-Math.min(6, historyPolicy.limit))
    : []
  const state: StoryboardIntentState = {
    surface: videoSurface ? 'video' : 'storyboard', request: userText,
    documentState: !document ? 'missing' : !document.content.trim() ? 'empty' : parsed.ok ? 'ready' : 'invalid',
    episodeNumber: context.episode?.episodeNumber ?? null,
    images: storyboardRequestImages(input).map(image => ({ mediaObjectId: image.mediaObjectId, name: image.alt ?? '' })),
    shots: shots.flatMap(shot => shot.shotId ? [{ shotId: shot.shotId, index: shot.index, title: shot.title ?? '',
      body: shot.body.slice(0, 600), boundVideoCount: bindings.includes(shot.shotId) ? 1 : 0 }] : []),
    recentConversation: recentHistory.map(message => ({
      role: message.role, imageCount: message.parts.filter(part => part.type === 'image').length,
      text: message.parts.flatMap(part => part.type === 'text' ? [part.text] : part.type === 'document'
        ? ['Previous storyboard output; refer to the current catalog for identities.'] : []).join('\n').slice(0, 2_000),
    })),
  }
  const decision = await classifyStoryboardIntent(deps, input, state)
  await input.control?.assertActive()
  // Classification can take seconds. Do not resolve old ordinals against a
  // document that was replaced while the model was deciding.
  const fresh = await buildChainContext(deps, input, { documents: { storyboard: true }, attachments: false,
    generationProfile: false, history: false, storyAssets: false, styleProfile: false })
  if (fresh.documents.storyboard?.id !== document?.id || fresh.documents.storyboard?.version !== document?.version) {
    return result(zh ? '分镜表在识别要求期间发生了变化，请根据最新分镜重新发送。本次未修改分镜或节点。'
      : 'The storyboard changed while interpreting your request. Retry against the latest storyboard. Nothing was changed.')
  }
  publishStep(input, 'storyboard.intent.route', 'compile', 'complete', { data: {
    chainKey: input.run?.chainKey ?? 'writing.storyboard', operation: decision.operation, scope: decision.scope,
    certainty: decision.certainty, targetCount: decision.targetShotIds.length,
  } })
  if (decision.episode !== 'current') return result(zh
    ? '当前对话只操作本集。请切换到要处理的分集，或明确本次要操作哪一集。原分镜和节点未改动。'
    : 'This conversation operates on the current episode. Open the intended episode or clarify the episode. Nothing was changed.')
  if (decision.operation === 'discuss') {
    const images = await storyboardImageMessages(deps, input)
    const history = await configuredChainModelMessages(deps, input, {
      chainKey: input.run?.chainKey ?? 'writing.storyboard', defaultHistoryEnabled: true, documentParts: 'reference',
      includeAttachments: !images.length, scopeToChain: true,
    })
    const text = await streamChainText(deps, input, { stepId: 'storyboard.discuss', purpose: 'generate',
      data: { chainKey: input.run?.chainKey ?? 'writing.storyboard' },
      system: 'Discuss this storyboard or its video nodes. Give explanations and concrete suggestions using the supplied current state. This is a READ-ONLY conversation: no changes have been made. Never claim you saved, generated, deleted or updated anything. You may recommend durations/settings with reasons. Return plain conversational text, never a storyboard protocol or a save proposal.',
      messages: [{ role: 'user', content: JSON.stringify({ currentStoryboard: document?.content ?? '', shots: state.shots }) }, ...history, ...images],
      onText: (delta, text) => onDelta({ delta, text }),
    })
    return result(text)
  }
  if (decision.certainty !== 'clear' || decision.operation === 'clarify') {
    return decision.scope === 'selected_shots' && !decision.targetShotIds.length
      ? select(decision.question || undefined)
      : result(decision.question || (zh ? '你希望生成完整分镜表、修改已有镜头，还是只需要建议？原分镜和节点未改动。'
        : 'Do you want a complete storyboard, changes to existing shots, or suggestions only? Nothing was changed.'))
  }
  if (decision.operation === 'generate_storyboard') {
    if (decision.scope !== 'all_storyboard' || decision.targetShotIds.length
      || decision.referenceShotIds.some(id => !state.shots.some(shot => shot.shotId === id))) return result(zh
        ? '未能确认整表生成的范围，请说明要重新生成整表还是修改已有镜头。本次没有修改。'
        : 'Please clarify whether to regenerate the complete storyboard or revise existing shots. Nothing was changed.')
    return route('write', 'generate')
  }
  // Plain source-to-video compilation may precede a saved storyboard.
  if (decision.operation === 'plan_videos' && !document && decision.scope === 'all_storyboard' && !decision.targetShotIds.length) {
    return route('plan', 'generate')
  }
  if (decision.operation === 'revise_storyboard' && state.documentState === 'invalid' && decision.scope === 'all_storyboard'
    && !decision.targetShotIds.length) return route('write', 'revise')
  const targetIds = validatedStoryboardTargets(decision, state.shots.map(shot => shot.shotId), bindings)
  if (!targetIds) {
    if (decision.operation === 'plan_videos') return result(zh
      ? '请明确要编排哪些镜头的视频节点，或说明编排全部分镜。本次没有修改。'
      : 'Specify the shots to compile into video nodes, or request all storyboard shots. Nothing was changed.')
    if (decision.scope === 'all_bound_videos') return result(zh
      ? '当前没有可批量优化的已绑定视频节点。请先为镜头创建或编排视频节点，再重试。原分镜和节点未改动。'
      : 'No bound video nodes are available. Create or compile video nodes for the shots first, then retry. Nothing was changed.')
    return select()
  }
  return decision.operation === 'plan_videos' ? route('plan', 'fill_gaps', targetIds) : route('write', 'revise', targetIds)
}

/** No semantic guesses: validate the classifier's scope against the actual catalog. */
export function validatedStoryboardTargets(decision: StoryboardIntent, shotIds: readonly string[], bindings: readonly string[]): string[] | undefined {
  if (decision.episode !== 'current' || decision.certainty !== 'clear') return undefined
  if (decision.operation !== 'revise_storyboard' && decision.operation !== 'plan_videos') return undefined
  if (decision.referenceShotIds.some(id => !shotIds.includes(id))) return undefined
  let targets: string[]
  if (decision.scope === 'selected_shots') targets = decision.targetShotIds
  else {
    if (decision.targetShotIds.length) return undefined
    if (decision.scope === 'all_storyboard') targets = [...shotIds]
    else if (decision.scope === 'all_bound_videos') targets = [...bindings]
    else return undefined
  }
  if (!targets.length || targets.length > 200 || new Set(targets).size !== targets.length || targets.some(id => !shotIds.includes(id))) return undefined
  // A classifier must not silently turn a read-only reference into an edit.
  if (targets.some(id => decision.referenceShotIds.includes(id))) return undefined
  return shotIds.filter(id => targets.includes(id))
}
