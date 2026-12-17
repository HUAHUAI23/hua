/** Media inputs are resolved against a single, already validated canvas snapshot. */
import type { CanvasSnapshot } from '@hua/canvas'
import { MediaSlotNameSchema } from '@hua/contracts'
import type { MediaSlotName, ModelKey, NodeData, NodeMediaView, SelectedOutput } from '@hua/contracts'
import type { MediaInput, ModelCapabilities, ModelSpecView } from '@hua/generation'
import type { MediaObjectId, NodeId } from '@hua/ids'
import { FlowError } from './contract.ts'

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
  if (!selected) return versions.at(-1)?.mediaIds.slice()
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

function upstream(data: NodeData | undefined, kind: MediaInput['kind']): MediaObjectId[] | undefined {
  if (data?.nodeType === 'local_upload') {
    if (!data.media) return undefined
    if (data.media.kind !== kind) throw new FlowError('HUA_FLOW_INPUT_UNSUPPORTED')
    return [data.media.mediaObjectId]
  }
  if (!data || !('mediaView' in data)) throw new FlowError('HUA_FLOW_TARGET_INVALID')
  if (kind !== (data.nodeType === 'image_generation' ? 'image' : 'video')) {
    throw new FlowError('HUA_FLOW_INPUT_UNSUPPORTED')
  }
  return effectiveOutput(data.mediaView)
}

function checkLimits(inputs: readonly MediaInput[], caps: ModelCapabilities): void {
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

/**
 * Resolves explicit media slots, skipping only unavailable optional outputs.
 * @param ctx - Host model catalog.
 * @param snapshot - Validated snapshot shared with the run planner.
 * @param nodeId - Image or video generation target.
 * @returns Ordered inputs for GenerationTaskDraft.media.
 * @throws FlowError on missing required outputs, incompatible inputs or exceeded model limits.
 */
export function resolveNodeMediaInputs(
  ctx: { readonly generation: { spec(key: ModelKey): Pick<ModelSpecView, 'kind' | 'capabilities'> } },
  snapshot: CanvasSnapshot,
  nodeId: NodeId,
): MediaInput[] {
  const nodes = new Map(snapshot.nodes.map(node => [node.id, node.data]))
  const target = nodes.get(nodeId)
  if (!target || !('mediaSlots' in target) || !target.model) throw new FlowError('HUA_FLOW_TARGET_INVALID')
  const { kind, capabilities } = ctx.generation.spec(target.model)
  if (kind !== (target.nodeType === 'image_generation' ? 'image' : 'video') || capabilities.outputKind !== kind) {
    throw new FlowError('HUA_FLOW_INPUT_UNSUPPORTED')
  }

  const inputs: MediaInput[] = []
  for (const slot of MediaSlotNameSchema.options) {
    const items = target.mediaSlots[slot]
    if (!items) continue
    const input = slots[slot]
    for (const { source, required } of items.toSorted((a, b) => a.order - b.order || a.id.localeCompare(b.id))) {
      const ids = source.type === 'media_object' ? [source.mediaObjectId] : upstream(nodes.get(source.nodeId), input.kind)
      if (!ids?.length && required) throw new FlowError('HUA_FLOW_NO_OUTPUT')
      for (const mediaObjectId of ids ?? []) inputs.push({ ...input, mediaObjectId })
    }
  }
  checkLimits(inputs, capabilities)
  return inputs
}
