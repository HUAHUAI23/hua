import { assetNames, imageProducers, type AssetView } from '@hua/story-assets/types'
import { CanvasEdits } from './editor-draft.ts'
import { ExpandEditor } from './expanded-editor.tsx'
import { AssetNamesContext, PromptAssetsContext } from './asset-names.ts'
import { alignSelectionPositions, canAlignSelection, type NodeAlignMode } from './node-alignment.ts'
import { AudioPlayer, CloseButton, Field, FormDialog, TextInput } from '@hua/ui-kit/client'
import type { ModelBilling } from '@hua/ui-settings-models/client'
import { CanvasSettings, generationChoice } from './canvas-settings.tsx'
import { paramsForMedia } from '../model-media.ts'
import { SelectionRun } from './selection-run.tsx'
import { IconPlusOutlineRegular, IconRightUpOutlineRegular, IconTrashOutlineRegular, IconSpeakerOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Images } from './preview-host.ts'
import { AssetIcon, NodeAssetDialog, nodeMedia, type AssetActions } from './node-asset.tsx'
import { imageAnnotation, type ImageAnnotation } from '@hua/contracts'
import { ImageAnnotationDialog } from './image-annotation-dialog.tsx'
import { ImageCollageDialog, useCollage } from './image-collage.tsx'
import { ImageCropDialog, type ImageCropTarget } from './image-crop-dialog.tsx'
import { buildNodeVersionGallery, buildVersionViewerRequest } from './version-gallery-model.ts'
import { NodeHistoryRail } from './node-history.tsx'
import { hasDownstreamRunnableNodes } from './continuation.ts'
import { SLOT_DRAG_TYPE } from './media-slots.tsx'
import { assetUsage } from './asset-usage.ts'
import { withAssetReference } from './asset-reference.ts'
import { useMediaImport } from './media-import.ts'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import {
  ReactFlow,
  MiniMap,
  SelectionMode,
  applyEdgeChanges,
  applyNodeChanges,
  getNodesBounds,
  Position,
  ViewportPortal,
  useViewport,
  getViewportForBounds,
  type Connection,
  type EdgeChange,
  type IsValidConnection,
  type NodeChange,
  type OnConnectEnd,
  type ReactFlowInstance,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import type { PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { collectGroupRunIds } from '@hua/canvas'
import { placeNode, type CanvasAddLeaf, type CanvasAddNode } from '@hua/canvas-yjs/types'
import type { CanvasNode, EdgeInit, LocalUploadMedia, MediaSlotName, ModelKey, SelectedOutput } from '@hua/contracts'
import { newNodeId } from '@hua/ids'
import type { CanvasId, EdgeId, MediaObjectId, NodeId } from '@hua/ids'
import { AGENT_HIGHLIGHT_DURATION_MS, isAgentOrigin } from './agent-badge.tsx'
import { CanvasEdgeProvider, ConnectionPreview, canvasEdgeTypes } from './canvas-edges.tsx'
import {
  downstreamEdge,
  isCanvasEdgeIncompatible,
  layoutNodeHandles,
  resolveNodeHandles,
  validateConnectionAttempt,
  type CanvasFlowEdge,
  type ConnectionRejectionReason,
  type ConnectionValidationResult,
} from './connection-policy.ts'
import { collectDownstreamRunnablePlan } from './continuation.ts'
import type { CanvasDocumentBridge } from './document-ref-node.tsx'
import type {
  CanvasAnnotateImageInput,
  CanvasCollageInput,
  CanvasCollageResult,
  CollageHistory,
  CanvasCropImageInput,
  CanvasCropImageResult,
  CanvasFlowActions,
  CanvasFlowRunHandle,
  CanvasGroupKind,
  GroupModeResult,
  NodeHistoryItem,
  CanvasNodeRunStateUpdate,
  GenerationModelOption,
  ModelParamJsonValue,
  ModelParamValidationResult,
  ModelParamValue,
} from '../types.ts'
import {
  applyGroupDragChanges,
  canGroupSelection,
  groupDropTarget,
  groupSelectionTarget,
  GROUP_PADDING_BOTTOM,
  GROUP_PADDING_TOP,
  GROUP_PADDING_X,
  isGroupNodeType,
  projectGroupedGraph,
  visibleGroupBounds,
  type GroupLayoutMetrics,
} from './group-layout.ts'
import type { VideoInputChange, VideoInputMode } from '../video-input.ts'
import { isRunnableGroupMember } from './group-node.tsx'
import { CanvasNodeToolbar, RunSlot } from './node-toolbar.tsx'
import { Mirror, type Card, type Graph } from './mirror.ts'
import { extractCanvasNodeMentions, toCanvasNodeReferenceInsert } from './node-reference.tsx'
import {
  defaultMediaUrlFor,
  type CanvasMediaVariant,
  type CanvasNodeRuntimeState,
  type MediaChoice,
  type NodeUiRegistry,
  type RunStateSyncStatus,
} from './node-registry.ts'
import { buildNodeTypes, CanvasNodeProvider, createDefaultNodeUiRegistry, RegisteredNodeView } from './node-renderer.tsx'
import { createNodeRuntimeStore, isBusyRuntimeState } from './node-runtime.ts'
import { createNodeClipboard, createPendingNodeEditStore, flushClipboardEdits } from './pending-edits.ts'
import { synchronize, type Actions, type ConversationLocateTarget } from './sync.ts'
import { Overview } from './overview.tsx'
import { getFlowPerformancePolicy } from './flow-performance-policy.ts'
import { ViewportControls } from './viewport-controls.tsx'
import { nodeSize, nodeSizes } from './node-size.ts'
import css from './surface.module.css'

const emptyNames = assetNames([])

/** Host-backed bridge for loading generation models, editing nodes and running flows from the real canvas slot. */
export interface CanvasGenerationBridge {
  listPromptAssets?(canvasId: CanvasId): Promise<readonly AssetView[]>
  onAssetsChanged?(refresh: () => void): () => void
  listAssetImages?(canvasId: CanvasId): Promise<readonly MediaChoice[]>
  models(): Promise<readonly GenerationModelOption[]>
  quoteNode?(canvasId: CanvasId, nodeId: NodeId, signal: AbortSignal, predecessors?: readonly NodeId[]): Promise<{ amount: number; expiresAt: number }>
  reconcileParams?(
    model: ModelKey,
    params: Readonly<Record<string, ModelParamJsonValue>>,
  ): Promise<Record<string, ModelParamValue>>
  validateParams?(
    model: ModelKey,
    params: Readonly<Record<string, ModelParamJsonValue>>,
  ): Promise<ModelParamValidationResult>
  updateNode(
    canvasId: CanvasId,
    nodeId: NodeId,
    data: CanvasNode['data'],
    previousData?: CanvasNode['data'],
  ): Promise<number>
  assets?: AssetActions
  nodeHistory?: (canvasId: CanvasId, nodeId: NodeId) => Promise<NodeHistoryItem[]>
  selectUpload?: (canvasId: CanvasId, nodeId: NodeId, index: number) => Promise<void>
  replaceUpload?: (canvasId: CanvasId, nodeId: NodeId, media: LocalUploadMedia) => Promise<number>
  collageImages?: (request: CanvasCollageInput) => Promise<CanvasCollageResult>
  collageSources?: (request: { canvasId: CanvasId; nodeId: NodeId }) => Promise<CollageHistory | null>
  cropImage?: (request: CanvasCropImageInput) => Promise<CanvasCropImageResult>
  annotateImage?: (request: CanvasAnnotateImageInput) => Promise<CanvasCropImageResult & { visionModels: string[] }>
  changeGroupMode?(canvasId: CanvasId, groupId: NodeId, kind: CanvasGroupKind): Promise<GroupModeResult>
  groupNodes?(canvasId: CanvasId, nodeIds: readonly NodeId[], kind: CanvasGroupKind): Promise<number>
  ungroupNode?(canvasId: CanvasId, groupId: NodeId): Promise<number>
  connectEdge?(canvasId: CanvasId, edge: EdgeInit): Promise<number>
  changeVideoInput?(canvasId: CanvasId, nodeId: NodeId, change: VideoInputChange): Promise<number>
  disconnectEdge?(canvasId: CanvasId, edgeId: EdgeId): Promise<number>
  estimateNode?(canvasId: CanvasId, nodeId: NodeId, signal: AbortSignal): Promise<{ amount: number; currency: string }>
  runNode(canvasId: CanvasId, nodeId: NodeId): Promise<CanvasFlowRunHandle>
  runDownstream?(canvasId: CanvasId, nodeId: NodeId, until?: NodeId): Promise<CanvasFlowRunHandle>
  runGroup?(canvasId: CanvasId, groupId: NodeId, memberIds?: readonly NodeId[]): Promise<CanvasFlowRunHandle>
  retryNodeDownload?(canvasId: CanvasId, nodeId: NodeId, runId?: string): Promise<CanvasFlowRunHandle>
  retryNodeSave?(canvasId: CanvasId, nodeId: NodeId, runId?: string): Promise<CanvasNodeRunStateUpdate>
  cancelRun(runId: string): Promise<void>
  selectOutput?(canvasId: CanvasId, nodeId: NodeId, selected: SelectedOutput | null): Promise<void>
  nodeRunStates?(canvasId: CanvasId): Promise<readonly CanvasNodeRunStateUpdate[]>
  followRuns?(canvasId: CanvasId, signal: AbortSignal): AsyncIterable<CanvasNodeRunStateUpdate>
}

function SelectionBounds({ nodes }: { nodes: Card[] }) {
  const viewport = useViewport()
  const bounds = getNodesBounds(nodes)
  return <div className={css.selectionBounds} data-selection-bounds aria-hidden="true" style={{
    left: bounds.x * viewport.zoom + viewport.x - 18,
    top: bounds.y * viewport.zoom + viewport.y - 18,
    width: bounds.width * viewport.zoom + 36,
    height: bounds.height * viewport.zoom + 36,
  }} />
}

const mapStyle = { width: 260, height: 160, right: 'var(--viewport-right)', bottom: 'var(--map-bottom)', margin: 0 }

function miniMapColor(node: { selected?: boolean }) {
  return node.selected ? '#3779eb' : '#8497b6'
}

type Props = Pick<PropsRuntime<'hua.canvas.surface'>, 'canvasId' | 'conversationVisible' | 'onUndoChange' | 'onAssetLinks' | 'onTopicChange' | 'closeSettings' | 'focus'> & PropsLocale<'huaFlow'> & Partial<PropsRenderSlots<'hua.canvas.prompts'>> & {
  actions: Actions
  images: Images
  registry?: NodeUiRegistry
  billing?: ModelBilling | undefined
  generation?: CanvasGenerationBridge
  documents?: CanvasDocumentBridge
  models?: readonly GenerationModelOption[]
  flows?: CanvasFlowActions
  onChangeNode?: (id: NodeId, nextData: CanvasNode['data']) => void
  onGroupNodes?: (nodeIds: readonly NodeId[], kind: CanvasGroupKind) => Promise<void> | void
  onUngroupNode?: (groupId: NodeId) => Promise<void> | void
  onConnectEdge?: (edge: EdgeInit) => Promise<void> | void
  onDisconnectEdge?: (edgeId: EdgeId) => Promise<void> | void
  urlFor?: (id: MediaObjectId, variant?: CanvasMediaVariant) => string
  getRuntime?: (id: NodeId) => CanvasNodeRuntimeState | undefined
  subscribeRuntime?: (id: NodeId, listener: () => void) => () => void
}

interface HighlightStore {
  readonly isHighlighted: (id: string) => boolean
  readonly subscribe: (id: string, listener: () => void) => () => void
  replace(ids: Iterable<string>): void
  remove(ids: Iterable<string>): void
  clear(): void
}

function createHighlightStore(): HighlightStore {
  const active = new Set<string>()
  const listeners = new Map<string, Set<() => void>>()
  const notify = (changed: Iterable<string>) => {
    for (const id of changed) {
      const set = listeners.get(id)
      if (!set) continue
      for (const listener of set) listener()
    }
  }
  return {
    isHighlighted: id => active.has(id),
    subscribe(id, listener) {
      let set = listeners.get(id)
      if (!set) {
        set = new Set()
        listeners.set(id, set)
      }
      set.add(listener)
      return () => {
        set.delete(listener)
        if (!set.size) listeners.delete(id)
      }
    },
    replace(ids) {
      const next = new Set(ids)
      const changed = new Set<string>()
      for (const id of active) if (!next.has(id)) changed.add(id)
      for (const id of next) if (!active.has(id)) changed.add(id)
      if (!changed.size) return
      active.clear()
      for (const id of next) active.add(id)
      notify(changed)
    },
    remove(ids) {
      const changed: string[] = []
      for (const id of ids) {
        if (active.delete(id)) changed.push(id)
      }
      if (changed.length) notify(changed)
    },
    clear() {
      if (!active.size) return
      const changed = Array.from(active)
      active.clear()
      notify(changed)
    },
  }
}
const noopSubscribe = () => () => {}
const REVEAL_DURATION_MS = 300

/** Node kinds offered by the canvas add menu, in menu order. */
export const CANVAS_ADD_MENU_KINDS = ['image_generation', 'video_generation', 'local_upload', 'audio', 'text', 'node_group', 'flow_group'] as const
/** One entry of the canvas add menu. */
export type CanvasAddMenuKind = (typeof CANVAS_ADD_MENU_KINDS)[number]

interface ConnectionDrop {
  line: Pick<React.ComponentProps<typeof ConnectionPreview>, 'fromX' | 'fromY' | 'fromPosition' | 'toX' | 'toY'>
  sourceId: string
  previewId: NodeId
}

const ADD_MENU_WIDTH = 304
const ADD_MENU_MIN_WIDTH = 248
const ADD_MENU_MAX_HEIGHT = 432
const ADD_MENU_MARGIN = 12

function addMenuCopy(kind: CanvasAddMenuKind, t: PropsLocale<'huaFlow'>['t']): { readonly label: string; readonly hint: string } {
  switch (kind) {
    case 'image_generation': return { label: t('image'), hint: t('addImageHint') }
    case 'video_generation': return { label: t('addVideo'), hint: t('addVideoHint') }
    case 'audio': return { label: t('addAudio'), hint: t('addAudioHint') }
    case 'local_upload': return { label: t('addLocalUpload'), hint: t('addLocalUploadHint') }
    case 'text': return { label: t('addText'), hint: t('addTextHint') }
    case 'node_group': return { label: t('addNodeGroup'), hint: t('addNodeGroupHint') }
    case 'flow_group': return { label: t('addFlowGroup'), hint: t('addFlowGroupHint') }
  }
}

function AddMenuIcon({ kind }: { readonly kind: CanvasAddMenuKind }) {
  if (kind === 'audio') return <IconSpeakerOutlineRegular size={16} />
  const paths = (() => {
    switch (kind) {
      case 'image_generation': return <><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" /></>
      case 'video_generation': return <><rect x="2" y="6" width="14" height="12" rx="2" /><path d="m16 10 6-3v10l-6-3" /></>
      case 'local_upload': return <><path d="M12 15V3" /><path d="m7 8 5-5 5 5" /><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /></>
      case 'text': return <><path d="M4 7V4h16v3" /><path d="M9 20h6" /><path d="M12 4v16" /></>
      case 'node_group': return <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /><path d="M14 3h5a2 2 0 0 1 2 2v5" /><path d="M10 21H5a2 2 0 0 1-2-2v-5" /></>
      case 'flow_group': return <><rect x="3" y="3" width="6" height="6" rx="1" /><rect x="15" y="15" width="6" height="6" rx="1" /><path d="M9 6h4a2 2 0 0 1 2 2v7" /></>
    }
  })()
  return <svg className={css.addMenuIcon} viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths}</svg>
}

/**
 * Place the add menu at an anchor inside the canvas area, clamped to its margins.
 * @param anchor - preferred top-left corner relative to the canvas area.
 * @param area - canvas area size.
 * @returns menu geometry relative to the canvas area.
 */
export function addMenuLayout(
  anchor: { readonly x: number; readonly y: number },
  area: { readonly width: number; readonly height: number },
): { left: number; top: number; width: number; maxHeight: number } {
  const available = Math.max(0, area.width - ADD_MENU_MARGIN * 2)
  const width = available < ADD_MENU_MIN_WIDTH ? available : Math.min(ADD_MENU_WIDTH, available)
  const maxHeight = Math.min(ADD_MENU_MAX_HEIGHT, Math.max(0, area.height - ADD_MENU_MARGIN * 2))
  return {
    width, maxHeight,
    left: Math.min(Math.max(ADD_MENU_MARGIN, anchor.x), Math.max(ADD_MENU_MARGIN, area.width - width - ADD_MENU_MARGIN)),
    top: Math.min(Math.max(ADD_MENU_MARGIN, anchor.y), Math.max(ADD_MENU_MARGIN, area.height - maxHeight - ADD_MENU_MARGIN)),
  }
}

const NODE_CLIPBOARD_TYPE = 'application/x-hua-canvas-nodes'

// Replace any previous file synchronously during the copy gesture. The snapshot stays on the Host.
function markNodeClipboard() {
  const mark = (event: ClipboardEvent) => {
    event.preventDefault()
    event.stopPropagation()
    event.clipboardData?.setData(NODE_CLIPBOARD_TYPE, '1')
  }
  document.addEventListener('copy', mark, true)
  try {
    // The async clipboard API can finish after an immediate paste or a later external copy.
    /* oxlint-disable-next-line typescript/no-deprecated */
    if (typeof document.execCommand === 'function') document.execCommand('copy')
  } finally {
    document.removeEventListener('copy', mark, true)
  }
}

/** Whether a pointer event hit the empty pane rather than a node, edge, handle or overlay control. */
function isEmptyPaneTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('.react-flow__pane') !== null
    && target.closest('.react-flow__node, .react-flow__edge, .react-flow__handle, .react-flow__panel, button, input, textarea, select, [role="menu"]') === null
}

