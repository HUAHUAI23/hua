import * as Y from 'yjs'
import type { Edge, Node } from '@xyflow/react'
import type { CanvasDelta } from '@hua/canvas-yjs/types'
import { CanvasEdgeSchema, CanvasNodeSchema, type CanvasNode } from '@hua/contracts'
import type { NodeId } from '@hua/ids'

/** Minimal immutable payload kept on the React Flow node shell; full data is subscribed by node ID. */
export interface CardData extends Record<string, unknown> {
  nodeId: NodeId
  nodeType: CanvasNode['data']['nodeType']
  title: string
  text?: string
}

/** React Flow node projection maintained by the canvas mirror. */
export type Card = Node<CardData, string>

/** Immutable snapshot of React Flow nodes and edges derived from the Y.Doc mirror. */
export interface Graph { nodes: Card[]; edges: Edge[] }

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
  readonly #dirty = new Set<string>()
  readonly #cards = new Map<string, Card>()
  readonly #snapshots = new Map<string, CanvasNode>()
  readonly #nodeListeners = new Map<string, Set<() => void>>()
  readonly #resolveDefaultSize: DefaultNodeSizeResolver | undefined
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
  }

  get seq(): number { return this.#seq }

  /** Encode the mirror's Yjs state vector as base64 for differential snapshots. */
  vector(): string { return btoa(Array.from(Y.encodeStateVector(this.#doc), n => String.fromCharCode(n)).join('')) }

  /** Read the latest confirmed CanvasNode snapshot for a single node ID. */
  getNode(id: string): CanvasNode | undefined {
    return this.#snapshots.get(id)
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
    const changedIds = new Set<string>()
    for (const id of this.#dirty) {
      const node = this.#nodes.get(id)
      if (!node) {
        this.#cards.delete(id)
        this.#snapshots.delete(id)
        changedIds.add(id)
        continue
      }
      const parsed = CanvasNodeSchema.parse({ ...node.toJSON(), frame: this.#frames.get(id)?.toJSON() })
      const { frame, data } = parsed
      if (id !== parsed.id) throw new Error('Mismatched canvas node id')
      this.#snapshots.set(id, parsed)
      changedIds.add(id)
      const fallback = this.#resolveDefaultSize?.(data.nodeType) ?? FALLBACK_SIZES[data.nodeType] ?? DEFAULT_FALLBACK_SIZE
      const cardData: CardData = data.nodeType === 'text'
        ? { nodeId: parsed.id, nodeType: data.nodeType, title: data.title, text: data.text }
        : { nodeId: parsed.id, nodeType: data.nodeType, title: data.title }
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
    return { nodes: Array.from(this.#cards.values()), edges }
  }

  /** Release the Y.Doc mirror and all per-node subscriptions. */
  dispose(): void {
    this.#nodeListeners.clear()
    this.#snapshots.clear()
    this.#cards.clear()
    this.#doc.destroy()
  }
}
