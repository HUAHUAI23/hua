import { createContext, memo, useCallback, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { Handle, Position, type NodeProps, type NodeTypes } from '@xyflow/react'
import type { CanvasNode, ModelKey } from '@hua/contracts'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import type { MediaViewerOpenRequest } from '@hua/ui-media/client'
import { AgentBadge } from './agent-badge.tsx'
import { resolveModelCapabilities, resolveNodeHandles } from './connection-policy.ts'
import { documentRefNodeDefinition, type CanvasDocumentBridge } from './document-ref-node.tsx'
import { NodeRunOverlay, resolveDisplayRunStatus } from './node-run-overlay.tsx'
import type {
  CanvasFlowActions,
  GenerationModelOption,
  ModelParamJsonValue,
  ModelParamValidationResult,
} from '../types.ts'
import type { Card, Mirror } from './mirror.ts'
import type { ConversationLocateResult, ConversationLocateTarget } from './sync.ts'
import {
  NodeUiRegistry,
  type CanvasMediaVariant,
  type CanvasNodeRuntimeState,
  type CanvasNodeUiProps,
  type CanvasTranslate,
  type HandleSpec,
  type NodeUiDefinition,
  type RunStateSyncStatus,
} from './node-registry.ts'
import { GenerationNodeInspector } from './generation-inspector.tsx'
import { resolveVideoMediaId, videoNodeDefinition } from './video-node.tsx'
import { flowGroupNodeDefinition, nodeGroupNodeDefinition } from './group-node.tsx'
import { isGroupNodeType } from './group-layout.ts'
import css from './surface.module.css'

/** Shared runtime context consumed by memoized node views inside React Flow. */
export interface CanvasNodeContextValue {
  mirror: Mirror
  registry: NodeUiRegistry
  urlFor: (id: MediaObjectId, variant?: CanvasMediaVariant) => string
  t: CanvasTranslate
  getNode?: ((id: string) => CanvasNode | undefined) | undefined
  subscribeNode?: ((id: string, listener: () => void) => () => void) | undefined
  getRuntime?: ((id: NodeId) => CanvasNodeRuntimeState | undefined) | undefined
  subscribeRuntime?: ((id: NodeId, listener: () => void) => () => void) | undefined
  isHighlighted?: ((id: string) => boolean) | undefined
  subscribeHighlight?: ((id: string, listener: () => void) => () => void) | undefined
  onLocateConversation?: ((target: Omit<ConversationLocateTarget, 'canvasId'>) => Promise<ConversationLocateResult> | ConversationLocateResult) | undefined
  onOpenMedia?: ((request: MediaViewerOpenRequest) => boolean) | undefined
  models?: readonly GenerationModelOption[] | undefined
  flows?: CanvasFlowActions | undefined
  runStateSync?: RunStateSyncStatus | undefined
  onRetryRunStateSync?: (() => void) | undefined
  onRefreshModels?: (() => void) | undefined
  validateParams?: ((
    model: ModelKey,
    params: Readonly<Record<string, ModelParamJsonValue>>,
  ) => Promise<ModelParamValidationResult> | ModelParamValidationResult) | undefined
  collapsedGroupIds?: ReadonlySet<string> | undefined
  onToggleGroupCollapse?: ((groupId: NodeId) => void) | undefined
  onUngroup?: ((groupId: NodeId) => void) | undefined
  onGroupLayoutChange?: ((groupId: NodeId, metrics: { readonly topInset?: number; readonly collapsedHeight?: number }) => void) | undefined
  documents?: CanvasDocumentBridge | undefined
  canvasId?: CanvasId | undefined
}

const CanvasNodeContext = createContext<CanvasNodeContextValue | null>(null)

/** Provide mirror, node UI registry, media URL helper and translator to canvas nodes. */
export function CanvasNodeProvider({ value, children }: { value: CanvasNodeContextValue; children: ReactNode }) {
  return <CanvasNodeContext.Provider value={value}>{children}</CanvasNodeContext.Provider>
}

const noopSubscribe = () => () => {}
const EMPTY_NODES: readonly CanvasNode[] = []

/** Built-in memoized card for text canvas nodes. */
export const TextNodeCard = memo(function TextNodeCard({ node, selected, t, hasAttributionBadge }: CanvasNodeUiProps) {
  if (node.data.nodeType !== 'text') return null
  const isAgent = node.createdBy === 'agent'
  return (
    <article className={css.card} data-node-type="text" data-selected={selected ? 'true' : 'false'} data-agent={isAgent ? 'true' : 'false'}>
      <header className={css.videoHeader}>
        <strong>{node.data.title}</strong>
        {isAgent && !hasAttributionBadge && <span className={css.staticAgentBadge}>{t('agentBadge')}</span>}
      </header>
      <p>{node.data.text}</p>
    </article>
  )
})

/** Built-in NodeUiDefinition for text canvas nodes. */
export const textNodeDefinition: NodeUiDefinition = {
  type: 'text',
  render: TextNodeCard,
  defaultSize: { w: 280, h: 132 },
  handles: node => resolveNodeHandles(node),
}

const imageNodeDefinition: NodeUiDefinition = {
  type: 'image_generation',
  defaultSize: { w: 280, h: 240 },
  handles: () => TEXT_HANDLES,
  inspector: GenerationNodeInspector,
  render({ node, selected, runtime, t, urlFor, onOpenMedia }) {
    const data = node.data
    if (data.nodeType !== 'image_generation') return null
    const mediaId = resolveVideoMediaId(data.mediaView)
    const image = mediaId && <img className={css.thumb} src={urlFor(mediaId)} alt={data.title} />
    return <article className={css.card} data-node-type={data.nodeType} data-selected={selected}>
      <strong>{data.title}</strong>
      {mediaId && onOpenMedia ? <button type="button" className={css.imageOutput} onClick={event => {
        event.stopPropagation()
        onOpenMedia({ items: [{ mediaId, kind: 'image', title: data.title }], index: 0, source: 'canvas' })
      }}>{image}</button> : image}
      {runtime?.status && <div role="status">{runtime.status === 'failed' ? t('taskError') : t(runtime.status)}</div>}
      <p>{data.prompt || t('missing')}</p>
    </article>
  },
}

/** Create a NodeUiRegistry pre-populated with built-in canvas node definitions. */
export function createDefaultNodeUiRegistry(): NodeUiRegistry {
  const registry = new NodeUiRegistry()
  registry.register(textNodeDefinition)
  registry.register(imageNodeDefinition)
  registry.register(videoNodeDefinition)
  registry.register(flowGroupNodeDefinition)
  registry.register(nodeGroupNodeDefinition)
  registry.register(documentRefNodeDefinition)
  return registry
}

function handleStyle(index: number, total: number): { top: string } | undefined {
  if (total <= 1) return undefined
  const percent = Math.round(((index + 1) / (total + 1)) * 100)
  return { top: `${percent}%` }
}

function resolveHandleTitle(spec: HandleSpec, node: CanvasNode, t: CanvasTranslate): string | undefined {
  const baseLabel = spec.label ?? (spec.labelKey ? t(spec.labelKey as Parameters<CanvasTranslate>[0]) : undefined)
  if (!baseLabel) return undefined
  if (spec.slot && 'mediaSlots' in node.data) {
    const count = node.data.mediaSlots[spec.slot]?.length ?? 0
    if (spec.maxItems !== undefined) return `${baseLabel} (${count}/${spec.maxItems})`
    if (count > 0) return `${baseLabel} (${count})`
  }
  return baseLabel
}

function handleClassName(spec: HandleSpec): string {
  if (spec.edgeKind === 'continuation') return `${css.nodeHandle} ${css.nodeHandleContinuation}`
  if (spec.edgeKind === 'reference') return `${css.nodeHandle} ${css.nodeHandleReference}`
  return `${css.nodeHandle} ${css.nodeHandleMedia}`
}

function renderNodeHandles(handles: readonly HandleSpec[], node: CanvasNode, t: CanvasTranslate) {
  const leftHandles = handles.filter(item => item.position === Position.Left)
  const rightHandles = handles.filter(item => item.position === Position.Right)
  return handles.map(spec => {
    const group = spec.position === Position.Left ? leftHandles : spec.position === Position.Right ? rightHandles : [spec]
    const index = group.indexOf(spec)
    const label = resolveHandleTitle(spec, node, t)
    const style = handleStyle(index, group.length)
    return (
      <Handle
        key={`${spec.type}:${spec.id}`}
        id={spec.id}
        type={spec.type}
        position={spec.position}
        style={style}
        className={handleClassName(spec)}
        title={label}
        aria-label={label ?? spec.id}
        data-handle-id={spec.id}
        data-handle-slot={spec.slot}
        data-edge-kind={spec.edgeKind ?? 'media'}
        data-media-kind={spec.mediaKind}
        data-max-items={spec.maxItems !== undefined ? String(spec.maxItems) : undefined}
      >
        {label && (
          <span
            className={spec.position === Position.Right ? css.handleTagRight : css.handleTagLeft}
            data-edge-kind={spec.edgeKind ?? 'media'}
            aria-hidden="true"
          >
            {label}
          </span>
        )}
      </Handle>
    )
  })
}

/**
 * React Flow node wrapper that subscribes to the Y.Doc mirror at node-ID granularity
 * and uses React.memo to prevent unrelated nodes from re-rendering.
 */
export const RegisteredNodeView = memo(function RegisteredNodeView({ id, selected }: NodeProps<Card>) {
  const ctx = useContext(CanvasNodeContext)
  const subscribeMirrorNode = useCallback(
    (listener: () => void) => (ctx ? ctx.mirror.subscribeNode(id, listener) : () => {}),
    [ctx, id],
  )
  const subscribeNode = useCallback(
    (listener: () => void) => (ctx?.subscribeNode ? ctx.subscribeNode(id, listener) : subscribeMirrorNode(listener)),
    [ctx, id, subscribeMirrorNode],
  )
  const getNode = useCallback(
    () => (ctx?.getNode ? ctx.getNode(id) : ctx?.mirror.getNode(id)),
    [ctx, id],
  )
  const node = useSyncExternalStore(subscribeNode, getNode, getNode)

  const getAttribution = useCallback(() => ctx?.mirror.getAttribution(id), [ctx, id])
  const attribution = useSyncExternalStore(subscribeMirrorNode, getAttribution, getAttribution)

  const subscribeHighlight = useCallback(
    (listener: () => void) => (ctx?.subscribeHighlight ? ctx.subscribeHighlight(id, listener) : noopSubscribe()),
    [ctx, id],
  )
  const getHighlighted = useCallback(
    () => (ctx?.isHighlighted ? ctx.isHighlighted(id) : false),
    [ctx, id],
  )
  const highlighted = useSyncExternalStore(subscribeHighlight, getHighlighted, getHighlighted)

  const nodeId = node?.id
  const isGroup = Boolean(node && isGroupNodeType(node.data.nodeType))
  const subscribeStructure = useCallback(
    (listener: () => void) => (ctx && isGroup ? ctx.mirror.subscribeStructure(listener) : noopSubscribe()),
    [ctx, isGroup],
  )
  const getAllNodes = useCallback(
    () => (ctx && isGroup ? ctx.mirror.listNodes() : EMPTY_NODES),
    [ctx, isGroup],
  )
  const allNodes = useSyncExternalStore(subscribeStructure, getAllNodes, getAllNodes)
  const groupMembers = useMemo(
    () => (isGroup && nodeId ? allNodes.filter(item => item.frame.parentId === nodeId) : EMPTY_NODES),
    [allNodes, isGroup, nodeId],
  )

  const subscribeRuntime = useCallback(
    (listener: () => void) => (ctx?.subscribeRuntime && nodeId ? ctx.subscribeRuntime(nodeId, listener) : noopSubscribe()),
    [ctx, nodeId],
  )
  const getRuntime = useCallback(
    () => (ctx?.getRuntime && nodeId ? ctx.getRuntime(nodeId) : undefined),
    [ctx, nodeId],
  )
  const runtime = useSyncExternalStore(subscribeRuntime, getRuntime, getRuntime)

  if (!ctx || !node) return null

  const badge = attribution ? (
    <AgentBadge
      nodeId={id}
      attribution={attribution}
      highlighted={highlighted}
      t={ctx.t}
      {...(ctx.onLocateConversation ? { onLocateConversation: ctx.onLocateConversation } : {})}
    />
  ) : null

  const displayRunStatus = resolveDisplayRunStatus(runtime)
  const runOverlay = displayRunStatus ? (
    <NodeRunOverlay
      nodeId={node.id}
      nodeType={node.data.nodeType}
      runtime={runtime}
      t={ctx.t}
      flows={ctx.flows}
      runStateSync={ctx.runStateSync}
    />
  ) : null

  const definition = ctx.registry.get(node.data.nodeType)
  const capabilities = resolveModelCapabilities(node, ctx.models)
  if (!definition) {
    const fallbackHandles = resolveNodeHandles(node, capabilities)
    return (
      <div
        className={css.nodeShell}
        data-node-id={node.id}
        data-node-type={node.data.nodeType}
        data-agent-origin={attribution?.author}
        data-agent-highlighted={highlighted ? 'true' : undefined}
        data-run-status={displayRunStatus}
      >
        {renderNodeHandles(fallbackHandles, node, ctx.t)}
        {badge}
        {runOverlay}
        <article className={css.card} data-node-type={node.data.nodeType} data-selected={selected ? 'true' : 'false'}>
          <strong>{node.data.title}</strong>
        </article>
      </div>
    )
  }

  const handles = definition.handles(node, capabilities)
  const Component = definition.render

  return (
    <div
      className={isGroup ? css.groupNodeShell : css.nodeShell}
      data-node-id={node.id}
      data-node-type={node.data.nodeType}
      data-agent-origin={attribution?.author}
      data-agent-highlighted={highlighted ? 'true' : undefined}
      data-run-status={displayRunStatus}
    >
      {renderNodeHandles(handles, node, ctx.t)}
      {badge}
      {runOverlay}
      <Component
        id={node.id}
        node={node}
        selected={selected}
        urlFor={ctx.urlFor}
        t={ctx.t}
        models={ctx.models}
        runtime={runtime}
        runStateSync={ctx.runStateSync}
        onRetryRunStateSync={ctx.onRetryRunStateSync}
        onRefreshModels={ctx.onRefreshModels}
        validateParams={ctx.validateParams}
        hasAttributionBadge={Boolean(attribution)}
        {...(ctx.onOpenMedia ? { onOpenMedia: ctx.onOpenMedia } : {})}
        flows={ctx.flows}
        documents={ctx.documents}
        canvasId={ctx.canvasId}
        {...(isGroup ? {
          groupCollapsed: ctx.collapsedGroupIds?.has(node.id) ?? false,
          groupMembers,
          onToggleGroupCollapse: ctx.onToggleGroupCollapse,
          onUngroup: ctx.onUngroup,
          onGroupLayoutChange: ctx.onGroupLayoutChange,
          getMemberRuntime: ctx.getRuntime,
          subscribeMemberRuntime: ctx.subscribeRuntime,
        } : {})}
      />
    </div>
  )
}, (previous, next) => previous.id === next.id && previous.selected === next.selected && previous.type === next.type)

/** Build a React Flow nodeTypes map for all definitions currently in the registry. */
export function buildNodeTypes(registry: NodeUiRegistry): NodeTypes {
  const types: NodeTypes = {}
  for (const definition of registry.list()) {
    types[definition.type] = RegisteredNodeView
  }
  return types
}
