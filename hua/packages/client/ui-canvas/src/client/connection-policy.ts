/**
 * Pure canvas connection, media slot handle, and graph validation policy.
 * Ported from mina workflow-canvas domain modules and adapted to Hua CanvasNode/CanvasEdge contracts.
 */

import { Position, type Edge } from '@xyflow/react'
import type {
  CanvasEdge,
  CanvasNode,
  EdgeInit,
  MediaSlotItem,
  MediaSlotName,
  NodeMediaSlots,
  NodeType,
} from '@hua/contracts'
import type { GenerationModelOption, ModelMediaCapabilities } from '../types.ts'
import type { HandleSpec } from './node-registry.ts'

/** Standard right-side output handle ID for media and reference sources. */
export const OUTPUT_HANDLE_ID = 'output'

/** Right-side continuation output handle ID on video_generation nodes (tail-frame continuation). */
export const CONTINUATION_HANDLE_ID = 'continuation'

/** Left-side target handle ID for non-executing reference edges. */
export const REFERENCE_HANDLE_ID = 'reference'

/** Supported edge kinds in the Hua canvas contract. */
export type CanvasEdgeKind = CanvasEdge['kind']

/** React Flow edge payload carrying the confirmed Host CanvasEdge record. */
export interface CanvasFlowEdgeData extends Record<string, unknown> {
  readonly edge: CanvasEdge
  readonly incompatible?: boolean
}

/** React Flow edge projected from a confirmed CanvasEdge. */
export type CanvasFlowEdge = Edge<CanvasFlowEdgeData, CanvasEdgeKind>

/** Media input kind matched against model capabilities. */
export type SlotMediaKind = 'image' | 'video' | 'audio'

/** Locale key describing one handle or media slot. */
export type SlotLabelKey =
  | 'slotInputImages'
  | 'slotFirstFrame'
  | 'slotLastFrame'
  | 'slotReferenceImages'
  | 'slotReferenceVideos'
  | 'slotReferenceAudios'
  | 'slotReference'
  | 'slotVideoOutput'
  | 'slotImageOutput'
  | 'slotMediaOutput'
  | 'slotReferenceOutput'
  | 'slotContinuationOutput'

/** Capability-aware descriptor for one media input slot on a generation node. */
export interface MediaSlotDescriptor {
  readonly slot: MediaSlotName
  readonly kind: SlotMediaKind
  readonly labelKey: SlotLabelKey
  readonly maxItems?: number
}

/** Machine-readable reason returned when a drag connection is rejected before Remote apply. */
export type ConnectionRejectionReason =
  | 'self_loop'
  | 'missing_node'
  | 'group_not_connectable'
  | 'source_not_ready'
  | 'type_mismatch'
  | 'slot_unsupported'
  | 'slot_limit_exceeded'
  | 'continuation_already_connected'
  | 'duplicate_edge'

/** Result of pre-flight connection validation on the client. */
export type ConnectionValidationResult =
  | {
    readonly valid: true
    readonly edge: EdgeInit
    readonly sourceHandle: string
    readonly targetHandle: string
  }
  | {
    readonly valid: false
    readonly reason: ConnectionRejectionReason
    readonly slot?: MediaSlotName
    readonly limit?: number
    readonly current?: number
  }

/** Input passed to validateConnectionAttempt when dragging or completing a connection. */
export interface ConnectionAttemptInput {
  readonly sourceId: string | null | undefined
  readonly targetId: string | null | undefined
  readonly sourceHandle?: string | null | undefined
  readonly targetHandle?: string | null | undefined
  readonly nodes: readonly CanvasNode[]
  readonly edges: readonly CanvasEdge[]
  readonly models?: readonly GenerationModelOption[] | undefined
}

const IMAGE_SLOT_POLICY: readonly MediaSlotDescriptor[] = [
  { slot: 'inputImages', kind: 'image', labelKey: 'slotInputImages' },
]

