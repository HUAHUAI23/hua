import * as Y from 'yjs'
import type { Edge, Node } from '@xyflow/react'
import type { CanvasDelta } from '@hua/canvas-yjs/types'
import { CanvasNodeSchema, CanvasEdgeSchema } from '@hua/contracts'

export type Card = Node<{ title: string; text: string }, 'card'>
export interface Graph { nodes: Card[]; edges: Edge[] }

/** Cache immutable React Flow projections, replacing only changed cards. */
export class Mirror {
  readonly #doc = new Y.Doc()
  readonly #nodes = this.#doc.getMap<Y.Map<unknown>>('nodes')
  readonly #frames = this.#doc.getMap<Y.Map<unknown>>('nodeFrames')
  readonly #edges = this.#doc.getMap<Y.Map<unknown>>('edges')
  readonly #dirty = new Set<string>()
  readonly #cards = new Map<string, Card>()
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
  }

  get seq() { return this.#seq }
  vector(): string { return btoa(Array.from(Y.encodeStateVector(this.#doc), n => String.fromCharCode(n)).join('')) }

  /** Only confirmed Host data enters this document. */
  receive(delta: CanvasDelta, snapshot = false): Graph {
    if (snapshot ? delta.seq < this.#seq : delta.seq !== this.#seq + 1) throw new Error('Unexpected canvas sequence')
    Y.applyUpdate(this.#doc, delta.update)
    for (const id of this.#dirty) {
      const node = this.#nodes.get(id)
      if (!node) {
        this.#cards.delete(id)
        continue
      }
      const parsed = CanvasNodeSchema.parse({ ...node.toJSON(), frame: this.#frames.get(id)?.toJSON() })
      const { frame, data } = parsed
      if (id !== parsed.id || data.nodeType !== 'text') throw new Error('Unsupported canvas node')
      this.#cards.set(id, {
        id, type: 'card', position: frame.position, width: frame.size?.width ?? 280, height: frame.size?.height ?? 132,
        data: { title: data.title, text: data.text },
      })
    }
    const edges = Array.from(this.#edges.values(), value => CanvasEdgeSchema.parse(value.toJSON()))
    this.#dirty.clear()
    this.#seq = delta.seq
    return { nodes: Array.from(this.#cards.values()), edges }
  }

  dispose(): void { this.#doc.destroy() }
}
