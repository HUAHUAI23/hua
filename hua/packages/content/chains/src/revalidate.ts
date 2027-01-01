/** 只在首次确认前复核。已提交的回执不依赖上游当前版本。 */
import { isDeepStrictEqual } from 'node:util'
import { InsertablePlanGraphSchema, type PlanGraph } from '@hua/contracts'
import { GenerationError } from '@hua/generation'
import { AssetError } from '@hua/story-assets'
import { parseStyleProfileInput } from '@hua/style-profiles'
import { videoTiming } from './chains/shots-compile/snapshot.ts'
import { ChainError } from './errors.ts'
import type { ChainContext } from './input.ts'
import type { ChainRequest, DocumentSource } from './requests.ts'
import type { ChainCandidate, Selection } from './results.ts'
import { fingerprint } from './stored-input.ts'
import { documentKinds, type ChainTargets } from './write-candidate.ts'

function stale(): never {
  throw new ChainError('HUA_CHAIN_STALE_INPUT')
}

function sources(request: ChainRequest): readonly DocumentSource[] {
  const { chain, intent } = request
  switch (chain) {
    case 'screenplay': return [intent.source, intent.draft, ...intent.continuity ?? []].filter(value => value !== undefined)
    case 'style': return intent.script ? [intent.script] : []
    case 'assets_extract': return [intent.script]
    case 'storyboard': return intent.draft ? [intent.script, intent.draft] : [intent.script]
    case 'shots_compile': return intent.script ? [intent.storyboard, intent.script] : [intent.storyboard]
    case 'watch':
    case 'review': throw new ChainError('HUA_CHAIN_FORBIDDEN')
  }
}

function checkPlan(targets: ChainTargets, request: ChainRequest<'shots_compile'>, context: ChainContext, graph: PlanGraph) {
  const { storyboard, shotIds, video, firstFrame, uploads = [] } = request.intent
  if (!InsertablePlanGraphSchema.safeParse(graph).success || graph.items.length !== shotIds.length
    || graph.items.some(({ identity }) => identity.documentId !== storyboard.documentId || !shotIds.includes(identity.shotId))) {
    throw new ChainError('HUA_CHAIN_PLAN_BLOCKED')
  }
  const spec = targets.generation.spec(video.model)
  if (!isDeepStrictEqual(context.video, spec.capabilities)
    || !isDeepStrictEqual(context.shotCapabilities, targets.shotResources?.(request.scope, request.intent).capabilities)
    || (context.timing && !isDeepStrictEqual(context.timing, videoTiming(spec, video.params)))
    || !isDeepStrictEqual(context.firstFrame, firstFrame && targets.generation.spec(firstFrame.model).capabilities)
    || !isDeepStrictEqual(context.media, uploads.map(mediaId => ({ mediaId })))) stale()
  for (const item of graph.items) {
    for (const node of item.nodes) {
      if (node.nodeType === 'text') continue
      const model = node.nodeType === 'video_generation' ? video : firstFrame
      if (!model || node.model !== model.model) stale()
      const { ratio } = node.params
      const { durationSeconds } = item.report
      // 编译器先补镜头画幅，再合入请求参数，最后采用报告中的实际时长。
      const params = node.nodeType === 'video_generation' ? {
        ...(typeof ratio === 'string' && /^\d+:\d+$/.test(ratio) && { ratio }),
        ...model.params,
        ...(durationSeconds !== undefined && { durationSeconds }),
      } : model.params
      if (!isDeepStrictEqual(node.params, params)) stale()
      for (const { refKeys, mediaObjectId } of node.bindings) {
        for (const key of refKeys) {
          if (key.startsWith('upload_')) {
            if (key !== `upload_${Number(key.slice(7))}` || uploads[Number(key.slice(7)) - 1] !== mediaObjectId) stale()
          } else if (!key.startsWith('voice_') && !context.assets?.refs[key]) stale()
          if (targets.resolveBinding(request, item, key, node) !== mediaObjectId) stale()
        }
      }
    }
  }
}