const VIDEO_SLOT_POLICY: readonly MediaSlotDescriptor[] = [
  { slot: 'firstFrame', kind: 'image', labelKey: 'slotFirstFrame', maxItems: 1 },
  { slot: 'lastFrame', kind: 'image', labelKey: 'slotLastFrame', maxItems: 1 },
  { slot: 'referenceImages', kind: 'image', labelKey: 'slotReferenceImages' },
  { slot: 'referenceVideos', kind: 'video', labelKey: 'slotReferenceVideos' },
  { slot: 'referenceAudios', kind: 'audio', labelKey: 'slotReferenceAudios' },
]

function minLimit(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b
  if (b === undefined) return a
  return Math.min(a, b)
}

function isGroupType(nodeType: NodeType): boolean {
  return nodeType === 'flow_group' || nodeType === 'node_group'
}

function slotCapabilityLimit(
  capabilities: ModelMediaCapabilities,
  slot: MediaSlotName,
): { readonly supported: boolean; readonly maxItems?: number } {
  switch (slot) {
    case 'inputImages': {
      const limit = minLimit(capabilities.maxReferenceImages, capabilities.maxInputImages)
      const supported = capabilities.supportsReferenceImages === true && (limit === undefined || limit > 0)
      return { supported, ...(limit !== undefined ? { maxItems: limit } : {}) }
    }
    case 'firstFrame': {
      const limit = minLimit(1, capabilities.maxInputImages)
      const supported = capabilities.supportsFirstFrame === true && (limit === undefined || limit > 0)
      return { supported, maxItems: 1 }
    }
    case 'lastFrame': {
      const limit = minLimit(1, capabilities.maxInputImages)
      const supported = capabilities.supportsLastFrame === true && (limit === undefined || limit > 0)
      return { supported, maxItems: 1 }
    }
    case 'referenceImages': {
      const limit = minLimit(capabilities.maxReferenceImages, capabilities.maxInputImages)
      const supported = capabilities.supportsReferenceImages === true && (limit === undefined || limit > 0)
      return { supported, ...(limit !== undefined ? { maxItems: limit } : {}) }
    }
    case 'referenceVideos': {
      const limit = minLimit(capabilities.maxReferenceVideos, capabilities.maxInputVideos)
      const supported = capabilities.supportsReferenceVideos === true && (limit === undefined || limit > 0)
      return { supported, ...(limit !== undefined ? { maxItems: limit } : {}) }
    }
    case 'referenceAudios': {
      const limit = minLimit(capabilities.maxReferenceAudio, capabilities.maxInputAudio)
      const supported = capabilities.supportsReferenceAudio === true && (limit === undefined || limit > 0)
      return { supported, ...(limit !== undefined ? { maxItems: limit } : {}) }
    }
  }
}

/** Return the canonical handle ID for a media input slot. */
export function mediaSlotHandleId(slot: MediaSlotName): MediaSlotName {
  return slot
}

/** Return the capability-filtered media input slots allowed on a node type. */
export function mediaSlotsForNodeType(
  nodeType: NodeType,
  capabilities?: ModelMediaCapabilities,
): MediaSlotDescriptor[] {
  const base = nodeType === 'image_generation'
    ? IMAGE_SLOT_POLICY
    : nodeType === 'video_generation'
      ? VIDEO_SLOT_POLICY
      : []
  if (!capabilities) return [...base]
  const resolved: MediaSlotDescriptor[] = []
  for (const descriptor of base) {
    const cap = slotCapabilityLimit(capabilities, descriptor.slot)
    if (!cap.supported) continue
    const maxItems = minLimit(descriptor.maxItems, cap.maxItems)
    resolved.push({
      ...descriptor,
      ...(maxItems !== undefined ? { maxItems } : {}),
    })
  }
  return resolved
}

