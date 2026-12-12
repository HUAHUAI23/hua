import { Profiler, memo, useCallback, useEffect, useMemo, useRef } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import {
  ConnectionMode,
  PanOnScrollMode,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
} from '@xyflow/react'
import type { ReactFlowInstance } from '@xyflow/react'
import { FullscreenMediaViewer } from '../../../components/media/FullscreenMediaViewer'

import { useI18n, useMessages } from '../../../app/i18n-provider'
import { MediaEdge } from './edges/MediaEdge'
import { WorkflowConnectionLine } from './edges/WorkflowConnectionLine'
import { WorkflowFloatingConnectionLine } from './edges/WorkflowFloatingConnectionLine'
import { CanvasAddMenu } from './CanvasAddMenu'
import { CanvasSelectionOverlay } from './CanvasSelectionOverlay'
import { CollaboratorCursorsLayer } from './CollaboratorCursorsLayer'
import {
  CanvasViewportControls,
  WORKFLOW_CANVAS_DEFAULT_ZOOM,
  WORKFLOW_CANVAS_MIN_ZOOM,
} from './CanvasViewportControls'
import { FlowGroupNode } from './nodes/FlowGroupNode'
import { ImageGenerationNode } from './nodes/MediaGenerationNode/ImageGenerationNode'
import { VideoGenerationNode } from './nodes/MediaGenerationNode/VideoGenerationNode'
import { NodeGroupNode } from './nodes/NodeGroupNode'
import { LocalUploadNode } from './nodes/LocalUploadNode'
import { TextNode } from './nodes/TextNode'
import { DocumentRefNode } from './nodes/DocumentRefNode'
import { CanvasDock } from './dock/CanvasDock'
import { CanvasFocusBreadcrumb } from './CanvasFocusBreadcrumb'
import { AgentChatOverlay } from '../agent-chat/components/AgentChatOverlay'
import { NodeHistoryRail } from './panels/NodeHistoryRail'
import { CanvasMediaGalleryDialog } from '../media-gallery/CanvasMediaGalleryDialog'
import { useCanvasUiStore } from '../store/canvas-ui-store'
import { useCanvasAddMenuController } from '../react-flow/use-canvas-add-menu-controller'
import { useCanvasDevGlobals } from '../react-flow/use-canvas-dev-globals'
import { useCanvasInteractionHandlers } from '../react-flow/use-canvas-interaction-handlers'
import { useCanvasSelectionController } from '../react-flow/use-canvas-selection-controller'
import { useCanvasViewportChrome } from '../react-flow/use-canvas-viewport-chrome'
import { useCanvasMediaImport } from '../react-flow/use-canvas-media-import'
import { useEdgeFocus } from '../react-flow/use-edge-focus'
import { holdToastsAtTop } from '../../../app/toaster-placement'
import { useWorkflowFlowHandlers } from '../react-flow/use-workflow-flow-handlers'
import { useWorkflowUndoShortcuts } from '../react-flow/use-workflow-undo-shortcuts'
import { recordCanvasProfilerCommit } from '../diagnostics/canvas-profiler-marks'
import { useFlowRenderStore } from '../render/flow-render-store'
import { getFlowPerformancePolicy } from '../render/flow-performance-policy'
import { useWorkflowRuntimeStore } from '../store/workflow-runtime-store'
import { useCanvasStore } from '../store/canvas-store'
import { selectWorkflowCanvasNodes } from '../store/canvas-selection-actions'
import { useCanvasEdgeCount, useCanvasMediaNodeCount, useCanvasNodeCount } from '../store/selectors'
import { useFullscreenMediaViewerStore } from '../media/fullscreen-media-viewer-store'
import { publishLocalCursor, setLocalPresenceUser } from '../sync/workflow-presence'
import { filterFlowElementsForDeletion, visibleFlowNodeIds } from '../utils/canvas-selection-policy'
import { isIgnoredCanvasTarget } from '../utils/canvas-dom-scope'
import { useAuth } from '../../auth/components/auth-provider'
import {
  WORKFLOW_CANVAS_GEOMETRY_CSS_VARS,
  WORKFLOW_CONNECTION_GEOMETRY,
} from '../workflow-canvas-geometry'
import type {
  WorkflowFlowEdge,
  WorkflowFlowNode,
  WorkflowFlowEdgeTypes,
  WorkflowFlowNodeTypes,
} from '../domain/flow-types'

