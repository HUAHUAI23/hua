import { memo, useEffect, useMemo, type CSSProperties, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { NodeToolbar, Position, useUpdateNodeInternals } from '@xyflow/react'
import { AlertCircle, History, Library, Loader2, LogOut, Maximize2, ScanFace, ShieldAlert } from 'lucide-react'
import type { NodeMediaViewState } from '@mina/contracts/modules/canvas'
import { isActiveTaskStatus } from '@mina/contracts/modules/tasks'

import { useMessages } from '../../../../../app/i18n-provider'
import { getTask } from '../../../api/workflow-queries'
import { taskKeys } from '../../../api/workflow-keys'
import { createNodeMediaPreview, useMediaPreviewStore } from '../../../media/media-preview-store'
import { useFullscreenMediaViewerStore } from '../../../media/fullscreen-media-viewer-store'
import { resolveNodeTaskView } from '../../../media/resolve-node-task-view'
import { nodeFactsStatus, resolveNodeRunStatus, resolveNodeTaskStatus } from '../../../media/node-task-status'
import { isTerminalTaskStatus } from '../../../domain/task-status'
import { isContentRejectionError, isRealPersonRejectionError } from '../../../domain/task-error'
import { upstreamFailureFromParams } from '../../../../../components/ai/UpstreamFailureDetails'
import { markCanvasNodeRender } from '../../../diagnostics/canvas-render-counts'
import { useCanvasUiStore } from '../../../store/canvas-ui-store'
import { useGenerationSettingsStore } from '../../../store/generation-settings-store'
import { useNodeRuntimeStore } from '../../../store/node-runtime-store'
import { useWorkflowRuntimeStore } from '../../../store/workflow-runtime-store'
import type { NodeMediaPreview } from '../../../media/media-preview-store'
import { MEDIA_GENERATION_NODE_FRAME } from '../../../domain/canvas-node-types'
import { useCanvasStore } from '../../../store/canvas-store'
import { MediaOutputStrip } from './MediaOutputStrip'
import { WorkflowNodeHandles } from '../WorkflowNodeHandles'
import { useCurrentNodeVisible } from '../use-node-visibility'
import { StructuralNodeToolbarButton } from '../StructuralNodeToolbarButton'
import { NodeAssetContextMenu } from '../../../assets/NodeAssetContextMenu'
import { ContinuationBadge } from './ContinuationBadge'

export interface MediaNodeShellRenderInput {
  nodeVisible: boolean
  preview: NodeMediaPreview
}

interface MediaNodeShellProps {
  aspectRatio: string
  id: string
  mediaView?: NodeMediaViewState | undefined
  nodeType: 'image_generation' | 'video_generation'
  parentId?: string | undefined
  renderPreview(input: MediaNodeShellRenderInput): ReactNode
  selected?: boolean | undefined
  title: string
}

const mediaNodeClassName = 'mina-wc-node mina-wc-media-node relative flex origin-center flex-col overflow-visible bg-transparent p-0'
const toolbarClassName = 'nodrag nopan nowheel flex h-9 items-center gap-1 rounded-md border border-border bg-surface-container-lowest px-1.5 shadow-floating'
const runningOverlayClassName = 'absolute inset-0 z-10 flex flex-col items-center justify-center gap-1.5 bg-surface-container-high text-xs font-medium text-foreground-secondary'
const failedOverlayClassName = 'nodrag nopan nowheel absolute inset-0 z-10 flex cursor-pointer flex-col items-center justify-center gap-1 border-0 bg-surface-container-high px-3 text-center text-xs font-medium text-foreground-secondary'
const failedOverlayMessageClassName = 'line-clamp-3 text-micro font-normal leading-relaxed text-foreground-quaternary'

const mediaNodeRenderSignature = (input: {
  id: string
  mediaView?: NodeMediaViewState | undefined
  nodeType: 'image_generation' | 'video_generation'
  taskId: string | undefined
  title: string
}): string =>
  JSON.stringify({
    mediaView: input.mediaView,
    nodeId: input.id,
    nodeType: input.nodeType,
    taskId: input.taskId,
    title: input.title,
  })

export const MediaNodeShell = memo(function MediaNodeShell({
  aspectRatio,
  id,
  mediaView,
  nodeType,
  parentId,
  renderPreview,
  selected,
  title,
}: MediaNodeShellProps) {
  const m = useMessages()
  const updateNodeInternals = useUpdateNodeInternals()
  const detachGraphNodes = useCanvasStore((state) => state.detachGraphNodes)
  const onSelectOutput = useWorkflowRuntimeStore((state) => state.actions.onSelectOutput)
  const scheduled = useWorkflowRuntimeStore((state) => state.runningNodeIds.includes(id))
  const pending = useWorkflowRuntimeStore((state) => state.pendingNodeIds.includes(id))
  const toggleHistoryPanel = useCanvasUiStore((state) => state.toggleHistoryPanel)
  const openFullscreenMediaViewer = useFullscreenMediaViewerStore((state) => state.open)
  const historyOpen = useCanvasUiStore((state) => state.historyPanelNodeId === id)
  const runtime = useNodeRuntimeStore((state) => state.byNodeId[id])
  const { isPinned, taskId } = resolveNodeTaskView(mediaView, runtime)
  markCanvasNodeRender(id, mediaNodeRenderSignature({ id, mediaView, nodeType, taskId, title }))
  const factsStatus = nodeFactsStatus(runtime, taskId)
  const nodeVisible = useCurrentNodeVisible()
  const taskQuery = useQuery({
    enabled: Boolean(taskId && nodeVisible),
    queryFn: () => getTask(taskId ?? ''),
    queryKey: taskId ? taskKeys.detail(taskId) : taskKeys.detail('pending'),
    // The event stream invalidates this key on status change; the interval is the fallback for
    // when an event never lands. It reads its own last response rather than the facts layer, so
    // a task the server has already settled stops the polling even if no event ever arrived.
    refetchInterval: (query) => {
      if (!taskId || !nodeVisible) {
        return false
      }
      const polled = query.state.data?.item
      const resolved = resolveNodeTaskStatus({
        factsStatus,
        serverStatus: polled?.id === taskId ? polled.status : undefined,
      })
      return resolved !== undefined && !isTerminalTaskStatus(resolved) ? 2_500 : false
    },
    staleTime: 10_000,
  })
  // Guard against the previous task's response while a new task id is still loading.
  const task = taskQuery.data?.item.id === taskId ? taskQuery.data?.item : undefined
  const displayedTaskStatus = resolveNodeTaskStatus({ factsStatus, serverStatus: task?.status })
  const status = resolveNodeRunStatus({
    displayedTaskStatus,
    latestTaskStatus: runtime?.latestTaskId === taskId ? displayedTaskStatus : runtime?.status,
    pending,
    scheduled,
  })
  const isRunning = isActiveTaskStatus(status)
  const isFailed = status === 'failed' || status === 'cancelled'
  // A moderation refusal is fixed by editing the prompt, not by retrying, so it must not read as
  // an ordinary failure.
  const isContentRejected = status === 'failed' && isContentRejectionError(task?.error)
  // A real face in the references is fixed by real-person mode, one click away in the settings.
  const isRealPersonRejected = status === 'failed' && isRealPersonRejectionError(task?.error)
  const settingsAvailable = useGenerationSettingsStore((state) => state.available)
  const openSettings = useGenerationSettingsStore((state) => state.setOpen)
  const offerRealPerson = isRealPersonRejected && settingsAvailable
  // Only honour the pinned resource selector when actually pinned, so a stale partial selector
  // never mis-indexes the latest task's outputs.
  const previewMediaView = isPinned ? mediaView : undefined
  const setNodePreview = useMediaPreviewStore((state) => state.setNodePreview)
  const preview = useMemo(
    () => createNodeMediaPreview({ mediaView: previewMediaView, nodeType, output: task?.output }),
    [nodeType, previewMediaView, task?.output],
  )
  const cachedPreview = useMediaPreviewStore((state) => state.previewByNodeId[id])
  useEffect(() => {
    if (task?.output) {
      setNodePreview(id, preview)
    }
  }, [id, preview, setNodePreview, task?.output])
  // A task we fetched that settled without output must not borrow the last successful preview:
  // the output strip would then offer resources belonging to a different task, and selecting one
  // pins a mediaView that cannot resolve. A task still in flight -- or one we have not fetched
  // yet, because the node is off-screen -- keeps showing the previous frame.
  // A task response can settle before the event stream or run polling catches up. Feed that
  // terminal status back so everything else reading the facts layer recovers
  // with the node -- the studio shot table, and story-asset auto-binding, which otherwise waits
  // for a `succeeded` that will never arrive and leaves the generated image unbound.
  useEffect(() => {
    if (!taskId || !task || !isTerminalTaskStatus(task.status) || factsStatus === task.status) {
      return
    }
    useNodeRuntimeStore.getState().applyNodeTaskStatus({
      nodeId: id,
      status: task.status,
      taskCreatedAt: task.createdAt,
      taskId,
      taskUpdatedAt: task.updatedAt,
    })
  }, [factsStatus, id, task, taskId])
  const settledWithoutOutput = task !== undefined && !task.output && isTerminalTaskStatus(displayedTaskStatus)
  const visiblePreview = task?.output || settledWithoutOutput ? preview : cachedPreview ?? preview
  const safeAspectRatio = useMemo(() => {
    const numericAspectRatio = Number.parseFloat(aspectRatio)
    return Number.isFinite(numericAspectRatio) && numericAspectRatio > 0
      ? numericAspectRatio
      : MEDIA_GENERATION_NODE_FRAME.width / MEDIA_GENERATION_NODE_FRAME.height
  }, [aspectRatio])
  const mediaNodeStyle = useMemo(() => {
    const previewHeight = MEDIA_GENERATION_NODE_FRAME.width / safeAspectRatio
    return {
      '--mina-wc-media-node-aspect': String(safeAspectRatio),
      '--mina-wc-media-node-handle-center-y': `${previewHeight / 2}px`,
      width: MEDIA_GENERATION_NODE_FRAME.width,
    } as CSSProperties
  }, [safeAspectRatio])
  useEffect(() => {
    updateNodeInternals(id)
    const frame = window.requestAnimationFrame(() => updateNodeInternals(id))
    return () => window.cancelAnimationFrame(frame)
  }, [aspectRatio, id, updateNodeInternals])

  const dynamicPreviewClassName = [
    'mina-wc-media-preview relative grid aspect-(--mina-wc-media-node-aspect) w-full flex-none place-items-center overflow-hidden rounded-md border border-border bg-surface-container-high transition-colors duration-200',
    selected
      ? 'border-foreground ring-2 ring-foreground shadow-none'
      : 'hover:border-input'
  ].join(' ')

  return (
    <NodeAssetContextMenu nodeId={id} resource={visiblePreview.resource} title={title}>
    {({ save, canSave, saved }) => (
    <article className={mediaNodeClassName} style={mediaNodeStyle}>
      <WorkflowNodeHandles />
      <NodeToolbar
        className="nodrag nopan nowheel"
        isVisible={Boolean(selected)}
        offset={12}
        position={Position.Top}
      >
        <div className={toolbarClassName} data-mina-canvas-ignore="true">
          <StructuralNodeToolbarButton
            icon={History}
            label={historyOpen ? m.workflow_canvas_close_history() : m.workflow_canvas_view_history()}
            onClick={() => toggleHistoryPanel(id)}
          />
          <StructuralNodeToolbarButton
            disabled={!visiblePreview.resource}
            icon={Maximize2}
            label={visiblePreview.resource ? m.workflow_canvas_view_fullscreen() : m.workflow_canvas_no_media_to_preview()}
            onClick={() => {
              if (visiblePreview.resource) {
                openFullscreenMediaViewer({
                  nodeId: id,
                  poster: visiblePreview.poster,
                  resource: visiblePreview.resource,
                  title,
                })
              }
            }}
          />
          <StructuralNodeToolbarButton
            disabled={!canSave}
            icon={Library}
            label={saved ? m.canvas_assets_saved() : m.canvas_assets_save_menu()}
            onClick={save}
          />
          {parentId ? (
            <StructuralNodeToolbarButton
              icon={LogOut}
              label={m.workflow_canvas_detach_from_group()}
              onClick={() => detachGraphNodes([id])}
            />
          ) : null}
        </div>
      </NodeToolbar>
      <div className={dynamicPreviewClassName} data-selected={selected ? 'true' : undefined}>
        {renderPreview({ nodeVisible, preview: visiblePreview })}
        {nodeType === 'video_generation' ? (
          <div className="absolute top-1 left-1 z-20 max-w-[calc(100%-0.5rem)]"><ContinuationBadge nodeId={id} task={task} /></div>
        ) : null}
        {isRunning ? (
          <div className={runningOverlayClassName}>
            <Loader2 aria-hidden="true" className="animate-spin" size={18} />
            <span>{status === 'preparing'
              // Real-person tasks register their reference images before they may generate.
              ? (task?.review ? m.workflow_canvas_run_status_preparing_progress({ ready: task.review.ready, total: task.review.total }) : m.workflow_canvas_run_status_preparing())
              : status === 'queued' ? m.workflow_canvas_run_status_queued() : m.workflow_canvas_run_status_running()}</span>
          </div>
        ) : null}
        {isFailed ? (
          // Without this a failed task reads as "no output selected", which is indistinguishable
          // from a node that was never run. The history rail carries the full error, so the
          // overlay doubles as the way in.
          <button
            className={failedOverlayClassName}
            data-mina-canvas-ignore="true"
            onClick={() => (offerRealPerson ? openSettings(true) : toggleHistoryPanel(id))}
            // The person's own upstream's words, when it was their connection, name the real cause.
            title={[task?.error?.message, upstreamFailureFromParams(task?.error?.params)?.message].filter(Boolean).join('\n') || undefined}
            type="button"
          >
            {isRealPersonRejected
              ? <ScanFace aria-hidden="true" className="text-warning" size={18} />
              : isContentRejected
                ? <ShieldAlert aria-hidden="true" className="text-warning" size={18} />
                : <AlertCircle aria-hidden="true" className="text-destructive" size={18} />}
            <span>
              {status === 'cancelled'
                ? m.workflow_canvas_node_generation_cancelled()
                : isRealPersonRejected
                  ? m.workflow_canvas_node_real_person_rejected()
                  : isContentRejected
                    ? m.workflow_canvas_node_content_rejected()
                    : m.workflow_canvas_node_generation_failed()}
            </span>
            <span className={failedOverlayMessageClassName}>
              {task?.error?.message ?? m.workflow_canvas_node_generation_failed_hint()}
            </span>
            {offerRealPerson ? (
              <span className="mt-1 inline-flex h-6 items-center gap-1 rounded-sm bg-foreground px-2 text-micro font-medium text-background">
                {m.workflow_canvas_node_real_person_turn_on()}
              </span>
            ) : null}
          </button>
        ) : null}
      </div>
      <MediaOutputStrip
        mediaView={mediaView}
        resources={visiblePreview.resources}
        onSelect={(selected) => {
          if (taskId) {
            onSelectOutput(id, taskId, selected.id, selected.index)
          }
        }}
      />
    </article>
    )}
    </NodeAssetContextMenu>
  )
})