/** Parse a handle ID into a valid MediaSlotName for the given node type and optional capabilities. */
export function mediaSlotFromHandleId(
  nodeType: NodeType,
  handleId: string | null | undefined,
  capabilities?: ModelMediaCapabilities,
): MediaSlotName | undefined {
  if (!handleId) return undefined
  return mediaSlotsForNodeType(nodeType, capabilities).find(descriptor => descriptor.slot === handleId)?.slot
}

/** Look up the selected model's ModelMediaCapabilities for a generation node. */
export function resolveModelCapabilities(
  node: CanvasNode,
  models?: readonly GenerationModelOption[],
): ModelMediaCapabilities | undefined {
  if (!models?.length) return undefined
  const data = node.data
  if (data.nodeType !== 'image_generation' && data.nodeType !== 'video_generation') return undefined
  const modelKey = data.model
  if (!modelKey) return undefined
  const expectedKind = data.nodeType === 'image_generation' ? 'image' : 'video'
  return models.find(item => item.kind === expectedKind && item.key === modelKey)?.capabilities
}

function hasOccupiedMediaSlot(
  node: CanvasNode,
  slot: MediaSlotName,
  edges?: readonly CanvasEdge[],
): boolean {
  if ('mediaSlots' in node.data && (node.data.mediaSlots[slot]?.length ?? 0) > 0) {
    return true
  }
  if (!edges?.length) return false
  if (edges.some(edge => edge.kind === 'media' && edge.target === node.id && edge.targetSlot === slot)) {
    return true
  }
  if (slot === 'firstFrame' && edges.some(edge => edge.kind === 'continuation' && edge.target === node.id)) {
    return true
  }
  return false
}