interface WorkflowCanvasProps {
  agentChatAnchorElement: HTMLElement | null
  agentChatLaunchers?: boolean
  agentChatThreadId?: string | undefined
  canEdit?: boolean
  onRunNode(nodeId: string): void
  onRunSelection(nodeIds: string[]): void | Promise<void>
  onSelectOutput(nodeId: string, taskId: string, outputResourceId: string, outputIndex: number): void
  pendingNodeIds?: readonly string[] | undefined
  runError?: string | undefined
  runningNodeIds?: readonly string[] | undefined
  workflowId: string
}

const edgeTypes = {
  media: MediaEdge,
} satisfies WorkflowFlowEdgeTypes

const nodeTypes = {
  image_generation: ImageGenerationNode,
  local_upload: LocalUploadNode,
  video_generation: VideoGenerationNode,
  text: TextNode,
  flow_group: FlowGroupNode,
  node_group: NodeGroupNode,
  document_ref: DocumentRefNode,
} satisfies WorkflowFlowNodeTypes

const MINIMAP_INTERACTION_DISABLED_NODE_THRESHOLD = 3_000
const MINIMAP_FALLBACK_NODE_THRESHOLD = 5_000
const WORKFLOW_CANVAS_PAN_ON_DRAG_BUTTONS = [1, 2]
const WORKFLOW_CANVAS_PAN_ON_SCROLL_SPEED = 0.8
const WORKFLOW_CANVAS_FIT_VIEW_OPTIONS = {
  maxZoom: WORKFLOW_CANVAS_DEFAULT_ZOOM,
  minZoom: WORKFLOW_CANVAS_DEFAULT_ZOOM,
  padding: 0.24,
}
const WORKFLOW_CANVAS_ZOOM_ACTIVATION_KEYS = ['Meta', 'Control']
// React Flow only binds Backspace by default, which leaves the key most
// users reach for doing nothing.
const WORKFLOW_CANVAS_DELETE_KEYS = ['Backspace', 'Delete']

