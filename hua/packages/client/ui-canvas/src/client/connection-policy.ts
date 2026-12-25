/**
 * Pure canvas connection, media slot, and graph validation policy.
 * Every node has one input and one output. The use of a connection follows from its endpoints.
 * Ported from mina workflow-canvas domain modules and adapted to Hua CanvasNode/CanvasEdge contracts.
 */

import { Position, type Edge, type Node } from '@xyflow/react'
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
import { videoInputMode, type VideoInputMode } from '../video-input.ts'
import type { HandleSpec } from './node-registry.ts'

/** The single right-side handle of a node. */
export const OUTPUT_HANDLE_ID = 'output'

/** The single left-side handle of a node. */
export const INPUT_HANDLE_ID = 'input'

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

/** Locale key describing one media slot. */
export type SlotLabelKey =
  | 'slotInputImages'
  | 'slotFirstFrame'
  | 'slotLastFrame'
  | 'slotReferenceImages'
  | 'slotReferenceVideos'
  | 'slotReferenceAudios'

/** Capability-aware descriptor for one media input slot on a generation node. */
export interface MediaSlotDescriptor {
  readonly slot: MediaSlotName
  readonly kind: SlotMediaKind
  readonly labelKey: SlotLabelKey
  readonly maxItems?: number
}

/** Machine-readable reason returned when a connection is rejected before Remote apply. */
export type ConnectionRejectionReason =
  | 'self_loop'
  | 'missing_node'
  | 'group_not_connectable'
  | 'source_not_ready'
  | 'type_mismatch'
  | 'slot_limit_exceeded'
  | 'frames_full'
  | 'first_frame_taken'
  | 'select_one_output'
  | 'cycle'
  | 'duplicate_edge'

/** Result of pre-flight connection validation on the client. */
export type ConnectionValidationResult =
  | { readonly valid: true; readonly edge: EdgeInit }
  | {
    readonly valid: false
    readonly reason: ConnectionRejectionReason
    readonly slot?: MediaSlotName
    readonly limit?: number
    readonly current?: number
  }

