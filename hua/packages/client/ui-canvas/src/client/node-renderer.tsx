import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useEditorDraft } from './editor-draft.ts'
import { Handle, NodeResizer, useNodeConnections, useUpdateNodeInternals, type NodeProps, type NodeTypes } from '@xyflow/react'
import type { CanvasEdge, CanvasNode, ModelKey, SelectedOutput } from '@hua/contracts'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import type { MediaViewerOpenRequest } from '@hua/ui-media/client'
import { IconTriangleRightFillRegular, IconUploadOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { UploadGallery, VersionGallery } from './version-gallery.tsx'
import { AudioPlayer } from '@hua/ui-kit/client'
import { AgentBadge, AgentIcon } from './agent-badge.tsx'
import { effectiveNodeOutputCount, resolveNodeHandles } from './connection-policy.ts'
import {
  continuationSourceOf,
  hasDownstreamRunnableNodes,
  missingContinuationStart,
  resolveContinuationPreview,
} from './continuation.ts'
import { documentRefNodeDefinition, type CanvasDocumentBridge } from './document-ref-node.tsx'
import { collectGroupRunIds } from '@hua/canvas'
import { downstreamNodes, type RunPricing } from './run-price.tsx'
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
import { videoSourceName } from './continuation.ts'
import { ExpandEditor } from './expanded-editor.tsx'
import { GenerationComposer } from './generation-composer.tsx'
import { formatVideoDuration, resolveVideoMediaId, videoNodeDefinition } from './video-node.tsx'
import { groupNodeDefinition } from './group-node.tsx'
import { isGroupNodeType, MIN_GROUP_WIDTH, MIN_GROUP_HEIGHT } from './group-layout.ts'
import { generationReadiness } from './generation-readiness.ts'
import { isBusyRuntimeState } from './node-runtime.ts'
import { nodeSizes } from './node-size.ts'
import css from './surface.module.css'

/** Shared runtime context consumed by memoized node views inside React Flow. */
export interface CanvasNodeContextValue extends RunPricing {
  mirror: Mirror
  registry: NodeUiRegistry
  urlFor: (id: MediaObjectId, variant?: CanvasMediaVariant) => string
  t: CanvasTranslate
  getNode?: ((id: string) => CanvasNode | undefined) | undefined
  listNodes?: (() => readonly CanvasNode[]) | undefined
  subscribeNode?: ((id: string, listener: () => void) => () => void) | undefined
  getRuntime?: ((id: NodeId) => CanvasNodeRuntimeState | undefined) | undefined
  subscribeRuntime?: ((id: NodeId, listener: () => void) => () => void) | undefined
  assetHighlights?: { isHighlighted(id: string): boolean; subscribe(id: string, listener: () => void): () => void }
  editing?: { isHighlighted(id: string): boolean; subscribe(id: string, listener: () => void): () => void }
  isHighlighted?: ((id: string) => boolean) | undefined
  subscribeHighlight?: ((id: string, listener: () => void) => () => void) | undefined
  onLocateConversation?: ((target: Omit<ConversationLocateTarget, 'canvasId'>) => Promise<ConversationLocateResult> | ConversationLocateResult) | undefined
  onOpenMedia?: ((request: MediaViewerOpenRequest) => boolean) | undefined
  onAnnotateNode?: ((id: NodeId, mediaId: MediaObjectId, title: string) => void) | undefined
  onCropNode?: ((id: NodeId, mediaId: MediaObjectId, title: string) => void) | undefined
  models?: readonly GenerationModelOption[] | undefined
  flows?: CanvasFlowActions | undefined
  selectUpload?: ((id: NodeId, index: number) => Promise<void>) | undefined
  selectOutput?: ((id: NodeId, selected: SelectedOutput | null) => Promise<void>) | undefined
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
  onLocateNode?: ((id: NodeId) => void) | undefined
  documents?: CanvasDocumentBridge | undefined
  canvasId?: CanvasId | undefined
  disabled?: boolean | undefined
  onChangeNode?: ((id: NodeId, nextData: CanvasNode['data']) => void) | undefined
  onChooseUpload?: ((id: NodeId) => void) | undefined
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
export const TextNodeCard = memo(function TextNodeCard({
  id,
  node,
  selected,
  t,
  disabled,
  hasAttributionBadge,
  onChangeNode,
}: CanvasNodeUiProps) {
  const [focused, setFocused] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [overflow, setOverflow] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const draft = useEditorDraft(id, node.data.nodeType === 'text' ? node.data.text : '', focused || expanded)
  const value = draft.shown
  useEffect(() => {
    const input = field.current
    if (!input) return
    const measure = () => {
      if (input !== document.activeElement) input.scrollTop = 0
      setOverflow(input.scrollHeight > input.clientHeight)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(input)
    return () => { observer.disconnect() }
  }, [value, onChangeNode])
  const changeDraft = draft.change
  const change = useCallback((value: string) => {
    if (node.data.nodeType !== 'text') return
    const text = changeDraft(value)
    if (text !== undefined) onChangeNode?.(id, { ...node.data, text })
  }, [changeDraft, id, node.data, onChangeNode])
  if (node.data.nodeType !== 'text') return null
  const data = node.data
  function expand(open: boolean) {
    if (!onChangeNode || (open && disabled)) return
    if (open) draft.begin()
    setExpanded(open)
  }
  const conflict = draft.conflict && onChangeNode && (
    <div className={`${expanded ? css.promptConflict : css.textConflict} nodrag nopan nowheel`} role="status">
      <span>{t('newerParam')}</span>
      <q title={data.text}>{data.text}</q>
      <button type="button" disabled={disabled} onClick={() => {
        onChangeNode(id, { ...data, text: draft.resolve(true) })
      }}>{t('keepPrompt')}</button>
      <button type="button" onClick={() => {
        draft.resolve(false)
      }}>{t('viewPrompt')}</button>
    </div>
  )
  const isAgent = node.createdBy === 'agent'
  return (
    <article className={`${css.card} ${css.textCard}`} data-node-type="text" data-selected={selected ? 'true' : 'false'} data-agent={isAgent ? 'true' : 'false'}>
      <header>
        <strong title={data.title} onDoubleClick={event => {
          event.stopPropagation()
          expand(true)
        }}>{data.title}</strong>
        <span>{t('addText')}</span>
        {isAgent && !hasAttributionBadge && <span className={css.staticAgentBadge}>{t('agentBadge')}</span>}
        {onChangeNode && <ExpandEditor kind="text" t={t} description={data.title} value={value} onChange={change}
          disabled={disabled} conflict={conflict} visibility={{ open: expanded, change: expand }} />}
      </header>
      {onChangeNode ? (
        <div className={`${css.cardBody} nodrag nopan nowheel`}>
          <textarea ref={field} aria-label={data.title} className="nodrag nopan nowheel" disabled={disabled}
            placeholder={t('addTextHint')} value={value} onFocus={() => { setFocused(true); draft.begin() }} onBlur={event => {
              event.currentTarget.scrollTop = 0
              setFocused(false)
            }} onChange={event => { change(event.target.value) }} />
          {overflow && !draft.conflict && <button type="button" className={css.expandMore} disabled={disabled}
            onClick={() => { expand(true) }}>{t('expandMore')}</button>}
        </div>
      ) : (
        <p className="nowheel">{data.text || t('addTextHint')}</p>
      )}
      {!expanded && conflict}
    </article>
  )
})

/** Built-in NodeUiDefinition for text canvas nodes. */
export const textNodeDefinition: NodeUiDefinition = {
  type: 'text',
  render: TextNodeCard,
  defaultSize: nodeSizes.text,
  handles: resolveNodeHandles,
}

/**
 * Built-in card for local_upload canvas nodes.
 * @param props - Canvas node UI props.
 * @returns Rendered upload card or null for other node types.
 */
export function UploadCard({ id, node, selected, disabled, urlFor, onChooseUpload, onOpenMedia, onCropNode, onAnnotateNode, t }: CanvasNodeUiProps) {
  const [failed, setFailed] = useState<MediaObjectId>()
  if (node.data.nodeType !== 'local_upload') return null
  const { media, title } = node.data

  const info = media?.width && media.height ? `${media.width} × ${media.height}` : formatVideoDuration({}, media?.durationMs)
  const openViewer = (event: React.MouseEvent) => {
    if (!media || media.kind === 'audio' || !onOpenMedia) return
    event.stopPropagation()
    onOpenMedia({
      items: [{
        mediaId: media.mediaObjectId,
        kind: media.kind === 'video' ? 'video' : 'image',
        title,
        ...(media.kind === 'image' && onAnnotateNode && !disabled
          ? { onAnnotate: () => { onAnnotateNode(id, media.mediaObjectId, title) } }
          : {}),
        ...(media.kind === 'image' && onCropNode && !disabled
          ? { onCrop: () => { onCropNode(id, media.mediaObjectId, title) } }
          : {}),
      }],
      index: 0,
      source: 'canvas',
    })
  }
  return <article className={`${css.card} ${css.mediaCard}`} data-node-type="local_upload" data-selected={selected}>
    {!media ? (onChooseUpload && !disabled ? (
      <button
        type="button"
        className={`nodrag nopan ${css.uploadEmpty}`}
        onPointerDown={event => { event.stopPropagation() }}
        onClick={event => {
          event.stopPropagation()
          onChooseUpload(id)
        }}
      >
        <IconUploadOutlineRegular size={24} aria-hidden="true" />
        <strong>{t('addLocalUpload')}</strong>
        <span>{t('addLocalUploadHint')}</span>
      </button>
    ) : (
      <div className={css.uploadEmpty}>
        <IconUploadOutlineRegular size={24} aria-hidden="true" />
        <strong>{t('addLocalUpload')}</strong>
        <span>{t('addLocalUploadHint')}</span>
      </div>
    )) : <>
      <div className={css.uploadPreview} data-media-kind={media.kind} onDoubleClick={openViewer}>
        {failed === media.mediaObjectId ? <span role="status">{t('previewFailed')}</span>
          : media.kind === 'audio'
            ? <AudioPlayer t={t} title={title} durationMs={media.durationMs} src={urlFor(media.mediaObjectId)} />
            : media.kind === 'video'
              ? <>
                <video muted playsInline preload="metadata" src={urlFor(media.mediaObjectId)} onError={() => { setFailed(media.mediaObjectId) }} />
                {onOpenMedia && (
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    aria-label={title}
                    className={`nodrag nopan ${css.play} ${css.playButton}`}
                    onPointerDown={event => { event.stopPropagation() }}
                    onClick={openViewer}
                  >
                    <IconTriangleRightFillRegular size={18} aria-hidden="true" />
                  </button>
                )}
              </>
              : <img src={urlFor(media.mediaObjectId, 'thumb')} alt={title} draggable={false} onError={() => { setFailed(media.mediaObjectId) }} />}
      </div>
      {media.kind !== 'audio' && <footer className={css.uploadCaption}>
        <span title={title}>{title}</span>
        <span>{info}</span>
      </footer>}
    </>}
  </article>
}

const uploadNodeDefinition: NodeUiDefinition = {
  type: 'local_upload',
  defaultSize: nodeSizes.local_upload,
  handles: resolveNodeHandles,
  render: UploadCard,
}

/**
 * Built-in card for image_generation canvas nodes.
 * @param props - Canvas node UI props.
 * @returns Rendered image generation card or null for other node types.
 */
export function ImageCard({ node, selected, disabled, t, urlFor, onOpenMedia, onCropNode, onAnnotateNode, models = [], nodes, edges }: CanvasNodeUiProps) {
  const [failed, setFailed] = useState<MediaObjectId>()
  const data = node.data
  if (data.nodeType !== 'image_generation') return null
  const mediaId = resolveVideoMediaId(data.mediaView)
  const readiness = generationReadiness(node, models, null, nodes, edges)
  const issue = readiness?.modelUnavailable && !mediaId ? 'modelUnavailable' : readiness?.mediaIssue
  return <article className={`${css.card} ${css.mediaCard}`} data-node-type={data.nodeType} data-selected={selected} aria-label={data.title}>
    {/* Single click reaches the node to select it; double click or the toolbar opens the viewer. */}
    {!mediaId || failed === mediaId
      ? <div className={css.videoPlaceholder}>{t(mediaId ? 'previewFailed' : 'imageEmpty')}</div>
      : <img className={css.videoPoster} src={urlFor(mediaId)} alt={data.title}
          draggable={false} onError={() => { setFailed(mediaId) }}
          onDoubleClick={event => {
            if (!onOpenMedia) return
            event.stopPropagation()
            onOpenMedia({
              items: [{
                mediaId,
                kind: 'image',
                title: data.title,
                ...(onAnnotateNode && !disabled ? { onAnnotate: () => { onAnnotateNode(node.id, mediaId, data.title) } } : {}),
                ...(onCropNode && !disabled ? { onCrop: () => { onCropNode(node.id, mediaId, data.title) } } : {}),
              }],
              index: 0,
              source: 'canvas',
            })
          }} />}
    {issue && <div className={css.videoError} role="alert" data-testid="image-card-media-issue">{t(issue)}</div>}
  </article>
}

const imageNodeDefinition: NodeUiDefinition = {
  type: 'image_generation',
  defaultSize: nodeSizes.image_generation,
  handles: resolveNodeHandles,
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
  registry.register(groupNodeDefinition)
  registry.register(documentRefNodeDefinition)
  return registry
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
  handles: readonly HandleSpec[],
  nodeId: string,
  t: CanvasTranslate,
) {
  return handles.map(spec => {
    const label = spec.label ?? (spec.labelKey ? t(spec.labelKey) : spec.id)
    return (
      <Handle
        key={`${spec.type}:${spec.id}`}
        id={spec.id}
        type={spec.type}
        position={spec.position}
        className={css.nodeHandle}
        aria-label={label}
        data-connected={connections.some(link => (spec.type === 'source' ? link.source : link.target) === nodeId)}
        data-side={spec.type}
        onPointerMove={moveOrb}
        onPointerLeave={resetOrb}
        data-handle-id={spec.id}
      >
        <span aria-hidden="true" className={css.handleOrb} />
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
  const editing = useSyncExternalStore(
    useCallback(listener => ctx?.editing?.subscribe(id, listener) ?? noopSubscribe(), [ctx, id]),
    () => ctx?.editing?.isHighlighted(id) ?? false,
  )
  const assetUsed = useSyncExternalStore(
    useCallback(listener => ctx?.assetHighlights?.subscribe(id, listener) ?? noopSubscribe(), [ctx, id]),
    () => ctx?.assetHighlights?.isHighlighted(id) ?? false,
  )
  const highlighted = useSyncExternalStore(subscribeHighlight, getHighlighted, getHighlighted) || editing

  const updateNodeInternals = useUpdateNodeInternals()
  const nodeId = node?.id
  const selectOutput = ctx?.selectOutput
  const selectVersion = useCallback((selected: SelectedOutput | null) => {
    if (nodeId && selectOutput) return selectOutput(nodeId, selected)
  }, [nodeId, selectOutput])
  const isGroup = Boolean(node && isGroupNodeType(node.data.nodeType))
  const isGeneration = node?.data.nodeType === 'video_generation' || node?.data.nodeType === 'image_generation'
  const subscribeEdges = useCallback(
    (listener: () => void) => (ctx && (isGeneration || isGroup) ? ctx.mirror.subscribeEdges(listener) : noopSubscribe()),
    [ctx, isGeneration, isGroup],
  )
  const getAllEdges = useCallback(
    () => (ctx && (isGeneration || isGroup) ? ctx.mirror.listEdges() : EMPTY_EDGES),
    [ctx, isGeneration, isGroup],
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
        if (sourceNode?.data.nodeType === 'local_upload') return `${base}:${sourceNode.data.media?.mediaObjectId ?? ''}`
        if (sourceId !== continuationSourceId || !sourceNode) return base
        const mediaId = sourceNode.data.nodeType === 'video_generation'
          ? resolveVideoMediaId(sourceNode.data.mediaView) ?? ''
          : ''
        return `${base}:${sourceNode.data.title}:${mediaId}`
      })
      .join('|')
  }, [continuationSourceId, ctx, slotSourceIds])
  useSyncExternalStore(subscribeSlotSources, getSlotSourceSignature, getSlotSourceSignature)
  const subscribeRuntime = useCallback(
    (listener: () => void) => (ctx?.subscribeRuntime && nodeId ? ctx.subscribeRuntime(nodeId, listener) : noopSubscribe()),
    [ctx, nodeId],
  )
  const getRuntime = useCallback(
    () => (ctx?.getRuntime && nodeId ? ctx.getRuntime(nodeId) : undefined),
    [ctx, nodeId],
  )
  const runtime = useSyncExternalStore(subscribeRuntime, getRuntime, getRuntime)
  const displayRunStatus = resolveDisplayRunStatus(runtime)
  const isStale = Boolean(runtime?.stale) && !(
    displayRunStatus === 'queued'
    || displayRunStatus === 'submitting'
    || displayRunStatus === 'running'
    || displayRunStatus === 'downloading'
    || displayRunStatus === 'cancelling'
  )
  const readNodeById = (targetId: NodeId): CanvasNode | undefined => (
    ctx?.getNode ? ctx.getNode(targetId) : ctx?.mirror.getNode(targetId)
  )
  const hasDownstream = isGeneration
    ? hasDownstreamRunnableNodes(node.id, readNodeById, allEdges)
    : false
  const watchDownstream = Boolean(isStale && hasDownstream && ctx?.billing && typeof ctx.flows?.runDownstream === 'function')
  const watchPlan = useCallback((listener: () => void) => {
    if (!ctx || !node || (!isGroup && !continuationSourceId && !watchDownstream)) return noopSubscribe()
    const { mirror } = ctx
    const stops = [mirror.subscribeStructure(listener)]
    if (ctx.billing || isGroup) {
      const nodes = ctx.listNodes?.() ?? mirror.listNodes()
      let members: readonly NodeId[] = []
      if (isGroup) {
        const own = new Set(collectGroupRunIds(nodes, node.id))
        // The run waits for upstream nodes outside the group, so their results update its state.
        const upstream = allEdges.filter(edge => edge.kind !== 'reference' && own.has(edge.target)).map(edge => edge.source)
        members = ctx.billing ? [...own, ...upstream] : upstream
      } else if (continuationSourceId) {
        const start = missingContinuationStart(node.id, id => mirror.getNode(id), allEdges)
        if (start) members = downstreamNodes(start, nodes, allEdges, node.id).map(item => item.id)
      }
      const watched = new Set(members)
      if (watchDownstream) {
        for (const item of downstreamNodes(node.id, nodes, allEdges)) watched.add(item.id)
      }
      watched.delete(node.id)
      for (const member of watched) {
        stops.push(ctx.subscribeNode?.(member, listener) ?? mirror.subscribeNode(member, listener))
      }
    }
    return () => { for (const stop of stops) stop() }
  }, [ctx, node, isGroup, continuationSourceId, watchDownstream, allEdges])
  const getPlanNodes = useCallback(
    () => ctx?.listNodes?.() ?? ctx?.mirror.listNodes() ?? EMPTY_NODES,
    [ctx],
  )
  const allNodes = useSyncExternalStore(watchPlan, getPlanNodes, getPlanNodes)
  const groupMembers = useMemo(
    () => (isGroup && nodeId ? allNodes.filter(item => item.frame.parentId === nodeId) : EMPTY_NODES),
    [allNodes, isGroup, nodeId],
  )

  const subscribeContinuation = useCallback(
    (listener: () => void) => (ctx?.subscribeRuntime && continuationSourceId
      ? ctx.subscribeRuntime(continuationSourceId, listener) : noopSubscribe()),
    [continuationSourceId, ctx],
  )
  const getContinuationBusy = useCallback(
    () => Boolean(continuationSourceId && isBusyRuntimeState(ctx?.getRuntime?.(continuationSourceId))),
    [continuationSourceId, ctx],
  )
  const continuationBusy = useSyncExternalStore(subscribeContinuation, getContinuationBusy, getContinuationBusy)

  const definition = ctx && node ? ctx.registry.get(node.data.nodeType) : undefined
  const connections = useNodeConnections({ id })
  const resolvedHandles = useMemo(() => {
    if (!node) return []
    return definition ? definition.handles(node) : resolveNodeHandles(node)
  }, [definition, node])
  const handleSignature = useMemo(
    () => resolvedHandles.map(item => `${item.type}:${item.id}`).join('|'),
    [resolvedHandles],
  )
  const prevHandleSignature = useRef(handleSignature)
  useEffect(() => {
    if (!nodeId || prevHandleSignature.current === handleSignature) return
    prevHandleSignature.current = handleSignature
    updateNodeInternals(id)
  }, [handleSignature, id, nodeId, updateNodeInternals])

  if (!ctx || !node) return null

  // Flow settlements also write with a plan origin, including on restored canvases.
  const pendingPlan = attribution?.author === 'plan' && node.createdBy === 'plan'
    && 'mediaView' in node.data && !node.data.mediaView.versions.length && !displayRunStatus
  const badge = editing ? (
    <span className={css.badgeAnchor}>
      <span role="img" className={css.agentBadge} data-highlighted="true" aria-label={ctx.t('agentEditing')} title={ctx.t('agentEditing')}>
        <AgentIcon />
      </span>
    </span>
  ) : attribution && (attribution.author === 'agent' || pendingPlan) ? (
    <AgentBadge
      nodeId={id}
      attribution={attribution}
      highlighted={highlighted}
      t={ctx.t}
      {...(ctx.onLocateConversation ? { onLocateConversation: ctx.onLocateConversation } : {})}
    />
  ) : null

  const preview = resolveContinuationPreview(node, readNodeById, allEdges)
  const continuationPreview = preview && {
    ...preview, sourceTitle: videoSourceName(preview.sourceNodeId, ctx.mirror.listNodes(), ctx.t),
  }
  const runOverlay = (displayRunStatus || isStale) ? (
    <NodeRunOverlay
      reviewStatus={node.data.nodeType === 'video_generation'
        ? ctx.models?.find(item => item.key === ('model' in node.data && node.data.model))?.reviewStatus : undefined}
      nodeId={node.id}
      nodeType={node.data.nodeType}
      runtime={runtime}
      t={ctx.t}
      flows={ctx.flows}
      runStateSync={ctx.runStateSync}
      hasDownstream={hasDownstream}
      billing={ctx.billing}
      quoteNode={ctx.quoteNode}
      nodes={allNodes}
      edges={allEdges}
      continuedTitle={continuationPreview?.sourceTitle}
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
        data-asset-highlighted={assetUsed || undefined}
        data-node-type={node.data.nodeType}
        data-agent-origin={attribution?.author}
        data-agent-highlighted={highlighted ? 'true' : undefined}
        data-run-status={displayRunStatus}
        data-stale={isStale ? 'true' : undefined}
      >
        {renderNodeHandles(connections, resolvedHandles, node.id, ctx.t)}
        {badge}
        {runOverlay}
        <article className={css.card} data-node-type={node.data.nodeType} data-selected={selected ? 'true' : 'false'}>
          <strong>{node.data.title}</strong>
        </article>
      </div>
    )
  }

  const Component = definition.render
  return (
    <div
      className={isGroup ? css.groupNodeShell : css.nodeShell}
      data-node-id={node.id}
      data-asset-highlighted={assetUsed || undefined}
      data-node-type={node.data.nodeType}
      data-agent-origin={attribution?.author}
      data-agent-highlighted={highlighted ? 'true' : undefined}
      data-run-status={displayRunStatus}
      data-stale={isStale ? 'true' : undefined}
    >
      {renderNodeHandles(connections, resolvedHandles, node.id, ctx.t)}
      {badge}
      {runOverlay}
      {isGroup && selected && !ctx.disabled && !ctx.collapsedGroupIds?.has(node.id) && !groupMembers.length && (
        <NodeResizer minWidth={MIN_GROUP_WIDTH} minHeight={MIN_GROUP_HEIGHT} color="var(--ink)" lineStyle={{ opacity: 0 }} />
      )}
      <Component
        id={node.id}
        node={node}
        selected={selected}
        urlFor={ctx.urlFor}
        t={ctx.t}
        models={ctx.models}
        billing={ctx.billing}
        quoteNode={ctx.quoteNode}
        nodes={isGroup || (continuationPreview && !continuationPreview.mediaId) ? allNodes : handleNodes}
        edges={allEdges}
        runtime={runtime}
        runStateSync={ctx.runStateSync}
        onRetryRunStateSync={ctx.onRetryRunStateSync}
        onRefreshModels={ctx.onRefreshModels}
        validateParams={ctx.validateParams}
        hasAttributionBadge={Boolean(attribution)}
        disabled={ctx.disabled}
        onChangeNode={ctx.onChangeNode}
        onChooseUpload={ctx.onChooseUpload}
        {...(ctx.onOpenMedia ? { onOpenMedia: ctx.onOpenMedia } : {})}
        {...(ctx.onAnnotateNode ? { onAnnotateNode: ctx.onAnnotateNode } : {})}
        {...(ctx.onCropNode ? { onCropNode: ctx.onCropNode } : {})}
        flows={ctx.flows}
        documents={ctx.documents}
        canvasId={ctx.canvasId}
        {...(continuationPreview ? {
          continuationPreview, continuationBusy, onLocateNode: ctx.onLocateNode,
          continuationStart: missingContinuationStart(node.id, readNodeById, allEdges),
        } : {})}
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
      {node.data.nodeType === 'local_upload' && node.data.media && <UploadGallery nodeId={node.id} nodeTitle={node.data.title}
        versions={node.data.uploadHistory?.versions ?? [node.data.media]} selected={node.data.uploadHistory?.selected ?? 0}
        t={ctx.t} urlFor={ctx.urlFor} onSelect={ctx.selectUpload} />}
      {'mediaView' in node.data && <VersionGallery nodeId={node.id} nodeTitle={node.data.title}
        kind={node.data.nodeType === 'video_generation' ? 'video' : 'image'} mediaView={node.data.mediaView}
        t={ctx.t} urlFor={ctx.urlFor} onSelectOutput={selectOutput ? selectVersion : undefined} />}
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