/** Resolve all input and output handles for a canvas node according to its type, ModelSpec.capabilities, and existing edges. */
export function resolveNodeHandles(
  node: CanvasNode,
  capabilities?: ModelMediaCapabilities,
  edges?: readonly CanvasEdge[],
): HandleSpec[] {
  switch (node.data.nodeType) {
    case 'video_generation': {
      const allowedBySlot = new Map(
        mediaSlotsForNodeType('video_generation', capabilities).map(descriptor => [descriptor.slot, descriptor]),
      )
      const slotHandles: HandleSpec[] = []
      for (const baseDescriptor of VIDEO_SLOT_POLICY) {
        const supported = allowedBySlot.get(baseDescriptor.slot)
        if (supported) {
          slotHandles.push({
            id: mediaSlotHandleId(supported.slot),
            type: 'target',
            position: Position.Left,
            slot: supported.slot,
            edgeKind: 'media',
            mediaKind: supported.kind,
            labelKey: supported.labelKey,
            ...(supported.maxItems !== undefined ? { maxItems: supported.maxItems } : {}),
          })
        } else if (hasOccupiedMediaSlot(node, baseDescriptor.slot, edges)) {
          slotHandles.push({
            id: mediaSlotHandleId(baseDescriptor.slot),
            type: 'target',
            position: Position.Left,
            slot: baseDescriptor.slot,
            edgeKind: 'media',
            mediaKind: baseDescriptor.kind,
            labelKey: baseDescriptor.labelKey,
            unsupported: true,
          })
        }
      }
      const outputs: HandleSpec[] = [
        {
          id: OUTPUT_HANDLE_ID,
          type: 'source',
          position: Position.Right,
          edgeKind: 'media',
          mediaKind: 'video',
          labelKey: 'slotVideoOutput',
        },
      ]
      const supportsContinuation = !capabilities || capabilities.supportsLastFrameOutput !== false
      const hasExistingContinuationOut = edges?.some(
        edge => edge.kind === 'continuation' && edge.source === node.id,
      ) ?? false
      if (supportsContinuation || hasExistingContinuationOut) {
        outputs.push({
          id: CONTINUATION_HANDLE_ID,
          type: 'source',
          position: Position.Right,
          edgeKind: 'continuation',
          mediaKind: 'video',
          labelKey: 'slotContinuationOutput',
          ...(!supportsContinuation ? { unsupported: true } : {}),
        })
      }
      return [
        ...slotHandles,
        {
          id: REFERENCE_HANDLE_ID,
          type: 'target',
          position: Position.Left,
          edgeKind: 'reference',
          labelKey: 'slotReference',
        },
        ...outputs,
      ]
    }
    case 'image_generation': {
      const allowedBySlot = new Map(
        mediaSlotsForNodeType('image_generation', capabilities).map(descriptor => [descriptor.slot, descriptor]),
      )
      const slotHandles: HandleSpec[] = []
      for (const baseDescriptor of IMAGE_SLOT_POLICY) {
        const supported = allowedBySlot.get(baseDescriptor.slot)
        if (supported) {
          slotHandles.push({
            id: mediaSlotHandleId(supported.slot),
            type: 'target',
            position: Position.Left,
            slot: supported.slot,
            edgeKind: 'media',
            mediaKind: supported.kind,
            labelKey: supported.labelKey,
            ...(supported.maxItems !== undefined ? { maxItems: supported.maxItems } : {}),
          })
        } else if (hasOccupiedMediaSlot(node, baseDescriptor.slot, edges)) {
          slotHandles.push({
            id: mediaSlotHandleId(baseDescriptor.slot),
            type: 'target',
            position: Position.Left,
            slot: baseDescriptor.slot,
            edgeKind: 'media',
            mediaKind: baseDescriptor.kind,
            labelKey: baseDescriptor.labelKey,
            unsupported: true,
          })
        }
      }
      return [
        ...slotHandles,
        {
          id: REFERENCE_HANDLE_ID,
          type: 'target',
          position: Position.Left,
          edgeKind: 'reference',
          labelKey: 'slotReference',
        },
        {
          id: OUTPUT_HANDLE_ID,
          type: 'source',
          position: Position.Right,
          edgeKind: 'media',
          mediaKind: 'image',
          labelKey: 'slotImageOutput',
        },
      ]
    }
    case 'local_upload':
      return [
        {
          id: OUTPUT_HANDLE_ID,
          type: 'source',
          position: Position.Right,
          edgeKind: 'media',
          ...(node.data.media ? { mediaKind: node.data.media.kind } : {}),
          labelKey: 'slotMediaOutput',
        },
      ]
    case 'text':
      return [
        {
          id: REFERENCE_HANDLE_ID,
          type: 'target',
          position: Position.Left,
          edgeKind: 'reference',
          labelKey: 'slotReference',
        },
        {
          id: OUTPUT_HANDLE_ID,
          type: 'source',
          position: Position.Right,
          edgeKind: 'reference',
          labelKey: 'slotReferenceOutput',
        },
      ]
    case 'document_ref':
      return [
        {
          id: OUTPUT_HANDLE_ID,
          type: 'source',
          position: Position.Right,
          edgeKind: 'reference',
          labelKey: 'slotReferenceOutput',
        },
      ]
    case 'flow_group':
    case 'node_group':
      return []
  }
}

/** Return the media kind produced by a source node's output handle, or undefined for non-media nodes. */
export function sourceMediaKindOf(node: CanvasNode): SlotMediaKind | undefined {
  if (node.data.nodeType === 'image_generation') return 'image'
  if (node.data.nodeType === 'video_generation') return 'video'
  if (node.data.nodeType === 'local_upload') return node.data.media?.kind
  return undefined
}

/** Return the effective media output count produced by a source node, matching flow media expansion. */
export function effectiveNodeOutputCount(node: CanvasNode | undefined): number {
  if (!node) return 1
  if (node.data.nodeType !== 'image_generation' && node.data.nodeType !== 'video_generation') return 1
  const view = node.data.mediaView
  if (view.selected) return 1
  const latestCount = view.versions.at(-1)?.mediaIds.length ?? 0
  return Math.max(1, latestCount)
}

