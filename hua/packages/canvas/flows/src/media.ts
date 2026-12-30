/** Media inputs are resolved against a single, already validated canvas snapshot. */
import { uploadInput } from '@hua/contracts'
import { ReadableStream } from 'node:stream/web'
import type { Context } from '@deepseek-ai/cordis'
import type { CanvasSnapshot } from '@hua/canvas'
import { MediaSlotNameSchema } from '@hua/contracts'
import type { MediaSlotName, ModelKey, NodeMediaSlots, NodeData, NodeMediaView, SelectedOutput } from '@hua/contracts'
import type { MediaInput, ModelCapabilities, ModelSpecView } from '@hua/generation'
import type { MediaObjectId, NodeId } from '@hua/ids'
import { FlowError, type PlannedGeneration } from './contract.ts'

function selectedItem(view: NodeMediaView, selected: SelectedOutput): MediaObjectId | undefined {
  return view.versions.find(version => version.taskId === selected.taskId)?.mediaIds[selected.index]
}

/**
 * @param view - Current successful versions of the target node.
 * @param selected - Requested item or null to remove a selection.
 * @throws FlowError when a stale selection no longer identifies an output.
 */
export function checkSelection(view: NodeMediaView, selected: SelectedOutput | null): void {
  if (selected !== null && selectedItem(view, selected) === undefined) throw new FlowError('HUA_FLOW_NO_OUTPUT')
}

/**
 * @param view - Successful versions in completion order, with an optional user selection.
 * @returns The selected item or a copy of the latest success, if any.
 */
export function effectiveOutput(view: NodeMediaView | undefined): MediaObjectId[] | undefined {
  if (!view) return undefined
  const { versions, selected } = view
  if (!selected) {
    const latest = versions.at(-1)
    return latest?.annotation ? [latest.annotation.original] : latest?.mediaIds.slice()
  }
  const mediaId = selectedItem(view, selected)
  return mediaId === undefined ? undefined : [mediaId]
}

type Input = Required<Pick<MediaInput, 'kind' | 'role'>>
const slots = {
  inputImages: { kind: 'image', role: 'reference' },
  firstFrame: { kind: 'image', role: 'first_frame' },
  lastFrame: { kind: 'image', role: 'last_frame' },
  referenceImages: { kind: 'image', role: 'reference' },
  referenceVideos: { kind: 'video', role: 'reference' },
  referenceAudios: { kind: 'audio', role: 'reference' },
} as const satisfies Record<MediaSlotName, Input>

function* orderedSlots(mediaSlots: NodeMediaSlots) {
  for (const slot of MediaSlotNameSchema.options) {
    const items = mediaSlots[slot]
    if (!items) continue
    for (const item of items.toSorted((a, b) => a.order - b.order || a.id.localeCompare(b.id))) {
      yield { ...item, input: slots[slot] }
    }
  }
}

/**
 * @param snapshot - Canvas at reservation or activation.
 * @param members - Generators to capture and the predecessors whose previous outputs must be ignored.
 * @returns Display inputs only. Task creation still resolves and validates the live canvas.
 */
export function plannedInputs(snapshot: CanvasSnapshot, members: readonly {
  nodeId: NodeId
  predecessors: readonly NodeId[]
}[]): Map<NodeId, PlannedGeneration> {
  const nodes = new Map(snapshot.nodes.map(node => [node.id, node.data]))
  const continuations = new Set(snapshot.edges.filter(edge => edge.kind === 'continuation').map(edge => edge.target))
  const result = new Map<NodeId, PlannedGeneration>()
  for (const { nodeId, predecessors } of members) {
    const data = nodes.get(nodeId)
    if (!data || !('mediaSlots' in data)) continue
    const media: PlannedGeneration['media'][number][] = []
    if (continuations.has(nodeId)) media.push(slots.firstFrame)
    for (const { input, source } of orderedSlots(data.mediaSlots)) {
      if (source.type === 'media_object') {
        media.push({ ...input, mediaObjectId: source.mediaObjectId })
        continue
      }
      const upstreamNode = nodes.get(source.nodeId)
      const ids = upstreamNode?.nodeType === 'local_upload' && upstreamNode.media
        ? [uploadInput(upstreamNode) ?? upstreamNode.media.mediaObjectId]
        : upstreamNode && 'mediaView' in upstreamNode && !predecessors.includes(source.nodeId)
          ? effectiveOutput(upstreamNode.mediaView) : undefined
      if (!ids?.length) media.push(input)
      else for (const mediaObjectId of ids) media.push({ ...input, mediaObjectId })
    }
    const params: Record<string, string | number> = { prompt: data.prompt }
    for (const key of ['resolution', 'imageSize', 'size', 'aspectRatio', 'ratio', 'durationSeconds', 'duration']) {
      const value = data.params[key]
      if (typeof value === 'string' || typeof value === 'number') params[key] = value
    }
    result.set(nodeId, { model: data.model, params, media })
  }
  return result
}

function upstream(data: NodeData | undefined, kind: MediaInput['kind']): MediaObjectId[] | undefined {
  if (data?.nodeType === 'local_upload') {
    if (!data.media) return undefined
    if (data.media.kind !== kind) throw new FlowError('HUA_FLOW_INPUT_UNSUPPORTED')
    return [uploadInput(data) ?? data.media.mediaObjectId]
  }
  if (!data || !('mediaView' in data)) throw new FlowError('HUA_FLOW_TARGET_INVALID')
  if (kind !== (data.nodeType === 'image_generation' ? 'image' : 'video')) {
    throw new FlowError('HUA_FLOW_INPUT_UNSUPPORTED')
  }
  return effectiveOutput(data.mediaView)
}

