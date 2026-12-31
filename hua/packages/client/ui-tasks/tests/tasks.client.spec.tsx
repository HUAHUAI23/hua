// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import type { TaskQueueEvent, TaskQueueItem, TaskQueuePage } from '../src/types.ts'
import { apply } from '../src/client/index.ts'
import { en, zh } from '../src/client/locales.ts'
import {
  formatTaskCost, mapTaskErrorLocaleKey, mergeTaskUpdate, outcomeKey, resolveTaskProgress, summarizeTasks, taskReasonKey,
} from '../src/client/task-queue-model.ts'
import { TaskStore, type TaskActions } from '../src/client/task-store.ts'
import { TaskEntry, type TaskEntryProps } from '../src/client/TaskEntry.tsx'
import { TaskNotices } from '../src/client/TaskNotices.tsx'

// jsdom has no layout. The Electron test exercises clipping and scrolling.
let intersectionRatio = 1
let report: (target: Element) => void
beforeEach(() => {
  localStorage.clear()
  intersectionRatio = 1
  HTMLElement.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
      report = target => { callback([{ target, isIntersecting: intersectionRatio > 0, intersectionRatio }]) }
    }
    observe(target: Element) { report(target) }
    disconnect() {}
  })
})
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

let clock = 0
function makeItem(overrides: Partial<TaskQueueItem> = {}): TaskQueueItem {
  clock += 1000
  return {
    taskId: newGenTaskId(),
    modelName: 'GPT Image 1',
    kind: 'image',
    title: '灯塔远景',
    canvasTitle: '第 1 集',
    status: 'running',
    statusVersion: 1,
    attempt: 1,
    source: 'byok',
    canvasId: newCanvasId(),
    nodeId: newNodeId(),
    initiatorAuthor: 'person',
    createdAt: clock,
    updatedAt: clock,
    media: [],
    ...overrides,
  }
}

function settle(task: TaskQueueItem, status: TaskQueueItem['status'], overrides: Partial<TaskQueueItem> = {}): TaskQueueItem {
  return { ...task, status, statusVersion: task.statusVersion + 1, ...overrides }
}

function translator(language: 'en' | 'zh' = 'zh') {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaTasks', { en, zh }), 'test: ui-tasks locales')
  locale.setLocale(language)
  return locale.bind('huaTasks')
}

function setup(initial: readonly TaskQueueItem[] = [], next?: TaskQueueItem['taskId']) {
  let emit: ((event: TaskQueueEvent) => void) | undefined
  let reset: (() => void) | undefined
  const page: TaskQueuePage = { items: initial, ...(next && { next }) }
  const actions = {
    listTasks: vi.fn<TaskActions['listTasks']>(async () => page),
    cancelTask: vi.fn<TaskActions['cancelTask']>(async taskId => {
      const found = initial.find(item => item.taskId === taskId)
      return found ? settle(found, 'cancelled') : null
    }),
    retryTask: vi.fn<TaskActions['retryTask']>(async taskId => settle(initial.find(item => item.taskId === taskId)!, 'queued')),
    watchTasks: vi.fn<TaskActions['watchTasks']>(listener => {
      emit = listener
      return () => { if (emit === listener) emit = undefined }
    }),
    onReset: vi.fn<TaskActions['onReset']>(listener => {
      reset = listener
      return () => { reset = undefined }
    }),
    locateNode: vi.fn<TaskActions['locateNode']>(),
    isViewing: vi.fn<TaskActions['isViewing']>(() => false),
    notifySystem: vi.fn<TaskActions['notifySystem']>(),
  }
  const store = new TaskStore(actions, localStorage)
  const start = async () => {
    onTestFinished(store.start())
    await vi.waitFor(() => { expect(store.getSnapshot().phase).not.toBe('loading') })
  }
  return {
    actions, store, start,
    emit: (task: TaskQueueItem) => {
      act(() => { emit?.({ kind: ['queued', 'submitting', 'running', 'downloading'].includes(task.status) ? 'updated' : 'settled', task }) })
    },
    reset: () => { act(() => { reset?.() }) },
  }
}

/** Render the views the way the plugin mounts them. Slot runtime props are not read by either view. */
async function mount(bench: ReturnType<typeof setup>, options: { at?: TaskEntryProps['at']; wide?: boolean; language?: 'en' | 'zh' } = {}) {
  const t = translator(options.language)
  await act(bench.start)
  return render(<>
    <TaskEntry store={bench.store} at={options.at ?? 'sidebar'} wide={options.wide ?? true} t={t} />
    <TaskNotices store={bench.store} t={t} />
  </>)
}

const settledTasks = (count: number) => Array.from({ length: count }, () => makeItem({ status: 'succeeded' }))
const entry = () => document.querySelector<HTMLButtonElement>('[data-hua-tasks-entry] > button')
const notices = () => [...document.querySelectorAll<HTMLElement>('[data-hua-tasks-toast]')]
const row = (task: TaskQueueItem) => document.querySelector<HTMLElement>(`[data-task-id="${task.taskId}"]`)!
const action = (root: ParentNode, name: string) => root.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)

