import type { WorkflowCanvasEdge, WorkflowCanvasNode, WorkflowNodeType } from '@mina/contracts/modules/canvas'
import type { MediaSlotName, NodeMediaSlotItem, NodeMediaSlots, VideoInput } from '@mina/contracts/modules/media'
import type { NodeMediaViewState } from '@mina/contracts/modules/canvas'
import type { TaskDraftConfig } from '@mina/contracts/modules/tasks'
import {
  defaultSelectorForMediaSlot,
} from '@mina/contracts/modules/canvas/group-conversion'

import { attachVideoMediaItem, effectiveNodeMediaSlots, storedMediaItem, videoImageItems } from '@mina/contracts/modules/media/video-input'
import { defaultVideoInput } from '../../domain/video-input-policy'

import { isLocalUploadNode, isMediaGenerationNode } from '../../domain/canvas-node-types'
import {
  isMediaSlotAllowedForNodeType,
  mediaSlotsForNodeType,
  normalizeMediaSlotsForNodeType,
} from '../../domain/media-slot-policy'
import { mediaSlotFromHandleId } from '../../domain/media-slot-handles'
import { shareFlowGroupScope } from '../../utils/flow-scope'
import {
  assignSlotOrder,
  normalizeSlotOrder,
  removeEdgeSlotItem,
} from '../../utils/media-slots'
import { updateNodesWithCompatibleMediaModels } from '../../store/model-compatibility-actions'
import { taskWithCompatibleModel } from '../../forms/model-compatibility'
import { resolveClientModel } from '../../forms/registry/client-model-registry'
import { createStoreId } from '../../store/store-helpers'
import type { AddConnectedMediaGenerationNodeInput, MediaConnectionInput } from '../../store/store-types'

export const mediaCapabilitiesForTask = (task: TaskDraftConfig | undefined) =>
  task ? resolveClientModel({ kind: task.kind, model: task.model, provider: task.provider })?.mediaCapabilities : undefined

const selectorForSource = (source: WorkflowCanvasNode, slot: MediaSlotName) => ({
  ...defaultSelectorForMediaSlot(source.data.nodeType === 'image_generation' ? 'referenceImages' : slot),
  index: source.data.nodeType === 'image_generation' ? source.data.mediaView?.outputIndex ?? 0 : 0,
})

const sourceMediaKind = (node: WorkflowCanvasNode): 'image' | 'video' | undefined => {
  if (node.data.nodeType === 'image_generation') {
    return 'image'
  }
  if (node.data.nodeType === 'video_generation') {
    return 'video'
  }
  return node.data.nodeType === 'local_upload' && node.data.config.mediaObjectId
    ? node.data.config.kind
    : undefined
}

export const compatibleMediaSlotForSource = (
  source: WorkflowCanvasNode,
  targetNodeType: Extract<WorkflowNodeType, 'image_generation' | 'video_generation'>,
  requestedSlot?: MediaSlotName | undefined,
  capabilities?: ReturnType<typeof mediaCapabilitiesForTask>,
): MediaSlotName | undefined => {
  const kind = sourceMediaKind(source)
  if (!kind) {
    return undefined
  }
  const descriptors = mediaSlotsForNodeType(targetNodeType, capabilities).filter((descriptor) => descriptor.kind === kind)
  if (requestedSlot) return descriptors.find(descriptor => descriptor.slot === requestedSlot)?.slot
  return descriptors[0]?.slot
}

