import * as Y from 'yjs'
import type { Edge, Node } from '@xyflow/react'
import type { CanvasOrigin } from '@hua/canvas/types'
import type { CanvasDelta } from '@hua/canvas-yjs/types'
import { CanvasEdgeSchema, CanvasNodeSchema, type CanvasNode } from '@hua/contracts'
import type { NodeId } from '@hua/ids'

/** Latest Agent or Plan attribution tracked for a canvas node. */
export interface AgentAttribution {
  readonly author: 'agent' | 'plan'
  readonly action: 'created' | 'modified'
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
  readonly createdBy?: 'person' | 'agent' | 'plan'
  readonly attribution?: AgentAttribution
  readonly highlighted?: boolean
}

/** React Flow node projection maintained by the canvas mirror. */
export type Card = Node<CardData, string>

/** Immutable snapshot of React Flow nodes and edges derived from the Y.Doc mirror. */
export interface Graph {
  nodes: Card[]
  edges: Edge[]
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
  if ((author !== 'agent' && author !== 'plan') || (action !== 'created' && action !== 'modified')) return undefined
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return undefined
  if (author === 'agent') {
    const sessionId = readOwn(value, 'sessionId')
    const callId = readOwn(value, 'callId')
    if (typeof sessionId !== 'string' || !sessionId || typeof callId !== 'string' || !callId) return undefined
    return { author, action, seq, sessionId, callId }
  }
  const planRunId = readOwn(value, 'planRunId')
  if (typeof planRunId !== 'string' || !planRunId) return undefined
  return { author, action, seq, planRunId }
}

/** Default card size resolver for node types without an explicit frame.size. */
export type DefaultNodeSizeResolver = (nodeType: string) => { w: number; h: number } | undefined

const FALLBACK_SIZES: Readonly<Record<string, { w: number; h: number }>> = {
  text: { w: 280, h: 132 },
  video_generation: { w: 300, h: 268 },
  image_generation: { w: 280, h: 240 },
}

const DEFAULT_FALLBACK_SIZE = { w: 280, h: 160 }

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
  readonly #resolveDefaultSize: DefaultNodeSizeResolver | undefined
  #attributionMapSeen = false
  #seq = -1

  constructor(resolveDefaultSize?: DefaultNodeSizeResolver) {
    this.#resolveDefaultSize = resolveDefaultSize
    const collect = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
      for (const event of events) {
        const key = event.path[0]
        if (typeof key === 'string') this.#dirty.add(key)
        else for (const id of event.changes.keys.keys()) this.#dirty.add(id)
      }
    }
    this.#nodes.observeDeep(collect)
    this.#frames.observeDeep(collect)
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
    for (const id of this.#dirty) {
      const node = this.#nodes.get(id)
      if (!node) {
        this.#cards.delete(id)
        this.#attributions.delete(id)
        this.#snapshots.delete(id)
        changedIds.add(id)
        continue
      }
      const existed = this.#cards.has(id)
      changedNodeIds.push(id)
      const parsed = CanvasNodeSchema.parse({ ...node.toJSON(), frame: this.#frames.get(id)?.toJSON() })
      const { frame, data } = parsed
      if (id !== parsed.id) throw new Error('Mismatched canvas node id')
      this.#snapshots.set(id, parsed)
      changedIds.add(id)
      const attribution = this.#resolveAttribution(id, existed, parsed.createdBy, delta.seq, origin)
      if (!snapshot && (origin?.author === 'agent' || origin?.author === 'plan') && attribution?.seq === delta.seq) {
        highlightedNodeIds.push(id)
      }
      const fallback = this.#resolveDefaultSize?.(data.nodeType) ?? FALLBACK_SIZES[data.nodeType] ?? DEFAULT_FALLBACK_SIZE
      const cardData: CardData = {
        nodeId: parsed.id,
        nodeType: data.nodeType,
        title: data.title,
        ...(data.nodeType === 'text' ? { text: data.text } : {}),
        createdBy: parsed.createdBy,
        ...(attribution ? { attribution } : {}),
      }
      this.#cards.set(id, {
        id,
        type: data.nodeType,
        position: frame.position,
        width: frame.size?.width ?? fallback.w,
        height: frame.size?.height ?? fallback.h,
        data: cardData,
      })
    }
    const edges = Array.from(this.#edges.values(), value => CanvasEdgeSchema.parse(value.toJSON()))
    this.#dirty.clear()
    this.#seq = delta.seq
    for (const id of changedIds) {
      const listeners = this.#nodeListeners.get(id)
      if (!listeners) continue
      for (const listener of listeners) listener()
    }
    return {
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
    this.#snapshots.clear()
    this.#attributions.clear()
    this.#cards.clear()
    this.#doc.destroy()
  }
}