describe('task model', () => {
  it('counts progressing, paused and unresolved tasks separately', () => {
    const failed = makeItem({ status: 'failed' })
    const lost = makeItem({ status: 'failed', source: 'cloud', cloudDisplay: { revision: 1, phase: 'download_failed' } })
    const tasks = [
      makeItem({ status: 'queued' }), makeItem({ status: 'running', progress: 92 }),
      makeItem({ modelDisplay: { revision: 1, unavailable: true } }),
      makeItem({ source: 'cloud', cloudDisplay: { revision: 1, phase: 'running', pause: 'offline' } }),
      failed, lost, makeItem({ status: 'unknown' }), makeItem({ status: 'succeeded' }), makeItem({ status: 'cancelled' }),
    ]
    expect(summarizeTasks(tasks, new Set())).toEqual({ generating: 2, paused: 2, attention: 3, progress: 50 })
    // Viewing clears an ordinary failure. Paid results and unconfirmed tasks still need a decision.
    expect(summarizeTasks(tasks, new Set([outcomeKey(failed), outcomeKey(lost)])).attention).toBe(2)
  })

  it('ignores stale versions and late pauses, and keeps unfinished tasks first', () => {
    const paused = makeItem({ statusVersion: 3, modelDisplay: { revision: 5, unavailable: true } })
    const resumed = { ...paused, modelDisplay: { revision: 6, unavailable: false } }
    expect(mergeTaskUpdate([paused], { ...paused, status: 'queued', statusVersion: 2 })).toEqual([paused])
    expect(mergeTaskUpdate([paused], resumed)[0]).toBe(resumed)
    expect(mergeTaskUpdate([resumed], paused)[0]).toBe(resumed)
    const newer = makeItem({ status: 'succeeded' })
    expect(mergeTaskUpdate([resumed], newer)).toEqual([resumed, newer])
  })

  it('formats charges, estimates, credits and missing prices', () => {
    expect(formatTaskCost({ currency: 'USD', amount: 0.1, actual: false })).toEqual({ key: 'costEstimate', amount: 'USD 0.10' })
    expect(formatTaskCost({ currency: 'CNY', amount: 1.2345, actual: true })).toEqual({ key: 'costActual', amount: 'CNY 1.2345' })
    expect(formatTaskCost({ currency: 'HUA_CREDIT', amount: 12, actual: false })).toEqual({ key: 'creditsEstimate', amount: '12' })
    expect(formatTaskCost({ currency: 'HUA_CREDIT', amount: 0, actual: true })).toEqual({ key: 'creditsActual', amount: '0' })
    expect(formatTaskCost({ currency: 'HUA_CREDIT', amount: 0, actual: false })).toBeUndefined()
    expect(formatTaskCost({ currency: 'UNPRICED', amount: 0, actual: false })).toBeUndefined()
  })

  it('distinguishes reported from estimated progress and maps error codes', () => {
    expect(resolveTaskProgress(makeItem({ progress: 72 }))).toEqual({ value: 72, indeterminate: false })
    expect(resolveTaskProgress(makeItem({ status: 'downloading' }))).toEqual({ value: 88, indeterminate: true })
    expect(resolveTaskProgress(makeItem({ status: 'succeeded' }))).toBeUndefined()
    expect(mapTaskErrorLocaleKey('HUA_TASK_RESULT_EXPIRED')).toBe('errorResultExpired')
    expect(mapTaskErrorLocaleKey('HUA_GEN_MODEL_NOT_FOUND')).toBe('errorModelUnavailable')
    expect(mapTaskErrorLocaleKey('UNKNOWN_CODE')).toBe('errorGeneric')
  })
})