/** Resolve the intended input without changing the node's explicitly selected mode. */
export const connectionSlotForSource = (source: WorkflowCanvasNode, target: WorkflowCanvasNode, requestedSlot?: MediaSlotName): MediaSlotName | undefined => {
  if (!isMediaGenerationNode(target)) return undefined
  const capabilities = mediaCapabilitiesForTask(target.data.config.task)
  const compatible = compatibleMediaSlotForSource(source, target.data.nodeType, requestedSlot, capabilities)
  if (!compatible) return undefined
  if (target.data.nodeType !== 'video_generation') {
    const descriptor = mediaSlotsForNodeType(target.data.nodeType, capabilities).find(value => value.slot === compatible)
    return descriptor?.maxItems !== undefined && (target.data.mediaSlots?.[compatible]?.length ?? 0) >= descriptor.maxItems ? undefined : compatible
  }
  if (requestedSlot) return compatible === requestedSlot ? requestedSlot : undefined
  const binding = target.data.config.videoInput ?? defaultVideoInput(target.data.mediaSlots ?? {}, capabilities)
  if (sourceMediaKind(source) === 'video') return compatible
  if (binding.mode === 'references') return capabilities && !capabilities.referenceImages?.max ? undefined : 'referenceImages'
  const images = new Set(videoImageItems(target.data.mediaSlots ?? {}, binding).map(item => item.id))
  if ((!capabilities || capabilities.firstFrame) && !images.has(binding.firstFrameId ?? '')) return 'firstFrame'
  if ((!capabilities || capabilities.lastFrame) && !images.has(binding.lastFrameId ?? '')) return 'lastFrame'
  // More connected images are retained for replacement or a later reference-mode switch.
  return 'referenceImages'
}

export const createMediaEdge = (
  input: {
    sourceHandle?: string | undefined
    sourceId: string
    targetHandle?: string | undefined
    targetId: string
  },
  targetSlotItemId: string,
  targetSlot: MediaSlotName,
): WorkflowCanvasEdge => ({
  id: createStoreId('edge'),
  type: 'media',
  source: input.sourceId,
  target: input.targetId,
  ...(input.sourceHandle ? { sourceHandle: input.sourceHandle } : {}),
  ...(input.targetHandle ? { targetHandle: input.targetHandle } : {}),
  data: {
    connection: {
      kind: 'media_link',
      targetSlot,
      targetSlotItemId,
    },
  },
})

export const resolveMediaConnectionPatch = (
  nodes: readonly WorkflowCanvasNode[],
  input: MediaConnectionInput,
): { edge: WorkflowCanvasEdge; node: WorkflowCanvasNode } | undefined => {
  const source = nodes.find((node) => node.id === input.sourceId)
  const target = nodes.find((node) => node.id === input.targetId)
  if (!source || !target || source.id === target.id) {
    return undefined
  }
  if ((!isMediaGenerationNode(source) && !isLocalUploadNode(source)) || !isMediaGenerationNode(target)) {
    return undefined
  }

  const requestedSlot = mediaSlotFromHandleId(target.data.nodeType, input.targetHandle)
  const capabilities = mediaCapabilitiesForTask(target.data.config.task)
  const slot = connectionSlotForSource(source, target, requestedSlot)
  if (!slot) {
    return undefined
  }

  const targetSlotItemId = createStoreId('slot_item')
  const slotDescriptor = mediaSlotsForNodeType(target.data.nodeType, capabilities).find((descriptor) => descriptor.slot === slot)
  const existingItems = target.data.mediaSlots?.[slot] ?? []
  if (target.data.nodeType !== 'video_generation' && slotDescriptor?.maxItems !== undefined && existingItems.length >= slotDescriptor.maxItems) {
    return undefined
  }
  const useRunOutput = shareFlowGroupScope(source, target, nodes)
  const item: NodeMediaSlotItem = {
    id: targetSlotItemId,
    order: target.data.nodeType === 'video_generation' ? Number.MAX_SAFE_INTEGER : existingItems.length,
    required: true,
    slot,
    source: isLocalUploadNode(source)
      ? {
          type: 'media_object',
          mediaObjectId: source.data.config.mediaObjectId!,
        }
      : useRunOutput
      ? {
          type: 'node_output',
          nodeId: source.id,
          resolve: 'run_output',
          selector: selectorForSource(source, slot),
        }
      : {
          type: 'node_output',
          nodeId: source.id,
          resolve: 'current_media',
        },
  }
  const node: WorkflowCanvasNode = structuredClone(target)
  if (!isMediaGenerationNode(node)) {
    return undefined
  }
  if (node.data.nodeType === 'video_generation') {
    const attached = attachVideoMediaItem(node.data.mediaSlots ?? {}, node.data.config.videoInput ?? defaultVideoInput(node.data.mediaSlots ?? {}, capabilities), item)
    node.data.mediaSlots = attached.mediaSlots
    node.data.config.videoInput = attached.videoInput
  } else {
    node.data.mediaSlots = { ...(node.data.mediaSlots ?? {}), [slot]: normalizeSlotOrder([...existingItems, item]) }
    if (node.data.config.task) node.data.config.task = taskWithCompatibleModel(node.data.config.task, node.data.mediaSlots)
  }
  return {
    edge: createMediaEdge(input, targetSlotItemId, storedMediaItem(node.data.mediaSlots, item.id)!.slot),
    node,
  }
}