function slotTitleForRejection(slot: MediaSlotName, t: PropsLocale<'huaFlow'>['t']): string {
  switch (slot) {
    case 'inputImages': return t('slotInputImages')
    case 'firstFrame': return t('slotFirstFrame')
    case 'lastFrame': return t('slotLastFrame')
    case 'referenceImages': return t('slotReferenceImages')
    case 'referenceVideos': return t('slotReferenceVideos')
    case 'referenceAudios': return t('slotReferenceAudios')
  }
}

function formatConnectionRejection(
  result: Extract<ConnectionValidationResult, { valid: false }>,
  t: PropsLocale<'huaFlow'>['t'],
): string {
  switch (result.reason) {
    case 'self_loop':
      return t('connectionSelfLoop')
    case 'group_not_connectable':
      return t('connectionGroupUnsupported')
    case 'source_not_ready':
      return t('connectionSourceNotReady')
    case 'slot_limit_exceeded': {
      const limitText = result.limit !== undefined ? ` (${result.limit})` : ''
      return result.slot
        ? `${slotTitleForRejection(result.slot, t)}: ${t('connectionSlotLimit')}${limitText}`
        : `${t('connectionSlotLimit')}${limitText}`
    }
    case 'frames_full':
      return t('connectionFramesFull')
    case 'first_frame_taken':
      return t('connectionFirstFrameTaken')
    case 'select_one_output':
      return t('connectionSelectOutput')
    case 'cycle':
      return t('connectionCycle')
    case 'duplicate_edge':
      return t('connectionDuplicate')
    case 'missing_node':
    case 'type_mismatch':
      return t('connectionTypeMismatch')
  }
}

