import { Link2, LoaderCircle, RefreshCw } from 'lucide-react'
import type { Task } from '@mina/contracts/modules/tasks'
import { isActiveTaskStatus } from '@mina/contracts/modules/tasks'

import { useMessages } from '../../../../../app/i18n-provider'
import { continuationSourceOf } from '../../../domain/continuation'
import { focusCanvasNode } from '../../../react-flow/canvas-viewport-focus'
import { outputTaskIdOf, useNodeRuntimeStore } from '../../../store/node-runtime-store'
import { useCanvasNode } from '../../../store/selectors'
import { useWorkflowRuntimeStore } from '../../../store/workflow-runtime-store'

const chipClassName = 'nodrag nopan nowheel inline-flex h-5 max-w-full items-center gap-1 truncate rounded-sm px-1.5 text-micro font-medium shadow-sm ring-1'

/** The version of `sourceNodeId` this node's shown task was rendered from. */
const readSourceTask = (task: Task | undefined, sourceNodeId: string): string | undefined => {
  const media = task?.config.media
  if (!media) return undefined
  const inputs = [...media.inputImages, ...media.referenceImages, ...(media.firstFrame ? [media.firstFrame] : [])]
  const source = inputs.find(input => input.source && 'nodeId' in input.source && input.source.nodeId === sourceNodeId)?.source
  return source && 'taskId' in source ? source.taskId : undefined
}

/**
 * On a continuation's preview (docs/design/agent-plaza/37 §5–7, 38): which shot it continues; that its run waits
 * for that shot to finish; that that shot has no video yet; and that its video does not open on the version shown
 * there now (another version, or made before it continued that shot).
 */
export function ContinuationBadge({ nodeId, task }: { nodeId: string; task: Task | undefined }) {
  const m = useMessages()
  const node = useCanvasNode(nodeId)
  const sourceNodeId = continuationSourceOf(node)
  const sourceNode = useCanvasNode(sourceNodeId ?? '')
  const sourceRuntime = useNodeRuntimeStore(state => sourceNodeId ? state.byNodeId[sourceNodeId] : undefined)
  const pendingHere = useWorkflowRuntimeStore(state => state.pendingNodeIds.includes(nodeId))
  const sourceInRun = useWorkflowRuntimeStore(state => Boolean(sourceNodeId && state.runningNodeIds.includes(sourceNodeId)))
  const actions = useWorkflowRuntimeStore(state => state.actions)
  if (!sourceNodeId || !sourceNode) return null
  const title = sourceNode.data.title
  const pinned = 'mediaView' in sourceNode.data ? sourceNode.data.mediaView?.taskId : undefined
  const sourceShown = pinned ?? outputTaskIdOf(sourceRuntime)
  const sourceHasVideo = Boolean(pinned) || sourceRuntime?.status === 'succeeded' || Boolean(sourceRuntime?.latestSucceededTaskId)
  const sourceBusy = !pinned && (sourceInRun || isActiveTaskStatus(sourceRuntime?.status))
  const readTask = readSourceTask(task, sourceNodeId)
  const locate = (event: { stopPropagation(): void }) => { event.stopPropagation(); focusCanvasNode(sourceNodeId) }

  if (pendingHere && sourceBusy) {
    return (
      <button className={`${chipClassName} bg-surface-container-lowest/95 text-foreground-secondary ring-border`} onClick={locate}
        title={m.workflow_canvas_continuation_waiting_hint({ node: title })} type="button">
        <LoaderCircle aria-hidden="true" className="animate-spin" size={11} />
        <span className="truncate">{m.workflow_canvas_continuation_waiting({ node: title })}</span>
      </button>
    )
  }
  if (!sourceHasVideo && !pendingHere) {
    return (
      <button className={`${chipClassName} bg-surface-container-lowest/95 text-warning ring-warning/40`}
        onClick={(event) => {
          event.stopPropagation()
          // The platform holds this shot until the one it continues has finished.
          if (sourceBusy) actions.onRunNode(nodeId)
          else void actions.onRunSelection([sourceNodeId, nodeId])
        }}
        title={m.workflow_canvas_continuation_no_source({ node: title })}
        type="button">
        <Link2 aria-hidden="true" size={11} />
        <span className="truncate">{sourceBusy ? m.workflow_canvas_continuation_then_run({ node: title }) : m.workflow_canvas_continuation_run_together({ node: title })}</span>
      </button>
    )
  }
  const settled = task && !isActiveTaskStatus(task.status) && !pendingHere
  const notContinued = settled && task.status === 'succeeded' && !readTask
  const otherVersion = settled && readTask && sourceShown && readTask !== sourceShown
  if (notContinued || otherVersion) {
    return (
      <button className={`${chipClassName} bg-surface-container-lowest/95 text-warning ring-warning/40`}
        onClick={(event) => { event.stopPropagation(); actions.onRunNode(nodeId) }}
        title={notContinued ? m.workflow_canvas_continuation_not_continued({ node: title }) : m.workflow_canvas_continuation_source_changed({ node: title })}
        type="button">
        <RefreshCw aria-hidden="true" size={11} />
        <span className="truncate">{m.workflow_canvas_continuation_rerun()}</span>
      </button>
    )
  }
  return (
    <button className={`${chipClassName} bg-surface-container-lowest/95 text-foreground-secondary ring-border`}
      onClick={locate}
      title={m.workflow_canvas_tail_frame_locate()}
      type="button">
      <Link2 aria-hidden="true" size={11} />
      <span className="truncate">{m.workflow_canvas_continuation_of({ node: title })}</span>
    </button>
  )
}