function countSlotMediaItems(
  items: readonly MediaSlotItem[] | undefined,
  nodeMap: ReadonlyMap<string, CanvasNode>,
): number {
  if (!items?.length) return 0
  let count = 0
  for (const item of items) {
    if (item.source.type === 'media_object') {
      count += 1
    } else {
      count += effectiveNodeOutputCount(nodeMap.get(item.source.nodeId))
    }
  }
  return count
}

function hasContinuationTarget(edges: readonly CanvasEdge[], targetId: string): boolean {
  return edges.some(edge => edge.kind === 'continuation' && edge.target === targetId)
}

/** Count effective media items currently occupying a node slot, including continuation occupancy on firstFrame. */
export function countNodeSlotEffectiveItems(
  node: CanvasNode,
  slot: MediaSlotName,
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
): number {
  if (!('mediaSlots' in node.data)) return 0
  const nodeMap = new Map(nodes.map(item => [item.id, item]))
  const slotCount = countSlotMediaItems(node.data.mediaSlots[slot], nodeMap)
  const continuationCount = slot === 'firstFrame' && hasContinuationTarget(edges, node.id) ? 1 : 0
  return slotCount + continuationCount
}

/** Determine whether an existing canvas edge is incompatible with its endpoint nodes' current model capabilities. */
export function isCanvasEdgeIncompatible(
  edge: CanvasEdge,
  nodes: readonly CanvasNode[],
  models?: readonly GenerationModelOption[],
): boolean {
  if (edge.kind === 'reference') return false
  const target = nodes.find(node => node.id === edge.target)
  if (edge.kind === 'media') {
    if (!target || (target.data.nodeType !== 'image_generation' && target.data.nodeType !== 'video_generation')) {
      return true
    }
    const targetCaps = resolveModelCapabilities(target, models)
    if (!targetCaps) return false
    return !mediaSlotsForNodeType(target.data.nodeType, targetCaps).some(descriptor => descriptor.slot === edge.targetSlot)
  }
  const source = nodes.find(node => node.id === edge.source)
  const sourceCaps = source ? resolveModelCapabilities(source, models) : undefined
  const targetCaps = target ? resolveModelCapabilities(target, models) : undefined
  if (sourceCaps?.supportsLastFrameOutput === false) return true
  if (targetCaps && targetCaps.supportsFirstFrame !== true) return true
  return false
}

function countItemsByMediaKind(
  slots: NodeMediaSlots,
  kind: SlotMediaKind,
  includeContinuationFirstFrame: boolean,
  nodeMap: ReadonlyMap<string, CanvasNode>,
): number {
  let count = 0
  if (kind === 'image') {
    count += countSlotMediaItems(slots.inputImages, nodeMap)
      + countSlotMediaItems(slots.firstFrame, nodeMap)
      + countSlotMediaItems(slots.lastFrame, nodeMap)
      + countSlotMediaItems(slots.referenceImages, nodeMap)
    if (includeContinuationFirstFrame) count += 1
  } else if (kind === 'video') {
    count += countSlotMediaItems(slots.referenceVideos, nodeMap)
  } else {
    count += countSlotMediaItems(slots.referenceAudios, nodeMap)
  }
  return count
}

function totalInputLimitForKind(
  capabilities: ModelMediaCapabilities | undefined,
  kind: SlotMediaKind,
): number | undefined {
  if (!capabilities) return undefined
  if (kind === 'image') return capabilities.maxInputImages
  if (kind === 'video') return capabilities.maxInputVideos
  return capabilities.maxInputAudio
}

/** Remaining direct attachments per slot after counting connected outputs and the model-wide input limit. Negative values indicate overflow. */
export function remainingMediaInputs(
  options: readonly MediaSlotDescriptor[],
  slots: NodeMediaSlots,
  capabilities: ModelMediaCapabilities | undefined,
  nodes: readonly CanvasNode[],
  continuation: boolean,
): ReadonlyMap<MediaSlotName, number> {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const remaining = new Map<MediaSlotName, number>()
  for (const { slot, kind, maxItems } of options) {
    const slotCount = countSlotMediaItems(slots[slot], byId)
    const total = countItemsByMediaKind(slots, kind, continuation, byId)
    const limit = totalInputLimitForKind(capabilities, kind)
    remaining.set(slot, Math.min((maxItems ?? Infinity) - slotCount, (limit ?? Infinity) - total))
  }
  return remaining
}

