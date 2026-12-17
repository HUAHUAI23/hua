import * as Y from 'yjs'
import type { Edge, Node } from '@xyflow/react'
import type { CanvasOrigin } from '@hua/canvas/types'
import type { CanvasDelta } from '@hua/canvas-yjs/types'
import { CanvasNodeSchema, CanvasEdgeSchema } from '@hua/contracts'

/** Latest Agent or Plan attribution tracked for a canvas node. */
export interface AgentAttribution {
  readonly author: 'agent' | 'plan'
  readonly action: 'created' | 'modified'
  readonly seq: number
  readonly sessionId?: string
  readonly callId?: string
  readonly planRunId?: string
}

/** Card node data projected from the confirmed Yjs mirror. */
export interface CardData extends Record<string, unknown> {
  readonly title: string
  readonly text: string
  readonly createdBy?: 'person' | 'agent' | 'plan'
  readonly attribution?: AgentAttribution
  readonly highlighted?: boolean
}

export type Card = Node<CardData, 'card'>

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

/** Cache immutable React Flow projections, replacing only changed cards. */
export class Mirror {
  readonly #doc = new Y.Doc()
  readonly #nodes = this.#doc.getMap<Y.Map<unknown>>('nodes')
  readonly #frames = this.#doc.getMap<Y.Map<unknown>>('nodeFrames')
  readonly #edges = this.#doc.getMap<Y.Map<unknown>>('edges')
  readonly #attributionsMap = this.#doc.getMap<unknown>('nodeAttributions')
  readonly #dirty = new Set<string>()
  readonly #cards = new Map<string, Card>()
  readonly #attributions = new Map<string, AgentAttribution>()
  #attributionMapSeen = false
  #seq = -1

  constructor() {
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

  get seq() { return this.#seq }
  vector(): string { return btoa(Array.from(Y.encodeStateVector(this.#doc), n => String.fromCharCode(n)).join('')) }

  /** Only confirmed Host data enters this document. */
  receive(delta: CanvasDelta, snapshot = false): Graph {
    if (snapshot ? delta.seq < this.#seq : delta.seq !== this.#seq + 1) throw new Error('Unexpected canvas sequence')
    Y.applyUpdate(this.#doc, delta.update)
    if (this.#attributionsMap.size > 0) this.#attributionMapSeen = true
    const origin = delta.origin
    const changedNodeIds: string[] = []
    const highlightedNodeIds: string[] = []
    for (const id of this.#dirty) {
      const node = this.#nodes.get(id)
      if (!node) {
        this.#cards.delete(id)
        this.#attributions.delete(id)
        continue
      }
      const existed = this.#cards.has(id)
      changedNodeIds.push(id)
      const parsed = CanvasNodeSchema.parse({ ...node.toJSON(), frame: this.#frames.get(id)?.toJSON() })
      const { frame, data } = parsed
      if (id !== parsed.id || data.nodeType !== 'text') throw new Error('Unsupported canvas node')
      const attribution = this.#resolveAttribution(id, existed, parsed.createdBy, delta.seq, origin)
      if (!snapshot && (origin?.author === 'agent' || origin?.author === 'plan') && attribution?.seq === delta.seq) {
        highlightedNodeIds.push(id)
      }
      this.#cards.set(id, {
        id, type: 'card', position: frame.position, width: frame.size?.width ?? 280, height: frame.size?.height ?? 132,
        data: {
          title: data.title,
          text: data.text,
          createdBy: parsed.createdBy,
          ...(attribution ? { attribution } : {}),
        },
      })
    }
    const edges = Array.from(this.#edges.values(), value => CanvasEdgeSchema.parse(value.toJSON()))
    this.#dirty.clear()
    this.#seq = delta.seq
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

  dispose(): void { this.#doc.destroy() }
}
