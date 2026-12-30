/** Pure state, summary, progress, error mapping, and notification helpers for `@hua/ui-tasks`. */

import type { GenTaskStatus } from '@hua/contracts'
import type { CanvasId, GenTaskId, NodeId } from '@hua/ids'
import type { TaskQueueItem } from '../types.ts'
import type { TasksLocaleKey } from './locales.ts'

/** Drawer tab filter modes. */
export type TaskQueueFilterTab = 'all' | 'active' | 'attention' | 'settled'

/** Aggregated counts shown on the bottom task bar and drawer header. */
export interface TaskQueueSummary {
  readonly total: number
  readonly running: number
  readonly queued: number
  readonly active: number
  readonly succeeded: number
  readonly failed: number
  readonly cancelled: number
  readonly unknown: number
  readonly attention: number
}

/** Progress bar presentation derived from explicit or stage-based task progress. */
export interface TaskProgressView {
  readonly value: number
  readonly indeterminate: boolean
}

/** In-app and optional system completion notification payload. */
export interface TaskCompletionNotice {
  readonly key: string
  readonly taskId: GenTaskId
  readonly modelName: string | null
  readonly status: 'succeeded' | 'failed' | 'unknown'
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly errorCode?: string
}

const DEFAULT_STAGE_PROGRESS: Readonly<Partial<Record<GenTaskStatus, number>>> = {
  queued: 8,
  submitting: 20,
  running: 55,
  downloading: 88,
  succeeded: 100,
}

const MAX_RETAINED_TASKS = 200

/**
 * Return whether a task is currently active (queued, submitting, running, or downloading).
 * @param status - generation task status.
 * @returns True when the task has not settled.
 */
export function isTaskActive(status: GenTaskStatus): boolean {
  return status === 'queued'
    || status === 'submitting'
    || status === 'running'
    || status === 'downloading'
}

/**
 * Return whether a task can be cancelled from the UI.
 * @param status - generation task status.
 * @returns True when cancellation is allowed.
 */
export function isTaskCancellable(status: GenTaskStatus): boolean {
  return isTaskActive(status)
}

/**
 * Return whether a task can be retried from the UI.
 * @param status - generation task status.
 * @returns True for failed or unknown tasks.
 */
export function isTaskRetryable(status: GenTaskStatus): boolean {
  return status === 'failed' || status === 'unknown'
}

/**
 * Compute running, queued, attention, and settled counts across a task list.
 * @param tasks - task queue items.
 * @returns Summary counts for the bottom bar and filter badges.
 */
export function summarizeTasks(tasks: readonly TaskQueueItem[]): TaskQueueSummary {
  let running = 0
  let queued = 0
  let succeeded = 0
  let failed = 0
  let cancelled = 0
  let unknown = 0
  for (const task of tasks) {
    switch (task.status) {
      case 'queued':
        queued += 1
        break
      case 'submitting':
      case 'running':
      case 'downloading':
        running += 1
        break
      case 'succeeded':
        succeeded += 1
        break
      case 'failed':
        failed += 1
        break
      case 'cancelled':
        cancelled += 1
        break
      case 'unknown':
        unknown += 1
        break
    }
  }
  return {
    total: tasks.length,
    running,
    queued,
    active: running + queued,
    succeeded,
    failed,
    cancelled,
    unknown,
    attention: failed + unknown,
  }
}

/**
 * Sort tasks with active tasks first, then newest updated/created first.
 * @param tasks - unsorted task items.
 * @returns New sorted array.
 */
export function sortTasks(tasks: readonly TaskQueueItem[]): TaskQueueItem[] {
  return tasks.toSorted((left, right) => {
    const leftActive = isTaskActive(left.status) ? 0 : 1
    const rightActive = isTaskActive(right.status) ? 0 : 1
    if (leftActive !== rightActive) return leftActive - rightActive
    if (right.updatedAt !== left.updatedAt) return right.updatedAt - left.updatedAt
    return right.createdAt - left.createdAt
  })
}

function displayRevision({ cloudDisplay, modelDisplay }: TaskQueueItem): number {
  return cloudDisplay?.revision ?? modelDisplay?.revision ?? 0
}

/**
 * Merge a streamed or mutated task update into the current list without regressing `statusVersion`.
 * @param current - existing task items.
 * @param incoming - newly received task snapshot.
 * @returns Updated sorted task list capped to `MAX_RETAINED_TASKS`.
 */
export function mergeTaskUpdate(
  current: readonly TaskQueueItem[],
  incoming: TaskQueueItem,
): TaskQueueItem[] {
  const existing = current.find(item => item.taskId === incoming.taskId)
  if (existing && (incoming.statusVersion < existing.statusVersion
    || (incoming.statusVersion === existing.statusVersion && displayRevision(incoming) < displayRevision(existing)))) {
    return [...current]
  }
  const next = existing
    ? current.map(item => (item.taskId === incoming.taskId ? incoming : item))
    : [incoming, ...current]
  return sortTasks(next).slice(0, MAX_RETAINED_TASKS)
}

