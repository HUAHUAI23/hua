import { createContext, memo, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Handle, Position, useNodeConnections, useUpdateNodeInternals, type NodeProps, type NodeTypes } from '@xyflow/react'
import type { CanvasEdge, CanvasNode, ModelKey } from '@hua/contracts'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import type { MediaViewerOpenRequest } from '@hua/ui-media/client'
import { IconPlayOutlineRegular, IconUploadOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { MediaOutputStrip } from './media-output-strip.tsx'
import { AgentBadge } from './agent-badge.tsx'
import { countNodeSlotEffectiveItems, effectiveNodeOutputCount, resolveModelCapabilities, resolveNodeHandles } from './connection-policy.ts'
import {
  continuationSourceOf,
  hasDownstreamRunnableNodes,
  resolveContinuationPreview,
} from './continuation.ts'
import { documentRefNodeDefinition, type CanvasDocumentBridge } from './document-ref-node.tsx'
import { NodeRunOverlay, resolveDisplayRunStatus } from './node-run-overlay.tsx'
import { isSectionNode } from '../sections.ts'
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
import { GenerationComposer } from './generation-composer.tsx'
import { formatVideoDuration, resolveVideoMediaId, videoNodeDefinition } from './video-node.tsx'
import { flowGroupNodeDefinition, nodeGroupNodeDefinition } from './group-node.tsx'
import { isGroupNodeType } from './group-layout.ts'
import { nodeSizes } from './node-size.ts'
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
  focusedSectionNodeId?: NodeId | undefined
  onEnterSectionFocus?: ((sectionNodeId: NodeId) => void) | undefined
  documents?: CanvasDocumentBridge | undefined
  canvasId?: CanvasId | undefined
}

const CanvasNodeContext = createContext<CanvasNodeContextValue | null>(null)

/** Provide mirror, node UI registry, media URL helper and translator to canvas nodes. */
export function CanvasNodeProvider({ value, children }: { value: CanvasNodeContextValue; children: ReactNode }) {
  return <CanvasNodeContext.Provider value={value}>{children}</CanvasNodeContext.Provider>
}

const noopSubscribe = () => () => {}
const EMPTY_IDS: readonly string[] = []
const EMPTY_NODES: readonly CanvasNode[] = []
const EMPTY_EDGES: readonly CanvasEdge[] = []

function collectMediaSlotSourceIds(node: CanvasNode | undefined): readonly string[] {
  if (!node || !('mediaSlots' in node.data)) return EMPTY_IDS
  const ids = new Set<string>()
  for (const items of Object.values(node.data.mediaSlots)) {
    for (const item of items) {
      if (item.source.type === 'node_output') ids.add(item.source.nodeId)
    }
  }
  return ids.size ? Array.from(ids).sort() : EMPTY_IDS
}

/** Built-in memoized card for text canvas nodes. */
export const TextNodeCard = memo(function TextNodeCard({ node, selected, t, hasAttributionBadge }: CanvasNodeUiProps) {
  if (node.data.nodeType !== 'text') return null
  const isAgent = node.createdBy === 'agent'
  return (
    <article className={`${css.card} ${css.textCard}`} data-node-type="text" data-selected={selected ? 'true' : 'false'} data-agent={isAgent ? 'true' : 'false'}>
      <header>
        <strong title={node.data.title}>{node.data.title}</strong>
        <span>{t('addText')}</span>
        {isAgent && !hasAttributionBadge && <span className={css.staticAgentBadge}>{t('agentBadge')}</span>}
      </header>
      <p className="nowheel">{node.data.text || t('addTextHint')}</p>
    </article>
  )
})

/** Built-in NodeUiDefinition for text canvas nodes. */
export const textNodeDefinition: NodeUiDefinition = {
  type: 'text',
  render: TextNodeCard,
  defaultSize: nodeSizes.text,
  handles: node => resolveNodeHandles(node),
}

