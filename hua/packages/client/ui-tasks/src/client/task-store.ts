/** Client state shared by the sidebar entry, the task list and the completion notices. */

import type { GenTaskId } from '@hua/ids'
import type { CanvasFocus, ViewingTarget } from '@hua/ui-layout/client'
import type { TaskQueueEvent, TaskQueueItem, TaskQueueListRequest, TaskQueuePage } from '../types.ts'
import { isTaskActive, mergeTaskUpdate, needsAttention, outcomeKey } from './task-queue-model.ts'

/** Host calls and client events used by {@link TaskStore}. */
export interface TaskActions {
  readonly listTasks: (request: TaskQueueListRequest) => Promise<TaskQueuePage>
  readonly cancelTask: (taskId: GenTaskId) => Promise<TaskQueueItem | null>
  readonly retryTask: (taskId: GenTaskId, options?: { readonly confirmUnknown?: boolean; readonly downloadOnly?: boolean }) => Promise<TaskQueueItem>
  readonly watchTasks: (onEvent: (event: TaskQueueEvent) => void) => () => void
  /** Runs after the Host connection was replaced, which ends every open watch. */
  readonly onReset: (refresh: () => void) => () => void
  readonly locateNode: (target: CanvasFocus) => void
  readonly isViewing: (target: ViewingTarget) => boolean
  /** Runs only while the window is hidden. */
  readonly notifySystem: (task: TaskQueueItem) => void
}

/** The entry that anchors the open list. */
export type TaskListAnchor = 'sidebar' | 'leading'

/** Immutable snapshot rendered by every task view. */
export interface TaskState {
  readonly phase: 'loading' | 'ready' | 'error'
  readonly tasks: readonly TaskQueueItem[]
  /** Cursor for older history, absent once everything is loaded. */
  readonly next: GenTaskId | undefined
  readonly loadingMore: boolean
  readonly actionFailed: boolean
  readonly busy: ReadonlySet<GenTaskId>
  /** Outcome keys of viewed failures. */
  readonly seen: ReadonlySet<string>
  /** Outcomes opened from a notice or first read here stay in the list for this visit. */
  readonly listed: ReadonlySet<string>
  /** True once this launch had a task to report, which keeps the entry available. */
  readonly used: boolean
  readonly openAt: TaskListAnchor | undefined
  /** Changes with every {@link TaskStore.open}, so an open list returns to its recent tasks. */
  readonly visit: number
  readonly confirming: { readonly task: TaskQueueItem; readonly from: TaskListAnchor | undefined } | undefined
  /** Completions since the last notice closed, oldest first. */
  readonly succeeded: readonly TaskQueueItem[]
  /** Failures and unconfirmed outcomes the user has not viewed, oldest first. */
  readonly failed: readonly TaskQueueItem[]
}

const SEEN_KEY = 'hua.tasks.seen-failures'

function readSeen(storage: Pick<Storage, 'getItem'> | undefined): ReadonlySet<string> {
  try {
    const value: unknown = JSON.parse(storage?.getItem(SEEN_KEY) ?? '[]')
    return new Set(Array.isArray(value) ? value.filter(item => typeof item === 'string') : [])
  } catch (_error) {
    // Unreadable marks only show old failures once more.
    return new Set()
  }
}

/** Loads and follows the Host's tasks for the plugin's lifetime, so closing a view loses nothing. */
export class TaskStore {
  readonly #listeners = new Set<() => void>()
  #state: TaskState
  #loads = 0