export const initializeMediaGenerationNodeData = (
  node: WorkflowCanvasNode,
  input: {
    mediaSlots?: NodeMediaSlots | undefined
    nodeType: Extract<WorkflowNodeType, 'image_generation' | 'video_generation'>
    task: TaskDraftConfig
    videoInput?: VideoInput | undefined
    videoInputMode?: VideoInput['mode'] | undefined
  },
): void => {
  if (!isMediaGenerationNode(node)) {
    return
  }
  node.data.config.task = input.task
  node.data.mediaSlots = node.data.nodeType === 'video_generation' ? normalizeMediaSlotsForNodeType(input.nodeType, structuredClone(input.mediaSlots ?? {}))
    : normalizeMediaSlotsForNodeType(input.nodeType, input.mediaSlots, mediaCapabilitiesForTask(input.task))
  if (node.data.nodeType === 'video_generation') node.data.config.videoInput = input.videoInput ?? defaultVideoInput(node.data.mediaSlots, mediaCapabilitiesForTask(input.task), input.videoInputMode)
  else node.data.config.task = taskWithCompatibleModel(node.data.config.task, node.data.mediaSlots)
}

export const resolveConnectedMediaGenerationPatch = (
  nodes: readonly WorkflowCanvasNode[],
  node: WorkflowCanvasNode,
  input: AddConnectedMediaGenerationNodeInput,
): { edge: WorkflowCanvasEdge; node: WorkflowCanvasNode } | undefined => {
  const source = nodes.find((candidate) => candidate.id === input.sourceId)
  if ((!isMediaGenerationNode(source) && !isLocalUploadNode(source)) || !isMediaGenerationNode(node)) {
    return undefined
  }
  node.data.config.task = input.task
  node.data.mediaSlots = {}
  if (node.data.nodeType === 'video_generation') node.data.config.videoInput = defaultVideoInput({}, mediaCapabilitiesForTask(input.task), sourceMediaKind(source) === 'video' ? 'references' : input.videoInputMode)

  const slot = connectionSlotForSource(source, node)
  if (!slot) {
    return undefined
  }
  const slotItemId = createStoreId('slot_item')
  const item: NodeMediaSlotItem = {
    id: slotItemId,
    order: 0,
    required: true,
    slot,
    source: isLocalUploadNode(source)
      ? {
          type: 'media_object',
          mediaObjectId: source.data.config.mediaObjectId!,
        }
      : shareFlowGroupScope(source, node, [...nodes, node])
      ? {
          type: 'node_output',
          nodeId: source.id,
          resolve: 'run_output',
          selector: selectorForSource(source, slot),
        }
      : {
          type: 'node_output',
          nodeId: source.id,
          resolve: 'current_media',
        },
  }
  node.data.mediaSlots = {
    ...node.data.mediaSlots,
    [slot]: [item],
  }
  if (node.data.nodeType === 'video_generation') {
    node.data.config.videoInput = { ...node.data.config.videoInput!, imageOrder: slot === 'firstFrame' || slot === 'lastFrame' || slot === 'referenceImages' ? [item.id] : [],
      ...(slot === 'firstFrame' ? { firstFrameId: item.id } : {}), ...(slot === 'lastFrame' ? { lastFrameId: item.id } : {}) }
  } else node.data.config.task = taskWithCompatibleModel(node.data.config.task, node.data.mediaSlots)
  return {
    edge: createMediaEdge(
      {
        ...(input.sourceHandle ? { sourceHandle: input.sourceHandle } : {}),
        sourceId: source.id,
        targetId: node.id,
      },
      slotItemId,
      slot,
    ),
    node,
  }
}