describe('sidebar entry', () => {
  it.each([
    { at: 'sidebar', wide: true, text: '生成任务' }, { at: 'leading', wide: false, text: '' },
  ] as const)('appears with the first task and stays at $at to reach the results', async ({ at, wide, text }) => {
    const bench = setup([makeItem({ status: 'succeeded' })])
    await mount(bench, { at, wide })
    expect(entry()).toBeNull()
    const first = makeItem()
    const second = makeItem({ status: 'queued' })
    bench.emit(first)
    bench.emit(second)
    expect(entry()?.getAttribute('aria-label')).toBe('生成中 2')
    bench.emit(settle(first, 'cancelled'))
    expect(document.querySelector('[data-hua-tasks-entry] [style]')).toBeTruthy()
    bench.emit(settle(second, 'succeeded'))
    expect(entry()?.getAttribute('aria-label')).toBe('生成任务')
    expect(entry()?.textContent).toBe(text)
    expect(entry()?.querySelector('[style]')).toBeNull()
    fireEvent.click(entry()!)
    expect(row(second).dataset.taskStatus).toBe('succeeded')
  })

  it('shows only the count on the collapsed badge and names it for assistive technology', async () => {
    await mount(setup([makeItem(), makeItem({ status: 'unknown' })]), { at: 'leading', wide: false })
    expect(entry()?.textContent).toBe('1')
    expect(entry()?.getAttribute('aria-label')).toBe('生成中 1 · 待处理 1')
  })

  it('offers a reload when the tasks cannot be read', async () => {
    const task = makeItem()
    const bench = setup([task])
    bench.actions.listTasks.mockRejectedValueOnce(new Error('SQLite busy'))
    await mount(bench)
    expect(entry()?.getAttribute('aria-label')).toBe(zh.entryError)
    fireEvent.click(entry()!)
    expect(screen.queryByText('SQLite busy')).toBeNull()
    fireEvent.click(action(document, 'retry-load')!)
    await waitFor(() => { expect(row(task)).toBeTruthy() })
  })

  it('forgets viewed failures across restarts, but reports a failed retry again', async () => {
    const failed = makeItem({ status: 'failed' })
    const bench = setup([failed])
    const view = await mount(bench)
    expect(entry()?.getAttribute('aria-label')).toBe('待处理 1')
    fireEvent.click(entry()!)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(entry()?.getAttribute('aria-label')).toBe(zh.entryIdle)
    view.unmount()
    const again = setup([failed])
    await mount(again)
    expect(entry()).toBeNull()
    again.emit(settle(settle(failed, 'queued'), 'failed'))
    expect(entry()?.getAttribute('aria-label')).toBe('待处理 1')
  })
})