/** 对照 Session 中实际读取的材料，拒绝过期输入、越域目标及错误的文档依据。 */
export function revalidate(
  targets: ChainTargets, request: ChainRequest, context: ChainContext, candidate: ChainCandidate, selection: Selection,
): void {
  try {
    checkInputs(targets, request, context, candidate, selection)
  } catch (cause) {
    if (cause instanceof AssetError && cause.code === 'HUA_ASSET_NOT_FOUND') {
      throw new ChainError('HUA_CHAIN_STALE_INPUT', { cause })
    }
    if (cause instanceof GenerationError && cause.code === 'HUA_GEN_MODEL_NOT_FOUND') {
      throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE', { cause })
    }
    throw cause
  }
}

function checkInputs(
  targets: ChainTargets, request: ChainRequest, context: ChainContext, candidate: ChainCandidate, selection: Selection,
): void {
  const { scope, intent } = request
  const refs = sources(request)
  if (!isDeepStrictEqual(refs, context.documents.map(({ content: _content, ...source }) => source))) stale()
  const documents = targets.documents.list(scope)
  const heads = request.chain === 'screenplay' ? request.intent.step?.referenceHeads : undefined
  const continuity = request.chain === 'screenplay' ? request.intent.continuity ?? [] : []
  if (heads && heads.length !== continuity.length) stale()
  for (const [index, { documentId, version }] of refs.entries()) {
    const doc = documents.find(value => value.id === documentId)
    if (!doc) throw new ChainError('HUA_CHAIN_FORBIDDEN')
    const expected = heads?.[index - (refs.length - continuity.length)] ?? version
    if (expected < version || doc.currentVersion !== expected) stale()
  }
  if (request.chain === 'screenplay' || request.chain === 'storyboard') {
    const { target } = request.intent
    if (target.kind === 'save') {
      const doc = documents.find(value => value.id === target.documentId)
      if (!doc) throw new ChainError('HUA_CHAIN_FORBIDDEN')
      if (doc.kind !== documentKinds[request.chain]) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
      if (doc.currentVersion !== target.expectedVersion) throw new ChainError('HUA_CHAIN_WRITE_CONFLICT')
    }
    if (candidate.chain !== request.chain || !isDeepStrictEqual(candidate.basisRefs, refs.map(({ documentId, version }) =>
      ({ documentId, version })))) throw new ChainError('HUA_CHAIN_OUTPUT_INVALID')
  }
  const style = 'style' in intent ? intent.style : 'current' in intent ? intent.current : undefined
  if (style || request.chain === 'style') {
    const current = targets.styleProfiles.read(scope)
    if (current?.id !== style?.id || current?.rev !== style?.rev || !isDeepStrictEqual(context.profile, current)) stale()
  }
  if (request.chain === 'style' && candidate.chain === 'style' && candidate.unchanged) {
    if (!request.intent.current || !context.profile) throw new ChainError('HUA_CHAIN_OUTPUT_INVALID')
    const expected = parseStyleProfileInput({
      summary: context.profile.summary,
      image: context.profile.image,
      video: context.profile.video,
      referenceNotes: context.profile.referenceNotes,
      ...(context.profile.sourceText !== undefined && { sourceText: context.profile.sourceText }),
    })
    if (!isDeepStrictEqual(parseStyleProfileInput(candidate.profile), expected)) {
      throw new ChainError('HUA_CHAIN_OUTPUT_INVALID')
    }
  }
  if (candidate.chain === 'assets_extract') {
    const item = selection.kind === 'asset' && candidate.items.find(value => value.itemId === selection.itemId)
    if (!item) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    const { id } = item.input
    if (id) {
      if (!context.assetFingerprints?.[id]) throw new ChainError('HUA_CHAIN_FORBIDDEN')
      const asset = targets.storyAssets.get(id)
      if (!isDeepStrictEqual(asset.scope, scope) || asset.type !== item.input.type
        || fingerprint(asset) !== context.assetFingerprints[id]) stale()
    }
    return
  }
  if (selection.kind !== 'all') throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  if ('assets' in intent) {
    const { text, refs } = targets.storyAssets.manifest(scope, intent.assets)
    if (!isDeepStrictEqual(context.assets, { text, refs: Object.fromEntries(refs) })) stale()
  }
  if (request.chain === 'shots_compile' && candidate.chain === 'shots_compile') {
    checkPlan(targets, request, context, candidate.graph)
  }
}
