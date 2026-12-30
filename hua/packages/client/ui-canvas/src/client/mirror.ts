import { nodeSize } from './node-size.ts'
import * as Y from 'yjs'
import type { Node } from '@xyflow/react'
import type { CanvasGenerationChoice, CanvasGenerationDefaults, CanvasOrigin } from '@hua/canvas/types'
import type { CanvasDelta } from '@hua/canvas-yjs/types'
import { CanvasEdgeSchema, CanvasNodeSchema, type CanvasEdge, type CanvasNode } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import { layoutNodeHandles, projectCanvasEdgeToFlowEdge, resolveNodeHandles, type CanvasFlowEdge } from './connection-policy.ts'
import type { HandleSpec } from './node-registry.ts'

/** Latest Agent or Plan attribution tracked for a canvas node. */
export interface AgentAttribution {
  readonly author: 'agent' | 'plan'
  readonly action: 'created' | 'modified'
  readonly timestamp?: number
  readonly seq: number
  readonly sessionId?: string
  readonly callId?: string
  readonly planRunId?: string
}

/** Minimal immutable payload kept on the React Flow node shell; full data is subscribed by node ID. */
export interface CardData extends Record<string, unknown> {
  nodeId: NodeId
  nodeType: CanvasNode['data']['nodeType']
  title: string
  text?: string
  readonly parentId?: NodeId
  readonly createdBy?: 'person' | 'agent' | 'plan'
  readonly attribution?: AgentAttribution
  readonly section?: boolean
  readonly highlighted?: boolean
}

/** React Flow node projection maintained by the canvas mirror. */
export type Card = Node<CardData, string>

/** Immutable snapshot of React Flow nodes and edges derived from the Y.Doc mirror. */
export interface Graph {
  readonly realPersonMode?: boolean
  readonly generationDefaults?: CanvasGenerationDefaults
  nodes: Card[]
  edges: CanvasFlowEdge[]
  readonly changedNodeIds?: readonly string[]
  readonly highlightedNodeIds?: readonly string[]
  readonly origin?: CanvasOrigin
  readonly snapshot?: boolean
}

function readOwn(record: object, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, key)
    ? Object.getOwnPropertyDescriptor(record, key)?.value
    : undefined
}

function parseStoredAttribution(value: unknown): AgentAttribution | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const author = readOwn(value, 'author')
  const action = readOwn(value, 'action')
  const seq = readOwn(value, 'seq')
  const timestamp = readOwn(value, 'timestamp')
  const time = typeof timestamp === 'number' && Number.isFinite(new Date(timestamp).getTime()) ? { timestamp } : {}
  if ((author !== 'agent' && author !== 'plan') || (action !== 'created' && action !== 'modified')) return undefined
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return undefined
  if (author === 'agent') {
    const sessionId = readOwn(value, 'sessionId')
    const callId = readOwn(value, 'callId')
    if (typeof sessionId !== 'string' || !sessionId || typeof callId !== 'string' || !callId) return undefined
    return { author, action, seq, ...time, sessionId, callId }
  }
  const planRunId = readOwn(value, 'planRunId')
  if (typeof planRunId !== 'string' || !planRunId) return undefined
  return { author, action, seq, ...time, planRunId }
}

/** Default card size resolver for node types without an explicit frame.size. */
export type DefaultNodeSizeResolver = (nodeType: string) => { w: number; h: number } | undefined

/** Handle resolver supplying initial handle bounds before DOM mount. */
export type NodeHandlesResolver = (node: CanvasNode) => readonly HandleSpec[]

/** Cache immutable React Flow projections and notify per-node Y.Map subscribers on changes. */
export class Mirror {
  readonly #doc = new Y.Doc()
  readonly #nodes = this.#doc.getMap<Y.Map<unknown>>('nodes')
  readonly #frames = this.#doc.getMap<Y.Map<unknown>>('nodeFrames')
  readonly #edges = this.#doc.getMap<Y.Map<unknown>>('edges')
  readonly #attributionsMap = this.#doc.getMap<unknown>('nodeAttributions')
  readonly #dirty = new Set<string>()
  readonly #cards = new Map<string, Card>()
  readonly #attributions = new Map<string, AgentAttribution>()
  readonly #snapshots = new Map<string, CanvasNode>()
  readonly #nodeListeners = new Map<string, Set<() => void>>()
  readonly #structureListeners = new Set<() => void>()
  readonly #edgeListeners = new Set<() => void>()
  readonly #resolveDefaultSize: DefaultNodeSizeResolver | undefined
  readonly #resolveHandles: NodeHandlesResolver
  #allNodesCache: readonly CanvasNode[] = []
  #allEdgesCache: readonly CanvasEdge[] = []
  #edgesDirty = false
  #attributionMapSeen = false
  #seq = -1