function checkLimits(inputs: readonly Pick<MediaInput, 'kind' | 'role'>[], caps: ModelCapabilities): void {
  const totals = { image: 0, video: 0, audio: 0 }
  const references = { image: 0, video: 0, audio: 0 }
  let first = 0
  let last = 0
  for (const { kind, role } of inputs) {
    totals[kind]++
    if (role === 'first_frame') first++
    if (role === 'last_frame') last++
    if (role === 'reference') references[kind]++
  }
  if ((first && !caps.supportsFirstFrame) || (last && !caps.supportsLastFrame) ||
      (references.image && !caps.supportsReferenceImages) || (references.video && !caps.supportsReferenceVideos) ||
      (references.audio && !caps.supportsReferenceAudio)) throw new FlowError('HUA_FLOW_INPUT_UNSUPPORTED')
  if (first > 1 || last > 1 ||
      totals.image > (caps.maxInputImages ?? 0) || totals.video > (caps.maxInputVideos ?? 0) ||
      totals.audio > (caps.maxInputAudio ?? 0) ||
      (caps.maxReferenceImages !== undefined && references.image > caps.maxReferenceImages) ||
      (caps.maxReferenceVideos !== undefined && references.video > caps.maxReferenceVideos) ||
      (caps.maxReferenceAudio !== undefined && references.audio > caps.maxReferenceAudio)) {
    throw new FlowError('HUA_FLOW_INPUT_LIMIT')
  }
}

type Catalog = { readonly generation: { spec(key: ModelKey): Pick<ModelSpecView, 'kind' | 'capabilities'> } }
type MediaServices = Pick<Context, 'mediaDerive' | 'mediaStore'>

async function tailFrame(ctx: MediaServices, videoId: MediaObjectId, signal?: AbortSignal): Promise<MediaInput> {
  try {
    // MED returns the source video's ID alongside the PNG. TSK needs an addressable image.
    const { bytes } = await ctx.mediaDerive.derive(videoId, { kind: 'tail_frame' }, signal)
    signal?.throwIfAborted()
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close() } })
    const image = await ctx.mediaStore.importStream(stream, { purpose: 'derived', mimeHint: 'image/png', ...(signal && { signal }) })
    return { ...slots.firstFrame, mediaObjectId: image.id }
  } catch (cause) {
    throw new FlowError('HUA_FLOW_TAIL_FRAME_FAILED', { cause })
  }
}

/**
 * @param ctx - Host catalog and media services.
 * @param snapshot - Validated snapshot shared with the run planner.
 * @param nodeId - Image or video generation target.
 * @param pending - For quotes only, generators that will supply inputs before activation.
 * @returns Ordered task inputs, or a deferred derivation to start after reserving the member.
 * @throws FlowError on missing required outputs, incompatible inputs or exceeded model limits.
 */
export function planNodeMediaInputs(
  ctx: Catalog & MediaServices,
  snapshot: CanvasSnapshot,
  nodeId: NodeId,
  pending?: ReadonlySet<NodeId>,
) {
  const nodes = new Map(snapshot.nodes.map(node => [node.id, node.data]))
  const target = nodes.get(nodeId)
  if (!target || !('mediaSlots' in target) || !target.model) throw new FlowError('HUA_FLOW_TARGET_INVALID')
  const { kind, capabilities } = ctx.generation.spec(target.model)
  if (kind !== (target.nodeType === 'image_generation' ? 'image' : 'video') || capabilities.outputKind !== kind) {
    throw new FlowError('HUA_FLOW_INPUT_UNSUPPORTED')
  }

  const inputs: MediaInput[] = []
  const deferred: Input[] = []
  for (const { source, required, input } of orderedSlots(target.mediaSlots)) {
    const ids = source.type === 'media_object' ? [source.mediaObjectId] : upstream(nodes.get(source.nodeId), input.kind)
    if (source.type !== 'media_object' && pending?.has(source.nodeId)) {
      deferred.push(input)
      continue
    }
    if (!ids?.length && required) throw new FlowError('HUA_FLOW_NO_OUTPUT')
    for (const mediaObjectId of ids ?? []) inputs.push({ ...input, mediaObjectId })
  }
  const edge = snapshot.edges.find(item => item.kind === 'continuation' && item.target === nodeId)
  if (!edge) {
    checkLimits([...inputs, ...deferred], capabilities)
    return inputs
  }
  checkLimits([slots.firstFrame, ...inputs, ...deferred], capabilities)
  const source = nodes.get(edge.source)
  if (source?.nodeType !== 'video_generation' || kind !== 'video') throw new FlowError('HUA_FLOW_TARGET_INVALID')
  if (pending?.has(edge.source)) return inputs
  // One first frame follows the selected item, otherwise the first video of the latest success.
  const videoId = effectiveOutput(source.mediaView)?.[0]
  if (!videoId) throw new FlowError('HUA_FLOW_NO_OUTPUT')
  return {
    continuation: { source: edge.source, videoId },
    withFrame: (frame: MediaInput) => [frame, ...inputs],
    derive: (signal?: AbortSignal) => tailFrame(ctx, videoId, signal),
  }
}

/**
 * @param ctx - Host catalog and media services.
 * @param snapshot - Validated canvas at member activation.
 * @param nodeId - Image or video generation target.
 * @param signal - Cancels tail-frame derivation and import.
 * @returns Ordered task inputs, asynchronously for a continuation edge.
 */
export function resolveNodeMediaInputs(
  ctx: Catalog & MediaServices,
  snapshot: CanvasSnapshot,
  nodeId: NodeId,
  signal?: AbortSignal,
): MediaInput[] | Promise<MediaInput[]> {
  const inputs = planNodeMediaInputs(ctx, snapshot, nodeId)
  return Array.isArray(inputs) ? inputs : inputs.derive(signal).then(inputs.withFrame)
}
