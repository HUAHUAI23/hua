/** Client state shared by the sidebar entry, the task list and the completion notices. */

import type { GenTaskId } from '@hua/ids'
import type { CanvasFocus, ViewingTarget } from '@hua/ui-layout/client'
import type { TaskQueueEvent, TaskQueueItem, TaskQueuePage } from '../types.ts'
import { isTaskActive, mergeTaskUpdate, outcomeKey } from './task-queue-model.ts'

/** Host calls and client events used by {@link TaskStore}. */
export interface TaskActions {
  readonly listTasks: (before?: GenTaskId) => Promise<TaskQueuePage>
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
  readonly openAt: TaskListAnchor | undefined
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
      busy: new Set(), seen: readSeen(storage), openAt: undefined, confirming: undefined, succeeded: [], failed: [],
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

  /** Read the newest page. Tasks that settled while disconnected are reported like live ones. */
  async load(): Promise<void> {
    const request = ++this.#loads
    this.#set({ phase: 'loading', loadingMore: false })
    try {
      const page = await this.actions.listTasks()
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
      const page = await this.actions.listTasks(next)
      if (request !== this.#loads) return
      for (const task of page.items) this.#accept(task, false)
      this.#set({ next: page.next, loadingMore: false })
    } catch (_error) {
      // The control stays available for another attempt.
      if (request === this.#loads) this.#set({ loadingMore: false, actionFailed: true })
    }
  }

  /** @param at - Visible entry that anchors the list. Opening it counts as viewing every listed failure. */
  open(at: TaskListAnchor): void {
    this.#set({ openAt: at, failed: [], succeeded: [] })
    this.#markSeen(this.#state.tasks.filter(task => task.status === 'failed'))
  }

  close = (): void => {
    if (this.#state.openAt) this.#set({ openAt: undefined, actionFailed: false })
  }

  /** @param task - Task whose node becomes the canvas focus. */
  locate(task: TaskQueueItem): void {
    this.close()
    this.dismiss(task.status === 'succeeded' ? 'succeeded' : 'failed')
    this.actions.locateNode({ canvasId: task.canvasId, nodeId: task.nodeId })
  }

  /** @param kind - Notice to close. Closing the failure notice counts as viewing it. */
  dismiss(kind: 'succeeded' | 'failed'): void {
    const closed = this.#state[kind]
    if (!closed.length) return
    this.#set({ [kind]: [] })
    if (kind === 'failed') this.#markSeen(closed)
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

  #accept(task: TaskQueueItem, settled: boolean): void {
    const previous = this.#state.tasks.find(item => item.taskId === task.taskId)
    const tasks = mergeTaskUpdate(this.#state.tasks, task)
    const current = tasks.find(item => item.taskId === task.taskId)
    this.#set({ tasks })
    // A retry supersedes the notice about its earlier outcome.
    if (isTaskActive(task.status) && this.#state.failed.some(item => item.taskId === task.taskId)) {
      this.#set({ failed: this.#state.failed.filter(item => item.taskId !== task.taskId) })
    }
    const finished = current === task && !isTaskActive(task.status) && task.status !== 'cancelled'
    const repeated = previous && outcomeKey(previous) === outcomeKey(task) && !isTaskActive(previous.status)
    if (finished && !repeated && (settled || previous)) this.#announce(task)
  }

  #announce(task: TaskQueueItem): void {
    if (document.hidden) this.actions.notifySystem(task)
    else if (this.#state.openAt || this.actions.isViewing(task)) {
      if (task.status === 'failed') this.#markSeen([task])
      return
    }
    const kind = task.status === 'succeeded' ? 'succeeded' : 'failed'
    this.#set({ [kind]: [...this.#state[kind].filter(item => item.taskId !== task.taskId), task] })
  }

  #markSeen(tasks: readonly TaskQueueItem[]): void {
    const seen = new Set([...this.#state.seen, ...tasks.map(outcomeKey)])
    if (seen.size === this.#state.seen.size) return
    this.#set({ seen })
    // Older pages are not loaded after a restart, so only current failures are worth keeping.
    const failures = this.#state.tasks.filter(task => task.status === 'failed').map(outcomeKey).filter(key => seen.has(key))
    try {
      this.storage?.setItem(SEEN_KEY, JSON.stringify(failures))
    } catch (_error) {
      // Without storage the failures show once more after a restart.
    }
  }

  #set(patch: Partial<TaskState>): void {
    this.#state = { ...this.#state, ...patch }
    for (const listener of this.#listeners) listener()
  }
}