  constructor(resolveDefaultSize?: DefaultNodeSizeResolver, resolveHandles: NodeHandlesResolver = resolveNodeHandles) {
    this.#resolveDefaultSize = resolveDefaultSize
    this.#resolveHandles = resolveHandles
    const collect = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
      for (const event of events) {
        const key = event.path[0]
        if (typeof key === 'string') this.#dirty.add(key)
        else for (const id of event.changes.keys.keys()) this.#dirty.add(id)
      }
    }
    this.#nodes.observeDeep(collect)
    this.#frames.observeDeep(collect)
    this.#edges.observeDeep(() => {
      this.#edgesDirty = true
    })
    this.#attributionsMap.observeDeep(events => {
      this.#attributionMapSeen = true
      for (const event of events) {
        const key = event.path[0]
        if (typeof key === 'string') this.#dirty.add(key)
        else for (const id of event.changes.keys.keys()) this.#dirty.add(id)
      }
    })
  }

  get seq(): number { return this.#seq }

  /** Encode the mirror's Yjs state vector as base64 for differential snapshots. */
  vector(): string { return btoa(Array.from(Y.encodeStateVector(this.#doc), n => String.fromCharCode(n)).join('')) }

  /** Read the latest confirmed CanvasNode snapshot for a single node ID. */
  getNode(id: string): CanvasNode | undefined {
    return this.#snapshots.get(id)
  }

  /** Return a stable cached array of all confirmed CanvasNode snapshots. */
  listNodes(): readonly CanvasNode[] {
    return this.#allNodesCache
  }

  /** Return a stable cached array of all confirmed CanvasEdge records. */
  listEdges(): readonly CanvasEdge[] {
    return this.#allEdgesCache
  }

  /** Subscribe to node additions, removals, or parent-membership changes. */
  subscribeStructure(listener: () => void): () => void {
    this.#structureListeners.add(listener)
    return () => {
      this.#structureListeners.delete(listener)
    }
  }

  /** Subscribe to edge additions, removals, or updates. */
  subscribeEdges(listener: () => void): () => void {
    this.#edgeListeners.add(listener)
    return () => {
      this.#edgeListeners.delete(listener)
    }
  }

  /** Read the latest Agent or Plan attribution for a single node ID. */
  getAttribution(id: string): AgentAttribution | undefined {
    return this.#attributions.get(id)
  }

  /** Subscribe to Y.Map updates for a single node ID without firing on unrelated nodes. */
  subscribeNode(id: string, listener: () => void): () => void {
    let listeners = this.#nodeListeners.get(id)
    if (!listeners) {
      listeners = new Set()
      this.#nodeListeners.set(id, listeners)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) this.#nodeListeners.delete(id)
    }
  }

  /** Only confirmed Host data enters this document. */
  receive(delta: CanvasDelta, snapshot = false): Graph {
    if (snapshot ? delta.seq < this.#seq : delta.seq !== this.#seq + 1) throw new Error('Unexpected canvas sequence')
    Y.applyUpdate(this.#doc, delta.update)
    if (this.#attributionsMap.size > 0) this.#attributionMapSeen = true
    const origin = delta.origin
    const changedNodeIds: string[] = []
    const highlightedNodeIds: string[] = []
    const changedIds = new Set<string>()
    let structureChanged = snapshot
    for (const id of this.#dirty) {
      const node = this.#nodes.get(id)
      if (!node) {
        if (this.#snapshots.has(id)) structureChanged = true
        this.#cards.delete(id)
        this.#attributions.delete(id)
        this.#snapshots.delete(id)
        changedIds.add(id)
        continue
      }
      const prevSnapshot = this.#snapshots.get(id)
      const existed = this.#cards.has(id)
      changedNodeIds.push(id)
      const parsed = CanvasNodeSchema.parse({ ...node.toJSON(), frame: this.#frames.get(id)?.toJSON() })
      const { frame, data } = parsed
      if (id !== parsed.id) throw new Error('Mismatched canvas node id')
      if (
        !prevSnapshot
        || prevSnapshot.frame.parentId !== frame.parentId
        || prevSnapshot.data.nodeType !== data.nodeType
      ) {
        structureChanged = true
      }
      this.#snapshots.set(id, parsed)
      changedIds.add(id)
      const attribution = this.#resolveAttribution(id, existed, parsed.createdBy, delta.seq, origin)
      if (!snapshot && (origin?.author === 'agent' || origin?.author === 'plan') && attribution?.seq === delta.seq) {
        highlightedNodeIds.push(id)
      }
      const fallback = nodeSize(data, this.#resolveDefaultSize?.(data.nodeType))
      const cardData: CardData = {
        nodeId: parsed.id,
        ...(data.nodeType === 'node_group' && data.config && { section: true }),
        nodeType: data.nodeType,
        title: data.title,
        ...(data.nodeType === 'text' ? { text: data.text } : {}),
        ...(frame.parentId ? { parentId: frame.parentId } : {}),
        createdBy: parsed.createdBy,
        ...(attribution ? { attribution } : {}),
      }
      const width = frame.size?.width ?? fallback.w
      const height = frame.size?.height ?? fallback.h
      const isGroup = data.nodeType === 'node_group'
      const handles: NonNullable<Card['handles']> = isGroup ? [] : layoutNodeHandles(this.#resolveHandles(parsed), width, height)
      this.#cards.set(id, {
        id,
        type: data.nodeType,
        position: frame.position,
        width,
        height,
        // Pre-populate deterministic handle bounds so React Flow culls offscreen nodes instead of mounting all nodes on open.
        handles,
        ...(!isGroup ? { measured: { width, height } } : {}),
        data: cardData,
      })
    }
    const edgesChanged = this.#edgesDirty || snapshot
    this.#edgesDirty = false
    const rawEdges = Array.from(this.#edges.values(), value => CanvasEdgeSchema.parse(value.toJSON()))
    this.#allEdgesCache = rawEdges
    const edges = rawEdges.map(projectCanvasEdgeToFlowEdge)
    this.#dirty.clear()
    this.#seq = delta.seq
    if (changedIds.size > 0 || snapshot) {
      this.#allNodesCache = Array.from(this.#snapshots.values())
    }
    for (const id of changedIds) {
      const listeners = this.#nodeListeners.get(id)
      if (!listeners) continue
      for (const listener of listeners) listener()
    }
    if (structureChanged) {
      for (const listener of this.#structureListeners) listener()
    }
    if (edgesChanged) {
      for (const listener of this.#edgeListeners) listener()
    }
    const meta = this.#doc.getMap<CanvasGenerationChoice>('meta')
    const image = meta.get('generation.image')
    const video = meta.get('generation.video')
    return {
      ...(this.#doc.getMap('meta').get('realPersonMode') === true && { realPersonMode: true }),
      ...((image || video) && { generationDefaults: { ...(image && { image }), ...(video && { video }) } }),
      nodes: Array.from(this.#cards.values()),
      edges,
      changedNodeIds,
      highlightedNodeIds,
      ...(origin ? { origin } : {}),
      snapshot,
    }
  }

  #resolveAttribution(
    id: string,
    existed: boolean,
    createdBy: 'person' | 'agent' | 'plan',
    seq: number,
    origin?: CanvasOrigin,
  ): AgentAttribution | undefined {
    if (this.#attributionMapSeen) {
      const stored = parseStoredAttribution(this.#attributionsMap.get(id))
      if (stored) {
        this.#attributions.set(id, stored)
        return stored
      }
      this.#attributions.delete(id)
      if (createdBy === 'agent' || createdBy === 'plan') {
        const fallback: AgentAttribution = { author: createdBy, action: 'created', seq }
        this.#attributions.set(id, fallback)
        return fallback
      }
      return undefined
    }
    if (origin?.author === 'agent') {
      const next: AgentAttribution = {
        author: 'agent',
        action: existed ? 'modified' : 'created',
        seq,
        sessionId: origin.sessionId,
        callId: origin.callId,
      }
      this.#attributions.set(id, next)
      return next
    }
    if (origin?.author === 'plan') {
      const next: AgentAttribution = {
        author: 'plan',
        action: existed ? 'modified' : 'created',
        seq,
        planRunId: origin.planRunId,
      }
      this.#attributions.set(id, next)
      return next
    }
    const existing = this.#attributions.get(id)
    if (existing) return existing
    if (createdBy === 'agent' || createdBy === 'plan') {
      const fallback: AgentAttribution = { author: createdBy, action: 'created', seq }
      this.#attributions.set(id, fallback)
      return fallback
    }
    return undefined
  }

  /** Release the Y.Doc mirror and all per-node subscriptions. */
  dispose(): void {
    this.#nodeListeners.clear()
    this.#structureListeners.clear()
    this.#snapshots.clear()
    this.#allNodesCache = []
    this.#allEdgesCache = []
    this.#attributions.clear()
    this.#cards.clear()
    this.#doc.destroy()
  }
}
