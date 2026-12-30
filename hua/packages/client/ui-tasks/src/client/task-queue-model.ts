/** Pure state, summary, progress, cost, and error mapping helpers for `@hua/ui-tasks`. */

import { CLOUD_CREDIT_CURRENCY, type GenTaskStatus } from '@hua/contracts'
import { generationPause } from '@hua/ui-kit/client'
import type { TaskQueueCost, TaskQueueItem } from '../types.ts'
import type { TasksLocaleKey } from './locales.ts'

/** History filter modes. */
export type TaskQueueFilterTab = 'all' | 'active' | 'attention' | 'settled'

/** Counts and overall progress shown on the sidebar entry. */
export interface TaskSummary {
  /** Unfinished tasks that are progressing. */
  readonly generating: number
  /** Unfinished tasks waiting for a plugin, sign-in or connection. */
  readonly paused: number
  /** Tasks the user still has to look at or decide on. */
  readonly attention: number
  /** Mean progress of the generating tasks, 0–100. */
  readonly progress: number
}

/** Progress bar presentation derived from explicit or stage-based task progress. */
export interface TaskProgressView {
  readonly value: number
  readonly indeterminate: boolean
}

const DEFAULT_STAGE_PROGRESS: Readonly<Partial<Record<GenTaskStatus, number>>> = {
  queued: 8,
  submitting: 20,
  running: 55,
  downloading: 88,
  succeeded: 100,
}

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
 * @param task - task item.
 * @returns True while an unfinished task cannot progress without the user.
 */
export function isTaskPaused(task: TaskQueueItem): boolean {
  return isTaskActive(task.status) && Boolean(task.cloudDisplay?.pause ?? generationPause(task))
}

/**
 * Identify one failure, so that a failed retry is reported again.
 * @param task - settled task.
 * @returns Stable key for the task's current outcome.
 */
export function outcomeKey(task: TaskQueueItem): string {
  return `${task.taskId}:${task.statusVersion}`
}

/**
 * Unconfirmed tasks and paid results that were not retrieved wait for a decision. Other failures only until viewed.
 * @param task - task item.
 * @param seen - outcome keys of the failures already viewed.
 * @returns Whether the task still needs the user.
 */
export function needsAttention(task: TaskQueueItem, seen: ReadonlySet<string>): boolean {
  if (task.status === 'unknown') return true
  if (task.status !== 'failed') return false
  return task.cloudDisplay?.phase === 'download_failed' || !seen.has(outcomeKey(task))
}

/**
 * Compute the sidebar entry's counts and overall progress.
 * @param tasks - task queue items.
 * @param seen - outcome keys of the failures already viewed.
 * @returns Summary of the tasks that are unfinished or need the user.
 */
export function summarizeTasks(tasks: readonly TaskQueueItem[], seen: ReadonlySet<string>): TaskSummary {
  let paused = 0
  let attention = 0
  const progress: number[] = []
  for (const task of tasks) {
    if (isTaskPaused(task)) paused += 1
    else if (isTaskActive(task.status)) progress.push(resolveTaskProgress(task)?.value ?? 0)
    else if (needsAttention(task, seen)) attention += 1
  }
  const generating = progress.length
  return {
    generating, paused, attention,
    progress: generating ? Math.round(progress.reduce((sum, value) => sum + value, 0) / generating) : 0,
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
 * @returns Updated sorted task list.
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
  return sortTasks(next)
}

/**
 * Filter task items for the selected history tab.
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
    case 'HUA_TASK_MEDIA_REVIEW_FAILED':
      return 'reviewFailure'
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
 * A task whose local polling was stopped keeps running at the vendor.
 * @param task - task item.
 * @returns Whether only the local tracking ended.
 */
export function isLocalStop(task: TaskQueueItem): boolean {
  return task.source === 'byok' && task.status === 'cancelled' && task.errorCode === 'HUA_TASK_CANCELLED' && Boolean(task.errorDetail)
}

/**
 * Explain why a cloud task waits or what to do about it.
 * @param task - task item.
 * @returns Locale key, or undefined when its phase needs no explanation.
 */
export function taskHintKey({ cloudDisplay }: TaskQueueItem): TasksLocaleKey | undefined {
  const phase = cloudDisplay?.phase
  const hint = cloudDisplay?.pause
    ?? (phase === 'succeeded' || phase === 'cancelled' || phase === 'failed' || phase === 'unknown' ? undefined : phase)
  return hint && `cloudHint_${hint}`
}

/**
 * Explain why a task ended without a result.
 * @param task - task item.
 * @returns Locale key, or undefined when nothing failed or {@link taskHintKey} covers it.
 */
export function taskErrorKey(task: TaskQueueItem): TasksLocaleKey | undefined {
  if (task.cloudDisplay && task.cloudDisplay.phase !== 'failed') return undefined
  if (task.status !== 'failed' && (task.status !== 'cancelled' || !task.errorCode)) return undefined
  return isLocalStop(task) ? 'pollingStopped' : mapTaskErrorLocaleKey(task.errorCode)
}

/**
 * Reduce the list's explanations of an unsuccessful task to one line for its notice.
 * @param task - settled task.
 * @returns Locale key, or undefined for a success.
 */
export function taskReasonKey(task: TaskQueueItem): TasksLocaleKey | undefined {
  return task.status === 'unknown' ? 'unknownNotice' : taskErrorKey(task) ?? taskHintKey(task)
}

/**
 * Name a task by its node, then its model.
 * @param task - task item.
 * @returns Display name, or null when neither is known.
 */
export function taskName(task: TaskQueueItem): string | null {
  return task.title ?? task.modelName
}

/**
 * Format an amount without its estimate or charge wording.
 * @param cost - amount and currency recorded with the task.
 * @returns Locale key and amount text. Unpriced tasks and missing quotes have none.
 */
export function formatTaskCost(cost: TaskQueueCost): { key: TasksLocaleKey; amount: string } | undefined {
  const { amount, currency, actual } = cost
  if (currency === 'UNPRICED') return undefined
  if (currency === CLOUD_CREDIT_CURRENCY) {
    // A missing cloud quote is recorded as zero and must not read as free.
    if (!actual && amount === 0) return undefined
    return { key: actual ? 'creditsActual' : 'creditsEstimate', amount: String(amount) }
  }
  const text = amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6, useGrouping: false })
  return { key: actual ? 'costActual' : 'costEstimate', amount: `${currency} ${text}` }
}

/**
 * Format a UTC millisecond timestamp as a compact local time, with the date unless it is today.
 * @param timestampMs - UTC Unix millisecond timestamp.
 * @param now - current time in the same unit.
 * @returns Formatted local time string.
 */
export function formatTaskTime(timestampMs: number, now = Date.now()): string {
  const date = new Date(timestampMs)
  if (Number.isNaN(date.getTime())) return '--:--'
  const pad = (value: number) => String(value).padStart(2, '0')
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  return date.toDateString() === new Date(now).toDateString() ? time : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`
}