function UploadCard({ node, selected, urlFor, onOpenMedia, t }: CanvasNodeUiProps) {
  const [failed, setFailed] = useState<MediaObjectId>()
  if (node.data.nodeType !== 'local_upload') return null
  const { media, title } = node.data

  const info = media?.width && media.height ? `${media.width} × ${media.height}` : formatVideoDuration({}, media?.durationMs)
  return <article className={`${css.card} ${css.mediaCard}`} data-node-type="local_upload" data-selected={selected}>
    {!media ? <div className={css.uploadEmpty}>
      <IconUploadOutlineRegular size={24} aria-hidden="true" />
      <strong>{t('addLocalUpload')}</strong>
      <span>{t('addLocalUploadHint')}</span>
    </div> : <>
      <div className={css.uploadPreview} data-media-kind={media.kind}>
        {failed === media.mediaObjectId ? <span role="status">{t('previewFailed')}</span>
          : media.kind === 'audio'
            ? <audio className="nodrag nopan nowheel" aria-label={title} controls preload="metadata" src={urlFor(media.mediaObjectId)}
                onError={() => { setFailed(media.mediaObjectId) }} />
            : <button type="button" aria-label={title} className={css.thumbButton} onClick={event => {
                event.stopPropagation()
                onOpenMedia?.({ items: [{ mediaId: media.mediaObjectId, kind: media.kind === 'video' ? 'video' : 'image', title }], index: 0, source: 'canvas' })
              }}>
                {media.kind === 'video' ? <>
                  <video muted playsInline preload="metadata" src={urlFor(media.mediaObjectId)} onError={() => { setFailed(media.mediaObjectId) }} />
                  <span className={css.play}><IconPlayOutlineRegular size={18} aria-hidden="true" /></span>
                </> : <img src={urlFor(media.mediaObjectId, 'thumb')} alt={title} draggable={false} onError={() => { setFailed(media.mediaObjectId) }} />}
              </button>}
      </div>
      <footer className={css.uploadCaption}>
        <span title={title}>{title}</span>
        <span>{info}</span>
      </footer>
    </>}
  </article>
}

const uploadNodeDefinition: NodeUiDefinition = {
  type: 'local_upload',
  defaultSize: nodeSizes.local_upload,
  handles: node => resolveNodeHandles(node),
  render: UploadCard,
}

function ImageCard({ node, selected, t, urlFor, onOpenMedia }: CanvasNodeUiProps) {
  const [failed, setFailed] = useState<MediaObjectId>()
  const data = node.data
  if (data.nodeType !== 'image_generation') return null
  const mediaId = resolveVideoMediaId(data.mediaView)
  const image = mediaId && <img className={css.videoPoster} src={urlFor(mediaId)} alt={data.title}
    draggable={false} onError={() => { setFailed(mediaId) }} />
  return <article className={`${css.card} ${css.mediaCard}`} data-node-type={data.nodeType} data-selected={selected}>
    <header className={css.mediaHeader}>
      <strong title={data.title}>{data.title}</strong>
      <span title={data.prompt}>{data.prompt}</span>
    </header>
    {!mediaId || failed === mediaId
      ? <div className={css.videoPlaceholder}>{t(mediaId ? 'previewFailed' : 'imageEmpty')}</div>
      : onOpenMedia ? <button type="button" className={css.thumbButton} onClick={event => {
          event.stopPropagation()
          onOpenMedia({ items: [{ mediaId, kind: 'image', title: data.title }], index: 0, source: 'canvas' })
        }}>{image}</button> : image}
  </article>
}

const imageNodeDefinition: NodeUiDefinition = {
  type: 'image_generation',
  defaultSize: nodeSizes.image_generation,
  handles: (node, capabilities, edges) => resolveNodeHandles(node, capabilities, edges),
  composer: GenerationComposer,
  render: ImageCard,
}