export const resolveNodesAfterRemovedEdges = (
  nodes: readonly WorkflowCanvasNode[],
  removedEdges: readonly WorkflowCanvasEdge[],
): WorkflowCanvasNode[] =>
  updateNodesWithCompatibleMediaModels(removedEdges.reduce(
    (items, edge) => items.map((node) => (node.id === edge.target ? removeEdgeSlotItem(node, edge) : node)),
    [...nodes],
  ))

export const addSlotItemToNode = (node: WorkflowCanvasNode, item: NodeMediaSlotItem): WorkflowCanvasNode | undefined => {
  if (!isMediaGenerationNode(node)) {
    return undefined
  }
  const capabilities = mediaCapabilitiesForTask(node.data.config.task)
  if (node.data.nodeType === 'video_generation') {
    const binding = node.data.config.videoInput ?? defaultVideoInput(node.data.mediaSlots ?? {}, capabilities)
    const retainedFrameCandidate = binding.mode === 'frames' && item.slot === 'referenceImages' && (!capabilities || capabilities.firstFrame)
    if (!retainedFrameCandidate && !isMediaSlotAllowedForNodeType(node.data.nodeType, item.slot, capabilities)) return undefined
    const attached = attachVideoMediaItem(node.data.mediaSlots ?? {}, binding, item)
    node.data.mediaSlots = attached.mediaSlots
    node.data.config.videoInput = attached.videoInput
    return node
  }
  if (!isMediaSlotAllowedForNodeType(node.data.nodeType, item.slot, capabilities)) {
    return undefined
  }
  const slotDescriptor = mediaSlotsForNodeType(node.data.nodeType, capabilities).find((descriptor) => descriptor.slot === item.slot)
  const items = normalizeSlotOrder(node.data.mediaSlots?.[item.slot] ?? [])
  if (slotDescriptor?.maxItems !== undefined && items.length >= slotDescriptor.maxItems) {
    return undefined
  }
  const insertIndex = Math.min(Math.max(item.order, 0), items.length)
  node.data.mediaSlots = {
    ...(node.data.mediaSlots ?? {}),
    [item.slot]: assignSlotOrder([...items.slice(0, insertIndex), item, ...items.slice(insertIndex)]),
  }
  if (node.data.config.task) {
    node.data.config.task = taskWithCompatibleModel(node.data.config.task, effectiveNodeMediaSlots(node.data))
  }
  return node
}

export const removeSlotItemFromNode = (
  node: WorkflowCanvasNode,
  slot: MediaSlotName,
  slotItemId: string,
): WorkflowCanvasNode | undefined => {
  if (!isMediaGenerationNode(node)) {
    return undefined
  }
  slot = storedMediaItem(node.data.mediaSlots ?? {}, slotItemId)?.slot ?? slot
  node.data.mediaSlots = {
    ...(node.data.mediaSlots ?? {}),
    [slot]: normalizeSlotOrder((node.data.mediaSlots?.[slot] ?? []).filter((item) => item.id !== slotItemId)),
  }
  if (node.data.config.task && node.data.nodeType !== 'video_generation') {
    node.data.config.task = taskWithCompatibleModel(node.data.config.task, effectiveNodeMediaSlots(node.data))
  }
  return node
}

export const reorderSlotItemInNode = (
  node: WorkflowCanvasNode,
  slot: MediaSlotName,
  slotItemId: string,
  direction: -1 | 1,
): WorkflowCanvasNode | undefined => {
  if (!isMediaGenerationNode(node)) {
    return undefined
  }
  const items = normalizeSlotOrder(node.data.mediaSlots?.[slot] ?? [])
  const index = items.findIndex((item) => item.id === slotItemId)
  const nextIndex = index + direction
  if (index < 0 || nextIndex < 0 || nextIndex >= items.length) {
    return undefined
  }
  const current = items[index]
  const next = items[nextIndex]
  if (!current || !next) {
    return undefined
  }
  items[index] = next
  items[nextIndex] = current
  node.data.mediaSlots = {
    ...(node.data.mediaSlots ?? {}),
    [slot]: assignSlotOrder(items),
  }
  return node
}