/**
 * Validate a proposed drag connection against node types, ModelSpec.capabilities,
 * slot item limits, continuation rules, and self-loop prevention.
 */
export function validateConnectionAttempt(input: ConnectionAttemptInput): ConnectionValidationResult {
  const { sourceId, targetId, sourceHandle, targetHandle, nodes, edges, models } = input
  if (!sourceId || !targetId) {
    return { valid: false, reason: 'missing_node' }
  }
  if (sourceId === targetId) {
    return { valid: false, reason: 'self_loop' }
  }
  const nodeMap = new Map<string, CanvasNode>(nodes.map(node => [node.id, node]))
  const source = nodeMap.get(sourceId)
  const target = nodeMap.get(targetId)
  if (!source || !target) {
    return { valid: false, reason: 'missing_node' }
  }
  if (isGroupType(source.data.nodeType) || isGroupType(target.data.nodeType)) {
    return { valid: false, reason: 'group_not_connectable' }
  }

  // 1. Continuation connection: video_generation[continuation] -> video_generation[firstFrame]
  if (sourceHandle === CONTINUATION_HANDLE_ID) {
    const sourceCaps = resolveModelCapabilities(source, models)
    if (source.data.nodeType !== 'video_generation' || sourceCaps?.supportsLastFrameOutput === false) {
      return { valid: false, reason: 'type_mismatch' }
    }
    if (target.data.nodeType !== 'video_generation') {
      return { valid: false, reason: 'type_mismatch' }
    }
    if (targetHandle && targetHandle !== 'firstFrame') {
      return { valid: false, reason: 'type_mismatch' }
    }
    const targetCaps = resolveModelCapabilities(target, models)
    if (targetCaps && targetCaps.supportsFirstFrame !== true) {
      return { valid: false, reason: 'slot_unsupported', slot: 'firstFrame' }
    }
    if (hasContinuationTarget(edges, target.id)) {
      return { valid: false, reason: 'continuation_already_connected', slot: 'firstFrame', limit: 1, current: 1 }
    }
    const existingFirstFrames = countSlotMediaItems(target.data.mediaSlots.firstFrame, nodeMap)
    if (existingFirstFrames >= 1) {
      return { valid: false, reason: 'slot_limit_exceeded', slot: 'firstFrame', limit: 1, current: existingFirstFrames }
    }
    const maxImages = targetCaps?.maxInputImages
    const currentImages = countItemsByMediaKind(target.data.mediaSlots, 'image', false, nodeMap)
    if (maxImages !== undefined && currentImages + 1 > maxImages) {
      return { valid: false, reason: 'slot_limit_exceeded', slot: 'firstFrame', limit: maxImages, current: currentImages }
    }
    return {
      valid: true,
      edge: { kind: 'continuation', source: source.id, target: target.id },
      sourceHandle: CONTINUATION_HANDLE_ID,
      targetHandle: 'firstFrame',
    }
  }

  // 2. Reference connection: explicit target reference handle, or text/document_ref default drop
  if (targetHandle === REFERENCE_HANDLE_ID) {
    if (target.data.nodeType === 'local_upload' || target.data.nodeType === 'document_ref') {
      return { valid: false, reason: 'type_mismatch' }
    }
    if (edges.some(edge => edge.kind === 'reference' && edge.source === source.id && edge.target === target.id)) {
      return { valid: false, reason: 'duplicate_edge' }
    }
    return {
      valid: true,
      edge: { kind: 'reference', source: source.id, target: target.id },
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: REFERENCE_HANDLE_ID,
    }
  }

  if (source.data.nodeType === 'text' || source.data.nodeType === 'document_ref') {
    if (targetHandle) {
      const requestedSlot = mediaSlotFromHandleId(target.data.nodeType, targetHandle)
      return { valid: false, reason: 'type_mismatch', ...(requestedSlot ? { slot: requestedSlot } : {}) }
    }
    if (target.data.nodeType === 'local_upload' || target.data.nodeType === 'document_ref') {
      return { valid: false, reason: 'type_mismatch' }
    }
    if (edges.some(edge => edge.kind === 'reference' && edge.source === source.id && edge.target === target.id)) {
      return { valid: false, reason: 'duplicate_edge' }
    }
    return {
      valid: true,
      edge: { kind: 'reference', source: source.id, target: target.id },
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: REFERENCE_HANDLE_ID,
    }
  }

  // 3. Media connection: media source -> generation target media slot
  if (source.data.nodeType === 'local_upload' && !source.data.media) {
    return { valid: false, reason: 'source_not_ready' }
  }
  const sourceKind = sourceMediaKindOf(source)
  if (!sourceKind) {
    return { valid: false, reason: 'type_mismatch' }
  }
  if (target.data.nodeType !== 'image_generation' && target.data.nodeType !== 'video_generation') {
    return { valid: false, reason: 'type_mismatch' }
  }

  const targetCaps = resolveModelCapabilities(target, models)
  const baseDescriptors = mediaSlotsForNodeType(target.data.nodeType)
  const allowedDescriptors = mediaSlotsForNodeType(target.data.nodeType, targetCaps)

  let descriptor: MediaSlotDescriptor | undefined
  if (targetHandle) {
    const baseMatch = baseDescriptors.find(item => item.slot === targetHandle)
    if (!baseMatch) {
      return { valid: false, reason: 'type_mismatch' }
    }
    if (baseMatch.kind !== sourceKind) {
      return { valid: false, reason: 'type_mismatch', slot: baseMatch.slot }
    }
    descriptor = allowedDescriptors.find(item => item.slot === baseMatch.slot)
    if (!descriptor) {
      return { valid: false, reason: 'slot_unsupported', slot: baseMatch.slot }
    }
  } else {
    descriptor = allowedDescriptors.find(item => item.kind === sourceKind)
    if (!descriptor) {
      const fallbackSlot = baseDescriptors.find(item => item.kind === sourceKind)?.slot
      return {
        valid: false,
        reason: fallbackSlot ? 'slot_unsupported' : 'type_mismatch',
        ...(fallbackSlot ? { slot: fallbackSlot } : {}),
      }
    }
  }

  const incomingCount = effectiveNodeOutputCount(source)
  const hasContinuation = hasContinuationTarget(edges, target.id)
  const slotItemsCount = countSlotMediaItems(target.data.mediaSlots[descriptor.slot], nodeMap)
    + (descriptor.slot === 'firstFrame' && hasContinuation ? 1 : 0)
  if (descriptor.maxItems !== undefined && slotItemsCount + incomingCount > descriptor.maxItems) {
    return {
      valid: false,
      reason: 'slot_limit_exceeded',
      slot: descriptor.slot,
      limit: descriptor.maxItems,
      current: slotItemsCount,
    }
  }

  const totalLimit = totalInputLimitForKind(targetCaps, descriptor.kind)
  const totalCount = countItemsByMediaKind(target.data.mediaSlots, descriptor.kind, hasContinuation, nodeMap)
  if (totalLimit !== undefined && totalCount + incomingCount > totalLimit) {
    return {
      valid: false,
      reason: 'slot_limit_exceeded',
      slot: descriptor.slot,
      limit: totalLimit,
      current: totalCount,
    }
  }

  return {
    valid: true,
    edge: {
      kind: 'media',
      source: source.id,
      target: target.id,
      targetSlot: descriptor.slot,
    },
    sourceHandle: OUTPUT_HANDLE_ID,
    targetHandle: mediaSlotHandleId(descriptor.slot),
  }
}