/** Render confirmed cards and keep gesture previews out of the mirror. */
export function Surface({
  canvasId,
  conversationVisible,
  onUndoChange,
  closeSettings,
  onAssetLinks,
  onTopicChange,
  focus,
  actions,
  registry: providedRegistry,
  generation,
  billing,
  documents,
  models,
  flows,
  onChangeNode,
  onGroupNodes,
  onUngroupNode,
  onConnectEdge,
  onDisconnectEdge,
  urlFor = defaultMediaUrlFor,
  getRuntime,
  subscribeRuntime,
  renderSlot,
  t,
}: Props) {
  const [fallbackRegistry] = useState(createDefaultNodeUiRegistry)
  const registry = providedRegistry ?? fallbackRegistry
  const registryVersion = useSyncExternalStore(
    useCallback(listener => registry.subscribe(listener), [registry]),
    () => registry.version,
    () => registry.version,
  )
  const nodeTypes = useMemo(() => {
    void registryVersion
    return {
      image_generation: RegisteredNodeView,
      ...buildNodeTypes(registry),
    }
  }, [registry, registryVersion])

  const [pendingSelection, setPendingSelection] = useState<{ nodeId: string; seq: number }>()
  const [draftPrompt, setDraftPrompt] = useState('')
  const draftAdd = useRef<HTMLButtonElement>(null)
  const [historyId, setHistoryId] = useState<NodeId>()
  const [marquee, setMarquee] = useState(false)
  const [hoveredUpload, setHoveredUpload] = useState<NodeId>()
  const [audio, setAudio] = useState<{ title: string; mediaId: MediaObjectId }>()
  const audioDialog = useRef<HTMLDialogElement>(null)
  const closeAudio = useCallback(() => { audioDialog.current?.close() }, [])
  useEffect(() => { if (audio) audioDialog.current?.showModal() }, [audio])
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const enterUpload = useCallback(() => { clearTimeout(hoverTimer.current) }, [])
  const leaveUpload = useCallback(() => {
    clearTimeout(hoverTimer.current)
    hoverTimer.current = setTimeout(() => { setHoveredUpload(undefined) }, 180)
  }, [])
  useEffect(() => () => { clearTimeout(hoverTimer.current) }, [])
  const replacement = useRef<HTMLInputElement>(null)
  const [runSlot, setRunSlot] = useState<HTMLSpanElement | null>(null)
  const [clipboard] = useState(createNodeClipboard)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => { setCopied(false) }, 1600)
    return () => { clearTimeout(timer) }
  }, [copied])
  const [removalSeq, setRemovalSeq] = useState<number>()
  const [addition, setAddition] = useState<{ nodeId: string; seq: number }>()
  const [addMenu, setAddMenu] = useState<{ left: number; top: number; width: number; maxHeight: number; x: number; y: number; toolbar: boolean; draft?: boolean; above?: boolean; drop?: ConnectionDrop }>()
  const addButton = useRef<HTMLButtonElement>(null)
  const [mirror, setMirror] = useState<Mirror>()
  const [graph, setGraph] = useState<Graph>()
  const [loadedModels, setLoadedModels] = useState<readonly GenerationModelOption[]>([])
  const [highlightStore] = useState(createHighlightStore)
  const [assetHighlights] = useState(createHighlightStore)
  const [editingStore] = useState(createHighlightStore)
  useEffect(() => actions.onAgentEdits?.(ids => { editingStore.replace(ids) }), [actions, editingStore])
  const [runtimeStore] = useState(createNodeRuntimeStore)
  const [pendingWrites, setPendingWrites] = useState(0)
  const pendingEdits = useMemo(() => createPendingNodeEditStore(actions.drafts?.get(canvasId)), [actions, canvasId])
  const [offline, setOffline] = useState(false)
  const [failed, setFailed] = useState(false)
  const [runStateSync, setRunStateSync] = useState<RunStateSyncStatus>(
    () => (generation?.nodeRunStates ? 'syncing' : 'ready'),
  )
  const runStateSyncRef = useRef<RunStateSyncStatus>(generation?.nodeRunStates ? 'syncing' : 'ready')
  const updateRunStateSync = useCallback((next: RunStateSyncStatus) => {
    runStateSyncRef.current = next
    setRunStateSync(next)
  }, [])
  const activeCanvasRef = useRef<CanvasId | undefined>(canvasId)
  const reconnectRuns = useRef<() => void>(() => {})
  const refreshModelsRef = useRef<() => void>(() => {})
  const handleRetryRunStateSync = useCallback(() => { reconnectRuns.current() }, [])
  const handleRefreshModels = useCallback(() => { refreshModelsRef.current() }, [])
  const [videoModes, setVideoModes] = useState<ReadonlyMap<NodeId, VideoInputMode>>(() => new Map())
  const [historyQueue, setHistoryQueue] = useState<('undo' | 'redo')[]>([])
  const [saving, setSaving] = useState(false)
  const [initial, setInitial] = useState({ x: 24, y: 80, zoom: 1 })
  const [small, setSmall] = useState(false)
  const [mapOpen, setMapOpen] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [rename, setRename] = useState<{ nodeId: NodeId; expectedTitle: string; title: string }>()
  const [assetTarget, setAssetTarget] = useState<{ kind: 'audio' | 'image' | 'video'; mediaId: MediaObjectId; title: string }>()
  const [annotationTarget, setAnnotationTarget] = useState<ImageCropTarget & { annotation?: ImageAnnotation | undefined }>()
  const [cropTarget, setCropTarget] = useState<ImageCropTarget>()
  const [savedMedia, setSavedMedia] = useState<ReadonlySet<MediaObjectId>>(new Set())
  const [contextMenu, setContextMenu] = useState<{ readonly node: Card; readonly x: number; readonly y: number } | null>(null)
  const [alignMenuOpen, setAlignMenuOpen] = useState(false)
  const [collapsedGroupIds, setCollapsedGroupIds] = useState<ReadonlySet<string>>(() => new Set())
  const [groupLayoutMetrics, setGroupLayoutMetrics] = useState<ReadonlyMap<string, GroupLayoutMetrics>>(() => new Map())
  const [referencing, setReferencing] = useState(false)
  const [rebuiltGroupId, setRebuiltGroupId] = useState<NodeId>()
  const [referenceFailed, setReferenceFailed] = useState(false)
  const [connectionHint, setConnectionHint] = useState<{
    readonly reason: ConnectionRejectionReason
    readonly message: string
    /** Offered when the target already opens on another image or shot. */
    readonly replace?: { readonly source: NodeId; readonly target: NodeId }
  } | null>(null)
  const flow = useRef<ReactFlowInstance<Card, CanvasFlowEdge> | null>(null)
  const [ready, setReady] = useState(false)
  const focusRef = useRef<Props['focus']>(focus)
  focusRef.current = focus
  const handled = useRef<Props['focus']>(undefined)
  const area = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const confirmed = useRef<Graph | null>(null)
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const reconnect = useRef<() => void>(() => {})
  useEffect(() => {
    activeCanvasRef.current = canvasId
    setHistoryQueue([])
    setCopied(false)
    setDraftPrompt('')
    setPendingSelection(undefined)
    setRebuiltGroupId(undefined)
    setRemovalSeq(undefined)
    setAddition(undefined)
    setAddMenu(undefined)
    setAssetTarget(undefined)
    setHoveredUpload(undefined)
    setAudio(undefined)
    setHistoryId(undefined)
    setSavedMedia(new Set())
    setCollapsedGroupIds(new Set())
    setGroupLayoutMetrics(new Map())
    const nextMirror = new Mirror(
      type => registry.get(type)?.defaultSize,
      node => {
        const definition = registry.get(node.data.nodeType)
        return definition ? definition.handles(node) : resolveNodeHandles(node)
      },
    )
    setMirror(nextMirror)
    let current: AbortController | undefined
    const clearHighlightTimer = () => {
      if (highlightTimer.current !== null) {
        clearTimeout(highlightTimer.current)
        highlightTimer.current = null
      }
    }
    const publish = (next: Graph) => {
      if (!confirmed.current && next.nodes.length > 100 && area.current) {
        const pendingFocus = focusRef.current
        const focusedNode = pendingFocus ? next.nodes.find(item => item.id === pendingFocus.nodeId) : undefined
        if (focusedNode) {
          const cx = focusedNode.position.x + (focusedNode.width ?? 0) / 2
          const cy = focusedNode.position.y + (focusedNode.height ?? 0) / 2
          const view = {
            x: area.current.clientWidth / 2 - cx,
            y: area.current.clientHeight / 2 - cy,
            zoom: 1,
          }
          setInitial(view)
          setZoom(1)
          setSmall(false)
        } else {
          const view = getViewportForBounds(getNodesBounds(next.nodes), area.current.clientWidth, area.current.clientHeight, 0.01, 1, 0.15)
          setInitial(view)
          setZoom(view.zoom)
          setSmall(view.zoom < 0.45)
        }
      }
      confirmed.current = next
      pendingEdits.reconcileSeq(nextMirror.seq)
      actions.changed(canvasId)
      if (!next.snapshot && next.changedNodeIds?.length) {
        const highlighted = next.highlightedNodeIds
          ?? (isAgentOrigin(next.origin) ? next.changedNodeIds : [])
        if (highlighted.length) {
          clearHighlightTimer()
          highlightStore.replace(highlighted)
          highlightTimer.current = setTimeout(() => {
            highlightStore.clear()
            highlightTimer.current = null
          }, AGENT_HIGHLIGHT_DURATION_MS)
        } else {
          highlightStore.remove(next.changedNodeIds)
        }
      }
      setGraph(old => {
        if (!old) return next
        const localNodes = new Map(old.nodes.filter(node => node.dragging || node.selected).map(node => [node.id, node]))
        const selectedEdgeIds = new Set(old.edges.filter(edge => edge.selected).map(edge => edge.id))
        if (!localNodes.size && !selectedEdgeIds.size) return next
        return {
          ...next,
          nodes: localNodes.size
            ? next.nodes.map(node => {
              const prior = localNodes.get(node.id)
              if (!prior) return node
              return prior.dragging ? { ...node, position: prior.position, dragging: true, selected: prior.selected === true }
                : { ...node, selected: true }
            })
            : next.nodes,
          edges: selectedEdgeIds.size
            ? next.edges.map(edge => (selectedEdgeIds.has(edge.id) ? { ...edge, selected: true } : edge))
            : next.edges,
        }
      })
    }
    reconnect.current = () => {
      current?.abort()
      current = new AbortController()
      void synchronize(actions, canvasId, nextMirror, current.signal, publish, setOffline)
    }
    const unsubscribe = actions.onReset(reconnect.current)
    reconnect.current()
    return () => {
      clipboard.clear()
      activeCanvasRef.current = undefined
      unsubscribe()
      clearHighlightTimer()
      highlightStore.clear()
      const drafts = pendingEdits.clear()
      if (drafts.size) actions.drafts?.set(canvasId, drafts)
      else actions.drafts?.delete(canvasId)
      current?.abort()
      nextMirror.dispose()
    }
  }, [canvasId, actions, registry, highlightStore, pendingEdits, clipboard])

  useEffect(() => {
    if (!generation || models) {
      refreshModelsRef.current = () => {}
      return
    }
    let disposed = false
    let requestId = 0
    const loadModels = () => {
      const currentRequest = ++requestId
      void generation.models()
        .then(list => {
          if (!disposed && currentRequest === requestId) setLoadedModels(list)
        })
        .catch(() => {})
    }
    refreshModelsRef.current = loadModels
    const unsubscribe = actions.onReset(loadModels)
    let previous = billing?.get()
    const stopBilling = billing?.subscribe(() => {
      const next = billing.get()
      if (next.sources.image !== previous?.sources.image || next.sources.video !== previous?.sources.video
        || next.vendorRevision !== previous?.vendorRevision) loadModels()
      previous = next
    })
    const onFocus = () => { loadModels() }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocus)
    }
    loadModels()
    return () => {
      disposed = true
      refreshModelsRef.current = () => {}
      stopBilling?.()
      unsubscribe()
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocus)
      }
    }
  }, [actions, billing, generation, models])

  useEffect(() => {
    if (!generation) {
      updateRunStateSync('ready')
      reconnectRuns.current = () => {}
      return
    }
    let controller: AbortController | undefined
    let syncEpoch = 0
    const applyUpdate = (
      update: CanvasNodeRunStateUpdate,
      source: 'snapshot' | 'live',
      epoch: number,
    ) => {
      runtimeStore.setRemote(
        update.nodeId,
        {
          runId: update.runId,
          status: update.status,
          ...(update.stale !== undefined ? { stale: update.stale } : {}),
          ...(update.staleReason && { staleReason: update.staleReason }),
          ...(update.createdAt !== undefined ? { createdAt: update.createdAt } : {}),
          ...(update.updatedAt !== undefined ? { updatedAt: update.updatedAt } : {}),
          ...(update.error !== undefined ? { error: update.error } : {}),
          ...(update.submission && { submission: update.submission }),
          ...(update.cloudDisplay && { cloudDisplay: update.cloudDisplay }),
          ...(update.modelDisplay && { modelDisplay: update.modelDisplay }),
          ...(update.byok && { byok: true }),
          ...(update.errorCode !== undefined ? { errorCode: update.errorCode } : {}),
          ...(update.groupProgress !== undefined ? { groupProgress: update.groupProgress } : {}),
        },
        { source, syncEpoch: epoch },
      )
    }
    const connect = () => {
      controller?.abort()
      const current = new AbortController()
      controller = current
      const epoch = ++syncEpoch
      if (generation.nodeRunStates) {
        updateRunStateSync('syncing')
        void generation.nodeRunStates(canvasId)
          .then(list => {
            if (current.signal.aborted) return
            for (const item of list) applyUpdate(item, 'snapshot', epoch)
            updateRunStateSync('ready')
          })
          .catch(() => {
            if (current.signal.aborted) return
            updateRunStateSync('failed')
          })
      } else {
        updateRunStateSync('ready')
      }
      if (generation.followRuns) {
        const stream = generation.followRuns(canvasId, current.signal)
        void (async () => {
          try {
            for await (const item of stream) {
              if (current.signal.aborted) break
              applyUpdate(item, 'live', epoch)
            }
          } catch {
            // Stream closed or disconnected; actions.onReset reconnects when the session recovers.
          }
        })()
      }
    }
    reconnectRuns.current = connect
    const unsubscribe = actions.onReset(connect)
    connect()
    return () => {
      reconnectRuns.current = () => {}
      unsubscribe()
      controller?.abort()
    }
  }, [actions, canvasId, generation, runtimeStore, updateRunStateSync])

  const locateConversation = useMemo(() => {
    const locate = actions.locateConversation
    if (!locate) return undefined
    return (target: Omit<ConversationLocateTarget, 'canvasId'>) => locate({ canvasId, ...target })
  }, [actions.locateConversation, canvasId])

  useEffect(() => {
    if (removalSeq === undefined) return
    const timer = setTimeout(() => { setRemovalSeq(undefined) }, 5000)
    return () => { clearTimeout(timer) }
  }, [removalSeq])

  const projectedGraph = useMemo(() => {
    if (!graph) return undefined
    const grouped = projectGroupedGraph(
      graph.nodes,
      graph.edges,
      collapsedGroupIds,
      groupLayoutMetrics,
    )
    if (!mirror) return grouped
    const currentNodes = mirror.listNodes().map(node => pendingEdits.mergeNode(node) ?? node)
    const activeModels = models ?? (generation ? loadedModels : undefined)
    return {
      ...grouped,
      edges: grouped.edges.map(flowEdge => {
        const rawEdge = flowEdge.data?.edge
        if (!rawEdge) return flowEdge
        const incompatible = isCanvasEdgeIncompatible(rawEdge, currentNodes, activeModels)
        if (!incompatible && !flowEdge.data?.incompatible) return flowEdge
        return {
          ...flowEdge,
          data: { ...flowEdge.data, edge: rawEdge, incompatible },
        }
      }),
    }
  }, [collapsedGroupIds, generation, graph, groupLayoutMetrics, loadedModels, mirror, models, pendingEdits])
  const projectedNodesRef = useRef<readonly Card[]>([])
  projectedNodesRef.current = projectedGraph?.nodes ?? []

  const selectNodes = useCallback((ids: ReadonlySet<string>) => {
    setGraph(current => current && {
      ...current, nodes: current.nodes.map(node => ({ ...node, selected: ids.has(node.id) })),
    })
  }, [])
  const closeContextMenu = useCallback(() => { setContextMenu(null); setAddMenu(undefined) }, [])
  const focusPane = useCallback(() => {
    closeContextMenu()
    area.current?.focus({ preventScroll: true })
  }, [closeContextMenu])

  useEffect(() => {
    if (!ready || !focus || handled.current === focus || !flow.current) return
    const node = graph?.nodes.find(item => item.id === focus.nodeId)
    if (!node) return
    handled.current = focus
    void flow.current.setCenter(node.position.x + (node.width ?? 0) / 2, node.position.y + (node.height ?? 0) / 2, { zoom: 1 })
    setZoom(1)
    setSmall(false)
    setGraph(current => current && {
      ...current, nodes: current.nodes.map(item => ({ ...item, selected: item.id === focus.nodeId })),
    })
  }, [focus, graph, ready])

  const handleGroupLayoutChange = useCallback((groupId: NodeId, metrics: GroupLayoutMetrics) => {
    const topInset = metrics.topInset !== undefined && metrics.topInset > GROUP_PADDING_TOP
      ? Math.ceil(metrics.topInset)
      : undefined
    const collapsedHeight = metrics.collapsedHeight !== undefined && metrics.collapsedHeight > 0
      ? Math.ceil(metrics.collapsedHeight)
      : undefined
    setGroupLayoutMetrics(prev => {
      const existing = prev.get(groupId)
      if (topInset === undefined && collapsedHeight === undefined) {
        if (!existing) return prev
        const next = new Map(prev)
        next.delete(groupId)
        return next
      }
      if (existing?.topInset === topInset && existing?.collapsedHeight === collapsedHeight) {
        return prev
      }
      const next = new Map(prev)
      next.set(groupId, {
        ...(topInset !== undefined ? { topInset } : {}),
        ...(collapsedHeight !== undefined ? { collapsedHeight } : {}),
      })
      return next
    })
  }, [])

  const toggleGroupCollapse = useCallback((groupId: NodeId) => {
    setCollapsedGroupIds(prev => {
      const next = new Set(prev)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      return next
    })
  }, [])

  const viewport = useCallback(() => {
    const rect = area.current?.getBoundingClientRect()
    if (!rect?.width || !rect.height || !flow.current) return
    const origin = flow.current.screenToFlowPosition({ x: rect.left, y: rect.top })
    const zoom = flow.current.getZoom()
    return { ...origin, width: rect.width / zoom, height: rect.height / zoom }
  }, [])
  const edit = useCallback(async (operation: Parameters<Actions['edit']>[1], submittedDraft?: string) => {
    setSaving(true)
    setFailed(false)
    try {
      if (typeof operation !== 'string' && operation.op === 'paste_nodes') {
        if (!await clipboard.current || activeCanvasRef.current !== canvasId) return false
        setCopied(false)
      }
      if (typeof operation !== 'string' && operation.op === 'duplicate_nodes') {
        await flushClipboardEdits(mirror?.listNodes() ?? [], operation.nodeIds, pendingEdits)
        if (activeCanvasRef.current !== canvasId) return false
      }
      if (typeof operation !== 'string' && (operation.op === 'duplicate_nodes' || operation.op === 'paste_nodes')) {
        const view = viewport()
        operation = { ...operation, ...(view && { viewport: view }), groupBounds: visibleGroupBounds(projectedNodesRef.current) }
      }
      const result = await actions.edit(canvasId, operation)
      if (!result.ok) throw new Error(result.error.message)
      if (activeCanvasRef.current !== canvasId || typeof operation === 'string') return true
      if (operation.op === 'remove_nodes' && typeof result.value === 'number') setRemovalSeq(result.value)
      if (typeof result.value === 'object') {
        setPendingSelection(result.value)
        if (submittedDraft) setDraftPrompt(current => current === submittedDraft ? '' : current)
        if (operation.op === 'add_image' || operation.op === 'add_node') setAddition(result.value)
      }
      if (operation.op === 'undo_add_image') setAddition(undefined)
      return true
    } catch {
      setFailed(true)
      if (confirmed.current) setGraph(confirmed.current)
      return false
    } finally {
      setSaving(false)
    }
  }, [actions, canvasId, mirror, pendingEdits, clipboard, viewport])
  const closeRename = useCallback(() => { setRename(undefined) }, [])
  const saveRename = useCallback(() => {
    if (rename) void edit({ op: 'rename_group', ...rename }).then(saved => { if (saved) closeRename() })
  }, [closeRename, edit, rename])
  const changeTitle = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const title = event.target.value
    setRename(current => current && { ...current, title })
  }, [])
  const changes = useCallback((items: NodeChange<Card>[]) => {
    const prevNodes = projectedNodesRef.current
    // Folded dimensions and member-derived frames belong only to the local projection.
    const applied = applyNodeChanges(items, [...(graph?.nodes ?? [])])
    const resizedIds = new Set<string>()
    for (const item of items) {
      if (item.type === 'dimensions' && item.dimensions) resizedIds.add(item.id)
    }
    const withMeasuredHandles = resizedIds.size
      ? applied.map(card => {
        const measured = card.measured
        if (!resizedIds.has(card.id) || !card.handles?.length || !measured?.width || !measured.height) {
          return card
        }
        return {
          ...card,
          handles: layoutNodeHandles(
            card.handles.map(handle => ({
              id: handle.id ?? '',
              type: handle.type,
              position: handle.position,
            })),
            measured.width,
            measured.height,
          ),
        }
      })
      : applied
    const { nodes: withDraggedGroups, movedPositions } = applyGroupDragChanges(prevNodes, withMeasuredHandles, items)
    const drags = items.filter((item): item is Extract<NodeChange<Card>, { type: 'position' }> =>
      item.type === 'position' && item.dragging !== undefined)
    const drag = drags.length === 1 ? drags[0] : undefined
    const card = drag && withDraggedGroups.find(node => node.id === drag.id)
    const previous = card && prevNodes.find(node => node.id === card.id)
    const target = card && previous && groupDropTarget({ ...previous, position: card.position }, prevNodes, collapsedGroupIds)
    const nodes = !drags.length ? withDraggedGroups : withDraggedGroups.map(node => {
      if (card?.dragging && node.id === target && css.groupDropTarget) return { ...node, className: css.groupDropTarget }
      if (node.className !== css.groupDropTarget) return node
      const { className: _className, ...rest } = node
      return rest
    })
    setGraph(old => (old ? { ...old, nodes } : old))
    for (const item of items) {
      if (item.type !== 'dimensions' || item.resizing !== false || !item.dimensions) continue
      const group = nodes.find(node => node.id === item.id)
      if (group && isGroupNodeType(group.data.nodeType)) {
        void edit({ op: 'resize_group', groupId: item.id, ...group.position, ...item.dimensions })
      }
    }
    if (!movedPositions.length) return
    if (target && previous.dragging) {
      void edit({ op: 'attach_to_group', groupId: target, nodeIds: [card.id], position: card.position })
    } else void edit({ op: 'move', positions: movedPositions })
  }, [edit, collapsedGroupIds, graph])
  const init = useCallback((instance: ReactFlowInstance<Card, CanvasFlowEdge>) => { flow.current = instance; setReady(true) }, [])
  const moved = useCallback((_: unknown, view: { zoom: number }) => {
    setSmall(view.zoom < 0.45)
  }, [])
  const [moving, setMoving] = useState(false)
  const stopped = useCallback((_: unknown, view: { zoom: number }) => {
    // React Flow can deliver a deferred pan or zoom end after unmount.
    if (activeCanvasRef.current !== canvasId) return
    setZoom(view.zoom)
    setMoving(false)
  }, [canvasId])
  const toggleMap = useCallback(() => { setMapOpen(open => !open) }, [])
  const increaseZoom = useCallback(() => { void flow.current?.zoomIn() }, [])
  const decreaseZoom = useCallback(() => { void flow.current?.zoomOut() }, [])
  const setScale = useCallback((value: number) => { void flow.current?.zoomTo(value) }, [])
  const fit = useCallback(() => {
    const targets = projectedNodesRef.current.filter(node => !node.hidden)
    if (!targets.length || !area.current) return
    const { clientWidth, clientHeight } = area.current
    const view = getViewportForBounds(getNodesBounds(targets), clientWidth, clientHeight, 0.01, 1, 0.15)
    void flow.current?.setViewport(view)
    setZoom(view.zoom)
    setSmall(view.zoom < 0.45)
  }, [])
  const getRunnableGroupMemberIds = useCallback(
    (groupId: NodeId): NodeId[] => {
      if (!mirror) return []
      if (mirror.getNode(groupId)?.data.nodeType === 'node_group') return collectGroupRunIds(mirror.listNodes(), groupId)
      return mirror.listNodes()
        .filter(node => node.frame.parentId === groupId && isRunnableGroupMember(node))
        .map(node => node.id)
    },
    [mirror],
  )
  const bridgeFlows = useMemo<CanvasFlowActions | undefined>(
    () => (generation ? {
      ...(generation.estimateNode && {
        estimate: generation.estimateNode.bind(generation, canvasId),
      }),
      run: async ({ nodeId }) => {
        const assertRunStateReady = (): void => {
          if (runStateSyncRef.current === 'syncing') {
            throw new Error('HUA_FLOW_STATE_SYNC_PENDING')
          }
          if (runStateSyncRef.current === 'failed') {
            throw new Error('HUA_FLOW_STATE_SYNC_FAILED')
          }
        }
        const checkSubmitGate = (): CanvasFlowRunHandle | undefined => {
          if (activeCanvasRef.current !== canvasId) {
            throw new Error('HUA_CANVAS_UNMOUNTED')
          }
          assertRunStateReady()
          const latestRemote = runtimeStore.getRemote(nodeId)
          if (isBusyRuntimeState(latestRemote)) {
            if (latestRemote?.runId) {
              return {
                id: latestRemote.runId,
                ...(latestRemote.createdAt !== undefined ? { createdAt: latestRemote.createdAt } : {}),
              }
            }
            throw new Error('HUA_FLOW_ALREADY_RUNNING')
          }
          if (latestRemote?.status === 'unknown' && !latestRemote.unknownConfirmed) {
            throw new Error('HUA_FLOW_UNKNOWN_CONFIRMATION_REQUIRED')
          }
          return undefined
        }
        assertRunStateReady()
        await pendingEdits.flush(nodeId)
        const preValidationHandle = checkSubmitGate()
        if (preValidationHandle) return preValidationHandle
        const latestNode = mirror ? pendingEdits.mergeNode(mirror.getNode(nodeId)) : undefined
        if (
          generation.validateParams
          && latestNode
          && (latestNode.data.nodeType === 'video_generation' || latestNode.data.nodeType === 'image_generation')
          && latestNode.data.model
        ) {
          const validation = await generation.validateParams(latestNode.data.model, latestNode.data.params)
          if (!validation.valid) {
            throw Object.assign(new Error('HUA_GEN_INVALID_CONFIG'), { code: 'HUA_GEN_INVALID_CONFIG' })
          }
        }
        const postValidationHandle = checkSubmitGate()
        if (postValidationHandle) return postValidationHandle
        pendingEdits.assertResolved(nodeId)
        return generation.runNode(canvasId, nodeId)
      },
      ...(generation.runDownstream ? {
        runDownstream: async ({ nodeId, until }) => {
          if (!generation.runDownstream) throw new Error('HUA_FLOW_UNAVAILABLE')
          if (activeCanvasRef.current !== canvasId) {
            throw new Error('HUA_CANVAS_UNMOUNTED')
          }
          if (runStateSyncRef.current === 'syncing') {
            throw new Error('HUA_FLOW_STATE_SYNC_PENDING')
          }
          if (runStateSyncRef.current === 'failed') {
            throw new Error('HUA_FLOW_STATE_SYNC_FAILED')
          }
          const latestRemote = runtimeStore.getRemote(nodeId)
          if (isBusyRuntimeState(latestRemote)) {
            if (latestRemote?.runId) {
              return {
                id: latestRemote.runId,
                ...(latestRemote.createdAt !== undefined ? { createdAt: latestRemote.createdAt } : {}),
              }
            }
            throw new Error('HUA_FLOW_ALREADY_RUNNING')
          }
          if (latestRemote?.status === 'unknown' && !latestRemote.unknownConfirmed) {
            throw new Error('HUA_FLOW_UNKNOWN_CONFIRMATION_REQUIRED')
          }
          if (mirror) {
            const plan = collectDownstreamRunnablePlan(nodeId, mirror.listNodes(), mirror.listEdges())
            await Promise.all(plan.order.map(memberId => pendingEdits.flush(memberId)))
            for (const memberId of plan.order) pendingEdits.assertResolved(memberId)
          } else {
            await pendingEdits.flush(nodeId)
          }
          if (activeCanvasRef.current !== canvasId) {
            throw new Error('HUA_CANVAS_UNMOUNTED')
          }
          return until ? generation.runDownstream(canvasId, nodeId, until) : generation.runDownstream(canvasId, nodeId)
        },
      } : {}),
      ...(generation.runGroup ? {
        runGroup: async ({ groupId, memberIds }) => {
          const members = () => memberIds ?? getRunnableGroupMemberIds(groupId)
          if (!generation.runGroup) throw new Error('HUA_FLOW_UNAVAILABLE')
          const checkGroupSubmitGate = (): CanvasFlowRunHandle | undefined => {
            if (activeCanvasRef.current !== canvasId) {
              throw new Error('HUA_CANVAS_UNMOUNTED')
            }
            if (runStateSyncRef.current === 'syncing') {
              throw new Error('HUA_FLOW_STATE_SYNC_PENDING')
            }
            if (runStateSyncRef.current === 'failed') {
              throw new Error('HUA_FLOW_STATE_SYNC_FAILED')
            }
            if (mirror) {
              const groupNode = mirror.getNode(groupId)
              if (!groupNode || (groupNode.data.nodeType !== 'flow_group' && groupNode.data.nodeType !== 'node_group')) {
                throw new Error('HUA_CANVAS_NODE_NOT_FOUND')
              }
            }
            const latestGroupRemote = runtimeStore.getRemote(groupId)
            if (isBusyRuntimeState(latestGroupRemote)) {
              if (latestGroupRemote?.runId) {
                return {
                  id: latestGroupRemote.runId,
                  ...(latestGroupRemote.createdAt !== undefined ? { createdAt: latestGroupRemote.createdAt } : {}),
                }
              }
              throw new Error('HUA_FLOW_ALREADY_RUNNING')
            }
            if (latestGroupRemote?.status === 'unknown' && !latestGroupRemote.unknownConfirmed && mirror?.getNode(groupId)?.data.nodeType !== 'node_group') {
              throw new Error('HUA_FLOW_UNKNOWN_CONFIRMATION_REQUIRED')
            }
            for (const memberId of members()) {
              const memberRemote = runtimeStore.getRemote(memberId)
              if (memberRemote?.status === 'unknown' && !memberRemote.unknownConfirmed) {
                throw new Error('HUA_FLOW_UNKNOWN_CONFIRMATION_REQUIRED')
              }
            }
            return undefined
          }
          const preFlushHandle = checkGroupSubmitGate()
          if (preFlushHandle) return preFlushHandle
          const flushed = new Set<NodeId>()
          while (true) {
            const toFlush = members().filter(memberId => !flushed.has(memberId))
            if (toFlush.length === 0) break
            for (const memberId of toFlush) flushed.add(memberId)
            await Promise.all(toFlush.map(memberId => pendingEdits.flush(memberId)))
          }
          const postFlushHandle = checkGroupSubmitGate()
          if (postFlushHandle) return postFlushHandle
          for (const memberId of flushed) pendingEdits.assertResolved(memberId)
          return memberIds
            ? generation.runGroup(canvasId, groupId, memberIds)
            : generation.runGroup(canvasId, groupId)
        },
      } : {}),
      retryDownload: async ({ nodeId, runId }) => {
        if (activeCanvasRef.current !== canvasId) {
          throw new Error('HUA_CANVAS_UNMOUNTED')
        }
        if (runStateSyncRef.current === 'syncing') {
          throw new Error('HUA_FLOW_STATE_SYNC_PENDING')
        }
        if (runStateSyncRef.current === 'failed') {
          throw new Error('HUA_FLOW_STATE_SYNC_FAILED')
        }
        if (!generation.retryNodeDownload) {
          throw Object.assign(
            new Error('HUA_TASK_DOWNLOAD_RECOVERY_UNAVAILABLE'),
            { code: 'HUA_TASK_DOWNLOAD_RECOVERY_UNAVAILABLE' },
          )
        }
        return generation.retryNodeDownload(canvasId, nodeId, runId)
      },
      retrySave: async ({ nodeId, runId }) => {
        if (activeCanvasRef.current !== canvasId) {
          throw new Error('HUA_CANVAS_UNMOUNTED')
        }
        if (runStateSyncRef.current === 'syncing') {
          throw new Error('HUA_FLOW_STATE_SYNC_PENDING')
        }
        if (runStateSyncRef.current === 'failed') {
          throw new Error('HUA_FLOW_STATE_SYNC_FAILED')
        }
        if (!generation.retryNodeSave) {
          throw Object.assign(
            new Error('HUA_FLOW_STORAGE_FAILED'),
            { code: 'HUA_FLOW_STORAGE_FAILED' },
          )
        }
        return generation.retryNodeSave(canvasId, nodeId, runId)
      },
      cancel: runId => generation.cancelRun(runId),
      ...(generation.selectOutput ? {
        selectOutput: ({ nodeId, selected }) => {
          if (!generation.selectOutput) throw new Error('HUA_FLOW_UNAVAILABLE')
          return generation.selectOutput(canvasId, nodeId, selected)
        },
      } : {}),
    } : undefined),
    [canvasId, generation, getRunnableGroupMemberIds, mirror, pendingEdits, runtimeStore],
  )
  const resolvedFlows = flows ?? bridgeFlows
  const effectiveFlows = useMemo(
    () => (resolvedFlows
      ? runtimeStore.wrapFlows(resolvedFlows, {
        getGroupRunnableMemberIds: getRunnableGroupMemberIds,
        confirmsThroughMembers: groupId => mirror?.getNode(groupId)?.data.nodeType === 'node_group',
        ...(getRuntime ? { getExternalRuntime: getRuntime } : {}),
      })
      : undefined),
    [getRunnableGroupMemberIds, getRuntime, mirror, resolvedFlows, runtimeStore],
  )
  const resolvedModels = models ?? (generation ? loadedModels : undefined)
  const effectiveGetNode = useCallback(
    (id: string) => (mirror ? pendingEdits.mergeNode(mirror.getNode(id)) : undefined),
    [mirror, pendingEdits],
  )
  const effectiveSubscribeNode = useCallback(
    (id: string, listener: () => void) => {
      const unsubMirror = mirror ? mirror.subscribeNode(id, listener) : undefined
      const unsubPending = pendingEdits.subscribe(id, listener)
      return () => {
        unsubMirror?.()
        unsubPending()
      }
    },
    [mirror, pendingEdits],
  )
  const handleBridgeNodeChange = useCallback(
    (id: NodeId, nextData: CanvasNode['data']) => {
      if (!generation) return
      setFailed(false)
      setPendingWrites(count => count + 1)
      void pendingEdits.submit(
        id,
        nextData,
        (data, confirmedData) => generation.updateNode(canvasId, id, data, confirmedData),
        () => mirror?.getNode(id)?.data,
        () => mirror?.seq ?? -1,
        () => { setFailed(true) },
        () => { setFailed(false) },
      ).finally(() => { setPendingWrites(count => count - 1) })
    },
    [canvasId, generation, mirror, pendingEdits],
  )
  const resolvedOnChangeNode = onChangeNode ?? (generation ? handleBridgeNodeChange : undefined)
  useEffect(() => {
    if (addition && mirror && mirror.seq > addition.seq) setAddition(undefined)
    if (!pendingSelection || !mirror || mirror.seq < pendingSelection.seq) return
    const target = graph?.nodes.find(node => node.id === pendingSelection.nodeId)
    if (!target && mirror.getNode(pendingSelection.nodeId)) return
    if (!target || target.selected) {
      setPendingSelection(undefined)
      return
    }
    setGraph(current => current && {
      ...current, nodes: current.nodes.map(item => ({ ...item, selected: item.id === target.id })),
    })
  }, [addition, graph, mirror, pendingSelection])

  const effectiveGetRuntime = useCallback(
    (id: NodeId) => runtimeStore.getMerged(id, getRuntime ? getRuntime(id) : undefined),
    [getRuntime, runtimeStore],
  )
  const effectiveSubscribeRuntime = useCallback(
    (id: NodeId, listener: () => void) => {
      const unsubLocal = runtimeStore.subscribe(id, listener)
      const unsubExternal = subscribeRuntime ? subscribeRuntime(id, listener) : undefined
      return () => {
        unsubLocal()
        unsubExternal?.()
      }
    },
    [runtimeStore, subscribeRuntime],
  )
  const bridgeReconcileParams = useMemo(() => {
    if (!generation?.reconcileParams) return undefined
    return (model: ModelKey, params: Readonly<Record<string, ModelParamJsonValue>>) => {
      if (!generation.reconcileParams) return Promise.reject(new Error('reconcileParams unavailable'))
      return generation.reconcileParams(model, params)
    }
  }, [generation])
  const bridgeValidateParams = useMemo(() => {
    if (!generation?.validateParams) return undefined
    return (model: ModelKey, params: Readonly<Record<string, ModelParamJsonValue>>) => {
      if (!generation.validateParams) return Promise.reject(new Error('validateParams unavailable'))
      return generation.validateParams(model, params)
    }
  }, [generation])
  const hasGroupAction = Boolean(onGroupNodes) || (generation?.groupNodes ? true : false)
  const hasUngroupAction = Boolean(onUngroupNode) || (generation?.ungroupNode ? true : false)
  const hasConnectAction = Boolean(onConnectEdge) || (generation?.connectEdge ? true : false)
  const hasDisconnectAction = Boolean(onDisconnectEdge) || (generation?.disconnectEdge ? true : false)

  const handleDisconnectEdge = useCallback(async (edgeId: EdgeId) => {
    if (saving || (!onDisconnectEdge && !generation?.disconnectEdge)) return
    setSaving(true)
    setFailed(false)
    try {
      if (onDisconnectEdge) {
        await onDisconnectEdge(edgeId)
      } else if (generation?.disconnectEdge) {
        await generation.disconnectEdge(canvasId, edgeId)
      }
      setConnectionHint(null)
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }, [canvasId, generation, onDisconnectEdge, saving])

  const changeVideoInput = useCallback(async (nodeId: NodeId, change: VideoInputChange) => {
    if (!generation?.changeVideoInput) return
    setSaving(true)
    setFailed(false)
    try {
      // The Host computes the change from the saved slots.
      await pendingEdits.flush(nodeId)
      await generation.changeVideoInput(canvasId, nodeId, change)
      setConnectionHint(null)
    } finally {
      setSaving(false)
    }
  }, [canvasId, generation, pendingEdits])

  const evaluateConnection = useCallback((source: string, target: string) => {
    const nodes = mirror ? mirror.listNodes().map(node => pendingEdits.mergeNode(node) ?? node) : []
    const targetId = nodes.find(node => node.id === target)?.id
    return validateConnectionAttempt({
      sourceId: source,
      targetId: target,
      nodes,
      edges: mirror ? mirror.listEdges() : [],
      models: resolvedModels,
      preferredMode: targetId && videoModes.get(targetId),
    })
  }, [mirror, pendingEdits, resolvedModels, videoModes])

  const isValidConnection = useCallback<IsValidConnection<CanvasFlowEdge>>(
    connection => evaluateConnection(connection.source, connection.target).valid,
    [evaluateConnection],
  )

  const handleConnectStart = useCallback(() => {
    setConnectionHint(null)
  }, [])

  const connectNodes = useCallback((source: string, target: string) => {
    if (saving || (!onConnectEdge && !generation?.connectEdge)) return
    const result = evaluateConnection(source, target)
    if (!result.valid) {
      const replace = result.reason === 'first_frame_taken' && generation?.changeVideoInput
        ? { source: mirror?.getNode(source)?.id, target: mirror?.getNode(target)?.id }
        : undefined
      setConnectionHint({
        reason: result.reason,
        message: formatConnectionRejection(result, t),
        ...(replace?.source && replace.target ? { replace: { source: replace.source, target: replace.target } } : {}),
      })
      return
    }
    setConnectionHint(null)
    setSaving(true)
    setFailed(false)
    void (async () => {
      try {
        if (onConnectEdge) {
          await onConnectEdge(result.edge)
        } else if (generation?.connectEdge) {
          await generation.connectEdge(canvasId, result.edge)
        }
      } catch {
        setFailed(true)
      } finally {
        setSaving(false)
      }
    })()
  }, [canvasId, evaluateConnection, generation, mirror, onConnectEdge, saving, t])

  const handleConnect = useCallback((connection: Connection) => {
    connectNodes(connection.source, connection.target)
  }, [connectNodes])

  const handleEdgesChange = useCallback((items: EdgeChange<CanvasFlowEdge>[]) => {
    const removedIds: EdgeId[] = []
    const nonRemoveChanges: EdgeChange<CanvasFlowEdge>[] = []
    for (const item of items) {
      if (item.type === 'remove') {
        const edge = mirror?.listEdges().find(entry => entry.id === item.id)
        if (edge) removedIds.push(edge.id)
      } else {
        nonRemoveChanges.push(item)
      }
    }
    if (nonRemoveChanges.length > 0) {
      setGraph(old => (old ? { ...old, edges: applyEdgeChanges(nonRemoveChanges, old.edges) } : old))
    }
    for (const edgeId of removedIds) {
      void handleDisconnectEdge(edgeId)
    }
  }, [handleDisconnectEdge, mirror])

  const handleGroupSelection = useCallback(async (cards: readonly Card[], kind: CanvasGroupKind) => {
    if (!cards.length || saving) return
    if (!onGroupNodes && !generation?.groupNodes) return
    setContextMenu(null)
    setSaving(true)
    setFailed(false)
    try {
      const ids = cards.map(card => card.data.nodeId)
      if (onGroupNodes) {
        await onGroupNodes(ids, kind)
      } else if (generation?.groupNodes) {
        await generation.groupNodes(canvasId, ids, kind)
      }
      const surface = area.current
      const instance = flow.current
      if (!surface || !instance || activeCanvasRef.current !== canvasId) return
      // The members can extend behind the conversation after a resize. Include the raised group header.
      const members = getNodesBounds([...cards])
      const header = GROUP_PADDING_TOP + 18
      const bounds = {
        x: members.x - GROUP_PADDING_X, y: members.y - header,
        width: members.width + GROUP_PADDING_X * 2, height: members.height + header + GROUP_PADDING_BOTTOM,
      }
      const view = instance.getViewport()
      const width = surface.clientWidth
      const height = (surface.querySelector('[data-canvas-selection-bar]')?.getBoundingClientRect().top
        ?? surface.getBoundingClientRect().bottom) - surface.getBoundingClientRect().top
      const left = bounds.x * view.zoom + view.x
      const top = bounds.y * view.zoom + view.y
      if (left < 0 || top < 0 || left + bounds.width * view.zoom > width || top + bounds.height * view.zoom > height) {
        void instance.setViewport(getViewportForBounds(bounds, width, height, 0.01, view.zoom, 0.08))
      }
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }, [canvasId, generation, onGroupNodes, saving])

  const handleUngroup = useCallback(async (groupId: NodeId) => {
    if (saving) return
    if (!onUngroupNode && !generation?.ungroupNode) return
    setContextMenu(null)
    setSaving(true)
    setFailed(false)
    try {
      if (onUngroupNode) {
        await onUngroupNode(groupId)
      } else if (generation?.ungroupNode) {
        await generation.ungroupNode(canvasId, groupId)
      }
      setCollapsedGroupIds(prev => {
        if (!prev.has(groupId)) return prev
        const next = new Set(prev)
        next.delete(groupId)
        return next
      })
      setGroupLayoutMetrics(prev => {
        if (!prev.has(groupId)) return prev
        const next = new Map(prev)
        next.delete(groupId)
        return next
      })
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }, [canvasId, generation, onUngroupNode, saving])

  const locateNode = useCallback((id: NodeId) => {
    selectNodes(new Set([id]))
    void flow.current?.fitView({ nodes: [{ id }], padding: 0.3, maxZoom: 1, duration: REVEAL_DURATION_MS })
  }, [selectNodes])
  const selectOutput = useCallback(async (id: NodeId, selected: SelectedOutput | null) => {
    const source = effectiveGetNode(id)?.data
    if (selected && source?.nodeType === 'image_generation'
      && source.mediaView.versions.find(v => v.taskId === selected.taskId)?.annotation
      && !window.confirm(t('markWarning'))) return
    if (effectiveFlows?.selectOutput) {
      await pendingEdits.flush(id)
      await effectiveFlows.selectOutput({ nodeId: id, selected })
      return
    }
    const data = effectiveGetNode(id)?.data
    if (!data || !('mediaView' in data) || !resolvedOnChangeNode) return
    const mediaView = selected ? { ...data.mediaView, selected } : { versions: data.mediaView.versions }
    resolvedOnChangeNode(id, { ...data, mediaView })
    await pendingEdits.flush(id)
  }, [effectiveFlows, effectiveGetNode, pendingEdits, resolvedOnChangeNode, t])
  const quoteNode = useMemo(() => {
    const quote = generation?.quoteNode?.bind(generation)
    if (!quote) return undefined
    return async (id: NodeId, signal: AbortSignal, predecessors?: readonly NodeId[]) => {
      await pendingEdits.flush(id)
      signal.throwIfAborted()
      return quote(canvasId, id, signal, predecessors)
    }
  }, [canvasId, generation, pendingEdits])
  const selectUpload = generation?.selectUpload
  const selectedNodes = useMemo(
    () => (projectedGraph?.nodes ?? []).filter(node => node.selected && !node.hidden),
    [projectedGraph],
  )
  const selectedId = selectedNodes.length === 1 ? selectedNodes[0]?.data.nodeId : undefined
  const subscribeSelectedNode = useCallback(
    (listener: () => void) => (selectedId ? effectiveSubscribeNode(selectedId, listener) : noopSubscribe()),
    [effectiveSubscribeNode, selectedId],
  )
  const getSelectedNode = useCallback(
    () => (selectedId ? effectiveGetNode(selectedId) : undefined),
    [effectiveGetNode, selectedId],
  )
  const selectedNode = useSyncExternalStore(subscribeSelectedNode, getSelectedNode, getSelectedNode)
  const SelectedComposer = selectedNode ? registry.get(selectedNode.data.nodeType)?.composer : undefined
  const selectedNodeId = selectedNode?.id
  const selectedTitle = selectedNode?.data.title
  useLayoutEffect(() => {
    onTopicChange?.(selectedNodeId && selectedTitle !== undefined ? {
      nodeId: selectedNodeId,
      reference: toCanvasNodeReferenceInsert({ nodeId: selectedNodeId, title: selectedTitle }),
      mentionedIn: draft => extractCanvasNodeMentions(draft).some(mention => mention.nodeId === selectedNodeId),
    } : undefined)
  }, [onTopicChange, selectedNodeId, selectedTitle])
  const changeSelectedVideoInput = useCallback(async (change: VideoInputChange) => {
    if (selectedNodeId) await changeVideoInput(selectedNodeId, change)
  }, [changeVideoInput, selectedNodeId])
  const preferVideoMode = useCallback((mode: VideoInputMode) => {
    if (selectedNodeId) setVideoModes(current => new Map(current).set(selectedNodeId, mode))
  }, [selectedNodeId])
  const subscribeSelectedRuntime = useCallback(
    (listener: () => void) => (selectedNodeId ? effectiveSubscribeRuntime(selectedNodeId, listener) : noopSubscribe()),
    [effectiveSubscribeRuntime, selectedNodeId],
  )
  const getSelectedRuntime = useCallback(
    () => (selectedNodeId ? effectiveGetRuntime(selectedNodeId) : undefined),
    [effectiveGetRuntime, selectedNodeId],
  )
  const selectedRuntime = useSyncExternalStore(subscribeSelectedRuntime, getSelectedRuntime, getSelectedRuntime)
  const handleComposerNodeChange = useCallback(
    (nextData: CanvasNode['data']) => {
      if (selectedNode && resolvedOnChangeNode) resolvedOnChangeNode(selectedNode.id, nextData)
    },
    [resolvedOnChangeNode, selectedNode],
  )
  const join = groupSelectionTarget(selectedNodes)
  const canGroupFlow = hasGroupAction && canGroupSelection(selectedNodes, 'flow_group', effectiveGetNode)
  const canGroupNode = hasGroupAction && canGroupSelection(selectedNodes, 'node_group', effectiveGetNode)
  useEffect(() => {
    setReferenceFailed(false)
    setAlignMenuOpen(false)
  }, [selectedNodes])

  useEffect(() => {
    if (!contextMenu && !addMenu) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (addMenu?.toolbar) (addMenu.draft ? draftAdd : addButton).current?.focus()
        else focusPane()
        setAddMenu(undefined)
        setContextMenu(null)
      }
    }
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) return
      setContextMenu(null)
      setAddMenu(undefined)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [addMenu, contextMenu])

  const sendNodesToAgent = useCallback(async (cards: readonly Card[]) => {
    const referenceNodes = actions.referenceNodes
    if (!referenceNodes || cards.length === 0 || referencing) return
    setContextMenu(null)
    setReferenceFailed(false)
    setReferencing(true)
    try {
      const result = await referenceNodes({
        canvasId,
        nodes: cards.map(card => ({
          nodeId: card.data.nodeId,
          title: card.data.title,
          nodeType: card.data.nodeType,
          reference: toCanvasNodeReferenceInsert({ nodeId: card.data.nodeId, title: card.data.title }),
        })),
      })
      if (!result.ok) setReferenceFailed(true)
    } catch {
      setReferenceFailed(true)
    } finally {
      setReferencing(false)
    }
  }, [actions.referenceNodes, canvasId, referencing])

  const openNodeContextMenu = useCallback((event: ReactMouseEvent, node: Card) => {
    event.preventDefault()
    const rect = area.current?.getBoundingClientRect()
    const rawX = rect ? event.clientX - rect.left : event.clientX
    const rawY = rect ? event.clientY - rect.top : event.clientY
    const maxX = rect ? Math.max(8, rect.width - 264) : rawX
    const maxY = rect ? Math.max(8, rect.height - 380) : rawY
    setContextMenu({
      node,
      x: Math.max(8, Math.min(rawX, maxX)),
      y: Math.max(8, Math.min(rawY, maxY)),
    })
  }, [])

  const openSelectionMenu = useCallback((event: ReactMouseEvent, cards: Card[]) => {
    if (cards[0]) openNodeContextMenu(event, cards[0])
  }, [openNodeContextMenu])

  const copyNodes = useCallback((cards: readonly Card[], duplicate: boolean) => {
    if (!cards.length) return
    focusPane()
    const nodeIds = cards.map(card => card.data.nodeId)
    if (duplicate) {
      void edit({
        op: 'duplicate_nodes',
        nodeIds,
      })
      return
    }
    markNodeClipboard()
    // An immediate paste must wait for the Host snapshot, even on a slow connection.
    setFailed(false)
    setCopied(false)
    const saved = flushClipboardEdits(mirror?.listNodes() ?? [], nodeIds, pendingEdits)
    const request = clipboard.copy(saved, async () => {
      const result = await actions.edit(canvasId, { op: 'copy_nodes', nodeIds })
      if (!result.ok) throw new Error(result.error.message)
    })
    void request.then(ok => {
      if (clipboard.current !== request) return
      if (ok) setCopied(true)
      else setFailed(true)
    })
  }, [actions, canvasId, clipboard, edit, focusPane, mirror, pendingEdits])

  function removableIds(cards: readonly Card[]) {
    return cards
      .filter(card => card.data.nodeType !== 'document_ref')
      .map(card => card.data.nodeId)
  }

  const removeNodes = useCallback((nodeIds: readonly string[]) => {
    if (!nodeIds.length) return
    focusPane()
    void edit({ op: 'remove_nodes', nodeIds })
  }, [focusPane, edit])

  const historyOpen = Boolean(historyId && historyId === selectedId)
  useEffect(() => { setHistoryId(undefined) }, [selectedId])
  const closeHistory = useCallback(() => { setHistoryId(undefined) }, [])
  const selectHistory = useCallback(async (selected: SelectedOutput | null, prompt?: string) => {
    if (!selectedNode || !('mediaView' in selectedNode.data)) return
    const { data, id } = selectedNode
    if (selected && prompt !== undefined && resolvedOnChangeNode) {
      resolvedOnChangeNode(id, { ...data, prompt, mediaView: { ...data.mediaView, selected } })
      await pendingEdits.flush(id)
    } else {
      await selectOutput(id, selected)
    }
  }, [selectedNode, selectOutput, pendingEdits, resolvedOnChangeNode])

  const contextIncludesSelection = Boolean(
    contextMenu && selectedNodes.length > 1 && selectedNodes.some(node => node.id === contextMenu.node.id),
  )
  const closeAsset = useCallback((success: boolean) => {
    if (success && assetTarget?.kind === 'image') setSavedMedia(current => new Set(current).add(assetTarget.mediaId))
    setAssetTarget(undefined)
    focusPane()
  }, [assetTarget, focusPane])
  const closeAnnotation = useCallback(() => { setAnnotationTarget(undefined) }, [])
  const openAnnotation = useCallback((nodeId: NodeId, mediaId: MediaObjectId, title: string) => {
    const data = effectiveGetNode(nodeId)?.data
    if (data) setAnnotationTarget({ nodeId, mediaId, title, annotation: imageAnnotation(data, mediaId) })
  }, [effectiveGetNode])
  const openCropTarget = useCallback((nodeId: NodeId, mediaId: MediaObjectId, title: string) => {
    setCropTarget({ nodeId, mediaId, title })
  }, [])
  const closeCropTarget = useCallback(() => {
    setCropTarget(undefined)
    focusPane()
  }, [focusPane])
  const rebuiltGroup = rebuiltGroupId && mirror?.getNode(rebuiltGroupId)
  const contextNode = contextMenu && !contextIncludesSelection ? effectiveGetNode(contextMenu.node.id) : undefined
  const media = contextNode && nodeMedia(contextNode)
  const saved = Boolean(media?.mediaId && savedMedia.has(media.mediaId))
  const contextTargetCards = contextMenu
    ? (contextIncludesSelection ? selectedNodes : [contextMenu.node])
    : []
  const contextRemoval = removableIds(contextTargetCards)
  const contextCopyable = contextTargetCards.length > 0
  const contextCanGroupFlow = hasGroupAction && canGroupSelection(contextTargetCards, 'flow_group', effectiveGetNode)
  const contextCanGroupNode = hasGroupAction && canGroupSelection(contextTargetCards, 'node_group', effectiveGetNode)
  const contextCanUngroup = Boolean(
    hasUngroupAction
    && contextMenu
    && !contextIncludesSelection
    && isGroupNodeType(contextMenu.node.data.nodeType),
  )
  const multiple = selectedNodes.length > 1
  const selectionIds = useMemo(() => selectedNodes.map(card => card.data.nodeId), [selectedNodes])
  const detachSelection = async () => {
    for (const node of selectedNodes) {
      if (activeCanvasRef.current !== canvasId) break
      if (node.data.parentId && !await edit({ op: 'detach', nodeId: node.data.nodeId })) break
    }
  }
  const showSelectionBar = !SelectedComposer && selectedNodes.length > 0 && Boolean(
    multiple || actions.referenceNodes || canGroupFlow || canGroupNode,
  )
  useLayoutEffect(() => {
    const surface = area.current
    if (!surface || typeof ResizeObserver === 'undefined') return
    const controls = surface.querySelector(`.${css.controls}`)
    const selection = surface.querySelector('[data-canvas-dock], [data-canvas-selection-bar]')
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        const height = entry.borderBoxSize[0]?.blockSize
        if (height !== undefined) {
          surface.style.setProperty(entry.target === controls ? '--controls-height' : '--selection-height', `${height}px`)
        }
      }
    })
    if (controls) observer.observe(controls, { box: 'border-box' })
    if (selection) observer.observe(selection, { box: 'border-box' })
    return () => {
      observer.disconnect()
      surface.style.removeProperty('--controls-height')
      surface.style.removeProperty('--selection-height')
    }
  }, [showSelectionBar, SelectedComposer, selectedNodeId])


  const visibleProjectedNodes = useMemo(
    () => (projectedGraph ? projectedGraph.nodes.filter(node => !node.hidden) : []),
    [projectedGraph],
  )
  const visibleProjectedEdges = useMemo(
    () => {
      if (!projectedGraph) return []
      const visibleIds = new Set(visibleProjectedNodes.map(node => node.id))
      return projectedGraph.edges.filter(edge => !edge.hidden && visibleIds.has(edge.source) && visibleIds.has(edge.target))
    },
    [projectedGraph, visibleProjectedNodes],
  )
  const performancePolicy = useMemo(
    () => (projectedGraph ? getFlowPerformancePolicy(projectedGraph) : { onlyRenderVisibleElements: true }),
    [projectedGraph],
  )
  // React Flow clears selection before the first marquee update. Keep the original ids until release.
  const marqueeBase = useRef<ReadonlySet<string> | null>(null)
  const startMarquee = useCallback((event: ReactMouseEvent) => {
    setMarquee(true)
    marqueeBase.current = event.metaKey || event.ctrlKey || event.shiftKey
      ? new Set(selectedNodes.map(node => node.id)) : null
  }, [selectedNodes])
  const finishMarquee = useCallback(() => {
    setMarquee(false)
    const base = marqueeBase.current
    marqueeBase.current = null
    if (base?.size) setGraph(current => current && {
      ...current, nodes: current.nodes.map(node => base.has(node.id) ? { ...node, selected: true } : node),
    })
    focusPane()
  }, [focusPane])
  const overview = small && visibleProjectedNodes.length > 100
  const onPaneClick = useCallback(() => {
    if (overview) selectNodes(new Set())
    focusPane()
  }, [overview, selectNodes, focusPane])
  const startMove = useCallback((event: MouseEvent | TouchEvent | null) => {
    closeContextMenu()
    // Programmatic reframing has no pointer event. Keep the composer interactive during it.
    if (event) setMoving(true)
  }, [closeContextMenu])
  const sendSelection = useCallback(() => { void sendNodesToAgent(selectedNodes) }, [selectedNodes, sendNodesToAgent])
  const [vocabulary, setVocabulary] = useState<{ id: CanvasId; names: ReturnType<typeof assetNames> | null; items: readonly AssetView[] }>()
  useEffect(() => {
    if (!generation?.listPromptAssets) return
    const load = generation.listPromptAssets.bind(generation)
    let revision = 0
    function refresh() {
      const request = ++revision
      void load(canvasId).then(items => {
        if (request === revision) setVocabulary({ id: canvasId, names: assetNames(items), items })
      }, () => {
        if (request === revision) setVocabulary({ id: canvasId, names: null, items: [] })
      })
    }
    const dispose = generation.onAssetsChanged?.(refresh)
    refresh()
    return () => {
      revision++
      dispose?.()
    }
  }, [canvasId, generation])
  const names = vocabulary?.id === canvasId ? vocabulary.names : undefined
  const promptAssets = generation?.listPromptAssets
    ? (vocabulary?.id === canvasId ? vocabulary.items : [])
    : undefined
  const loadAssets = useMemo(() => generation?.listAssetImages?.bind(generation, canvasId), [canvasId, generation])
  const setMediaUploading = useMemo(() => runtimeStore.setMediaUploading.bind(runtimeStore), [runtimeStore])
  const selectedOutputs = selectedNode && 'mediaView' in selectedNode.data
    ? selectedNode.data.mediaView.versions.length : 0
  const dockPassive = moving || marquee || selectedNodes.some(node => node.dragging)
  useLayoutEffect(() => {
    const surface = area.current
    const instance = flow.current
    if (!surface || !instance || !SelectedComposer || !selectedNodeId || historyOpen || typeof ResizeObserver === 'undefined') return
    const dock = surface.querySelector('[data-canvas-dock]')
    const card = surface.querySelector(`[data-node-id="${selectedNodeId}"]`)
    if (!dock || !card) return
    const strip = card.querySelector(`.${css.outputStrip}`)
    // Reframe on selection and layout changes only. Panning and zooming remain under user control.
    const observer = new ResizeObserver(() => {
      if (dock.querySelector(`.${css.promptConflict}`)) return
      const bounds = surface.getBoundingClientRect()
      const panel = dock.getBoundingClientRect()
      const box = card.getBoundingClientRect()
      if (!box.height || !box.width || !panel.height || bounds.width <= 16) return
      const height = Math.max(box.height, (strip?.getBoundingClientRect().bottom ?? box.bottom) - box.top)
      const clipped = box.left < bounds.left || box.right > bounds.right
      if (!clipped && (box.right < panel.left || box.left > panel.right)) return
      const bar = surface.querySelector('[data-node-toolbar]')?.getBoundingClientRect()
      const bottom = panel.top - 12
      const barBelow = bar && bar.top >= box.bottom
      if (!clipped && box.top + height <= bottom && (!barBelow || bar.bottom <= bottom) && box.top >= bounds.top) return
      const center = box.left - bounds.left + box.width / 2
      const top = bounds.top + (bar?.height ?? 0) + 22
      const space = bottom - top
      if (space < 1) return
      const view = instance.getViewport()
      const scale = Math.min(1, space / height, (bounds.width - 16) / box.width)
      // Keep the drop area beside the card free. Pan only as far as the outer handle needs.
      const inset = Math.min(bounds.width / 2, (box.width / 2 + 32 * view.zoom) * scale)
      const entry = surface.querySelector(`.${css.entry}`)?.getBoundingClientRect()
      const right = bar && entry?.width && barBelow
        ? Math.min(bounds.width - inset, entry.left - bounds.left - bar.width / 2 - 8)
        : bounds.width - inset
      const nextCenter = Math.max(inset, Math.min(center, right))
      const nextTop = Math.max(top, Math.min(box.top, bottom - height * scale))
      void instance.setViewport({
        zoom: view.zoom * scale,
        x: nextCenter - (center - view.x) * scale,
        y: nextTop - bounds.top - (box.top - bounds.top - view.y) * scale,
      })
    })
    observer.observe(surface)
    observer.observe(dock)
    observer.observe(card)
    if (strip) observer.observe(strip)
    return () => { observer.disconnect() }
  }, [SelectedComposer, selectedNodeId, historyOpen, ready, selectedOutputs])
  const blocked = offline || saving || !projectedGraph
  const preferences: React.ComponentProps<typeof CanvasSettings>['preferences'] = {
    defaults: graph?.generationDefaults ?? {},
    saving: saving || !graph,
    error: failed,
    update: (kind, choice) => { void edit({ op: 'set_generation_default', kind, choice: choice ?? null }) },
  }
  const { model: imageModel, params: imageParams } = useMemo(() => generationChoice('image', resolvedModels, preferences.defaults.image), [resolvedModels, preferences.defaults.image])
  const { model: videoModel, params: videoParams } = useMemo(() => generationChoice('video', resolvedModels, preferences.defaults.video), [resolvedModels, preferences.defaults.video])
  /** Flow-space point under a client coordinate, or a free spot near the left third of the view for toolbar creation. */
  const flowPoint = useCallback((clientX?: number, clientY?: number) => {
    const rect = area.current?.getBoundingClientRect()
    if (!rect || !flow.current) return
    const { w } = registry.get('image_generation')?.defaultSize ?? nodeSizes.image_generation
    // Keep the whole input hit area outside React Flow's 40px auto-pan zone when space allows.
    const clearance = (w / 2 + 18 + 36) * flow.current.getZoom() + 40
    const toolbarX = Math.min(rect.width / 2, Math.max(rect.width * 0.3, clearance))
    const center = flow.current.screenToFlowPosition({
      x: clientX ?? rect.left + toolbarX,
      y: clientY ?? rect.top + rect.height / 2,
    })
    return center
  }, [registry])
  const place = (node: CanvasAddNode, point: { x: number; y: number }, centered = true) => {
    const { w, h } = nodeSize(node, registry.get(node.nodeType)?.defaultSize)
    const x = centered ? point.x - w / 2 : point.x
    const y = centered ? point.y - h / 2 : point.y
    return placeNode({ x, y, width: w, height: h }, viewport(), projectedNodesRef.current)
  }
  const mediaImport = useMediaImport(canvasId, blocked, flowPoint, (media, point) => {
    const node = { nodeType: 'local_upload', title: media.name?.slice(0, 200) || t('addLocalUpload'), media } as const
    return edit({ op: 'add_node', node, ...place(node, point, false) })
  }, focusPane, registry.get('local_upload')?.defaultSize, (target, mediaId) => {
    const node = effectiveGetNode(target)
    if (!mirror || !node || !resolvedOnChangeNode) return 'mediaWriteFailed'
    const runtime = effectiveGetRuntime(node.id)
    if (runtime?.uploadingMedia || isBusyRuntimeState(runtime) || runStateSync !== 'ready') return 'referenceBusy'
    const continued = mirror.listEdges().some(edge => edge.target === node.id && edge.kind === 'continuation')
    const next = withAssetReference(node, mediaId, pendingEdits.mergeNodes(mirror.listNodes()), resolvedModels, continued)
    if (typeof next === 'string') return next
    resolvedOnChangeNode(node.id, next)
    if (next.nodeType === 'video_generation') setVideoModes(current => new Map(current).set(node.id, 'references'))
    return undefined
  })
  const dropImage = useRef(mediaImport.dropStoryImage)
  dropImage.current = mediaImport.dropStoryImage
  const target = selectedNode?.data.nodeType === 'image_generation' || selectedNode?.data.nodeType === 'video_generation'
    ? selectedNode.id : undefined
  const revision = mirror?.seq
  const usage = useMemo(() => {
    if (!onAssetLinks || !mirror) return undefined
    const nodes = pendingEdits.mergeNodes(mirror.listNodes())
    return { usage: assetUsage(nodes), imageProducer: imageProducers(nodes) }
  },
    [onAssetLinks, mirror, pendingEdits, revision, pendingWrites])
  useLayoutEffect(() => {
    if (!usage || !onAssetLinks) return
    onAssetLinks({
      canvasId, target, ...usage, highlight: ids => { assetHighlights.replace(ids) },
      attach: (id, mediaObjectId, name) => { void dropImage.current({ mediaObjectId, name }, undefined, id) },
    })
  }, [canvasId, onAssetLinks, usage, target, assetHighlights])
  useLayoutEffect(() => () => {
    assetHighlights.clear()
    onAssetLinks?.(undefined)
  }, [assetHighlights, canvasId, onAssetLinks])
  const disabled = blocked || mediaImport.state === 'uploading'
  const collage = useCollage(canvasId, selectionIds, effectiveGetNode, effectiveSubscribeNode,
    generation?.collageSources, Boolean(generation?.collageImages && !disabled))
  const openCollage = () => {
    // The dialog restores its opener. Canvas undo shortcuts exclude toolbar buttons.
    focusPane()
    collage.open()
  }
  const chooseUploadForNode = useCallback((targetId: NodeId) => {
    if (disabled || !generation?.replaceUpload || !replacement.current) return
    const target = effectiveGetNode(targetId)
    const kind = target?.data.nodeType === 'local_upload' ? target.data.media?.kind : undefined
    replacement.current.dataset.node = targetId
    replacement.current.accept = kind ? `${kind}/*` : 'image/*,video/*,audio/*'
    replacement.current.click()
  }, [disabled, effectiveGetNode, generation?.replaceUpload])
  const nodeContext = useMemo(
    () => (mirror ? {
      mirror,
      registry,
      billing, quoteNode,
      urlFor,
      t,
      models: resolvedModels,
      getNode: effectiveGetNode,
      listNodes: () => pendingEdits.mergeNodes(mirror.listNodes()),
      subscribeNode: effectiveSubscribeNode,
      getRuntime: effectiveGetRuntime,
      subscribeRuntime: effectiveSubscribeRuntime,
      flows: effectiveFlows,
      selectUpload: selectUpload && ((nodeId: NodeId, index: number) => {
        focusPane()
        const data = effectiveGetNode(nodeId)?.data
        if (data?.nodeType === 'local_upload' && data.uploadHistory?.annotations?.some(item => item.index === index)
          && !window.confirm(t('markWarning'))) return Promise.resolve()
        return selectUpload(canvasId, nodeId, index)
      }),
      selectOutput: effectiveFlows?.selectOutput || resolvedOnChangeNode ? selectOutput : undefined,
      disabled,
      onChangeNode: resolvedOnChangeNode,
      onChooseUpload: generation?.replaceUpload ? chooseUploadForNode : undefined,
      runStateSync,
      onRetryRunStateSync: generation?.nodeRunStates ? handleRetryRunStateSync : undefined,
      onRefreshModels: generation && !models ? handleRefreshModels : undefined,
      validateParams: bridgeValidateParams,
      editing: editingStore,
      assetHighlights,
      isHighlighted: highlightStore.isHighlighted,
      subscribeHighlight: highlightStore.subscribe,
      collapsedGroupIds,
      onToggleGroupCollapse: toggleGroupCollapse,
      onGroupLayoutChange: handleGroupLayoutChange,
      onLocateNode: locateNode,
      ...(hasUngroupAction ? { onUngroup: (groupId: NodeId) => { void handleUngroup(groupId) } } : {}),
      ...(locateConversation ? { onLocateConversation: locateConversation } : {}),
      ...(actions.openMedia ? { onOpenMedia: actions.openMedia } : {}),
      ...(generation?.annotateImage && !disabled ? { onAnnotateNode: openAnnotation } : {}),
      ...(generation?.cropImage && !disabled ? { onCropNode: openCropTarget } : {}),
      ...(documents ? { documents } : {}),
      canvasId,
    } : null),
    [mirror, registry, billing, quoteNode, urlFor, t, resolvedModels, pendingEdits, effectiveGetNode, effectiveSubscribeNode, effectiveGetRuntime, effectiveSubscribeRuntime, effectiveFlows, resolvedOnChangeNode, selectOutput, selectUpload, chooseUploadForNode, disabled, focusPane, runStateSync, generation, models, handleRetryRunStateSync, handleRefreshModels, bridgeValidateParams, highlightStore, assetHighlights, editingStore, collapsedGroupIds, toggleGroupCollapse, handleGroupLayoutChange, locateNode, hasUngroupAction, handleUngroup, locateConversation, actions.openMedia, openAnnotation, openCropTarget, documents, canvasId],
  )
  const canAlign = useMemo(
    () => multiple && canAlignSelection(selectedNodes, projectedGraph?.nodes ?? []),
    [multiple, projectedGraph?.nodes, selectedNodes],
  )
  const closeAlignMenu = useCallback(() => { setAlignMenuOpen(false) }, [])
  const handleAlignMenuSelect = useCallback((mode: string) => {
    setAlignMenuOpen(false)
    if (disabled) return
    const positions = alignSelectionPositions(selectedNodes, projectedGraph.nodes, mode as NodeAlignMode)
    if (positions.length > 0) void edit({ op: 'move', positions })
    focusPane()
  }, [disabled, edit, focusPane, projectedGraph, selectedNodes])

  const history = useCallback((operation: 'undo' | 'redo') => {
    focusPane()
    if (saving || historyQueue.length) setHistoryQueue(queue => [...queue, operation])
    else void edit(operation)
  }, [edit, focusPane, historyQueue.length, saving])
  const canUseHistory = !offline && !!projectedGraph && mediaImport.state !== 'uploading'
  useLayoutEffect(() => {
    if (!onUndoChange || !canUseHistory) return
    onUndoChange(() => { history('undo') })
    return () => { onUndoChange(undefined) }
  }, [canUseHistory, history, onUndoChange])

  // The mirror can show the edit before its RPC returns. Preserve shortcuts in that interval.
  useEffect(() => {
    const operation = historyQueue[0]
    if (!operation) return
    if (offline || failed) {
      setHistoryQueue([])
      return
    }
    if (disabled) return
    setHistoryQueue(queue => queue.slice(1))
    void edit(operation)
  }, [disabled, edit, failed, historyQueue, offline])

  const hoverNode = useCallback((_: ReactMouseEvent, card: Card) => {
    if (card.data.nodeType !== 'local_upload') return
    enterUpload()
    setHoveredUpload(card.data.nodeId)
  }, [enterUpload])
  const toolbarNode = hoveredUpload && !SelectedComposer ? effectiveGetNode(hoveredUpload) ?? selectedNode : selectedNode
  const toolbarMedia = toolbarNode && nodeMedia(toolbarNode)
  const detachNode = (nodeId: NodeId) => {
    focusPane()
    void edit({ op: 'detach', nodeId })
  }
  const toolbarActions = {
    enter: enterUpload, leave: leaveUpload, historyOpen,
    history: () => { setHistoryId(historyOpen ? undefined : selectedId) },
    detach: () => {
      if (toolbarNode) detachNode(toolbarNode.id)
    },
    fullscreen: () => {
      if (!toolbarMedia?.mediaId || !toolbarMedia.kind) return
      const { mediaId, kind, title } = toolbarMedia
      const editActions = (id: NodeId, image: MediaObjectId, name: string) => disabled ? {} : {
        ...(generation?.cropImage && { onCrop: () => { openCropTarget(id, image, name) } }),
        ...(generation?.annotateImage && { onAnnotate: () => { openAnnotation(id, image, name) } }),
      }
      const targetNodeId = toolbarNode?.id
      if (kind === 'audio') setAudio({ title, mediaId })
      else if (toolbarNode && 'mediaView' in toolbarNode.data && (toolbarNode.data.mediaView.versions.length > 1 || (toolbarNode.data.mediaView.versions[0]?.mediaIds.length ?? 0) > 1)) {
        const { items, effectiveKey } = buildNodeVersionGallery(toolbarNode.data.mediaView, kind)
        const request = buildVersionViewerRequest(items, items.findIndex(item => item.key === effectiveKey), title, urlFor)
        actions.openMedia?.(targetNodeId ? {
          ...request,
          items: request.items.map(viewerItem => {
            const itemMediaId = viewerItem.mediaId
            return viewerItem.kind === 'image' && itemMediaId
              ? { ...viewerItem, ...editActions(targetNodeId, itemMediaId, viewerItem.title ?? title) }
              : viewerItem
          }),
        } : request)
      } else actions.openMedia?.({ source: 'canvas', items: [{ mediaId, title, kind,
        ...(kind === 'video' && { posterSrc: urlFor(mediaId, 'poster') }),
        ...(kind === 'image' && targetNodeId && editActions(targetNodeId, mediaId, title)) }], index: 0 })
    },
    annotate: (() => {
      const id = toolbarMedia?.kind === 'image' ? toolbarMedia.mediaId : undefined
      if (!generation?.annotateImage || !toolbarNode || !toolbarMedia || !id) return undefined
      return () => { openAnnotation(toolbarNode.id, id, toolbarMedia.title) }
    })(),
    crop: (() => {
      const cropMediaId = toolbarMedia?.kind === 'image' ? toolbarMedia.mediaId : undefined
      if (!generation?.cropImage || !toolbarNode || !toolbarMedia || !cropMediaId) return undefined
      const cropNodeId = toolbarNode.id
      const cropTitle = toolbarMedia.title
      return () => { openCropTarget(cropNodeId, cropMediaId, cropTitle) }
    })(),
    replace: () => {
      if (toolbarNode) chooseUploadForNode(toolbarNode.id)
    },
    save: () => {
      if (toolbarMedia?.mediaId && toolbarMedia.kind) setAssetTarget({ kind: toolbarMedia.kind, mediaId: toolbarMedia.mediaId, title: toolbarMedia.title })
    },
    saved: Boolean(toolbarMedia?.mediaId && savedMedia.has(toolbarMedia.mediaId)),
    canSave: Boolean(generation?.assets && toolbarMedia?.mediaId),
  }
  const groupActions = {
    fit: () => {
      if (!selectedId) return
      if (collapsedGroupIds.has(selectedId)) toggleGroupCollapse(selectedId)
      requestAnimationFrame(() => { void flow.current?.fitView({ nodes: [{ id: selectedId }], padding: 0.2, maxZoom: 1 }) })
    },
    changeMode: (kind: CanvasGroupKind) => {
      if (!selectedId || disabled || !generation?.changeGroupMode) return
      setSaving(true)
      setFailed(false)
      void generation.changeGroupMode(canvasId, selectedId, kind).then(result => {
        if (activeCanvasRef.current !== canvasId) return
        setPendingSelection(result)
        setRebuiltGroupId(result.nodeId)
      }, () => { setFailed(true) }).finally(() => { setSaving(false) })
    },
  }
  const encodedDraft = (names ?? emptyNames).encode(draftPrompt)
  const needsNames = Boolean(generation?.listPromptAssets && !names && draftPrompt.includes('@'))
  const draftBlocked = needsNames || encodedDraft.choices.length > 0
  const addLeaf = useCallback((
    kind: Exclude<CanvasAddLeaf['nodeType'], 'local_upload'>, edge?: EdgeInit,
  ): CanvasAddLeaf => {
    if (kind === 'text') return { nodeType: kind, title: t('addText') }
    const image = kind === 'image_generation'
    const model = image ? imageModel : videoModel
    const defaults = image ? imageParams : videoParams
    const params = model && defaults && paramsForMedia(
      edge?.kind === 'media' ? edge : { mediaSlots: {} }, model, defaults, edge?.kind === 'continuation',
    )
    return {
      nodeType: kind, title: image ? t('image') : t('addVideo'),
      ...(model && { model: model.key }), ...(params && { params }),
    }
  }, [imageModel, imageParams, t, videoModel, videoParams])
  const createImage = (point = flowPoint(), fromDraft = false) => {
    if (!point || disabled || (fromDraft && draftBlocked)) return
    const node = { ...addLeaf('image_generation'), ...(fromDraft && { prompt: encodedDraft.text }) }
    setAddMenu(undefined)
    area.current?.focus({ preventScroll: true })
    void edit({
      op: 'add_node',
      node,
      ...place(node, point),
    }, fromDraft ? draftPrompt : undefined)
  }
  const edgeForDrop = useCallback((drop: ConnectionDrop, kind: CanvasAddMenuKind) => {
    if (!mirror || (kind !== 'image_generation' && kind !== 'video_generation')) return
    const model = kind === 'image_generation' ? imageModel : videoModel
    return downstreamEdge({
      sourceId: drop.sourceId,
      nodes: mirror.listNodes().map(node => pendingEdits.mergeNode(node) ?? node),
      edges: mirror.listEdges(), models: resolvedModels,
    }, {
      id: drop.previewId, createdBy: 'person', frame: { position: { x: 0, y: 0 } },
      data: {
        nodeType: kind, title: addLeaf(kind).title, prompt: '', params: {}, mediaSlots: {}, mediaView: { versions: [] },
        ...(model && { model: model.key }),
      },
    })
  }, [addLeaf, imageModel, mirror, pendingEdits, resolvedModels, videoModel])
  const dropTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => {
    window.clearTimeout(dropTimer.current)
  }, [canvasId])
  const handleConnectEnd = useCallback<OnConnectEnd>((event, state) => {
    if (disabled || !state.from || !state.fromPosition || !state.fromNode || !state.fromHandle || state.isValid) return
    const client = 'changedTouches' in event ? event.changedTouches[0] : event
    const rect = area.current?.getBoundingClientRect()
    if (!client || !rect) return
    const { clientX, clientY } = client
    const hit = document.elementFromPoint(clientX, clientY)
    if (!hit || !area.current?.contains(hit)) return
    // A release anywhere on a node connects to it. React Flow itself only accepts a handle.
    const over = hit.closest<HTMLElement>('.react-flow__node')?.dataset.id ?? state.toNode?.id
    if (over) {
      if (over === state.fromNode.id) return
      if (state.fromHandle.type === 'source') connectNodes(state.fromNode.id, over)
      else connectNodes(over, state.fromNode.id)
      return
    }
    if (state.fromHandle.type !== 'source' || !isEmptyPaneTarget(hit)) return
    const point = flowPoint(clientX, clientY)
    if (!point) return
    const line = {
      fromX: state.from.x, fromY: state.from.y, fromPosition: state.fromPosition,
      toX: point.x, toY: point.y,
    }
    const drop = { line, sourceId: state.fromNode.id, previewId: newNodeId() }
    if (!CANVAS_ADD_MENU_KINDS.some(kind => edgeForDrop(drop, kind))) return
    const layout = addMenuLayout({ x: clientX - rect.left, y: clientY - rect.top }, rect)
    const anchorY = clientY - rect.top
    const above = anchorY > rect.height / 2
    const available = above ? anchorY : rect.height - anchorY
    // Let React Flow finish the release gesture before the menu takes focus.
    window.clearTimeout(dropTimer.current)
    dropTimer.current = window.setTimeout(() => {
      setContextMenu(null)
      setConnectionHint(null)
      setAddMenu({
        ...point, ...layout, top: anchorY, above, maxHeight: Math.min(layout.maxHeight, available - ADD_MENU_MARGIN),
        toolbar: false, drop,
      })
    }, 0)
  }, [connectNodes, disabled, edgeForDrop, flowPoint, mirror])
  const createFromMenu = (kind: CanvasAddMenuKind, point: NonNullable<typeof addMenu>) => {
    if (disabled) return
    if (kind === 'local_upload' || kind === 'audio') {
      mediaImport.choose(point, kind === 'audio')
      return
    }
    if (kind === 'image_generation' && !point.drop) {
      createImage(point.toolbar ? { ...point, y: point.y - 80 / zoom } : point, point.draft)
      return
    }
    const edge = point.drop && edgeForDrop(point.drop, kind)
    setAddMenu(undefined)
    area.current?.focus({ preventScroll: true })
    if (point.drop && !edge) return
    const incoming = edge && (edge.kind === 'media'
      ? { kind: edge.kind, source: edge.source, targetSlot: edge.targetSlot }
      : { kind: edge.kind, source: edge.source })
    const node: CanvasAddNode = kind === 'flow_group' || kind === 'node_group'
      ? { nodeType: kind, title: kind === 'flow_group' ? t('addFlowGroup') : t('addNodeGroup') }
      : addLeaf(kind, edge)
    const centerY = point.toolbar && kind === 'video_generation' ? point.y - 80 / zoom : point.y
    void edit({
      op: 'add_node',
      node,
      ...place(node, { x: point.x, y: centerY }),
      ...(incoming && { incoming }),
    })
  }
  const openAddMenu = useCallback((event: ReactMouseEvent | MouseEvent) => {
    const draft = event.currentTarget === draftAdd.current
    const toolbar = draft || event.currentTarget === addButton.current
    event.preventDefault()
    const rect = area.current?.getBoundingClientRect()
    const point = toolbar ? flowPoint() : flowPoint(event.clientX, event.clientY)
    if (!rect || !point || disabled) return
    const button = toolbar ? (draft ? draftAdd : addButton).current?.getBoundingClientRect() : undefined
    const anchor = button
      ? { x: button.left - rect.left, y: button.bottom - rect.top + 6 }
      : { x: event.clientX - rect.left, y: event.clientY - rect.top }
    setContextMenu(null)
    const layout = addMenuLayout(anchor, rect)
    if (toolbar && button) {
      layout.top = button.top - rect.top - 12
      layout.maxHeight = Math.min(layout.maxHeight, layout.top - ADD_MENU_MARGIN)
    }
    setAddMenu({ ...point, ...layout, toolbar, draft, above: toolbar })
  }, [disabled, flowPoint])
  const openAddMenuOnPane = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!isEmptyPaneTarget(event.target)) return
    openAddMenu(event)
  }, [openAddMenu])
  const addMenuItems = useRef<(HTMLButtonElement | null)[]>([])
  const moveAddMenuFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = addMenuItems.current.filter((item): item is HTMLButtonElement => item !== null)
    if (!items.length) return
    const current = items.findIndex(item => item === document.activeElement)
    const last = items.length - 1
    const next = event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey) ? (current >= last ? 0 : current + 1)
      : event.key === 'ArrowUp' || event.key === 'Tab' ? (current <= 0 ? last : current - 1)
      : event.key === 'Home' ? 0
      : event.key === 'End' ? last
      : undefined
    if (next === undefined) return
    event.preventDefault()
    items[next]?.focus()
  }
  const focusedEdges = useMemo(() => {
    const ids = new Set<string>(selectedNodes.map(node => node.id))
    return new Set(projectedGraph?.edges.filter(edge => edge.selected || ids.has(edge.source) || ids.has(edge.target)).map(edge => edge.id))
  }, [projectedGraph, selectedNodes])
  const edgeContext = useMemo(
    () => ({
      t,
      disabled,
      focusedEdges,
      ...(hasDisconnectAction ? { onDisconnect: (edgeId: EdgeId) => { void handleDisconnectEdge(edgeId) } } : {}),
    }),
    [disabled, focusedEdges, handleDisconnectEdge, hasDisconnectAction, t],
  )
  const showDraft = !conversationVisible && !selectedNodes.length && resolvedOnChangeNode && !overview
  const syncStatus = offline ? 'disconnected' : failed ? 'unsaved' : saving || pendingWrites > 0 || !ready ? 'syncing' : 'synced'
  const mapBounds = mapOpen && overview ? getNodesBounds(visibleProjectedNodes) : undefined
  function hasOpenModal() {
    return document.querySelector('dialog[open], [aria-modal="true"]') !== null
  }
  function ownsShortcut(target: EventTarget | null) {
    return target instanceof Element && area.current?.contains(target) && !hasOpenModal() &&
      !target.closest('input, textarea, select, button, [contenteditable], [role="textbox"], [role="dialog"], [data-canvas-dock], .react-flow__handle, .react-flow__panel')
  }
  return <div className={css.surface} data-canvas-surface="true" ref={area} tabIndex={-1} {...mediaImport.handlers}
    onFocusCapture={event => {
      const id = event.target.closest<HTMLElement>('.react-flow__node-local_upload')?.dataset.id
      if (id) {
        enterUpload()
        setHoveredUpload(effectiveGetNode(id)?.id)
      }
    }}
    onBlurCapture={event => {
      if (event.target.closest('.react-flow__node-local_upload')) leaveUpload()
    }}
    onDragOver={event => {
      if (!event.dataTransfer.types.includes(SLOT_DRAG_TYPE)) return mediaImport.handlers.onDragOver?.(event)
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
    }}
    onDrop={event => {
      if (!event.dataTransfer.types.includes(SLOT_DRAG_TYPE)) return mediaImport.handlers.onDrop?.(event)
      event.preventDefault()
    }}
    onDoubleClick={disabled || !ready ? undefined : openAddMenuOnPane}
    onPaste={event => {
      if (event.clipboardData.files.length || event.clipboardData.types.includes('Files')) {
        mediaImport.handlers.onPaste?.(event)
        return
      }
      if (event.clipboardData.types.length && !event.clipboardData.types.includes(NODE_CLIPBOARD_TYPE)) return
      // Chromium can dispatch paste to the last text caret after focus has returned to the canvas.
      const focusTarget = area.current?.contains(document.activeElement) ? document.activeElement : event.target
      if (disabled || event.defaultPrevented || !clipboard.current || !ownsShortcut(focusTarget)) return
      event.preventDefault()
      event.stopPropagation()
      void edit({ op: 'paste_nodes' })
    }}
    onKeyDown={event => {
      if (closeSettings || offline || !projectedGraph || mediaImport.state === 'uploading' || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey) return
      const key = event.key.toLowerCase()
      const modifier = event.ctrlKey || event.metaKey
      const desktop = 'dshDesktop' in globalThis
      const redo = (modifier && event.shiftKey && key === 'z') || (desktop && event.ctrlKey && key === 'y')
      if (redo || (modifier && key === 'z')) {
        if (!ownsShortcut(event.target)) return
        event.preventDefault()
        event.stopPropagation()
        history(redo ? 'redo' : 'undo')
        return
      }
      if (saving) return
      if (key === 'escape' && historyOpen && !contextMenu && !addMenu && !hasOpenModal()) {
        event.preventDefault()
        closeHistory()
        return
      }
      if (key === 'escape' && !contextMenu && !addMenu && ownsShortcut(event.target) && selectedNodes.length) {
        event.preventDefault()
        event.stopPropagation()
        selectNodes(new Set())
        focusPane()
        return
      }
      const remove = !modifier && (key === 'backspace' || key === 'delete')
      const selectAll = modifier && key === 'a'
      const fitView = !modifier && event.shiftKey && key === 'f'
      const zoomIn = (modifier || !desktop) && (key === '+' || key === '=')
      const zoomOut = (modifier || !desktop) && (key === '-' || key === '_')
      const duplicate = key === 'd' && (modifier ? !event.shiftKey : !desktop && event.shiftKey)
      const copy = (duplicate || (modifier && !event.shiftKey && key === 'c')) && selectedNodes.length > 0
      if (copy && key === 'c' && window.getSelection()?.type === 'Range') return
      if (!fitView && !zoomIn && !zoomOut && !copy && !remove && !selectAll) return
      if (!ownsShortcut(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      if (fitView) { fit(); return }
      if (zoomIn) { increaseZoom(); return }
      if (zoomOut) { decreaseZoom(); return }
      if (copy) {
        if (!event.repeat) copyNodes(selectedNodes, duplicate)
        return
      }
      if (remove) {
        if (!event.repeat) removeNodes(removableIds(selectedNodes))
        return
      }
      focusPane()
      selectNodes(new Set(visibleProjectedNodes.map(node => node.id)))
    }}>
    <input hidden type="file" multiple ref={mediaImport.picker} onChange={event => {
      const files = Array.from(event.currentTarget.files ?? [])
      event.currentTarget.value = ''
      void mediaImport.ingest(files, undefined, !event.currentTarget.multiple)
    }} />
    <input hidden type="file" ref={replacement} onChange={event => {
      const file = event.currentTarget.files?.[0]
      const target = effectiveGetNode(event.currentTarget.dataset.node ?? '')
      event.currentTarget.value = ''
      const replace = generation?.replaceUpload
      if (file && target && replace) void mediaImport.ingest([file], undefined, false, async media => {
        await replace(canvasId, target.id, media)
      })
    }} />
    {audio && <dialog ref={audioDialog} className={css.audioViewer} aria-label={audio.title} onClose={() => { setAudio(undefined) }}>
      <CloseButton label={t('close')} onClick={closeAudio} />
      <AudioPlayer t={t} title={audio.title} src={urlFor(audio.mediaId)} autoPlay />
    </dialog>}
    {names === null && ((needsNames && showDraft) || graph?.nodes.some(({ data }) => typeof data.prompt === 'string' && data.prompt.includes('@'))) && <p className={css.notice} role="alert">{t('assetsFailed')}</p>}
    <CanvasEdits.Provider value={pendingEdits}>
    <AssetNamesContext.Provider value={names ?? emptyNames}>
    <PromptAssetsContext.Provider value={promptAssets}>
    <RunSlot.Provider value={selectedNode && runSlot ? { id: selectedNode.id, element: runSlot, disabled, ...groupActions } : null}>
    {projectedGraph && nodeContext && <CanvasNodeProvider value={nodeContext}>
      <CanvasEdgeProvider value={edgeContext}>
        <ReactFlow<Card, CanvasFlowEdge> proOptions={{ hideAttribution: true }} defaultViewport={initial} nodes={overview ? [] : projectedGraph.nodes} edges={overview ? [] : projectedGraph.edges}
          connectionLineComponent={ConnectionPreview}
          connectionRadius={46}
          nodeTypes={nodeTypes} edgeTypes={canvasEdgeTypes} minZoom={0.01} maxZoom={3} onlyRenderVisibleElements={performancePolicy.onlyRenderVisibleElements}
          nodesConnectable={!disabled && hasConnectAction}
          elevateNodesOnSelect={false}
          deleteKeyCode={null} multiSelectionKeyCode={['Meta', 'Control', 'Shift']} selectionKeyCode={null}
          selectionOnDrag selectionMode={SelectionMode.Partial}
          onSelectionStart={startMarquee} onSelectionEnd={finishMarquee}
          panOnScroll panOnScrollSpeed={0.8} zoomActivationKeyCode={['Control', 'Meta']}
          panOnDrag={[1, 2]} panActivationKeyCode="Space" nodesDraggable={!disabled}
          isValidConnection={isValidConnection} onConnect={handleConnect} onConnectStart={handleConnectStart} onConnectEnd={handleConnectEnd}
          onNodesChange={changes} onEdgesChange={handleEdgesChange} onInit={init} onMove={moved} onMoveEnd={stopped}
          zoomOnDoubleClick={false}
          onPaneContextMenu={openAddMenu} onNodeContextMenu={openNodeContextMenu}
          onSelectionContextMenu={openSelectionMenu}
          onNodeMouseEnter={hoverNode} onNodeMouseLeave={leaveUpload}
          onNodeDragStop={focusPane} onMoveStart={startMove}
          onPaneClick={onPaneClick}>
          {addMenu?.drop && <ViewportPortal>
            <svg aria-hidden="true" className={css.floatingLine}>
              <ConnectionPreview {...addMenu.drop.line} toPosition={Position.Left} connectionStatus={null} />
            </svg>
          </ViewportPortal>}
          {mapOpen && !overview && <MiniMap style={mapStyle} position="bottom-right" pannable zoomable ariaLabel={t('miniMap')}
            className={css.miniMap} nodeColor={miniMapColor}
            maskColor="color-mix(in srgb, var(--dsw-alias-bg-layer-2) 65%, transparent)" />}
          {overview && <Overview onSelect={selectNodes} nodes={visibleProjectedNodes} edges={visibleProjectedEdges} />}
          {!marquee && selectedNodes.length > 1 && <SelectionBounds nodes={selectedNodes} />}
          {!overview && !contextMenu && !addMenu && toolbarNode && selectedNodes.length <= 1 &&
            <CanvasNodeToolbar node={toolbarNode} urlFor={urlFor} t={t} disabled={disabled} runSlot={setRunSlot}
              {...toolbarActions} />}
        </ReactFlow>
      </CanvasEdgeProvider>
    </CanvasNodeProvider>}
    {closeSettings && <CanvasSettings openModels={billing?.openModels} preferences={preferences} models={resolvedModels ?? []}
      {...(renderSlot && { renderSlot })} onClose={closeSettings} t={t} />}
    {addMenu && <div ref={menuRef} className={`${css.contextMenu} ${css.addMenu}`} role="menu" aria-label={t('newNode')}
      data-canvas-add-menu="true" onKeyDown={moveAddMenuFocus}
      style={{ left: addMenu.left, top: addMenu.top, transform: addMenu.above ? 'translateY(-100%)' : undefined, width: addMenu.width, maxHeight: addMenu.maxHeight }}>
      <div className={css.contextMenuHeader}>{t('newNode')}</div>
      {CANVAS_ADD_MENU_KINDS.filter(kind => !addMenu.drop || edgeForDrop(addMenu.drop, kind)).map((kind, index) => {
        const copy = addMenuCopy(kind, t)
        return <button key={kind} type="button" role="menuitem" autoFocus={index === 0} className={`${css.contextMenuItem} ${css.addMenuItem}`}
          disabled={disabled || (Boolean(addMenu.draft) && kind === 'image_generation' && draftBlocked)} data-node-kind={kind} ref={element => { addMenuItems.current[index] = element }}
          onClick={() => { createFromMenu(kind, addMenu) }}>
          <span className={css.addMenuIconBox}><AddMenuIcon kind={kind} /></span>
          <span className={css.addMenuText}>
            <span className={css.addMenuLabel}>{copy.label}</span>
            <span className={css.addMenuHint}>{copy.hint}</span>
          </span>
        </button>
      })}
    </div>}
    {showSelectionBar && (
      <div
        className={css.selectionBar} data-canvas-toolbar
        role="toolbar"
        aria-label={t('selectionActions')}
        data-canvas-selection-bar="true"
        data-multi={multiple}
        data-passive={dockPassive}
        data-audio-selected={selectedNode?.data.nodeType === 'local_upload' && selectedNode.data.media?.kind === 'audio'}
        data-selected-count={selectedNodes.length}
      >
        <span className={css.selectionSummary}>
          {selectedNodes.length === 1
            ? selectedNodes[0]?.data.title
            : <><strong>{selectedNodes.length} {t('selectedCount')}</strong><small>{collage.available && collage.skipped ? t('collageSkipped', { count: collage.skipped }) : t('batchActions')}</small></>}
        </span>
        {multiple && collage.available && <button type="button" data-action="collage" onClick={openCollage}>
          {t('collage')}
        </button>}
        {!multiple && collage.changed && <button type="button" className={css.selectionSecondaryAction}
          data-action="collage-again" onClick={openCollage}>{t('collageChanged')}</button>}
        {multiple && effectiveFlows && mirror && <SelectionRun key={selectionIds.join(',')} t={t} selected={selectionIds} billing={billing} quoteNode={quoteNode}
          nodes={mirror.listNodes()} edges={mirror.listEdges()} disabled={disabled || runStateSync !== 'ready'} flows={effectiveFlows}
          subscribe={effectiveSubscribeRuntime} runtime={effectiveGetRuntime} />}
        {join && (
          <button type="button" className={css.selectionSecondaryAction} data-action="attach-to-group"
            aria-label={t('joinGroup')} title={t('joinGroup')} disabled={disabled}
            onClick={() => { void edit({ op: 'attach_to_group', ...join }) }}>
            {t('joinGroup')}
          </button>
        )}
        {canGroupFlow && (
          <button
            type="button"
            className={css.selectionSecondaryAction}
            data-action="group-flow"
            aria-label={t('createFlowGroup')} title={t('createFlowGroup')}
            disabled={disabled}
            onClick={() => { void handleGroupSelection(selectedNodes, 'flow_group') }}
          >
            {multiple ? <AddMenuIcon kind="flow_group" /> : t('createFlowGroup')}
          </button>
        )}
        {canGroupNode && (
          <button
            type="button"
            className={css.selectionSecondaryAction}
            data-action="group-node"
            aria-label={t('createNodeGroup')} title={t('createNodeGroup')}
            disabled={disabled}
            onClick={() => { void handleGroupSelection(selectedNodes, 'node_group') }}
          >
            {multiple ? <AddMenuIcon kind="node_group" /> : t('createNodeGroup')}
          </button>
        )}
        {multiple && canAlign && (
          <Menu
            portal
            autoFocus
            open={alignMenuOpen}
            side="top"
            onClose={closeAlignMenu}
            onSelect={handleAlignMenuSelect}
            items={[
              { id: 'left', label: t('alignLeft') },
              { id: 'centerX', label: t('alignCenterX') },
              { id: 'right', label: t('alignRight') },
              { type: 'separator', id: 'align-axis-sep' },
              { id: 'top', label: t('alignTop') },
              { id: 'centerY', label: t('alignCenterY') },
              { id: 'bottom', label: t('alignBottom') },
              { type: 'separator', id: 'align-dist-sep' },
              { id: 'distributeX', label: t('distributeX') },
              { id: 'distributeY', label: t('distributeY') },
            ]}
            anchor={
              <button
                type="button"
                data-action="align-nodes"
                aria-label={t('alignNodes')}
                title={t('alignNodes')}
                aria-haspopup="menu"
                aria-expanded={alignMenuOpen}
                disabled={disabled}
                onClick={() => { setAlignMenuOpen(value => !value) }}
              >
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M4 4v16M8 8h12M8 12h8M8 16h10" />
                </svg>
              </button>
            }
          />
        )}
        {multiple && <>
          <button type="button" title={t('detachNode')} aria-label={t('detachNode')}
            disabled={disabled || !selectedNodes.some(card => card.data.parentId)}
            onClick={() => { void detachSelection() }}><IconRightUpOutlineRegular size={17} /></button>
          <button type="button" title={t('deleteNodes')} aria-label={t('deleteNodes')} data-destructive
            disabled={disabled || !removableIds(selectedNodes).length}
            onClick={() => { removeNodes(removableIds(selectedNodes)) }}><IconTrashOutlineRegular size={17} /></button>
        </>}
        {actions.referenceNodes && (
          <button
            type="button"
            className={css.selectionAction}
            data-action="reference-agent"
            title={t('sendToAgent')} aria-label={t('sendToAgent')}
            disabled={referencing}
            onClick={() => { void sendNodesToAgent(selectedNodes) }}
          >
            <span className={css.referenceAt} aria-hidden="true">@</span>
            {!multiple && <span>{t('sendToAgent')}</span>}
          </button>
        )}
      </div>
    )}
    {rename && <FormDialog title={t('renameGroup')} t={t} busy={saving} onClose={closeRename}
      error={failed ? t('renameFailed') : undefined} submitDisabled={disabled || !rename.title.trim()}
      submitLabel={t('saveName')} onSubmit={saveRename}>
      <Field label={t('groupName')}>
        <TextInput data-modal-autofocus="" required disabled={saving} maxLength={200} value={rename.title}
          onChange={changeTitle} />
      </Field>
    </FormDialog>}
    {assetTarget && generation?.assets && <NodeAssetDialog {...assetTarget} canvasId={canvasId} actions={generation.assets}
      t={t} urlFor={urlFor} close={closeAsset} />}
    {annotationTarget && generation?.annotateImage && <ImageAnnotationDialog canvasId={canvasId}
      target={annotationTarget} urlFor={urlFor} t={t} onSave={generation.annotateImage}
      onReference={actions.referenceNodes} onClose={closeAnnotation} />}
    {collage.target && generation?.collageImages && <ImageCollageDialog canvasId={canvasId} target={collage.target}
      t={t} compose={generation.collageImages} close={collage.close} urlFor={urlFor} />}
    {cropTarget && generation?.cropImage && <ImageCropDialog canvasId={canvasId} target={cropTarget}
      nodes={mirror?.listNodes() ?? []} edges={mirror?.listEdges() ?? []} models={resolvedModels ?? []}
      defaultVideoModelKey={videoModel?.key} urlFor={urlFor} t={t} onCrop={generation.cropImage} onClose={closeCropTarget} />}
    {contextMenu && (
      <div
        ref={menuRef}
        className={`${css.contextMenu} ${css.nodeMenu}`}
        role="menu"
        aria-label={t('nodeContextMenu')}
        data-canvas-node-menu="true"
        data-target-node-id={contextMenu.node.data.nodeId}
        style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
      >
        <div className={css.contextMenuHeader}>{contextMenu.node.data.title}</div>
        {contextNode && media?.kind === 'image' && media.mediaId && generation?.cropImage && (
          <button
            type="button"
            role="menuitem"
            className={css.contextMenuItem}
            data-action="crop-image"
            disabled={disabled}
            onClick={() => {
              if (media.mediaId) openCropTarget(contextNode.id, media.mediaId, media.title)
              setContextMenu(null)
            }}
          >
            <span>{t('cropImage')}</span>
          </button>
        )}
        {media && generation?.assets && <>
          <button type="button" role="menuitem" className={css.contextMenuItem} data-action="save-asset"
            disabled={disabled || !media.mediaId || saved}
            onClick={() => {
              if (media.mediaId && media.kind) setAssetTarget({ kind: media.kind, mediaId: media.mediaId, title: media.title })
              setContextMenu(null)
            }}>
            <AssetIcon saved={saved} />{t(saved ? 'savedAsset' : 'saveAsset')}
          </button>
          <small>{t(!media.mediaId ? 'noPreview' : media.kind === 'image' ? 'assetHint' : media.kind === 'audio' ? 'saveVoice' : 'videoHint')}</small>
        </>}
        {contextCanGroupFlow && (
          <button
            type="button"
            role="menuitem"
            className={css.contextMenuItem}
            data-action="menu-group-flow"
            disabled={saving}
            onClick={() => { void handleGroupSelection(contextTargetCards, 'flow_group') }}
          >
            <span>{t('createFlowGroup')}</span>
          </button>
        )}
        {contextCanGroupNode && (
          <button
            type="button"
            role="menuitem"
            className={css.contextMenuItem}
            data-action="menu-group-node"
            disabled={saving}
            onClick={() => { void handleGroupSelection(contextTargetCards, 'node_group') }}
          >
            <span>{t('createNodeGroup')}</span>
          </button>
        )}
        {contextNode?.data.nodeType === 'flow_group' && contextNode.frame.parentId && (
          <button type="button" role="menuitem" className={css.contextMenuItem} disabled={disabled}
            onClick={() => { detachNode(contextNode.id) }}>
            {t('detachNode')}
          </button>
        )}
        {contextNode && isGroupNodeType(contextNode.data.nodeType) && !contextIncludesSelection && (
          <button type="button" role="menuitem" className={css.contextMenuItem} disabled={disabled}
            onClick={() => {
              setFailed(false)
              setRename({ nodeId: contextNode.id, title: contextNode.data.title, expectedTitle: contextNode.data.title })
              setContextMenu(null)
            }}>{t('renameGroup')}</button>
        )}
        {contextCanUngroup && (
          <button
            type="button"
            role="menuitem"
            className={css.contextMenuItem}
            data-action="menu-ungroup"
            disabled={saving}
            onClick={() => { void handleUngroup(contextMenu.node.data.nodeId) }}
          >
            <span>{t('ungroup')}</span>
          </button>
        )}
        {actions.referenceNodes && (contextIncludesSelection ? (
          <>
            <button
              type="button"
              role="menuitem"
              className={css.contextMenuItem}
              data-action="reference-selected"
              disabled={referencing}
              onClick={() => { void sendNodesToAgent(selectedNodes) }}
            >
              <span className={css.referenceAt} aria-hidden="true">@</span>
              <span>{`${t('sendToAgent')} (${selectedNodes.length})`}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className={css.contextMenuItem}
              data-action="reference-single"
              disabled={referencing}
              onClick={() => { void sendNodesToAgent([contextMenu.node]) }}
            >
              <span>{t('mentionThisOnly')}</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            role="menuitem"
            className={css.contextMenuItem}
            data-action="reference-single"
            disabled={referencing}
            onClick={() => { void sendNodesToAgent([contextMenu.node]) }}
          >
            <span className={css.referenceAt} aria-hidden="true">@</span>
            <span>{t('sendToAgent')}</span>
          </button>
        ))}
        <button type="button" role="menuitem" className={css.contextMenuItem} disabled={disabled || !contextCopyable}
          onClick={() => { copyNodes(contextTargetCards, false) }}>{t('copyNodes')}</button>
        <button type="button" role="menuitem" className={css.contextMenuItem} disabled={disabled || !contextCopyable}
          onClick={() => { copyNodes(contextTargetCards, true) }}>{t('duplicateNodes')}</button>
        <button type="button" role="menuitem" className={css.contextMenuItem} data-action="delete-nodes"
          disabled={disabled || !contextRemoval.length}
          onClick={() => { removeNodes(contextRemoval) }}>
          {t('deleteNodes')}{contextIncludesSelection ? ` (${contextRemoval.length})` : ''}
        </button>
      </div>
    )}
    {connectionHint && (
      <div
        className={css.connectionHint}
        role="alert"
        data-canvas-connection-hint="true"
        data-rejection-reason={connectionHint.reason}
      >
        <span>{connectionHint.message}</span>
        {connectionHint.replace && <button type="button" data-action="use-continuation" disabled={disabled} onClick={() => {
          const { source, target } = connectionHint.replace ?? {}
          if (source && target) void changeVideoInput(target, { kind: 'continue', source }).catch(() => { setFailed(true) })
        }}>{t('useContinuation')}</button>}
        <button type="button" onClick={() => { setConnectionHint(null) }}>{t('close')}</button>
      </div>
    )}
    {rebuiltGroup && !referenceFailed && (
      <div className={css.referenceAlert} role="status">
        <div>
          <strong title={rebuiltGroup.data.title}>{rebuiltGroup.data.title}</strong>
          {t('groupRebuilt')}
        </div>
        <button type="button" onClick={() => { setRebuiltGroupId(undefined) }}>{t('close')}</button>
      </div>
    )}
    {referenceFailed && (
      <div className={css.referenceAlert} role="alert" data-canvas-reference-error="true">
        <span>{t('referenceFailed')}</span>
        <button type="button" onClick={() => { setReferenceFailed(false) }}>{t('close')}</button>
      </div>
    )}
    {historyOpen && selectedNode && <NodeHistoryRail key={selectedNode.id} node={selectedNode} canvasId={canvasId}
      runtime={selectedRuntime} load={generation?.nodeHistory} select={selectHistory} close={closeHistory}
      disabled={disabled} t={t} urlFor={urlFor} />}
    {showDraft && <form
      className={`${css.canvasDock} ${css.draftDock}`} data-canvas-dock data-draft-dock data-passive={dockPassive}
      onSubmit={event => {
        event.preventDefault()
        if (draftPrompt.trim()) createImage(flowPoint(), true)
      }}>
      <button type="button" ref={draftAdd} disabled={disabled || !ready} onClick={openAddMenu}
        aria-label={t('newNode')} title={t('draftAdd')} aria-haspopup="menu" aria-expanded={Boolean(addMenu?.draft)}>
        <IconPlusOutlineRegular size={18} />
      </button>
      <textarea rows={1} value={draftPrompt} disabled={disabled} aria-label={t('draftPrompt')} placeholder={t('draftPrompt')}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
        }}
        onChange={event => { setDraftPrompt(event.target.value) }} />
      <ExpandEditor kind="prompt" t={t} value={draftPrompt} disabled={disabled} onChange={setDraftPrompt} />
      <button type="submit" disabled={disabled || !ready || draftBlocked || !draftPrompt.trim()} aria-label={t('image')} title={t('image')}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 19V5M5 12l7-7 7 7" />
        </svg>
      </button>
      {encodedDraft.choices.length > 0 && <p role="alert" className={css.inspectorAlert}>{t('ambiguousAsset')} {encodedDraft.choices.join(' / ')}</p>}
    </form>}
    {SelectedComposer && selectedNode && <div style={historyOpen ? { display: 'none' } : undefined} className={css.canvasDock} data-canvas-dock data-passive={dockPassive}>
      <SelectedComposer
        key={selectedNode.id}
        hasDownstream={Boolean(mirror && hasDownstreamRunnableNodes(selectedNode.id, effectiveGetNode, mirror.listEdges()))}
        id={selectedNode.id}
        node={selectedNode}
        nodes={mirror?.listNodes()}
        edges={mirror?.listEdges()}
        assets={loadAssets}
        disconnect={hasDisconnectAction ? handleDisconnectEdge : undefined}
        onChangeVideoInput={generation?.changeVideoInput ? changeSelectedVideoInput : undefined}
        preferredVideoMode={videoModes.get(selectedNode.id)}
        onPreferVideoMode={preferVideoMode}
        disabled={disabled}
        sendToAgent={actions.referenceNodes && !referencing ? sendSelection : undefined}
        urlFor={urlFor}
        t={t}
        models={resolvedModels}
        runtime={selectedRuntime}
        setMediaUploading={setMediaUploading}
        runStateSync={runStateSync}
        onRetryRunStateSync={generation?.nodeRunStates ? handleRetryRunStateSync : undefined}
        onRefreshModels={generation && !models ? handleRefreshModels : undefined}
        reconcileParams={bridgeReconcileParams}
        billing={billing}
        quoteNode={quoteNode}
        validateParams={bridgeValidateParams}
        flows={effectiveFlows}
        onChangeNode={resolvedOnChangeNode ? handleComposerNodeChange : undefined}
        {...(actions.openMedia ? { onOpenMedia: actions.openMedia } : {})}
      />
    </div>}
    </RunSlot.Provider>
    </PromptAssetsContext.Provider>
    </AssetNamesContext.Provider>
    </CanvasEdits.Provider>
    {mapBounds && <svg style={mapStyle} className={css.miniMap} aria-label={t('miniMap')} role="img"
      viewBox={[mapBounds.x, mapBounds.y, mapBounds.width, mapBounds.height].join(' ')}>
      {visibleProjectedNodes.map(node => <rect key={node.id} x={node.position.x} y={node.position.y}
        width={node.width} height={node.height} fill={miniMapColor(node)} />)}
    </svg>}
    <ViewportControls t={t} zoom={zoom} mapOpen={mapOpen} toggleMap={toggleMap}
      zoomIn={increaseZoom} zoomOut={decreaseZoom} zoomTo={setScale} fit={fit} focusPane={focusPane}>
      {!showDraft && <button type="button" ref={addButton} aria-label={t('newNode')} title={t('newNode')} aria-haspopup="menu" aria-expanded={Boolean(addMenu && !addMenu.draft)}
        disabled={disabled || !ready} onClick={openAddMenu}><IconPlusOutlineRegular size={18} /></button>}
    </ViewportControls>
    <div className={css.entry}>
      <span
        className={css.saveStatus}
        data-sync={syncStatus}
        role="status"
        aria-label={t(syncStatus)}
        title={t(syncStatus)}
      >
        {syncStatus === 'synced' ? null : <span className={css.saveStatusText}>{t(syncStatus)}</span>}
      </span>
      {addition && <button type="button" className={css.entryButton} disabled={disabled} onClick={() => {
        void edit({ op: 'undo_add_image', seq: addition.seq })
      }}>{t('undoImage')}</button>}
    </div>
    {offline ? <div className={css.notice} role="alert">{t('offline')} <button onClick={() => { reconnect.current() }}>{t('retry')}</button></div>
      : runStateSync === 'failed' ? <div className={css.notice} role="alert" data-testid="run-state-sync-error">{t('runStateSyncFailed')} <button type="button" data-testid="run-state-sync-retry" onClick={handleRetryRunStateSync}>{t('retrySync')}</button></div>
      : mediaImport.state === 'uploading' ? <div className={css.notice} role="status">{t('importingMedia')}</div>
      : mediaImport.state !== 'idle' ? <div className={css.notice} role="alert">{t(mediaImport.state)} <button type="button" onClick={mediaImport.dismiss}>{t('close')}</button></div>
      : failed ? <div className={css.notice} role="alert">{t('failed')}</div>
      : copied ? <div className={css.notice} role="status">{t('copiedNodes')}</div>
      : removalSeq !== undefined && mirror?.seq === removalSeq ? <div className={css.notice} role="status">
        {t('nodesRemoved')}
        <button type="button" disabled={disabled} onClick={() => { focusPane(); void edit('undo') }}>{t('undoRemoval')}</button>
      </div>
      : !graph || !graph.nodes.length ? <div className={css.notice} role="status">{t(graph ? 'empty' : 'loading')}</div> : null}
  </div>
}
