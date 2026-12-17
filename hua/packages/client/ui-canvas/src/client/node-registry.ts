import type { ComponentType } from 'react'
import type { Position } from '@xyflow/react'
import type { CanvasNode, GenTaskStatus, MediaSlotName } from '@hua/contracts'
import type { MediaObjectId, NodeId } from '@hua/ids'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { MediaViewerOpenRequest } from '@hua/ui-media/client'

/** Supported media variants exposed by the Host media HTTP route. */
export type CanvasMediaVariant = 'original' | 'thumb' | 'poster' | 'tail_frame'

/** Translator bound to the huaFlow locale namespace. */
export type CanvasTranslate = PropsLocale<'huaFlow'>['t']

/** Input or output connection handle declared by a node UI definition. */
export interface HandleSpec {
  id: string
  type: 'source' | 'target'
  position: Position
  slot?: MediaSlotName
  label?: string
}

/** Transient runtime state attached to a canvas node outside the Y.Doc mirror. */
export interface CanvasNodeRuntimeState {
  status?: GenTaskStatus
  error?: string
  durationMs?: number
}

/** Props passed to a registered canvas node card renderer. */
export interface CanvasNodeUiProps {
  id: NodeId
  node: CanvasNode
  selected: boolean
  urlFor: (id: MediaObjectId, variant?: CanvasMediaVariant) => string
  t: CanvasTranslate
  runtime?: CanvasNodeRuntimeState | undefined
  hasAttributionBadge?: boolean | undefined
  onOpenMedia?: ((request: MediaViewerOpenRequest) => boolean) | undefined
}

/** Props passed to an optional node inspector panel when the node is selected. */
export interface CanvasInspectorProps {
  id: NodeId
  node: CanvasNode
  urlFor: (id: MediaObjectId, variant?: CanvasMediaVariant) => string
  t: CanvasTranslate
}

/** Registration entry describing how a node type renders on the canvas and in the inspector. */
export interface NodeUiDefinition {
  type: string
  render: ComponentType<CanvasNodeUiProps>
  inspector?: ComponentType<CanvasInspectorProps>
  defaultSize: { w: number; h: number }
  handles(node: CanvasNode): HandleSpec[]
}

const THUMB_REV = '1'

/** Build a same-origin media route URL matching MediaStore.urlFor. */
export function defaultMediaUrlFor(id: MediaObjectId, variant: CanvasMediaVariant = 'original'): string {
  const base = '/hua/media/' + encodeURIComponent(id)
  if (variant === 'original') return base
  return variant === 'thumb' ? `${base}?v=thumb&rev=${THUMB_REV}` : `${base}?v=${variant}`
}

/** Registry of node UI definitions shared by built-in nodes and future B7 extensions. */
export class NodeUiRegistry {
  readonly #definitions = new Map<string, NodeUiDefinition>()
  readonly #listeners = new Set<() => void>()
  #version = 0

  /** Current monotonic registration version for reactive subscribers. */
  get version(): number {
    return this.#version
  }

  /** Register a node UI definition and return an idempotent disposer for ctx.effect(). */
  register(definition: NodeUiDefinition): () => void {
    const type = definition.type.trim()
    if (!type) throw new Error('NodeUiDefinition.type must be a non-empty string')
    if (this.#definitions.has(type)) {
      throw new Error(`Node UI definition already registered for type "${type}"`)
    }
    this.#definitions.set(type, definition)
    this.#notify()
    return () => {
      if (this.#definitions.get(type) !== definition) return
      this.#definitions.delete(type)
      this.#notify()
    }
  }

  /** Look up a registered definition by node type. */
  get(type: string): NodeUiDefinition | undefined {
    return this.#definitions.get(type)
  }

  /** Return true when a definition is registered for the given node type. */
  has(type: string): boolean {
    return this.#definitions.has(type)
  }

  /** Return all currently registered definitions in insertion order. */
  list(): readonly NodeUiDefinition[] {
    return Array.from(this.#definitions.values())
  }

  /** Subscribe to registration additions and removals. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  #notify(): void {
    this.#version += 1
    for (const listener of this.#listeners) listener()
  }
}