/** Input passed to validateConnectionAttempt when completing a connection. */
export interface ConnectionAttemptInput {
  readonly sourceId: string | null | undefined
  readonly targetId: string | null | undefined
  readonly nodes: readonly CanvasNode[]
  readonly edges: readonly CanvasEdge[]
  readonly models?: readonly GenerationModelOption[] | undefined
  /** Mode picked in the form of the target while it has no frame yet. */
  readonly preferredMode?: VideoInputMode | undefined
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

const INPUT_HANDLE: HandleSpec = { id: INPUT_HANDLE_ID, type: 'target', position: Position.Left, labelKey: 'handleInput' }
const OUTPUT_HANDLE: HandleSpec = { id: OUTPUT_HANDLE_ID, type: 'source', position: Position.Right, labelKey: 'handleOutput' }

/**
 * Resolve the connection points of a node: at most one input and one output.
 * @param node - canvas node to inspect.
 * @returns the handles in tab order.
 */
export function resolveNodeHandles(node: CanvasNode): HandleSpec[] {
  switch (node.data.nodeType) {
    case 'video_generation':
    case 'image_generation':
    case 'text':
      return [INPUT_HANDLE, OUTPUT_HANDLE]
    case 'local_upload':
    case 'document_ref':
      return [OUTPUT_HANDLE]
    case 'flow_group':
    case 'node_group':
      return []
  }
}

/**
 * Compute initial handle coordinates from a node's outer dimensions so React Flow can cull offscreen nodes before mount.
 * @param specs - handle definitions of the node.
 * @param width - outer width in flow pixels.
 * @param height - outer height in flow pixels.
 * @returns React Flow handle bounds matching the CSS-centered 1x1 anchors.
 */
export function layoutNodeHandles(
  specs: readonly HandleSpec[],
  width: number,
  height: number,
): NonNullable<Node['handles']> {
  return specs.map(spec => ({
    id: spec.id,
    type: spec.type,
    position: spec.position,
    width: 1,
    height: 1,
    x: spec.position === Position.Right ? width - 0.5 : spec.position === Position.Left ? -0.5 : width / 2 - 0.5,
    y: spec.position === Position.Bottom ? height - 0.5 : spec.position === Position.Top ? -0.5 : height / 2 - 0.5,
  }))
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

type MediaTarget = CanvasNode & { readonly data: Extract<CanvasNode['data'], { nodeType: 'image_generation' | 'video_generation' }> }

function isMediaTarget(node: CanvasNode): node is MediaTarget {
  return node.data.nodeType === 'image_generation' || node.data.nodeType === 'video_generation'
}

/** Whether running `nodeId` already needs the output of `upstreamId`. */
function dependsOn(nodeId: string, upstreamId: string, edges: readonly CanvasEdge[]): boolean {
  const seen = new Set<string>()
  const queue = [nodeId]
  for (let current = queue.pop(); current !== undefined; current = queue.pop()) {
    if (current === upstreamId) return true
    if (seen.has(current)) continue
    seen.add(current)
    for (const edge of edges) if (edge.kind !== 'reference' && edge.target === current) queue.push(edge.source)
  }
  return false
}

/** Whether a generated video opens the target shot or only guides it. */
function continuesTarget(source: CanvasNode, target: MediaTarget, input: ConnectionAttemptInput, mode: VideoInputMode): boolean {
  if (source.data.nodeType !== 'video_generation') return false
  const caps = resolveModelCapabilities(target, input.models)
  const possible = resolveModelCapabilities(source, input.models)?.supportsLastFrameOutput !== false
    && (!caps || caps.supportsFirstFrame === true)
  if (!possible) return false
  const reference = !caps || slotCapabilityLimit(caps, 'referenceVideos').supported
  return mode === 'frames' || !reference
}

function mediaSlotFor(
  kind: SlotMediaKind,
  target: MediaTarget,
  mode: VideoInputMode,
  capabilities: ModelMediaCapabilities | undefined,
  continued: boolean,
): MediaSlotName | 'frames_full' | undefined {
  if (target.data.nodeType === 'image_generation') return kind === 'image' ? 'inputImages' : undefined
  if (kind === 'video') return 'referenceVideos'
  if (kind === 'audio') return 'referenceAudios'
  if (mode === 'references') return 'referenceImages'
  const { firstFrame, lastFrame } = target.data.mediaSlots
  if (!continued && !firstFrame?.length) return 'firstFrame'
  if (!lastFrame?.length && (!capabilities || capabilities.supportsLastFrame === true)) return 'lastFrame'
  return 'frames_full'
}

/**
 * Decide what a connection between two nodes means, following mina's connection rules.
 * Media the target model cannot use is still accepted. The node then explains why it cannot run.
 * @param input - endpoints, confirmed graph and model list.
 * @returns the edge to create, or the reason it cannot be created.
 */
export function validateConnectionAttempt(input: ConnectionAttemptInput): ConnectionValidationResult {
  const { sourceId, targetId, nodes, edges, models, preferredMode } = input
  if (!sourceId || !targetId) return { valid: false, reason: 'missing_node' }
  if (sourceId === targetId) return { valid: false, reason: 'self_loop' }
  const nodeMap = new Map<string, CanvasNode>(nodes.map(node => [node.id, node]))
  const source = nodeMap.get(sourceId)
  const target = nodeMap.get(targetId)
  if (!source || !target) return { valid: false, reason: 'missing_node' }
  if (isGroupType(source.data.nodeType) || isGroupType(target.data.nodeType)) {
    return { valid: false, reason: 'group_not_connectable' }
  }
  if (target.data.nodeType === 'local_upload' || target.data.nodeType === 'document_ref') {
    return { valid: false, reason: 'type_mismatch' }
  }
  const linked = (kind: CanvasEdgeKind, slot?: MediaSlotName) => edges.some(edge => edge.kind === kind
    && edge.source === source.id && edge.target === target.id && (edge.kind !== 'media' || edge.targetSlot === slot))

  if (!isMediaTarget(target) || source.data.nodeType === 'text' || source.data.nodeType === 'document_ref') {
    if (linked('reference')) return { valid: false, reason: 'duplicate_edge' }
    return { valid: true, edge: { kind: 'reference', source: source.id, target: target.id } }
  }

  const sourceKind = sourceMediaKindOf(source)
  if (!sourceKind) return { valid: false, reason: 'source_not_ready' }
  if (dependsOn(source.id, target.id, edges)) return { valid: false, reason: 'cycle' }
  const capabilities = resolveModelCapabilities(target, models)
  const continued = hasContinuationTarget(edges, target.id)
  const mode = videoInputMode(target.data.mediaSlots, continued, capabilities, preferredMode)

  if (target.data.nodeType === 'video_generation' && continuesTarget(source, target, input, mode)) {
    if (linked('continuation')) return { valid: false, reason: 'duplicate_edge' }
    if (continued || target.data.mediaSlots.firstFrame?.length) {
      return { valid: false, reason: 'first_frame_taken', slot: 'firstFrame', limit: 1, current: 1 }
    }
    return { valid: true, edge: { kind: 'continuation', source: source.id, target: target.id } }
  }

  const slot = mediaSlotFor(sourceKind, target, mode, capabilities, continued)
  if (!slot) return { valid: false, reason: 'type_mismatch' }
  if (slot === 'frames_full') return { valid: false, reason: 'frames_full' }
  const isFrame = slot === 'firstFrame' || slot === 'lastFrame'
  if (!isFrame && linked('media', slot)) return { valid: false, reason: 'duplicate_edge', slot }
  const incoming = effectiveNodeOutputCount(source)
  if (isFrame && incoming > 1) return { valid: false, reason: 'select_one_output', slot }

  const descriptor = mediaSlotsForNodeType(target.data.nodeType, capabilities).find(item => item.slot === slot)
  if (descriptor) {
    const current = countSlotMediaItems(target.data.mediaSlots[slot], nodeMap)
    if (descriptor.maxItems !== undefined && current + incoming > descriptor.maxItems) {
      return { valid: false, reason: 'slot_limit_exceeded', slot, limit: descriptor.maxItems, current }
    }
    const totalLimit = totalInputLimitForKind(capabilities, descriptor.kind)
    const total = countItemsByMediaKind(target.data.mediaSlots, descriptor.kind, continued, nodeMap)
    if (totalLimit !== undefined && total + incoming > totalLimit) {
      return { valid: false, reason: 'slot_limit_exceeded', slot, limit: totalLimit, current: total }
    }
  }
  return { valid: true, edge: { kind: 'media', source: source.id, target: target.id, targetSlot: slot } }
}

/**
 * Resolve the edge created together with a new downstream node.
 * @param input - source and confirmed graph.
 * @param target - node about to be created.
 * @returns the edge, or undefined when the pair cannot be connected.
 */
export function downstreamEdge(input: Omit<ConnectionAttemptInput, 'targetId'>, target: CanvasNode): EdgeInit | undefined {
  const result = validateConnectionAttempt({ ...input, nodes: [...input.nodes, target], targetId: target.id })
  if (!result.valid) return
  const { edge } = result
  // An existing node keeps unsupported media and explains it. A new node is offered only when its model can use the media.
  const usable = edge.kind !== 'media' || mediaSlotsForNodeType(target.data.nodeType, resolveModelCapabilities(target, input.models))
    .some(item => item.slot === edge.targetSlot)
  return usable ? edge : undefined
}

/**
 * Project a confirmed Host CanvasEdge onto the single handles of its nodes.
 * @param edge - confirmed edge.
 * @returns the React Flow edge.
 */
export function projectCanvasEdgeToFlowEdge(edge: CanvasEdge): CanvasFlowEdge {
  return {
    id: edge.id,
    type: edge.kind,
    source: edge.source,
    sourceHandle: OUTPUT_HANDLE_ID,
    target: edge.target,
    targetHandle: INPUT_HANDLE_ID,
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