/** Create a NodeUiRegistry pre-populated with built-in canvas node definitions. */
export function createDefaultNodeUiRegistry(): NodeUiRegistry {
  const registry = new NodeUiRegistry()
  registry.register(textNodeDefinition)
  registry.register(imageNodeDefinition)
  registry.register(uploadNodeDefinition)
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

function resolveHandleTitle(
  spec: HandleSpec,
  node: CanvasNode,
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  t: CanvasTranslate,
): string | undefined {
  const baseLabel = spec.label ?? (spec.labelKey ? t(spec.labelKey as Parameters<CanvasTranslate>[0]) : undefined)
  if (!baseLabel) return undefined
  let label = baseLabel
  if (spec.slot && 'mediaSlots' in node.data) {
    const count = countNodeSlotEffectiveItems(node, spec.slot, nodes, edges)
    if (spec.maxItems !== undefined) label = `${baseLabel} (${count}/${spec.maxItems})`
    else if (count > 0) label = `${baseLabel} (${count})`
  }
  if (spec.unsupported) {
    return `${label} · ${t('slotUnsupportedBadge')}`
  }
  return label
}

function resetOrb(event: React.PointerEvent<HTMLDivElement>) {
  event.currentTarget.style.removeProperty('--orb-x')
  event.currentTarget.style.removeProperty('--orb-y')
}

function moveOrb(event: React.PointerEvent<HTMLDivElement>) {
  const rect = event.currentTarget.getBoundingClientRect()
  const x = event.clientX - rect.left - rect.width / 2 - (event.currentTarget.dataset.side === 'source' ? 18 : -18)
  const y = event.clientY - rect.top - rect.height / 2
  const scale = 16 / Math.max(32, Math.hypot(x, y))
  event.currentTarget.style.setProperty('--orb-x', `${x * scale}px`)
  event.currentTarget.style.setProperty('--orb-y', `${y * scale}px`)
}

function renderNodeHandles(
  connections: ReturnType<typeof useNodeConnections>,
  height: number | undefined,
  handles: readonly HandleSpec[],
  node: CanvasNode,
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  t: CanvasTranslate,
) {
  const leftHandles = handles.filter(item => item.position === Position.Left)
  const rightHandles = handles.filter(item => item.position === Position.Right)
  return handles.map(spec => {
    const group = spec.position === Position.Left ? leftHandles : spec.position === Position.Right ? rightHandles : [spec]
    const index = group.indexOf(spec)
    const label = resolveHandleTitle(spec, node, nodes, edges, t)
    const connected = connections.some(link => spec.type === 'source'
      ? link.source === node.id && link.sourceHandle === spec.id
      : link.target === node.id && link.targetHandle === spec.id)
    const style = {
      ...handleStyle(index, group.length),
      '--hit-height': `${group.length === 1 ? 72 : Math.min(72, (height ?? node.frame.size?.height ?? nodeSizes[node.data.nodeType].h) / (group.length + 1))}px`,
    }
    return (
      <Handle
        key={`${spec.type}:${spec.id}`}
        id={spec.id}
        type={spec.type}
        position={spec.position}
        isConnectable={!spec.unsupported}
        style={style}
        className={css.nodeHandle}
        title={label}
        aria-label={label ?? spec.id}
        data-connected={connected}
        data-side={spec.type}
        onPointerMove={moveOrb}
        onPointerLeave={resetOrb}
        data-handle-id={spec.id}
        data-handle-slot={spec.slot}
        data-edge-kind={spec.edgeKind ?? 'media'}
        data-media-kind={spec.mediaKind}
        data-max-items={spec.maxItems !== undefined ? String(spec.maxItems) : undefined}
        data-unsupported={spec.unsupported ? 'true' : undefined}
      >
        <span aria-hidden="true" className={css.handleOrb} />
        {label && (
          <span
            className={spec.position === Position.Right ? css.handleTagRight : css.handleTagLeft}
            data-edge-kind={spec.edgeKind ?? 'media'}
            data-unsupported={spec.unsupported ? 'true' : undefined}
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
export const RegisteredNodeView = memo(function RegisteredNodeView({ id, selected, height }: NodeProps<Card>) {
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

  const updateNodeInternals = useUpdateNodeInternals()
  const nodeId = node?.id
  const isGroup = Boolean(node && isGroupNodeType(node.data.nodeType))
  const isGeneration = node?.data.nodeType === 'video_generation' || node?.data.nodeType === 'image_generation'
  const subscribeStructure = useCallback(
    (listener: () => void) => (ctx && isGroup ? ctx.mirror.subscribeStructure(listener) : noopSubscribe()),
    [ctx, isGroup],
  )
  const getAllNodes = useCallback(
    () => (ctx && isGroup ? ctx.mirror.listNodes() : EMPTY_NODES),
    [ctx, isGroup],
  )
  const allNodes = useSyncExternalStore(subscribeStructure, getAllNodes, getAllNodes)
  const subscribeEdges = useCallback(
    (listener: () => void) => (ctx && isGeneration ? ctx.mirror.subscribeEdges(listener) : noopSubscribe()),
    [ctx, isGeneration],
  )
  const getAllEdges = useCallback(
    () => (ctx && isGeneration ? ctx.mirror.listEdges() : EMPTY_EDGES),
    [ctx, isGeneration],
  )
  const allEdges = useSyncExternalStore(subscribeEdges, getAllEdges, getAllEdges)
  const continuationSourceId = useMemo(
    () => continuationSourceOf(node, allEdges),
    [allEdges, node],
  )
  const slotSourceIdsKey = useMemo(() => {
    const ids = new Set<string>(collectMediaSlotSourceIds(node))
    if (continuationSourceId) ids.add(continuationSourceId)
    return ids.size ? Array.from(ids).sort().join('|') : ''
  }, [continuationSourceId, node])
  const slotSourceIds = useMemo(
    () => (slotSourceIdsKey ? slotSourceIdsKey.split('|') : EMPTY_IDS),
    [slotSourceIdsKey],
  )
  const subscribeSlotSources = useCallback(
    (listener: () => void) => {
      if (!ctx || !slotSourceIds.length) return noopSubscribe()
      const unsubs = slotSourceIds.map(sourceId => (
        ctx.subscribeNode ? ctx.subscribeNode(sourceId, listener) : ctx.mirror.subscribeNode(sourceId, listener)
      ))
      return () => {
        for (const unsub of unsubs) unsub()
      }
    },
    [ctx, slotSourceIds],
  )
  const getSlotSourceSignature = useCallback(() => {
    if (!ctx || !slotSourceIds.length) return ''
    return slotSourceIds
      .map(sourceId => {
        const sourceNode = ctx.getNode ? ctx.getNode(sourceId) : ctx.mirror.getNode(sourceId)
        const base = `${sourceId}:${effectiveNodeOutputCount(sourceNode)}`
        if (sourceId !== continuationSourceId || !sourceNode) return base
        const mediaId = sourceNode.data.nodeType === 'video_generation'
          ? resolveVideoMediaId(sourceNode.data.mediaView) ?? ''
          : ''
        return `${base}:${sourceNode.data.title}:${mediaId}`
      })
      .join('|')
  }, [continuationSourceId, ctx, slotSourceIds])
  useSyncExternalStore(subscribeSlotSources, getSlotSourceSignature, getSlotSourceSignature)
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

  const definition = ctx && node ? ctx.registry.get(node.data.nodeType) : undefined
  const capabilities = node && ctx ? resolveModelCapabilities(node, ctx.models) : undefined
  const connections = useNodeConnections({ id })
  const resolvedHandles = useMemo(() => {
    if (!node) return []
    return definition
      ? definition.handles(node, capabilities, allEdges)
      : resolveNodeHandles(node, capabilities, allEdges)
  }, [allEdges, capabilities, definition, node])
  const handleSignature = useMemo(
    () => resolvedHandles.map(item => `${item.type}:${item.id}:${item.unsupported ? 'u' : 's'}`).join('|'),
    [resolvedHandles],
  )
  useEffect(() => {
    if (!nodeId) return
    updateNodeInternals(id)
  }, [handleSignature, id, nodeId, updateNodeInternals])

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

  const readNodeById = (targetId: NodeId): CanvasNode | undefined => (
    ctx.getNode ? ctx.getNode(targetId) : ctx.mirror.getNode(targetId)
  )
  const continuationPreview = resolveContinuationPreview(node, readNodeById, allEdges)
  const hasDownstream = isGeneration
    ? hasDownstreamRunnableNodes(node.id, readNodeById, allEdges)
    : false
  const displayRunStatus = resolveDisplayRunStatus(runtime)
  const isStale = Boolean(runtime?.stale) && !(
    displayRunStatus === 'queued'
    || displayRunStatus === 'submitting'
    || displayRunStatus === 'running'
    || displayRunStatus === 'downloading'
    || displayRunStatus === 'cancelling'
  )
  // The section's status bar would cover its title. Members show their own progress and errors.
  const runOverlay = (displayRunStatus || isStale) && !isSectionNode(node) ? (
    <NodeRunOverlay
      nodeId={node.id}
      nodeType={node.data.nodeType}
      runtime={runtime}
      t={ctx.t}
      flows={ctx.flows}
      runStateSync={ctx.runStateSync}
      hasDownstream={hasDownstream}
    />
  ) : null

  const handleNodes = slotSourceIds.length
    ? slotSourceIds.flatMap(sourceId => {
      const sourceNode = ctx.getNode ? ctx.getNode(sourceId) : ctx.mirror.getNode(sourceId)
      return sourceNode ? [sourceNode] : []
    })
    : EMPTY_NODES
  if (!definition) {
    return (
      <div
        className={css.nodeShell}
        data-node-id={node.id}
        data-node-type={node.data.nodeType}
        data-agent-origin={attribution?.author}
        data-agent-highlighted={highlighted ? 'true' : undefined}
        data-run-status={displayRunStatus}
        data-stale={isStale ? 'true' : undefined}
      >
        {renderNodeHandles(connections, height, resolvedHandles, node, handleNodes, allEdges, ctx.t)}
        {badge}
        {runOverlay}
        <article className={css.card} data-node-type={node.data.nodeType} data-selected={selected ? 'true' : 'false'}>
          <strong>{node.data.title}</strong>
        </article>
      </div>
    )
  }

  const Component = definition.render
  const upload = node.data.nodeType === 'local_upload' ? node.data.media : undefined
  const downloadId = 'mediaView' in node.data ? resolveVideoMediaId(node.data.mediaView) : upload?.mediaObjectId

  return (
    <div
      className={isGroup ? css.groupNodeShell : css.nodeShell}
      data-node-id={node.id}
      data-node-type={node.data.nodeType}
      data-agent-origin={attribution?.author}
      data-agent-highlighted={highlighted ? 'true' : undefined}
      data-run-status={displayRunStatus}
      data-stale={isStale ? 'true' : undefined}
    >
      {renderNodeHandles(connections, height, resolvedHandles, node, handleNodes, allEdges, ctx.t)}
      {badge}
      {runOverlay}
      <Component
        id={node.id}
        node={node}
        selected={selected}
        urlFor={ctx.urlFor}
        t={ctx.t}
        models={ctx.models}
        nodes={isGroup ? allNodes : handleNodes}
        edges={allEdges}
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
        {...(continuationPreview ? { continuationPreview } : {})}
        {...(isGroup ? {
          groupCollapsed: ctx.collapsedGroupIds?.has(node.id) ?? false,
          groupMembers,
          onToggleGroupCollapse: ctx.onToggleGroupCollapse,
          onUngroup: ctx.onUngroup,
          onGroupLayoutChange: ctx.onGroupLayoutChange,
          focusedSectionNodeId: ctx.focusedSectionNodeId,
          onEnterSectionFocus: ctx.onEnterSectionFocus,
          getMemberRuntime: ctx.getRuntime,
          subscribeMemberRuntime: ctx.subscribeRuntime,
        } : {})}
      />
      {'mediaView' in node.data && <MediaOutputStrip id={node.id} mediaView={node.data.mediaView}
        video={node.data.nodeType === 'video_generation'} flows={ctx.flows} t={ctx.t} urlFor={ctx.urlFor} />}
      {downloadId && <a className={`nodrag nopan ${css.downloadMedia}`} download={upload?.name ?? node.data.title}
        href={ctx.urlFor(downloadId, 'original')} onClick={event => { event.stopPropagation() }}>
        {ctx.t('downloadMedia')}
      </a>}
    </div>
  )
}, (previous, next) => previous.id === next.id && previous.selected === next.selected && previous.type === next.type && previous.height === next.height)

/** Build a React Flow nodeTypes map for all definitions currently in the registry. */
export function buildNodeTypes(registry: NodeUiRegistry): NodeTypes {
  const types: NodeTypes = {}
  for (const definition of registry.list()) {
    types[definition.type] = RegisteredNodeView
  }
  return types
}
