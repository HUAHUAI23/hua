import { Panel } from '@xyflow/react'
import { useInfiniteQuery } from '@tanstack/react-query'
import type { WorkflowNodeTaskHistoryResponse } from '@mina/contracts/modules/workflows'
import { AlertCircle, Check, Clapperboard, Clock, Loader2, ScanFace, ShieldAlert, X } from 'lucide-react'
import type { TaskStatus } from '@mina/contracts/modules/tasks'
import { formatDateTime } from '@mina/i18n'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { MediaImage } from '../../../../components/media/MediaImage'
import { UpstreamFailureDetails, upstreamFailureFromParams } from '../../../../components/ai/UpstreamFailureDetails'
import { useI18n, useMessages } from '../../../../app/i18n-provider'
import { workflowKeys } from '../../api/workflow-keys'
import { listNodeTasks } from '../../api/workflow-queries'
import { isMediaGenerationNode } from '../../domain/canvas-node-types'
import { isContentRejectionError, isRealPersonRejectionError } from '../../domain/task-error'
import { useGenerationSettingsStore } from '../../store/generation-settings-store'
import { historyThumbnailResource } from '../../media/history-thumbnail'
import { resolveNodeTaskStatus } from '../../media/node-task-status'
import { primarySelectableResources } from '../../utils/media-view'
import { useCanvasStore } from '../../store/canvas-store'
import { useCanvasUiStore } from '../../store/canvas-ui-store'
import { useNodeRuntimeStore } from '../../store/node-runtime-store'
import { useCanvasNode, useCanvasWorkflowId } from '../../store/selectors'

const railPanelClassName = 'mina-wc-history-rail nodrag nowheel nopan pointer-events-auto'
const railShellClassName = 'mina-wc-floating-surface grid max-h-[min(78dvh,46rem)] w-[26.5rem] min-h-0 grid-rows-[auto_auto_minmax(0,1fr)] gap-2.5 overflow-hidden rounded-md p-4 border border-border bg-surface-container-low'
const railHeaderClassName = 'flex items-center justify-between gap-3 pb-1'
const closeButtonClassName = 'flex size-7 flex-none items-center justify-center rounded-md border border-border bg-surface-container-low p-0 text-foreground-quaternary transition-colors hover:bg-accent hover:text-foreground'
const followButtonClassName = 'group flex min-h-11 items-center justify-between gap-3 rounded-md border border-border bg-surface-container-low px-3.5 py-2.5 text-left text-sm font-semibold text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground aria-pressed:border-input aria-pressed:bg-accent aria-pressed:text-foreground'
const listClassName = 'grid min-h-0 content-start gap-2.5 overflow-auto pr-1 [scrollbar-gutter:stable]'
const taskCardClassName = 'group grid min-w-0 gap-2.5 rounded-md border border-border bg-surface-container-lowest p-3 transition-colors hover:bg-accent'
const historyPreviewClassName = 'relative flex aspect-[16/10] w-full min-w-0 items-center justify-center overflow-hidden rounded-md border border-border bg-surface-container-high p-0 text-xs font-semibold text-foreground-quaternary transition-colors hover:border-input'
const historyPreviewSelectedClassName = 'border-foreground ring-2 ring-input'
const outputStripClassName = 'flex max-w-full gap-2.5 overflow-x-auto px-0.5 py-1.5'
const thumbButtonClassName = 'relative flex aspect-[16/10] h-9 flex-none items-center justify-center overflow-hidden rounded-md border border-border bg-surface-container-high p-0 text-xs font-semibold text-foreground-quaternary transition-colors hover:border-input hover:text-foreground aria-pressed:border-foreground aria-pressed:ring-1 aria-pressed:ring-foreground'
const loadMoreButtonClassName = 'flex min-h-9 w-full items-center justify-center rounded-md border border-border bg-surface-container-low px-3 py-2 text-xs font-semibold text-foreground-secondary transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60'
const emptyClassName = 'grid min-h-32 place-items-center rounded-md border border-dashed border-border bg-surface-container-low p-5 text-center text-sm font-semibold text-foreground-quaternary'
const historyPlaceholderClassName = 'absolute inset-0 grid place-items-center bg-surface-container-high text-center text-xs font-semibold text-foreground-quaternary'