/**
 * Filter task items for the selected drawer tab.
 * @param tasks - task items.
 * @param tab - selected filter tab.
 * @returns Matching task items in existing order.
 */
export function filterTasks(
  tasks: readonly TaskQueueItem[],
  tab: TaskQueueFilterTab,
): TaskQueueItem[] {
  switch (tab) {
    case 'all':
      return [...tasks]
    case 'active':
      return tasks.filter(task => isTaskActive(task.status))
    case 'attention':
      return tasks.filter(task => task.status === 'failed' || task.status === 'unknown')
    case 'settled':
      return tasks.filter(task => !isTaskActive(task.status))
  }
}

/**
 * Resolve the progress percentage and indeterminate mode for an active task.
 * @param task - task item.
 * @returns Progress view, or undefined for settled non-succeeded tasks.
 */
export function resolveTaskProgress(task: TaskQueueItem): TaskProgressView | undefined {
  if (!isTaskActive(task.status)) return undefined
  if (task.progress !== undefined && Number.isFinite(task.progress)) {
    const clamped = Math.max(0, Math.min(100, Math.round(task.progress)))
    return { value: clamped, indeterminate: false }
  }
  return {
    value: DEFAULT_STAGE_PROGRESS[task.status] ?? 0,
    indeterminate: true,
  }
}

/**
 * Map a generation task status to its locale key.
 * @param status - generation task status.
 * @returns Locale key in `@hua/ui-tasks`.
 */
export function mapTaskStatusLocaleKey(status: GenTaskStatus): TasksLocaleKey {
  switch (status) {
    case 'queued':
      return 'statusQueued'
    case 'submitting':
      return 'statusSubmitting'
    case 'running':
      return 'statusRunning'
    case 'downloading':
      return 'statusDownloading'
    case 'succeeded':
      return 'statusSucceeded'
    case 'failed':
      return 'statusFailed'
    case 'cancelled':
      return 'statusCancelled'
    case 'unknown':
      return 'statusUnknown'
  }
}

/**
 * Map a stable TSK/GEN error code to its localized summary key.
 * @param errorCode - optional stable error code from the Host.
 * @returns Locale key in `@hua/ui-tasks`.
 */
export function mapTaskErrorLocaleKey(errorCode?: string): TasksLocaleKey {
  switch (errorCode) {
    case 'HUA_GEN_INVALID_CONFIG':
      return 'errorInvalidConfig'
    case 'HUA_GEN_MODEL_NOT_FOUND':
      return 'errorModelUnavailable'
    case 'HUA_GEN_CONNECTION_MISSING':
      return 'errorConnectionMissing'
    case 'HUA_TASK_SUBMISSION_UNKNOWN':
      return 'errorSubmissionUnknown'
    case 'HUA_TASK_DOWNLOAD_FAILED':
      return 'errorDownloadFailed'
    case 'HUA_TASK_RESULT_EXPIRED':
      return 'errorResultExpired'
    case 'HUA_TASK_DEADLINE_EXCEEDED':
      return 'errorDeadlineExceeded'
    case 'HUA_MEDIA_REVIEW_UPLOAD_TIMEOUT':
      return 'mediaUploadTimeout'
    case 'HUA_TASK_ROUTE_UNAVAILABLE':
      return 'errorRouteUnavailable'
    case 'HUA_TASK_CANCELLED':
      return 'errorCancelled'
    case 'HUA_TASK_CANCEL_UNCONFIRMED':
      return 'errorCancelUnconfirmed'
    case 'HUA_TASK_NOT_FOUND':
      return 'errorNotFound'
    case 'HUA_TASK_STATE_CONFLICT':
      return 'errorStateConflict'
    case 'HUA_TASK_PERSISTENCE_FAILED':
      return 'errorPersistenceFailed'
    default:
      return 'errorGeneric'
  }
}

/**
 * Build a completion notification payload when a task settles into succeeded, failed, or unknown.
 * @param task - settled task snapshot.
 * @returns Notification payload, or undefined for cancelled/active tasks.
 */
export function buildSettlementNotice(task: TaskQueueItem): TaskCompletionNotice | undefined {
  if (task.status !== 'succeeded' && task.status !== 'failed' && task.status !== 'unknown') {
    return undefined
  }
  return {
    key: `${task.taskId}:${task.statusVersion}`,
    taskId: task.taskId,
    modelName: task.modelName,
    status: task.status,
    canvasId: task.canvasId,
    nodeId: task.nodeId,
    ...(task.errorCode ? { errorCode: task.errorCode } : {}),
  }
}

/**
 * Format a UTC millisecond timestamp as a compact local HH:MM:SS string.
 * @param timestampMs - UTC Unix millisecond timestamp.
 * @returns Formatted local time string.
 */
export function formatTaskTime(timestampMs: number): string {
  const date = new Date(timestampMs)
  if (Number.isNaN(date.getTime())) return '--:--'
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  const seconds = String(date.getSeconds()).padStart(2, '0')
  return `${hours}:${minutes}:${seconds}`
}