/** Pick the first compatible input in handle order for a new downstream node. */
export function downstreamEdge(input: Omit<ConnectionAttemptInput, 'targetId' | 'targetHandle'>, target: CanvasNode): EdgeInit | undefined {
  const source = input.nodes.find(node => node.id === input.sourceId)
  if (!source || !sourceMediaKindOf(source)) return
  const nodes = [...input.nodes, target]
  for (const { slot } of mediaSlotsForNodeType(target.data.nodeType, resolveModelCapabilities(target, input.models))) {
    const result = validateConnectionAttempt({ ...input, nodes, targetId: target.id, targetHandle: slot })
    if (result.valid) return result.edge
  }
}

/** Project a confirmed Host CanvasEdge into a typed React Flow edge bound to the matching handles. */
export function projectCanvasEdgeToFlowEdge(edge: CanvasEdge): CanvasFlowEdge {
  if (edge.kind === 'media') {
    return {
      id: edge.id,
      type: 'media',
      source: edge.source,
      sourceHandle: OUTPUT_HANDLE_ID,
      target: edge.target,
      targetHandle: mediaSlotHandleId(edge.targetSlot),
      data: { edge },
    }
  }
  if (edge.kind === 'continuation') {
    return {
      id: edge.id,
      type: 'continuation',
      source: edge.source,
      sourceHandle: CONTINUATION_HANDLE_ID,
      target: edge.target,
      targetHandle: 'firstFrame',
      data: { edge },
    }
  }
  return {
    id: edge.id,
    type: 'reference',
    source: edge.source,
    sourceHandle: OUTPUT_HANDLE_ID,
    target: edge.target,
    targetHandle: REFERENCE_HANDLE_ID,
    data: { edge },
  }
}