export const reorderSlotItemsInNode = (
  node: WorkflowCanvasNode,
  slot: MediaSlotName,
  orderedIds: readonly string[],
): WorkflowCanvasNode | undefined => {
  if (!isMediaGenerationNode(node)) {
    return undefined
  }
  if (node.data.nodeType === 'video_generation' && node.data.config.videoInput && slot === 'referenceImages') {
    const binding = node.data.config.videoInput
    const ids = videoImageItems(node.data.mediaSlots ?? {}, binding).map(item => item.id)
    node.data.config.videoInput = { ...binding, imageOrder: [...new Set([...orderedIds.filter(id => ids.includes(id)), ...ids])] }
    return node
  }
  const currentItems = normalizeSlotOrder(node.data.mediaSlots?.[slot] ?? [])
  const itemsById = new Map(currentItems.map((item) => [item.id, item]))
  const orderedItems = orderedIds
    .map((id) => itemsById.get(id))
    .filter((item): item is NodeMediaSlotItem => Boolean(item))
  const orderedSet = new Set(orderedIds)
  const remainingItems = currentItems.filter((item) => !orderedSet.has(item.id))
  node.data.mediaSlots = {
    ...(node.data.mediaSlots ?? {}),
    [slot]: assignSlotOrder([...orderedItems, ...remainingItems]),
  }
  return node
}

export const replaceSlotItemWithMediaObject = (
  node: WorkflowCanvasNode,
  slot: MediaSlotName,
  slotItemId: string,
  mediaObjectId: string,
): WorkflowCanvasNode | undefined => {
  if (!isMediaGenerationNode(node)) {
    return undefined
  }
  slot = storedMediaItem(node.data.mediaSlots ?? {}, slotItemId)?.slot ?? slot
  const items = node.data.mediaSlots?.[slot] ?? []
  node.data.mediaSlots = {
    ...(node.data.mediaSlots ?? {}),
    [slot]: normalizeSlotOrder(
      items.map((item) =>
        item.id === slotItemId
          ? {
              ...item,
              source: { type: 'media_object', mediaObjectId },
            }
          : item,
      ),
    ),
  }
  if (node.data.config.task && node.data.nodeType !== 'video_generation') {
    node.data.config.task = taskWithCompatibleModel(node.data.config.task, effectiveNodeMediaSlots(node.data))
  }
  return node
}

export const setMediaViewOnNode = (
  node: WorkflowCanvasNode,
  mediaView: NodeMediaViewState | undefined,
): WorkflowCanvasNode | undefined => {
  if (!isMediaGenerationNode(node)) {
    return undefined
  }
  if (mediaView) {
    node.data.mediaView = mediaView
  } else {
    delete node.data.mediaView
  }
  return node
}

export const updateSlotItemInNode = (
  node: WorkflowCanvasNode,
  item: NodeMediaSlotItem,
): WorkflowCanvasNode | undefined => {
  if (!isMediaGenerationNode(node)) {
    return undefined
  }
  const capabilities = mediaCapabilitiesForTask(node.data.config.task)
  if (!isMediaSlotAllowedForNodeType(node.data.nodeType, item.slot, capabilities)) {
    return undefined
  }
  const stored = storedMediaItem(node.data.mediaSlots ?? {}, item.id)
  if (stored) item = { ...item, slot: stored.slot, order: stored.order }
  const items = node.data.mediaSlots?.[item.slot] ?? []
  node.data.mediaSlots = {
    ...(node.data.mediaSlots ?? {}),
    [item.slot]: normalizeSlotOrder(items.map((candidate) => (candidate.id === item.id ? item : candidate))),
  }
  return node
}