  constructor(
    readonly actions: TaskActions,
    private readonly storage?: Pick<Storage, 'getItem' | 'setItem'>,
  ) {
    this.#state = {
      phase: 'loading', tasks: [], next: undefined, loadingMore: false, actionFailed: false,
      busy: new Set(), seen: readSeen(storage), listed: new Set(), used: false, openAt: undefined, visit: 0, confirming: undefined, succeeded: [], failed: [],
    }
  }

  readonly getSnapshot = (): TaskState => this.#state
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  /** @returns Disposer that ends the watch and ignores requests still in flight. */
  start(): () => void {
    let stopWatch = this.#watch()
    const offReset = this.actions.onReset(() => {
      stopWatch()
      stopWatch = this.#watch()
      void this.load()
    })
    void this.load()
    return () => {
      stopWatch()
      offReset()
      this.#loads += 1
    }
  }

  /** Read the newest page and refresh every task held as unresolved. Those that settled while disconnected are reported like live ones. */
  async load(): Promise<void> {
    const request = ++this.#loads
    this.#set({ phase: 'loading', loadingMore: false })
    try {
      const known = this.#state.tasks.filter(({ status }) => status !== 'succeeded' && status !== 'cancelled').map(task => task.taskId)
      const page = await this.actions.listTasks(known.length ? { known } : {})
      if (request !== this.#loads) return
      for (const task of page.items) this.#accept(task, false)
      this.#set({ phase: 'ready', next: page.next })
    } catch (_error) {
      // The list offers a retry; transport details do not help the user.
      if (request === this.#loads) this.#set({ phase: 'error' })
    }
  }

  /** Read the next page of older tasks. */
  async loadMore(): Promise<void> {
    const { next, loadingMore } = this.#state
    if (!next || loadingMore) return
    const request = this.#loads
    this.#set({ loadingMore: true, actionFailed: false })
    try {
      const page = await this.actions.listTasks({ before: next })
      if (request !== this.#loads) return
      for (const task of page.items) this.#accept(task, false)
      this.#set({ next: page.next, loadingMore: false })
    } catch (_error) {
      // The control stays available for another attempt.
      if (request === this.#loads) this.#set({ loadingMore: false, actionFailed: true })
    }
  }

  /**
   * @param at - Visible entry that anchors the list.
   * @param notice - Results to reveal when the user follows a notice.
   */
  open(at: TaskListAnchor, notice: readonly TaskQueueItem[] = []): void {
    this.#set({ openAt: at, visit: this.#state.visit + 1, listed: new Set(notice.map(outcomeKey)) })
  }

  /** @param tasks - Tasks the user now sees. Their notices close and their failures are read. */
  viewed(tasks: readonly TaskQueueItem[]): void {
    const ids = new Set(tasks.map(task => task.taskId))
    const { seen, listed } = this.#state
    const unread = tasks.filter(task => task.status === 'failed' && !seen.has(outcomeKey(task)))
    if (!unread.length && ![...this.#state.succeeded, ...this.#state.failed].some(task => ids.has(task.taskId))) return
    this.#set({
      succeeded: this.#state.succeeded.filter(task => !ids.has(task.taskId)),
      failed: this.#state.failed.filter(task => !ids.has(task.taskId)),
      ...(unread.length && { seen: this.#read(unread), listed: new Set([...listed, ...unread.map(outcomeKey)]) }),
    })
  }

  close = (): void => {
    if (this.#state.openAt) this.#set({ openAt: undefined, actionFailed: false })
  }

  /** @param task - Task whose node becomes the canvas focus. */
  locate(task: TaskQueueItem): void {
    this.close()
    this.viewed([task])
    this.actions.locateNode({ canvasId: task.canvasId, nodeId: task.nodeId })
  }

  /** @param kind - Notice to close. Closing one failure reads it. A merged notice names none, so its failures stay unread. */
  dismiss(kind: 'succeeded' | 'failed'): void {
    const closed = this.#state[kind]
    if (!closed.length) return
    if (closed.length === 1) this.viewed(closed)
    else this.#set({ [kind]: [] })
  }

  cancel(task: TaskQueueItem): Promise<void> {
    return this.#run(task, () => this.actions.cancelTask(task.taskId))
  }

  /** @param task - Failed task to run again. An unconfirmed task first asks, because it may be charged twice. */
  async retry(task: TaskQueueItem): Promise<void> {
    if (task.status === 'unknown') {
      this.#set({ confirming: { task, from: this.#state.openAt }, openAt: undefined })
      return
    }
    await this.#run(task, () => this.actions.retryTask(task.taskId,
      task.cloudDisplay?.phase === 'download_failed' ? { downloadOnly: true } : undefined))
  }

  /** @param confirmed - Whether the user accepts a possible second charge. */
  async answer(confirmed: boolean): Promise<void> {
    const { confirming } = this.#state
    if (!confirming) return
    this.#set({ confirming: undefined, openAt: confirming.from })
    const { task } = confirming
    if (confirmed) await this.#run(task, () => this.actions.retryTask(task.taskId, { confirmUnknown: true }))
  }

  dismissError = (): void => { this.#set({ actionFailed: false }) }

  #watch(): () => void {
    return this.actions.watchTasks(event => { this.#accept(event.task, event.kind === 'settled') })
  }

  async #run(task: TaskQueueItem, request: () => Promise<TaskQueueItem | null>): Promise<void> {
    const { taskId } = task
    if (this.#state.busy.has(taskId)) return
    this.#set({ actionFailed: false, busy: new Set([...this.#state.busy, taskId]) })
    try {
      const updated = await request()
      if (updated) this.#accept(updated, false)
    } catch (_error) {
      // The row keeps its last confirmed state and the list reports the failed action.
      this.#set({ actionFailed: true })
    } finally {
      this.#set({ busy: new Set([...this.#state.busy].filter(id => id !== taskId)) })
    }
  }

  /** Every source of task states ends here, so an outdated response or event changes neither the list nor the notices. */
  #accept(task: TaskQueueItem, settled: boolean): void {
    const previous = this.#state.tasks.find(item => item.taskId === task.taskId)
    const tasks = mergeTaskUpdate(this.#state.tasks, task)
    if (!tasks.includes(task)) return
    const key = outcomeKey(task)
    // A retry supersedes the notice about its earlier outcome.
    const { succeeded, failed, seen } = this.#state
    const superseded = (item: TaskQueueItem) => item.taskId === task.taskId && outcomeKey(item) !== key
    this.#set({
      tasks,
      used: this.#state.used || settled || isTaskActive(task.status) || needsAttention(task, seen),
      ...(succeeded.some(superseded) && { succeeded: succeeded.filter(item => !superseded(item)) }),
      ...(failed.some(superseded) && { failed: failed.filter(item => !superseded(item)) }),
    })
    const finished = !isTaskActive(task.status) && task.status !== 'cancelled'
    const repeated = previous && outcomeKey(previous) === key && !isTaskActive(previous.status)
    if (finished && !repeated && (settled || previous)) this.#announce(task)
  }

  #announce(task: TaskQueueItem): void {
    if (document.hidden) this.actions.notifySystem(task)
    else if (this.actions.isViewing(task)) {
      this.viewed([task])
      return
    }
    const kind = task.status === 'succeeded' ? 'succeeded' : 'failed'
    this.#set({ [kind]: [...this.#state[kind].filter(item => item.taskId !== task.taskId), task] })
  }

  /** @returns Read marks including these failures, after saving them for the next launch. */
  #read(failures: readonly TaskQueueItem[]): ReadonlySet<string> {
    const seen = new Set([...this.#state.seen, ...failures.map(outcomeKey)])
    // Older pages are not loaded after a restart, so only current failures are worth keeping.
    const current = this.#state.tasks.filter(task => task.status === 'failed').map(outcomeKey).filter(key => seen.has(key))
    try {
      this.storage?.setItem(SEEN_KEY, JSON.stringify(current))
    } catch (_error) {
      // Without storage the failures show once more after a restart.
    }
    return seen
  }

  #set(patch: Partial<TaskState>): void {
    this.#state = { ...this.#state, ...patch }
    for (const listener of this.#listeners) listener()
  }
}