export function WorkflowCanvas({
  agentChatAnchorElement,
  agentChatLaunchers,
  agentChatThreadId,
  canEdit = true,
  onRunNode,
  onRunSelection,
  onSelectOutput,
  pendingNodeIds,
  runError,
  runningNodeIds,
  workflowId,
}: WorkflowCanvasProps) {
  const { locale } = useI18n()
  const m = useMessages()
  useHydrateFlowRender()
  useCanvasDevGlobals()
  const flowNodes = useFlowRenderStore((state) => state.flowNodes)
  const flowEdges = useFlowRenderStore((state) => state.flowEdges)
  useWorkflowUndoShortcuts()
  const nodeCount = useCanvasNodeCount()
  const edgeCount = useCanvasEdgeCount()
  const mediaNodeCount = useCanvasMediaNodeCount()
  const fullscreenViewerItem = useFullscreenMediaViewerStore((state) => state.item)
  const closeFullscreenViewer = useFullscreenMediaViewerStore((state) => state.close)
  const mediaGalleryOpen = useCanvasUiStore((state) => state.mediaGalleryOpen)
  const openMediaGallery = useCanvasUiStore((state) => state.openMediaGallery)
  const closeMediaGallery = useCanvasUiStore((state) => state.closeMediaGallery)
  const setRuntime = useWorkflowRuntimeStore((state) => state.setRuntime)
  const addMenu = useCanvasUiStore((state) => state.addMenu)
  const addMenuPreviewLine = useCanvasUiStore((state) => state.addMenuPreviewLine)
  const reactFlowRef = useRef<ReactFlowInstance<WorkflowFlowNode, WorkflowFlowEdge> | null>(null)
  const getInternalPosition = useCallback((nodeId: string) =>
    reactFlowRef.current?.getInternalNode(nodeId)?.internals.positionAbsolute, [])
  const locateCanvasNode = useCallback((nodeId: string) => {
    const reactFlow = reactFlowRef.current
    const node = reactFlow?.getNode(nodeId)
    if (!reactFlow || !node) return
    const width = node.measured?.width ?? node.width ?? 220
    const height = node.measured?.height ?? node.height ?? 160
    const zoom = Math.max(reactFlow.getViewport().zoom, 0.55)
    closeMediaGallery()
    void reactFlow.setCenter(node.position.x + width / 2, node.position.y + height / 2, { duration: 260, zoom })
  }, [closeMediaGallery])
  const {
    onConnect,
    onEdgesChange,
    isValidConnection,
    onMove,
    onMoveEnd,
    onMoveStart,
    onNodeDragStart,
    onNodeDragStop,
    onNodesChange,
    onSelectionDragStart,
    onSelectionDragStop,
  } = useWorkflowFlowHandlers(getInternalPosition)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const mediaImport = useCanvasMediaImport({ stageRef, reactFlowRef, canEdit, workflowId })
  useEdgeFocus(stageRef)
  useEffect(holdToastsAtTop, [])
  const {
    handleConnectEnd,
    handleConnectStart,
    openCanvasAddMenu,
  } = useCanvasAddMenuController({
    reactFlowInstanceRef: reactFlowRef,
    stageRef,
  })
  const {
    handleCanvasDoubleClick,
    handleEdgeMouseEnter,
    handleEdgeMouseLeave,
    handleNodeClick,
    handlePaneClick,
    handleSelectionChange,
    handleSelectionEnd,
    handleSelectionStart,
  } = useCanvasInteractionHandlers({ openCanvasAddMenu })
  const {
    handleMove,
    handleMoveEnd,
    handleMoveStart,
    handleReactFlowInit,
  } = useCanvasViewportChrome({
    onMove,
    onMoveEnd,
    onMoveStart,
    reactFlowInstanceRef: reactFlowRef,
    stageRef,
  })
  const runtimeActions = useMemo(
    () => ({ onRunNode, onRunSelection, onSelectOutput }),
    [onRunNode, onRunSelection, onSelectOutput],
  )
  const performancePolicy = useMemo(
    () => getFlowPerformancePolicy({ edgeCount, mediaNodeCount, nodeCount }),
    [edgeCount, mediaNodeCount, nodeCount],
  )
  const shouldRenderMiniMapFallback = nodeCount >= MINIMAP_FALLBACK_NODE_THRESHOLD
  const isMiniMapInteractive = nodeCount < MINIMAP_INTERACTION_DISABLED_NODE_THRESHOLD

  useEffect(() => {
    setRuntime({ actions: runtimeActions, pendingNodeIds, runError, runningNodeIds })
  }, [pendingNodeIds, runError, runningNodeIds, runtimeActions, setRuntime])

  const { user } = useAuth()

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== 'a') {
        return
      }
      if (isIgnoredCanvasTarget(event.target)) {
        return
      }
      const target = event.target
      if (!stageRef.current || !(target instanceof Node) || !stageRef.current.contains(target)) {
        return
      }
      event.preventDefault()
      selectWorkflowCanvasNodes(visibleFlowNodeIds(useFlowRenderStore.getState().flowNodes))
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  const onBeforeDelete = useCallback(async ({ nodes, edges }: {
    nodes: WorkflowFlowNode[]
    edges: WorkflowFlowEdge[]
  }) => filterFlowElementsForDeletion(
    nodes,
    edges,
    Boolean(useCanvasUiStore.getState().focusedSectionNodeId),
  ), [])

  useEffect(() => {
    if (user) {
      setLocalPresenceUser({ id: user.id, name: user.displayName ?? user.username ?? user.email ?? user.id })
    }
  }, [user])

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const instance = reactFlowRef.current
    if (!instance) {
      return
    }
    publishLocalCursor(instance.screenToFlowPosition({ x: event.clientX, y: event.clientY }))
  }, [])
  const handlePointerLeave = useCallback(() => {
    publishLocalCursor(undefined)
  }, [])

  const {
    onPointerDownCapture,
    selectionRect,
  } = useCanvasSelectionController({
    nodes: flowNodes,
    onSelectionBoxEnd: handleSelectionEnd,
    onSelectionBoxStart: handleSelectionStart,
    reactFlowInstanceRef: reactFlowRef,
    stageRef,
  })
  return (
    <ReactFlowProvider zIndexMode="manual">
      <Profiler id="WorkflowCanvas" onRender={recordCanvasProfilerCommit}>
        <div
          className="mina-wc-flow-shell h-full w-full"
          onDragOver={mediaImport.onDragOver}
          onDrop={mediaImport.onDrop}
          onDragLeave={mediaImport.onDragLeave}
          onDoubleClick={canEdit ? handleCanvasDoubleClick : undefined}
          onPointerDownCapture={onPointerDownCapture}
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
          ref={stageRef}
          style={WORKFLOW_CANVAS_GEOMETRY_CSS_VARS}
        >
          <CanvasFocusBreadcrumb />
          {mediaImport.dragging ? <div className="pointer-events-none absolute inset-2 z-50 grid place-items-center rounded-lg border-2 border-dashed border-primary bg-primary/10">
            <span className="rounded-md bg-popover px-4 py-2 text-sm text-foreground shadow-floating">{m.workflow_canvas_local_upload_drop()}</span>
          </div> : null}
          <ReactFlow<WorkflowFlowNode, WorkflowFlowEdge>
            proOptions={{ hideAttribution: true }}
            connectionLineComponent={WorkflowConnectionLine}
            connectionMode={ConnectionMode.Loose}
            connectionRadius={WORKFLOW_CONNECTION_GEOMETRY.radius}
            deleteKeyCode={WORKFLOW_CANVAS_DELETE_KEYS}
            edgeTypes={edgeTypes}
            edges={flowEdges}
            fitView
            fitViewOptions={WORKFLOW_CANVAS_FIT_VIEW_OPTIONS}
            isValidConnection={isValidConnection}
            multiSelectionKeyCode="Control"
            minZoom={WORKFLOW_CANVAS_MIN_ZOOM}
            nodes={flowNodes}
            nodesConnectable={canEdit}
            nodesDraggable={canEdit}
            nodeTypes={nodeTypes}
            onConnect={onConnect}
            onConnectEnd={handleConnectEnd}
            onConnectStart={handleConnectStart}
            onEdgesChange={onEdgesChange}
            onEdgeMouseEnter={handleEdgeMouseEnter}
            onEdgeMouseLeave={handleEdgeMouseLeave}
            onMove={handleMove}
            onMoveEnd={handleMoveEnd}
            onMoveStart={handleMoveStart}
            onInit={handleReactFlowInit}
            onNodeClick={handleNodeClick}
            onNodeDragStart={onNodeDragStart}
            onNodeDragStop={onNodeDragStop}
            onNodesChange={onNodesChange}
            onBeforeDelete={onBeforeDelete}
            onPaneClick={handlePaneClick}
            onSelectionChange={handleSelectionChange}
            onSelectionDragStart={onSelectionDragStart}
            onSelectionDragStop={onSelectionDragStop}
            onSelectionEnd={handleSelectionEnd}
            onSelectionStart={handleSelectionStart}
            onlyRenderVisibleElements={performancePolicy.onlyRenderVisibleElements}
            panActivationKeyCode="Space"
            panOnDrag={WORKFLOW_CANVAS_PAN_ON_DRAG_BUTTONS}
            panOnScroll
            panOnScrollMode={PanOnScrollMode.Free}
            panOnScrollSpeed={WORKFLOW_CANVAS_PAN_ON_SCROLL_SPEED}
            selectNodesOnDrag={false}
            selectionOnDrag={false}
            selectionMode={SelectionMode.Partial}
            zoomActivationKeyCode={WORKFLOW_CANVAS_ZOOM_ACTIVATION_KEYS}
            zoomOnDoubleClick={false}
            zoomOnPinch
            zoomOnScroll
            zIndexMode="manual"
          >
            <CanvasViewportControls
              isMiniMapInteractive={isMiniMapInteractive}
              locale={locale}
              nodeCount={nodeCount}
              reactFlowInstanceRef={reactFlowRef}
              shouldRenderMiniMapFallback={shouldRenderMiniMapFallback}
            />
            <CanvasSelectionOverlay selectionRect={selectionRect} />
            <CollaboratorCursorsLayer />
            {addMenuPreviewLine ? (
              <WorkflowFloatingConnectionLine
                sourcePosition={addMenuPreviewLine.sourcePosition}
                sourceX={addMenuPreviewLine.sourceX}
                sourceY={addMenuPreviewLine.sourceY}
                targetPosition={addMenuPreviewLine.targetPosition}
                targetX={addMenuPreviewLine.targetX}
                targetY={addMenuPreviewLine.targetY}
              />
            ) : null}
            {addMenu ? <CanvasAddMenu state={addMenu} /> : null}
            <NodeHistoryRail />
            <AgentChatOverlay
              chatAnchorElement={agentChatAnchorElement}
              {...(agentChatLaunchers === undefined ? {} : { launchers: agentChatLaunchers })}
              threadId={agentChatThreadId}
              workflowId={workflowId}
            />
            <CanvasDock
              onRunNode={onRunNode}
              onRunSelection={onRunSelection}
              runError={runError}
              runningNodeIds={runningNodeIds}
            />
          </ReactFlow>
          <FullscreenMediaViewer
            item={fullscreenViewerItem}
            messages={m}
            onOpenChange={(open) => {
              if (!open) {
                closeFullscreenViewer()
              }
            }}
          />
          <CanvasMediaGalleryDialog
            onLocateNode={locateCanvasNode}
            onOpenChange={(open) => (open ? openMediaGallery() : closeMediaGallery())}
            open={mediaGalleryOpen}
            workflowId={workflowId}
          />
        </div>
      </Profiler>
    </ReactFlowProvider>
  )
}