const statusLabel = (status: TaskStatus | undefined, m: ReturnType<typeof useMessages>): string => {
  switch (status) {
    case 'preparing':
      return m.workflow_canvas_run_status_preparing()
    case 'queued':
      return m.workflow_canvas_run_status_queued()
    case 'running':
      return m.workflow_canvas_run_status_running()
    case 'failed':
    case 'cancelled':
      return m.workflow_canvas_run_status_failed()
    default:
      return m.workflow_canvas_run_status_succeeded()
  }
}

/**
 * Right-docked rail listing a media node's task history. Selecting a thumbnail pins the node's
 * mediaView (collaborative, via Yjs) and restores that task's prompt, so every participant sees
 * the same choice with the prompt that produced it; "Follow latest"
 * clears the pin and lets the node track the newest task from the facts layer. Live task status
 * comes from the node-runtime store so entries flip from "Generating…" to a thumbnail in place.
 */
export function NodeHistoryRail() {
  const m = useMessages()
  const settingsAvailable = useGenerationSettingsStore((state) => state.available)
  const openSettings = useGenerationSettingsStore((state) => state.setOpen)
  const { locale } = useI18n()
  const workflowId = useCanvasWorkflowId()
  const nodeId = useCanvasUiStore((state) => state.historyPanelNodeId)
  const closeHistoryPanel = useCanvasUiStore((state) => state.closeHistoryPanel)
  const setNodeMediaView = useCanvasStore((state) => state.setNodeMediaView)
  const node = useCanvasNode(nodeId ?? '')
  const mediaView = isMediaGenerationNode(node) ? node.data.mediaView : undefined
  const runtime = useNodeRuntimeStore((state) => (nodeId ? state.byNodeId[nodeId] : undefined))
  const enabled = Boolean(nodeId && workflowId && isMediaGenerationNode(node))
  const query = useInfiniteQuery<WorkflowNodeTaskHistoryResponse, Error, { pages: WorkflowNodeTaskHistoryResponse[]; pageParams: Array<string | undefined> }, ReturnType<typeof workflowKeys.nodeTasks>, string | undefined>({
    enabled,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const page = await listNodeTasks(workflowId ?? '', nodeId ?? '', {
        ...(typeof pageParam === 'string' ? { cursor: pageParam } : {}),
      })
      // What each task ran with, so a chosen older output is compared against its own inputs.
      useNodeRuntimeStore.getState().recordInputDigests(nodeId ?? '', Object.fromEntries(
        page.items.flatMap((item) => (item.inputDigest ? [[item.task.id, item.inputDigest]] : []))))
      return page
    },
    queryKey: workflowKeys.nodeTasks(workflowId ?? '', nodeId ?? ''),
  })

  if (!enabled || !nodeId) {
    return null
  }

  const isFollowingLatest = !mediaView?.taskId
  const historyItems = query.data?.pages.flatMap((page) => page.items) ?? []
  const selectedMediaView = mediaView

  return (
    <Panel position="top-right" className={railPanelClassName} data-mina-canvas-ignore="true" data-mina-canvas-panel-root="true">
      <section className={railShellClassName} aria-label={m.workflow_canvas_task_history()}>
        <div className={railHeaderClassName}>
          <div className="grid min-w-0 gap-0.5">
            <span className="text-micro font-medium tracking-widest text-foreground-quaternary uppercase">
              {m.workflow_canvas_history_eyebrow()}
            </span>
            <div className="flex items-center gap-2">
              <strong className="text-base font-semibold tracking-tight text-foreground">
                {m.workflow_canvas_task_history()}
              </strong>
              <span className="inline-flex items-center justify-center rounded-full bg-surface-container-high px-2 py-0.5 text-xs font-semibold text-foreground-secondary">
                {historyItems.length}
              </span>
            </div>
          </div>
          <button aria-label={m.workflow_canvas_close_history()} className={closeButtonClassName} onClick={closeHistoryPanel} type="button">
            <X aria-hidden="true" size={15} />
          </button>
        </div>

        <button
          aria-pressed={isFollowingLatest}
          className={followButtonClassName}
          onClick={() => setNodeMediaView(nodeId, undefined)}
          type="button"
        >
          <span className="grid min-w-0 gap-0.5">
            <span className="text-foreground">{isFollowingLatest ? m.workflow_canvas_following_latest() : m.workflow_canvas_follow_latest()}</span>
            <span className="text-xs font-medium text-foreground-quaternary group-aria-pressed:text-muted-foreground">
              {m.workflow_canvas_history_follow_hint()}
            </span>
          </span>
          <span className="grid size-5 flex-none place-items-center rounded-md bg-surface-container-highest text-foreground-quaternary transition-colors group-aria-pressed:bg-foreground group-aria-pressed:text-background">
            {isFollowingLatest ? <Check aria-hidden="true" size={12} className="stroke-[3]" /> : <Loader2 aria-hidden="true" size={12} className="animate-spin" />}
          </span>
        </button>

        <div className={listClassName}>
          {historyItems.map((item) => {
            const resources = primarySelectableResources(item.task.output)
            const liveStatus = resolveNodeTaskStatus({
              factsStatus: runtime?.taskStatuses[item.task.id],
              serverStatus: item.task.status,
            })
            const pendingLabel = statusLabel(liveStatus, m)
            const selectedResource = resources.find((resource) => (
              selectedMediaView?.taskId === item.task.id &&
              (selectedMediaView.outputResourceId ? selectedMediaView.outputResourceId === resource.id : selectedMediaView.outputIndex === resource.index)
            ))
            const fallbackResource = resources[0]
            const displayResource = selectedResource ?? fallbackResource
            const previewResource = displayResource ? historyThumbnailResource(item.task.output, displayResource) : undefined
            const active = liveStatus === 'queued' || liveStatus === 'running'
            const isSelected = Boolean(selectedResource)

            return (
              <article
                className={cn(
                  taskCardClassName,
                  isSelected && 'border-foreground bg-surface-container-lowest'
                )}
                key={`${item.workflowRunId}:${item.task.id}`}
              >
                <div className="flex min-w-0 items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    {liveStatus === 'succeeded' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-surface-container-high px-2 py-0.5 text-xs font-semibold text-foreground-secondary border border-border">
                        <Check className="size-3 text-muted-foreground stroke-[2.5]" />
                        {pendingLabel}
                      </span>
                    ) : liveStatus === 'failed' || liveStatus === 'cancelled' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-surface-container-high px-2 py-0.5 text-xs font-semibold text-foreground-secondary border border-border">
                        <AlertCircle className="size-3 text-destructive" />
                        {pendingLabel}
                      </span>
                    ) : liveStatus === 'running' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-surface-container-high px-2 py-0.5 text-xs font-semibold text-foreground-secondary border border-border">
                        <Loader2 className="size-3 animate-spin text-muted-foreground" />
                        {pendingLabel}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-surface-container-low px-2 py-0.5 text-xs font-semibold text-muted-foreground border border-border">
                        <Clock className="size-3 text-foreground-quaternary" />
                        {pendingLabel}
                      </span>
                    )}
                  </div>
                  <time className="flex-none text-xs font-medium text-foreground-quaternary" dateTime={item.task.createdAt}>
                    {formatDateTime(item.task.createdAt, locale)}
                  </time>
                </div>

                {item.task.error ? (
                  isRealPersonRejectionError(item.task.error) ? (
                    <div role="alert" className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 p-2.5 text-xs text-foreground-secondary">
                      <ScanFace className="mt-0.5 size-3.5 flex-none text-warning" />
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="font-medium text-foreground">{m.workflow_canvas_node_real_person_rejected()}</span>
                        <span className="break-words leading-relaxed">{item.task.error.message}</span>
                        <UpstreamFailureDetails className="mt-1" failure={upstreamFailureFromParams(item.task.error.params)} taskId={item.task.externalTaskId} />
                        {settingsAvailable ? (
                          <Button className="mt-1 h-7 w-fit px-2 text-xs" onClick={() => openSettings(true)} size="sm" type="button" variant="outline">
                            {m.workflow_canvas_node_real_person_turn_on()}
                          </Button>
                        ) : null}
                      </span>
                    </div>
                  ) : isContentRejectionError(item.task.error) ? (
                    <div role="alert" className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 p-2.5 text-xs text-foreground-secondary">
                      <ShieldAlert className="mt-0.5 size-3.5 flex-none text-warning" />
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="font-medium text-foreground">{m.workflow_canvas_task_content_rejected_label()}</span>
                        <span className="break-words leading-relaxed">{item.task.error.message}</span>
                        <UpstreamFailureDetails className="mt-1" failure={upstreamFailureFromParams(item.task.error.params)} taskId={item.task.externalTaskId} />
                      </span>
                    </div>
                  ) : (
                    // A plain failure is the card's own content, not a box within it.
                    <div className="grid min-w-0 gap-1">
                      <p className="m-0 break-words text-sm font-medium leading-snug text-foreground">{item.task.error.message}</p>
                      <UpstreamFailureDetails failure={upstreamFailureFromParams(item.task.error.params)} taskId={item.task.externalTaskId} />
                    </div>
                  )
                ) : null}

                {resources.length > 0 ? (
                  <>
                    <button
                      aria-label={m.workflow_canvas_select_output({
                        label: displayResource?.role ?? displayResource?.kind ?? '',
                        index: (displayResource?.index ?? 0) + 1,
                      })}
                      aria-pressed={Boolean(selectedResource)}
                      className={cn(historyPreviewClassName, selectedResource && historyPreviewSelectedClassName)}
                      onClick={() => {
                        if (!displayResource) {
                          return
                        }
                        setNodeMediaView(nodeId, {
                          taskId: item.task.id,
                          outputResourceId: displayResource.id,
                          outputIndex: displayResource.index,
                        }, item.task.config.prompt)
                      }}
                      type="button"
                    >
                      {previewResource?.kind === 'image' ? (
                        <MediaImage
                          alt=""
                          className="absolute inset-0 size-full object-cover"
                          fallback={<span className={historyPlaceholderClassName}>{m.workflow_canvas_history_no_output()}</span>}
                          loading="lazy"
                          source={{ type: 'media', media: previewResource }}
                        />
                      ) : previewResource?.kind === 'video' ? (
                        <div className="absolute inset-0 grid place-items-center bg-surface-container-high text-foreground-quaternary">
                          <Clapperboard aria-hidden="true" size={20} />
                        </div>
                      ) : (
                        <span className={historyPlaceholderClassName}>{m.workflow_canvas_history_no_output()}</span>
                      )}
                    </button>
                    {resources.length > 1 ? (
                      <div className={outputStripClassName}>
                        {resources.map((resource) => {
                          const thumbResource = historyThumbnailResource(item.task.output, resource)
                          const selected =
                            selectedMediaView?.taskId === item.task.id &&
                            (selectedMediaView.outputResourceId ? selectedMediaView.outputResourceId === resource.id : selectedMediaView.outputIndex === resource.index)
                          return (
                            <button
                              aria-label={m.workflow_canvas_select_output({ label: resource.role ?? resource.kind, index: resource.index + 1 })}
                              aria-pressed={selected}
                              className={thumbButtonClassName}
                              key={resource.id}
                              onClick={() =>
                                setNodeMediaView(nodeId, {
                                  taskId: item.task.id,
                                  outputResourceId: resource.id,
                                  outputIndex: resource.index,
                                }, item.task.config.prompt)
                              }
                              type="button"
                            >
                              {thumbResource?.kind === 'image' ? (
                                <MediaImage
                                  alt=""
                                  className="size-full object-cover"
                                  loading="lazy"
                                  source={{ type: 'media', media: thumbResource }}
                                />
                              ) : thumbResource?.kind === 'video' ? (
                                <Clapperboard aria-hidden="true" size={14} />
                              ) : resource.kind === 'video' || resource.role === 'generated_video' ? (
                                <Clapperboard aria-hidden="true" size={14} />
                              ) : (
                                <span>{resource.index + 1}</span>
                              )}
                            </button>
                          )
                        })}
                      </div>
                    ) : null}
                  </>
                ) : liveStatus === 'failed' || liveStatus === 'cancelled' ? null : (
                  <div className="rounded-md border border-dashed border-border bg-surface-container-low px-3 py-2 text-center text-xs font-semibold text-foreground-quaternary">
                    {active ? m.workflow_canvas_history_waiting_output() : m.workflow_canvas_history_no_output()}
                  </div>
                )}
              </article>
            )
          })}
          {query.hasNextPage ? (
            <button
              className={loadMoreButtonClassName}
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
              type="button"
            >
              {query.isFetchingNextPage
                ? m.workflow_canvas_task_history_loading_more()
                : m.workflow_canvas_task_history_load_more()}
            </button>
          ) : null}
          {historyItems.length === 0 ? (
            <div className={emptyClassName}>{m.workflow_canvas_no_tasks()}</div>
          ) : null}
        </div>
      </section>
    </Panel>
  )
}