/** Collect graph integrity violations between CanvasNode mediaSlots and CanvasEdge records. */
export function collectCanvasGraphViolations(
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
): string[] {
  const violations: string[] = []
  const nodeMap = new Map<string, CanvasNode>(nodes.map(node => [node.id, node]))

  for (const edge of edges) {
    if (edge.source === edge.target) {
      violations.push(`Canvas edge ${edge.id} cannot connect node ${edge.source} to itself.`)
    }
    const source = nodeMap.get(edge.source)
    const target = nodeMap.get(edge.target)
    if (!source || !target) {
      violations.push(`Canvas edge ${edge.id} source and target must exist.`)
      continue
    }
    if (edge.kind === 'continuation') {
      if (source.data.nodeType !== 'video_generation' || target.data.nodeType !== 'video_generation') {
        violations.push(`Continuation edge ${edge.id} must connect video_generation nodes.`)
      }
    } else if (edge.kind === 'media') {
      if (!('mediaSlots' in target.data)) {
        violations.push(`Media edge ${edge.id} target ${target.id} must support mediaSlots.`)
        continue
      }
      const items = target.data.mediaSlots[edge.targetSlot] ?? []
      const match = items.find(
        item => item.id === edge.targetSlotItemId
          && item.source.type === 'node_output'
          && item.source.nodeId === edge.source,
      )
      if (!match) {
        violations.push(`Media edge ${edge.id} must point to a matching media slot item.`)
      }
    }
  }

  for (const node of nodes) {
    if (!('mediaSlots' in node.data)) continue
    for (const [slot, items] of Object.entries(node.data.mediaSlots)) {
      for (const item of items) {
        if (item.source.type !== 'node_output') continue
        const sourceId = item.source.nodeId
        if (!nodeMap.has(sourceId)) {
          violations.push(`Node ${node.id} media slot ${slot}:${item.id} source node must exist.`)
        }
        const match = edges.find(
          edge => edge.kind === 'media'
            && edge.source === sourceId
            && edge.target === node.id
            && edge.targetSlot === slot
            && edge.targetSlotItemId === item.id,
        )
        if (!match) {
          violations.push(`Node ${node.id} output media slot ${slot}:${item.id} must have a matching edge.`)
        }
      }
    }
  }

  return violations
}