describe('task list', () => {
  it.each(['en', 'zh'] as const)('localizes registration progress and the failed image in %s', async language => {
    const copy = language === 'en' ? en : zh
    const bench = setup([
      makeItem({ status: 'queued', modelDisplay: { unavailable: false, revision: 1, review: { ready: 1, total: 2 } } }),
      makeItem({ status: 'failed', errorCode: 'HUA_TASK_MEDIA_REVIEW_FAILED', errorDetail: 'HUA_MEDIA_REVIEW_REJECTED:2' }),
      makeItem({ status: 'failed', errorCode: 'HUA_TASK_MEDIA_REVIEW_FAILED', errorDetail: 'HUA_MEDIA_REVIEW_UNSPECIFIED:3' }),
    ])
    const view = await mount(bench, { language })
    fireEvent.click(entry()!)
    expect(await view.findByText(copy.reviewProgress + ' 1/2')).toBeTruthy()
    expect(view.getByText(copy.reviewImage + ' 2 · ' + copy.reviewDenied)).toBeTruthy()
    expect(view.getByText(copy.reviewImage + ' 3 · ' + copy.reviewUnspecified)).toBeTruthy()
    expect(view.container.textContent).not.toContain('HUA_MEDIA_REVIEW')
  })

  it('lists unfinished tasks before recent ones with place, cost and thumbnail', async () => {
    const running = makeItem({ title: '海边日落', progress: 64, cost: { currency: 'USD', amount: 0.5, actual: false }, initiatorAuthor: 'agent' })
    const mediaId = newMediaObjectId()
    const done = makeItem({ status: 'succeeded', media: [{ id: mediaId, thumbUrl: `/hua/media/${mediaId}?v=thumb`, fullUrl: `/hua/media/${mediaId}` }] })
    await mount(setup([done, running]))
    fireEvent.click(entry()!)
    const list = screen.getByRole('dialog', { name: zh.listTitle })
    expect(within(list).getAllByRole('listitem').map(item => item.dataset.taskId)).toEqual([running.taskId, done.taskId])
    expect(row(running).textContent).toMatch(/海边日落.*第 1 集.*GPT Image 1 · 助手 · 预估 USD 0\.50/u)
    expect(within(row(running)).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('64')
    expect(row(done).querySelector('img')?.getAttribute('src')).toBe(`/hua/media/${mediaId}?v=thumb`)
    fireEvent.error(row(done).querySelector('img')!)
    expect(row(done).querySelector('img')).toBeNull()
    expect(action(list, 'toggle-history')).toBeNull()
  })

  it.each(['en', 'zh'] as const)('shows a media upload timeout in %s', async language => {
    const failed = makeItem({ status: 'failed', errorCode: 'HUA_MEDIA_REVIEW_UPLOAD_TIMEOUT' })
    await mount(setup([failed]), { language })
    fireEvent.click(entry()!)
    expect(row(failed).textContent).toContain(language === 'en' ? en.mediaUploadTimeout : zh.mediaUploadTimeout)
  })

  it('locates, cancels and retries, and reports a failed action', async () => {
    const running = makeItem()
    const failed = makeItem({ status: 'failed', errorCode: 'HUA_TASK_DEADLINE_EXCEEDED' })
    const lost = makeItem({ status: 'failed', source: 'cloud', cloudDisplay: { revision: 1, phase: 'download_failed' } })
    const bench = setup([running, failed, lost])
    await mount(bench)
    fireEvent.click(entry()!)
    expect(row(failed).textContent).toContain(zh.errorDeadlineExceeded)
    fireEvent.click(action(row(failed), 'retry')!)
    await waitFor(() => { expect(row(failed).dataset.taskStatus).toBe('queued') })
    expect(bench.actions.retryTask).toHaveBeenLastCalledWith(failed.taskId, undefined)
    expect(action(row(lost), 'retry')?.textContent).toBe(zh.retrieveAgain)
    fireEvent.click(action(row(lost), 'retry')!)
    await waitFor(() => { expect(bench.actions.retryTask).toHaveBeenLastCalledWith(lost.taskId, { downloadOnly: true }) })

    bench.actions.cancelTask.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(action(row(running), 'cancel')!)
    expect(await screen.findByText(zh.actionFailed)).toBeTruthy()
    fireEvent.click(action(row(running), 'cancel')!)
    await waitFor(() => { expect(row(running).dataset.taskStatus).toBe('cancelled') })
    expect(screen.queryByText(zh.actionFailed)).toBeNull()

    fireEvent.click(action(row(running), 'locate')!)
    expect(bench.actions.locateNode).toHaveBeenCalledWith({ canvasId: running.canvasId, nodeId: running.nodeId })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('sends one request for repeated presses', async () => {
    const failed = makeItem({ status: 'failed' })
    const bench = setup([failed])
    await bench.start()
    await Promise.all([bench.store.retry(failed), bench.store.retry(failed)])
    expect(bench.actions.retryTask).toHaveBeenCalledOnce()
  })

  it('confirms before retrying an unconfirmed task and returns to the list', async () => {
    const unknown = makeItem({ status: 'unknown' })
    const bench = setup([unknown])
    await mount(bench)
    fireEvent.click(entry()!)
    expect(row(unknown).textContent).toContain(zh.unknownNotice)
    fireEvent.click(action(row(unknown), 'retry')!)
    expect(screen.getByRole('dialog', { name: zh.unknownConfirmTitle })).toBeTruthy()
    fireEvent.click(action(document, 'unknown-cancel')!)
    expect(bench.actions.retryTask).not.toHaveBeenCalled()
    fireEvent.click(action(row(unknown), 'retry')!)
    fireEvent.click(action(document, 'unknown-confirm')!)
    await waitFor(() => { expect(bench.actions.retryTask).toHaveBeenCalledExactlyOnceWith(unknown.taskId, { confirmUnknown: true }) })
    expect(row(unknown)).toBeTruthy()
  })

  it('explains pauses and offers only the safe action', async () => {
    const modelDisplay = { revision: 1, unavailable: true }
    const queued = makeItem({ status: 'queued', modelDisplay })
    const submitting = makeItem({ status: 'submitting', modelDisplay })
    const accepted = makeItem({ modelDisplay })
    const stopped = makeItem({ status: 'cancelled', errorCode: 'HUA_TASK_CANCELLED', errorDetail: 'private' })
    const offline = makeItem({ source: 'cloud', cloudDisplay: { revision: 1, phase: 'running', pause: 'offline' } })
    await mount(setup([queued, submitting, accepted, stopped, offline]), { language: 'en' })
    expect(entry()?.getAttribute('aria-label')).toBe('Paused 4')
    fireEvent.click(entry()!)
    expect(row(queued).textContent).toContain(en.modelPaused)
    expect(action(row(queued), 'cancel')?.textContent).toBe(en.actionCancel)
    expect(row(submitting).textContent).toContain(en.modelPendingReceipt)
    expect(action(row(submitting), 'cancel')).toBeNull()
    expect(row(accepted).textContent).toContain(en.modelAccepted)
    expect(action(row(accepted), 'cancel')?.textContent).toBe(en.stopTracking)
    expect(row(stopped).textContent).toContain(en.pollingStopped)
    expect(row(stopped).textContent).not.toContain('private')
    expect(row(offline).textContent).toContain(en.cloudHint_offline)
    expect(action(row(offline), 'cancel')).toBeNull()
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('keeps cloud cancellation distinct from stopping local tracking during a plugin pause', async () => {
    const modelDisplay = { revision: 1, unavailable: true }
    const running = makeItem({ source: 'cloud', status: 'running', modelDisplay, cloudDisplay: { phase: 'running', revision: 1 } })
    const downloading = makeItem({ source: 'cloud', status: 'downloading', modelDisplay, cloudDisplay: { phase: 'downloading', revision: 1 } })
    await mount(setup([running, downloading]), { language: 'en' })
    fireEvent.click(entry()!)
    expect(row(running).textContent).toContain(en.modelCloudAccepted)
    expect(row(downloading).textContent).toContain(en.modelCloudDownload)
    expect(screen.getAllByText(en.statusPaused)).toHaveLength(2)
    expect(row(running).textContent).not.toContain(en.cloudHint_running)
    expect(action(row(running), 'cancel')?.textContent).toBe(en.actionCancel)
    expect(screen.queryByText(en.stopTracking)).toBeNull()
  })

  it('names deleted places without offering to locate them', async () => {
    const orphan = makeItem({ title: null, canvasTitle: null, modelName: null })
    await mount(setup([orphan]))
    fireEvent.click(entry()!)
    expect(row(orphan).textContent).toContain(zh.unnamedModel)
    expect(row(orphan).textContent).toContain(zh.sourceDeleted)
    expect(action(row(orphan), 'locate')).toBeNull()
  })

  it('shows recent tasks first and pages through the whole history', async () => {
    const settled = Array.from({ length: 8 }, () => makeItem({ status: 'succeeded' })).toReversed()
    const running = makeItem()
    const older = makeItem({ status: 'cancelled', updatedAt: 1 })
    const bench = setup([running, ...settled], settled.at(-1)!.taskId)
    await mount(bench)
    fireEvent.click(entry()!)
    expect(screen.getAllByRole('listitem')).toHaveLength(7)
    fireEvent.click(action(document, 'toggle-history')!)
    expect(screen.getAllByRole('listitem')).toHaveLength(9)
    bench.actions.listTasks.mockResolvedValueOnce({ items: [older] })
    fireEvent.click(action(document, 'load-older')!)
    await waitFor(() => { expect(row(older)).toBeTruthy() })
    expect(bench.actions.listTasks).toHaveBeenLastCalledWith({ before: settled.at(-1)!.taskId })
    expect(action(document, 'load-older')).toBeNull()
    fireEvent.click(document.querySelector('[data-filter-tab="active"]')!)
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(notices()).toEqual([])
  })
})

describe('completion notices', () => {
  it('shows the settled credits in a cloud completion notice', async () => {
    const task = makeItem({ source: 'cloud', cost: { currency: 'HUA_CREDIT', amount: 7, actual: false } })
    const bench = setup([task])
    await mount(bench)
    bench.emit(settle(task, 'succeeded', { cost: { currency: 'HUA_CREDIT', amount: 5, actual: true } }))
    expect(notices()[0]?.textContent).toContain('已生成：灯塔远景 · 5 额度')
  })

  it('merges successes, closes them after a few seconds, and waits while hovered', async () => {
    const [first, second] = [makeItem({ title: '海边日落' }), makeItem()]
    const bench = setup([first, second])
    await mount(bench)
    vi.useFakeTimers()
    bench.emit(settle(first, 'succeeded'))
    expect(notices().map(item => item.textContent)).toEqual(['已生成：海边日落定位'])
    act(() => { vi.advanceTimersByTime(5000) })
    bench.emit(settle(second, 'succeeded'))
    expect(notices().map(item => item.textContent)).toEqual(['2 个任务已完成查看'])
    fireEvent.pointerEnter(notices()[0]!)
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(notices()).toHaveLength(1)
    fireEvent.pointerLeave(notices()[0]!)
    act(() => { vi.advanceTimersByTime(6000) })
    expect(notices()).toEqual([])
  })

  it('locates the node of a single notice and opens the list for several', async () => {
    const tasks = [makeItem(), makeItem(), makeItem()]
    const bench = setup(tasks)
    await mount(bench)
    bench.emit(settle(tasks[0]!, 'succeeded'))
    fireEvent.click(action(document, 'toast-locate')!)
    expect(bench.actions.locateNode).toHaveBeenCalledExactlyOnceWith({ canvasId: tasks[0]!.canvasId, nodeId: tasks[0]!.nodeId })
    expect(notices()).toEqual([])
    bench.emit(settle(tasks[1]!, 'succeeded'))
    bench.emit(settle(tasks[2]!, 'succeeded'))
    fireEvent.click(action(document, 'toast-locate')!)
    expect(screen.getByRole('dialog', { name: zh.listTitle })).toBeTruthy()
    expect(notices()).toEqual([])
  })

  it('keeps failures until they are viewed, and does not count closing a merged notice as viewing', async () => {
    const [closed, failed, unknown] = [makeItem(), makeItem(), makeItem()]
    const bench = setup([closed, failed, unknown])
    await mount(bench)
    vi.useFakeTimers()
    bench.emit(settle(closed, 'failed'))
    fireEvent.click(action(document, 'toast-dismiss')!)
    expect(entry()?.getAttribute('aria-label')).toBe('生成中 2')
    bench.emit(settle(failed, 'failed'))
    expect(notices()[0]?.textContent).toContain('生成失败：灯塔远景')
    bench.emit(settle(unknown, 'unknown'))
    act(() => { vi.advanceTimersByTime(600_000) })
    expect(notices()[0]?.textContent).toContain('2 个任务需要处理')
    fireEvent.click(action(document, 'toast-dismiss')!)
    expect(notices()).toEqual([])
    expect(entry()?.getAttribute('aria-label')).toBe('待处理 2')
  })

  it.each([
    ['生成失败：灯塔远景', 'errorDeadlineExceeded', { status: 'failed', errorCode: 'HUA_TASK_DEADLINE_EXCEEDED', errorDetail: 'private' }],
    ['生成失败：灯塔远景', 'errorGeneric', { status: 'failed' }],
    ['生成失败：灯塔远景', 'errorModelUnavailable', { status: 'failed', errorCode: 'HUA_GEN_MODEL_NOT_FOUND', source: 'cloud', cloudDisplay: { revision: 1, phase: 'failed' } }],
    ['取回失败：灯塔远景', 'cloudHint_download_failed', { status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED', source: 'cloud', cloudDisplay: { revision: 1, phase: 'download_failed' } }],
    ['已过期：灯塔远景', 'cloudHint_expired', { status: 'failed', errorCode: 'HUA_TASK_RESULT_EXPIRED', source: 'cloud', cloudDisplay: { revision: 1, phase: 'expired' } }],
    ['待确认：灯塔远景', 'unknownNotice', { status: 'unknown' }],
  ] as const)('explains %s with the reason from the list (%s)', async (title, reason, outcome) => {
    const task = makeItem()
    const bench = setup([task])
    await mount(bench)
    const { status, ...overrides } = outcome
    const settled = settle(task, status, overrides)
    expect(taskReasonKey(settled)).toBe(reason)
    bench.emit(settled)
    expect(notices().map(item => item.textContent)).toEqual([`${title}${zh[reason]}定位`])
    fireEvent.click(entry()!)
    expect(row(task).textContent).toContain(zh[reason])
    expect(notices()).toEqual([])
  })

  it('withdraws a failure once the task runs again or ends differently', async () => {
    const task = makeItem()
    const bench = setup([task])
    await mount(bench)
    const failed = settle(task, 'failed')
    bench.emit(failed)
    const queued = settle(failed, 'queued')
    bench.emit(queued)
    expect(notices()).toEqual([])
    const again = settle(queued, 'failed')
    bench.emit(again)
    bench.emit(settle(settle(again, 'queued'), 'succeeded'))
    expect(notices().map(item => item.dataset.noticeStatus)).toEqual(['succeeded'])
  })

  it('ignores an outdated state from an event, a reload or an action', async () => {
    const task = makeItem()
    const failed = settle(settle(task, 'running'), 'failed')
    const bench = setup([task])
    await mount(bench)
    bench.emit(failed)
    const unchanged = () => {
      expect(notices().map(item => item.dataset.noticeStatus)).toEqual(['failed'])
      expect(entry()?.getAttribute('aria-label')).toBe('待处理 1')
    }
    bench.emit(settle(task, 'running'))
    unchanged()
    await act(() => bench.store.load())
    unchanged()
    bench.actions.retryTask.mockResolvedValueOnce(settle(task, 'queued'))
    await act(() => bench.store.retry(failed))
    unchanged()
  })

  it('keeps a failure unread while the open list filters it out, and shows it from the notice', async () => {
    const [running, failing] = [makeItem(), makeItem()]
    const bench = setup([running, failing, ...settledTasks(7)])
    await mount(bench)
    fireEvent.click(entry()!)
    fireEvent.click(action(document, 'toggle-history')!)
    fireEvent.click(document.querySelector('[data-filter-tab="active"]')!)
    bench.emit(settle(failing, 'failed'))
    expect(row(failing)).toBeNull()
    expect(notices()).toHaveLength(1)
    expect(entry()?.getAttribute('aria-label')).toBe('生成中 1 · 待处理 1')
    fireEvent.click(document.querySelector('[data-filter-tab="attention"]')!)
    expect(row(failing)).toBeTruthy()
    expect(notices()).toEqual([])
    expect(entry()?.getAttribute('aria-label')).toBe('生成中 1')

    // Pressing a merged notice returns an open, filtered list to the recent tasks.
    fireEvent.click(document.querySelector('[data-filter-tab="settled"]')!)
    bench.emit(settle(running, 'unknown'))
    const other = makeItem()
    bench.emit(other)
    fireEvent.click(document.querySelector('[data-filter-tab="active"]')!)
    bench.emit(settle(other, 'failed'))
    const last = makeItem()
    bench.emit(last)
    bench.emit(settle(last, 'failed'))
    expect(notices()[0]?.textContent).toContain('2 个任务需要处理')
    fireEvent.click(action(notices()[0]!, 'toast-locate')!)
    expect(row(other)).toBeTruthy()
    expect(row(last)).toBeTruthy()
    expect(notices()).toEqual([])
  })

  it('ignores clipped results and late visibility reports after closing the list', async () => {
    const [failed, completed] = [makeItem(), makeItem()]
    const bench = setup([failed, completed])
    await mount(bench, { language: 'en' })
    bench.emit(settle(failed, 'failed'))
    bench.emit(settle(completed, 'succeeded'))
    intersectionRatio = 0.1
    fireEvent.click(entry()!)
    const status = row(failed).querySelector('[data-task-result]')!
    const late = report
    expect(notices()).toHaveLength(2)
    fireEvent.keyDown(document, { key: 'Escape' })
    intersectionRatio = 1
    act(() => { late(status) })
    expect(notices()).toHaveLength(2)
    expect(bench.store.getSnapshot().seen.size).toBe(0)
    fireEvent.click(entry()!)
    expect(notices()).toEqual([])
    expect(bench.store.getSnapshot().seen.size).toBe(1)
  })

  it('lists every unread failure beyond the recent tasks until the list is opened again', async () => {
    const running = Array.from({ length: 9 }, () => makeItem())
    const bench = setup(running)
    await mount(bench)
    for (const task of running) bench.emit(settle(task, 'failed'))
    bench.emit(makeItem())
    fireEvent.click(action(document, 'toast-locate')!)
    expect(document.querySelectorAll('[data-task-status="failed"]')).toHaveLength(9)
    expect(entry()?.getAttribute('aria-label')).toBe('生成中 1')
    fireEvent.click(entry()!)
    fireEvent.click(entry()!)
    expect(document.querySelectorAll('[data-task-status="failed"]')).toHaveLength(6)
  })

  it('keeps other failures when one is located', async () => {
    const [first, second] = [makeItem(), makeItem()]
    const bench = setup([first, second])
    await mount(bench)
    const located = settle(first, 'failed')
    bench.emit(located)
    bench.emit(settle(second, 'failed'))
    act(() => { bench.store.locate(located) })
    expect(notices().map(item => item.dataset.noticeStatus)).toEqual(['failed'])
    expect(entry()?.getAttribute('aria-label')).toBe('待处理 1')
  })

  it('moves above a composer that appears after the notice', async () => {
    const task = makeItem()
    const bench = setup([task])
    await mount(bench)
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.matches('[data-composer-card]') ? new DOMRect(0, window.innerHeight - 100, window.innerWidth, 80)
        : new DOMRect(window.innerWidth - 336, 0, 320, 64)
    })
    bench.emit(settle(task, 'failed'))
    const stack = notices()[0]!.parentElement!
    expect(stack.style.bottom).toBe('16px')
    const composer = document.createElement('div')
    composer.dataset.composerCard = ''
    onTestFinished(() => { composer.remove() })
    document.body.append(composer)
    await waitFor(() => { expect(stack.style.bottom).toBe('112px') })
  })

  it('stays silent while the user sees the node, its conversation or the list', async () => {
    const sessionId = SessionId('session-1')
    const [viewed, listed] = [makeItem({ sessionId }), makeItem()]
    const bench = setup([viewed, listed])
    await mount(bench)
    bench.actions.isViewing.mockReturnValueOnce(true)
    bench.emit(settle(viewed, 'failed'))
    expect(bench.actions.isViewing).toHaveBeenCalledWith(expect.objectContaining({ nodeId: viewed.nodeId, sessionId }))
    expect(notices()).toEqual([])
    expect(entry()?.getAttribute('aria-label')).toBe('生成中 1')
    fireEvent.click(entry()!)
    bench.emit(settle(listed, 'succeeded'))
    expect(notices()).toEqual([])
  })

  it('reports the outcome of a conversation the user has left', async () => {
    const sessionId = SessionId('session-1')
    const task = makeItem({ initiatorAuthor: 'agent', sessionId })
    const bench = setup([task])
    await mount(bench)
    let current: SessionId | undefined = sessionId
    bench.actions.isViewing.mockImplementation(target => target.sessionId === current)
    const failed = settle(task, 'failed')
    bench.emit(failed)
    expect(notices()).toEqual([])
    current = undefined
    const queued = settle(failed, 'queued')
    bench.emit(queued)
    bench.emit(settle(queued, 'failed'))
    expect(notices().map(item => item.dataset.noticeStatus)).toEqual(['failed'])
  })

  it('leaves a failure unread while the open list is hidden with the window', async () => {
    const task = makeItem()
    const bench = setup([task])
    await mount(bench)
    fireEvent.click(entry()!)
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    fireEvent(document, new Event('visibilitychange'))
    bench.emit(settle(task, 'failed'))
    expect(notices()).toHaveLength(1)
    hidden.mockReturnValue(false)
    fireEvent(document, new Event('visibilitychange'))
    expect(notices()).toEqual([])
    expect(entry()?.getAttribute('aria-label')).toBe(zh.entryIdle)
  })

  it('notifies the system while hidden and keeps the notice for the return', async () => {
    const task = makeItem()
    const bench = setup([task])
    await mount(bench)
    vi.useFakeTimers()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    fireEvent(document, new Event('visibilitychange'))
    const done = settle(task, 'succeeded')
    bench.emit(done)
    bench.emit(done)
    expect(bench.actions.notifySystem).toHaveBeenCalledExactlyOnceWith(done)
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(notices()).toHaveLength(1)
    hidden.mockReturnValue(false)
    fireEvent(document, new Event('visibilitychange'))
    act(() => { vi.advanceTimersByTime(6000) })
    expect(notices()).toEqual([])
  })

  it('opens a new watch after a reconnect and reports what settled meanwhile', async () => {
    const task = makeItem()
    const old = makeItem({ status: 'succeeded' })
    const bench = setup([task])
    await mount(bench)
    bench.actions.listTasks.mockResolvedValueOnce({ items: [settle(task, 'succeeded'), old] })
    bench.reset()
    await waitFor(() => { expect(notices()[0]?.textContent).toContain('已生成：灯塔远景') })
    expect(bench.actions.watchTasks).toHaveBeenCalledTimes(2)
  })

  it('asks for every unresolved task again after a reconnect, however old', async () => {
    const [done, broken, stopped] = [makeItem(), makeItem(), makeItem()]
    const unknown = makeItem({ status: 'unknown' })
    const retrieved = makeItem({ status: 'failed', source: 'cloud', cloudDisplay: { revision: 1, phase: 'download_failed' } })
    const bench = setup([done, broken, stopped, unknown, retrieved, makeItem({ status: 'succeeded' }), makeItem({ status: 'cancelled' })])
    await mount(bench)
    expect(bench.actions.listTasks).toHaveBeenCalledExactlyOnceWith({})
    expect(entry()?.getAttribute('aria-label')).toBe('生成中 3 · 待处理 2')
    bench.actions.listTasks.mockResolvedValueOnce({ items: [
      settle(done, 'succeeded'), settle(broken, 'failed'), settle(stopped, 'cancelled'), unknown,
      settle(settle(retrieved, 'downloading'), 'succeeded', { cloudDisplay: { revision: 2, phase: 'succeeded' } }),
    ] })
    bench.reset()
    await waitFor(() => { expect(notices().map(item => item.dataset.noticeStatus)).toEqual(['failed', 'succeeded']) })
    expect(new Set(bench.actions.listTasks.mock.lastCall?.[0].known))
      .toEqual(new Set([done, broken, stopped, unknown, retrieved].map(task => task.taskId)))
    expect(notices()[1]?.textContent).toContain('2 个任务已完成')
    expect(entry()?.getAttribute('aria-label')).toBe('待处理 2')
  })
})

it('registers the entries and notices, hides generation jobs, and releases the watch', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('locale', new LocaleRuntime(ctx))
  const registered: { name: string; inject: () => { store: TaskStore } }[] = []
  ctx.provide('slots', {
    inject: (_name: string, factory: () => unknown) => { factory(); return () => {} },
    register: (meta: typeof registered[number]) => { registered.push(meta); return () => {} },
  })
  const list = vi.fn(async () => ({ ok: true as const, value: { items: [] } }))
  let signal: AbortSignal | undefined
  const watch = vi.fn(async function* (opened: AbortSignal) { signal = opened })
  const disposeMount = vi.fn(async () => {})
  const taskQueue = { list, cancel: vi.fn(), retry: vi.fn(), watch }
  ctx.provide('remote', {
    taskQueue,
    $mount: vi.fn(async () => {
      ctx.provide('remote.taskQueue', taskQueue)
      return disposeMount
    }),
  })
  const navigated = vi.fn()
  ctx.on('hua/canvas/navigate', navigated)
  ctx.on('hua/workspace/is-viewing', target => target.sessionId === undefined)

  const plugin = ctx.plugin({ inject: ['slots', 'locale', 'remote'], apply: (scope: Context) => { void apply(scope) } })
  await vi.waitFor(() => { expect(registered.map(item => item.name)).toEqual(['sidebar.footer.status', 'sidebar.leading.status', 'shell.overlay']) })
  const { store } = registered[0]!.inject()
  expect(registered[2]!.inject().store).toBe(store)
  const task = makeItem()
  store.locate(task)
  expect(navigated).toHaveBeenCalledWith({ canvasId: task.canvasId, nodeId: task.nodeId })
  expect(store.actions.isViewing(task)).toBe(true)
  expect(ctx.bail('jobs/kind-hidden', 'hua-generation')).toBe(true)
  expect(ctx.bail('jobs/kind-hidden', 'bash')).toBeUndefined()
  await vi.waitFor(() => { expect(signal?.aborted).toBe(false) })
  await plugin.dispose()
  expect(signal?.aborted).toBe(true)
})
