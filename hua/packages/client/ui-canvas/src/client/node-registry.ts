import type { ComponentType } from 'react'
import type { Position } from '@xyflow/react'
import type { CanvasEdge, CanvasNode, ModelKey } from '@hua/contracts'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@hua/ui-settings-models/client'
import type { MediaViewerOpenRequest } from '@hua/ui-media/client'
import type { ContinuationPreviewInfo } from './continuation.ts'
import type { CanvasDocumentBridge } from './document-ref-node.tsx'
import type {
  CanvasFlowActions,
  ServiceConfirmation,
  CanvasGroupRunProgress,
  CanvasNodeRunStatus,
  CanvasNodeRunStateUpdate,
  GenerationModelOption,
  ModelParamJsonValue,
  ModelParamValidationResult,
  ModelParamValue,
} from '../types.ts'
import type { VideoInputChange, VideoInputMode } from '../video-input.ts'

/** Supported media variants exposed by the Host media HTTP route. */
export type CanvasMediaVariant = 'original' | 'thumb' | 'poster' | 'tail_frame'

/** Synchronization state of Host node run snapshots on initial load and reconnect. */
export type RunStateSyncStatus = 'ready' | 'syncing' | 'failed'

/** Translator bound to the huaFlow locale namespace. */
export type CanvasTranslate = PropsLocale<'huaFlow'>['t']

/** Connection handle declared by a node UI definition. A node has at most one per type. */
export interface HandleSpec {
  id: string
  type: 'source' | 'target'
  position: Position
  labelKey?: 'handleInput' | 'handleOutput'
  label?: string
}

/** Transient runtime state attached to a canvas node outside the Y.Doc mirror. */
export interface CanvasNodeRuntimeState {
  runId?: string
  status?: CanvasNodeRunStatus
  stale?: boolean
  staleReason?: CanvasNodeRunStateUpdate['staleReason']
  createdAt?: number
  updatedAt?: number
  uploadingMedia?: boolean
  submitting?: boolean
  cancelling?: boolean
  unknownConfirmed?: boolean
  error?: string
  byok?: boolean
  submission?: NonNullable<CanvasNodeRunStateUpdate['submission']>
  cloudDisplay?: import('@hua/gen-tasks').CloudTaskDisplay
  modelDisplay?: import('@hua/gen-tasks').ModelTaskDisplay
  errorCode?: string
  durationMs?: number
  groupProgress?: CanvasGroupRunProgress
  progress?: number
}

/** Props passed to a registered canvas node card renderer. */
export interface CanvasNodeUiProps extends Pick<CanvasComposerProps, 'billing' | 'quoteNode'> {
  nodes?: readonly CanvasNode[] | undefined
  edges?: readonly CanvasEdge[] | undefined
  id: NodeId
  node: CanvasNode
  selected: boolean
  urlFor: (id: MediaObjectId, variant?: CanvasMediaVariant) => string
  t: CanvasTranslate
  models?: readonly GenerationModelOption[] | undefined
  runtime?: CanvasNodeRuntimeState | undefined
  runStateSync?: RunStateSyncStatus | undefined
  onRetryRunStateSync?: (() => void) | undefined
  onRefreshModels?: (() => void) | undefined
  validateParams?: ((
    model: ModelKey,
    params: Readonly<Record<string, ModelParamJsonValue>>,
  ) => Promise<ModelParamValidationResult> | ModelParamValidationResult) | undefined
  hasAttributionBadge?: boolean | undefined
  disabled?: boolean | undefined
  onChangeNode?: ((id: NodeId, nextData: CanvasNode['data']) => void) | undefined
  onChooseUpload?: ((id: NodeId) => void) | undefined
  onOpenMedia?: ((request: MediaViewerOpenRequest) => boolean) | undefined
  onAnnotateNode?: ((id: NodeId, mediaId: MediaObjectId, title: string) => void) | undefined
  onCropNode?: ((id: NodeId, mediaId: MediaObjectId, title: string) => void) | undefined
  flows?: CanvasFlowActions | undefined
  groupCollapsed?: boolean | undefined
  groupMembers?: readonly CanvasNode[] | undefined
  onToggleGroupCollapse?: ((groupId: NodeId) => void) | undefined
  onUngroup?: ((groupId: NodeId) => void) | undefined
  onGroupLayoutChange?: ((groupId: NodeId, metrics: { readonly topInset?: number; readonly collapsedHeight?: number }) => void) | undefined
  getMemberRuntime?: ((id: NodeId) => CanvasNodeRuntimeState | undefined) | undefined
  subscribeMemberRuntime?: ((id: NodeId, listener: () => void) => () => void) | undefined
  documents?: CanvasDocumentBridge | undefined
  canvasId?: CanvasId | undefined
  continuationPreview?: ContinuationPreviewInfo | undefined
  /** Whether the continued video is being generated. */
  continuationBusy?: boolean | undefined
  /** First shot of the chain still without a video. Running from it also makes this node. */
  continuationStart?: NodeId | undefined
  onLocateNode?: ((id: NodeId) => void) | undefined
}

export type MediaChoice = { id: MediaObjectId; title: string; annotated?: boolean }

/** Props passed to an optional bottom composer when the node is selected. */
export interface CanvasComposerProps {
  realPersonMode?: boolean
  billing?: Context['huaModelBilling'] | undefined
  quoteNode?: ((id: NodeId, signal: AbortSignal, predecessors?: readonly NodeId[]) => Promise<{ amount: number; expiresAt: number; confirmation?: ServiceConfirmation }>) | undefined
  setMediaUploading?: (nodeId: NodeId, uploading: boolean) => void
  nodes?: readonly CanvasNode[] | undefined
  edges?: readonly CanvasEdge[] | undefined
  disconnect?: ((id: CanvasEdge['id']) => Promise<void>) | undefined
  /** Change how a video node uses its media as one undoable step. */
  onChangeVideoInput?: ((change: VideoInputChange) => Promise<void>) | undefined
  /** Mode picked in the form while the node has no frame yet. */
  preferredVideoMode?: VideoInputMode | undefined
  onPreferVideoMode?: ((mode: VideoInputMode) => void) | undefined
  assets?: (() => Promise<readonly MediaChoice[]>) | undefined
  sendToAgent?: (() => void) | undefined
  disabled?: boolean | undefined
  hasDownstream?: boolean
  id: NodeId
  node: CanvasNode
  urlFor: (id: MediaObjectId, variant?: CanvasMediaVariant) => string
  t: CanvasTranslate
  models?: readonly GenerationModelOption[] | undefined
  runtime?: CanvasNodeRuntimeState | undefined
  runStateSync?: RunStateSyncStatus | undefined
  onRetryRunStateSync?: (() => void) | undefined
  onRefreshModels?: (() => void) | undefined
  reconcileParams?: ((
    model: ModelKey,
    params: Readonly<Record<string, ModelParamJsonValue>>,
  ) => Promise<Record<string, ModelParamValue>> | Record<string, ModelParamValue>) | undefined
  validateParams?: ((
    model: ModelKey,
    params: Readonly<Record<string, ModelParamJsonValue>>,
  ) => Promise<ModelParamValidationResult> | ModelParamValidationResult) | undefined
  flows?: CanvasFlowActions | undefined
  onChangeNode?: ((nextData: CanvasNode['data']) => void) | undefined
  onOpenMedia?: ((request: MediaViewerOpenRequest) => boolean) | undefined
}

/** Registration entry describing how a node type renders on the canvas and in the dock. */
export interface NodeUiDefinition {
  type: string
  render: ComponentType<CanvasNodeUiProps>
  composer?: ComponentType<CanvasComposerProps>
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