export const MemoizedWorkflowCanvas = memo(WorkflowCanvas)

function useHydrateFlowRender(): void {
  const hydrateRenderFromDocument = useFlowRenderStore((state) => state.hydrateFromDocument)

  useEffect(() => {
    const hydrate = () => {
      const canvas = useCanvasStore.getState()
      const selectedNodeIds = useCanvasUiStore.getState().selectedNodeIds
      const focusedSectionNodeId = useCanvasUiStore.getState().focusedSectionNodeId
      hydrateRenderFromDocument({
        edges: canvas.edges,
        nodes: canvas.nodes,
        selectedNodeIds,
        focusedSectionNodeId,
      })
    }
    hydrate()
    const unsubscribeCanvas = useCanvasStore.subscribe(
      (state, previousState) => {
        if (state.nodes === previousState.nodes && state.edges === previousState.edges) {
          return
        }
        hydrate()
      },
    )
    const unsubscribeSelection = useCanvasUiStore.subscribe(
      (state, previousState) => {
      if (state.selectedNodeIds === previousState.selectedNodeIds) {
          if (state.focusedSectionNodeId === previousState.focusedSectionNodeId) return
        }
        hydrate()
      },
    )
    return () => {
      unsubscribeCanvas()
      unsubscribeSelection()
    }
  }, [hydrateRenderFromDocument])
}
