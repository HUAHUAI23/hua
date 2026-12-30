// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import type { TaskQueueEvent, TaskQueueItem } from '../src/types.ts'
import {
  apply,
  buildSettlementNotice,
  en,
  filterTasks,
  mapTaskErrorLocaleKey,
  mergeTaskUpdate,
  resolveTaskProgress,
  summarizeTasks,
  TaskBar,
  type TaskBarActions,
  zh,
} from '../src/client/index.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function makeItem(overrides: Partial<TaskQueueItem> = {}): TaskQueueItem {
  return {
    taskId: overrides.taskId ?? newGenTaskId(),
    modelName: 'GPT Image 1',
    status: 'running',
    statusVersion: 1,
    attempt: 1,
    source: 'byok',
    canvasId: newCanvasId(),
    nodeId: newNodeId(),
    initiatorAuthor: 'person',
    createdAt: Date.UTC(2026, 11, 17, 10, 15, 30),
    updatedAt: Date.UTC(2026, 11, 17, 10, 15, 35),
    media: [],
    ...overrides,
  }
}

function createLocale(language: 'en' | 'zh' = 'zh') {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaTasks', { en, zh }), 'test: ui-tasks locales')
  locale.setLocale(language)
  return locale.bind('huaTasks')
}

function createMockActions(initial: readonly TaskQueueItem[] = []) {
  let watchListener: ((event: TaskQueueEvent) => void) | undefined
  let resetListener: (() => void) | undefined
  const listTasks = vi.fn(async () => initial)
  const cancelTask = vi.fn(async (taskId: TaskQueueItem['taskId']) => {
    const found = initial.find(item => item.taskId === taskId)
    return found ? { ...found, status: 'cancelled' as const, statusVersion: found.statusVersion + 1 } : null
  })
  const retryTask = vi.fn(async (taskId: TaskQueueItem['taskId'], _options?: { confirmUnknown?: boolean }) => {
    const found = initial.find(item => item.taskId === taskId) ?? makeItem({ taskId })
    return { ...found, status: 'queued' as const, statusVersion: found.statusVersion + 1 }
  })
  const locateNode = vi.fn()
  const notifySystem = vi.fn()
  const actions: TaskBarActions = {
    listTasks,
    cancelTask,
    retryTask,
    watchTasks: listener => {
      watchListener = listener
      return () => { if (watchListener === listener) watchListener = undefined }
    },
    onReset: listener => {
      resetListener = listener
      return () => { if (resetListener === listener) resetListener = undefined }
    },
    locateNode,
    notifySystem,
  }
  return {
    actions,
    listTasks,
    cancelTask,
    retryTask,
    locateNode,
    notifySystem,
    emitTask: (event: TaskQueueEvent) => { watchListener?.(event) },
    emitReset: () => { resetListener?.() },
  }
}

describe('task-queue-model pure helpers', () => {
  it('summarizes active, running, queued, and attention counts', () => {
    const summary = summarizeTasks([
      makeItem({ status: 'queued' }),
      makeItem({ status: 'submitting' }),
      makeItem({ status: 'running' }),
      makeItem({ status: 'downloading' }),
      makeItem({ status: 'succeeded' }),
      makeItem({ status: 'failed' }),
      makeItem({ status: 'unknown' }),
      makeItem({ status: 'cancelled' }),
    ])
    expect(summary).toEqual({
      total: 8,
      running: 3,
      queued: 1,
      active: 4,
      succeeded: 1,
      failed: 1,
      cancelled: 1,
      unknown: 1,
      attention: 2,
    })
  })

  it('ignores stale statusVersion updates and prioritizes active tasks', () => {
    const id = newGenTaskId()
    const current = [makeItem({ taskId: id, status: 'running', statusVersion: 3, updatedAt: 100 })]
    const stale = makeItem({ taskId: id, status: 'queued', statusVersion: 2, updatedAt: 50 })
    expect(mergeTaskUpdate(current, stale)[0]?.status).toBe('running')

    const fresh = makeItem({ taskId: id, status: 'succeeded', statusVersion: 4, updatedAt: 200 })
    const merged = mergeTaskUpdate(current, fresh)
    expect(merged[0]?.status).toBe('succeeded')
    expect(filterTasks(merged, 'settled')).toHaveLength(1)
    expect(filterTasks(merged, 'active')).toHaveLength(0)
  })

  it('shows a task paused by a removed model, offers to stop tracking, and ignores a late pause after it resumes', async () => {
    const paused = makeItem({ status: 'running', statusVersion: 3, modelDisplay: { revision: 5, unavailable: true } })
    const resumed = { ...paused, modelDisplay: { revision: 6, unavailable: false } }
    expect(mergeTaskUpdate([paused], resumed)[0]).toBe(resumed)
    expect(mergeTaskUpdate([resumed], paused)[0]).toBe(resumed)
    expect(mapTaskErrorLocaleKey('HUA_GEN_MODEL_NOT_FOUND')).toBe('errorModelUnavailable')

    const mock = createMockActions([paused])
    const view = render(<TaskBar actions={mock.actions} t={createLocale('zh')} initialExpanded />)
    await waitFor(() => { expect(view.getByText(zh.modelAccepted)).toBeTruthy() })
    expect(view.getByText(zh.statusPaused)).toBeTruthy()
    expect(view.queryByRole('progressbar')).toBeNull()
    expect(view.getByText(zh.stopTracking)).toBeTruthy()
  })

  it('offers cancellation only before dispatch and warns about local cancellation', async () => {
    const modelDisplay = { revision: 1, unavailable: true }
    const mock = createMockActions([
      makeItem({ status: 'queued', modelDisplay }),
      makeItem({ status: 'submitting', modelDisplay }),
      makeItem({ status: 'cancelled', errorCode: 'HUA_TASK_CANCELLED', errorDetail: 'private' }),
    ])
    const view = render(<TaskBar actions={mock.actions} t={createLocale('en')} initialExpanded />)
    expect(await view.findByText(en.modelPendingReceipt)).toBeTruthy()
    expect(view.getByText(en.modelPaused)).toBeTruthy()
    expect(view.getByText(en.actionCancel)).toBeTruthy()
    expect(view.container.querySelector('[data-task-status="submitting"] [data-action="cancel"]')).toBeNull()
    expect(view.getByText(en.trackingStopped)).toBeTruthy()
    expect(view.getByText(en.pollingStopped)).toBeTruthy()
    expect(view.container.textContent).not.toContain('private')
  })

  it.each(['en', 'zh'] as const)('shows a media upload timeout in %s', async language => {
    const mock = createMockActions([makeItem({ status: 'failed', errorCode: 'HUA_MEDIA_REVIEW_UPLOAD_TIMEOUT' })])
    const view = render(<TaskBar actions={mock.actions} t={createLocale(language)} initialExpanded />)
    expect(await view.findByText(language === 'en' ? en.mediaUploadTimeout : zh.mediaUploadTimeout)).toBeTruthy()
  })

  it('resolves explicit vs indeterminate stage progress and maps error codes', () => {
    expect(resolveTaskProgress(makeItem({ status: 'running', progress: 72 }))).toEqual({
      value: 72,
      indeterminate: false,
    })
    expect(resolveTaskProgress(makeItem({ status: 'downloading' }))).toEqual({
      value: 88,
      indeterminate: true,
    })
    expect(resolveTaskProgress(makeItem({ status: 'succeeded' }))).toBeUndefined()
    expect(mapTaskErrorLocaleKey('HUA_TASK_RESULT_EXPIRED')).toBe('errorResultExpired')
    expect(mapTaskErrorLocaleKey('UNKNOWN_CODE')).toBe('errorGeneric')
    expect(buildSettlementNotice(makeItem({ status: 'cancelled' }))).toBeUndefined()
  })
})

describe('TaskBar component states and interactions', () => {
  it('renders loading state before initial list resolves, then empty state', async () => {
    let resolveList!: (items: readonly TaskQueueItem[]) => void
    const pending = new Promise<readonly TaskQueueItem[]>(resolve => { resolveList = resolve })
    const mock = createMockActions([])
    mock.listTasks.mockReturnValueOnce(pending)
    const t = createLocale('zh')

    const view = render(<TaskBar actions={mock.actions} t={t} initialExpanded />)
    expect(view.container.querySelector('[data-hua-tasks-state="loading"]')).toBeTruthy()
    expect(view.getByText(zh.loadingTitle)).toBeTruthy()

    await act(async () => {
      resolveList([])
      await pending
    })

    expect(view.container.querySelector('[data-hua-tasks-state="empty"]')).toBeTruthy()
    expect(view.getByText(zh.emptyTitle)).toBeTruthy()
    expect(view.container.querySelector('[data-summary-idle="true"]')).toBeTruthy()
  })

  it('renders error state on list failure and recovers when retry loading succeeds', async () => {
    const task = makeItem({ modelName: 'Veo 3', status: 'running' })
    const mock = createMockActions([task])
    mock.listTasks.mockRejectedValueOnce(new Error('SQLite busy'))
    const t = createLocale('en')

    const view = render(<TaskBar actions={mock.actions} t={t} initialExpanded />)
    await waitFor(() => {
      expect(view.container.querySelector('[data-hua-tasks-state="error"]')).toBeTruthy()
    })
    expect(view.getByText(en.errorTitle)).toBeTruthy()
    expect(view.getByText('SQLite busy')).toBeTruthy()

    fireEvent.click(view.container.querySelector('[data-action="retry-load"]')!)
    await waitFor(() => {
      expect(view.container.querySelector('[data-hua-tasks-state="ready"]')).toBeTruthy()
    })
    expect(view.getByText('Veo 3')).toBeTruthy()
  })

  it('summarizes running/queued counts, expands drawer, cancels, retries, and locates nodes', async () => {
    const mediaId = newMediaObjectId()
    const running = makeItem({ modelName: 'Seedance 1.0 Pro', status: 'running', progress: 64 })
    const queued = makeItem({ modelName: 'GPT Image 1', status: 'queued' })
    const failed = makeItem({
      modelName: 'GPT Image 1',
      status: 'failed',
      errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
    })
    const unknown = makeItem({
      modelName: 'Seedream 3.0',
      status: 'unknown',
      errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN',
    })
    const succeeded = makeItem({
      modelName: 'GPT Image 1',
      status: 'succeeded',
      media: [{ id: mediaId, thumbUrl: `/hua/media/${mediaId}?v=thumb`, fullUrl: `/hua/media/${mediaId}` }],
    })
    const mock = createMockActions([running, queued, failed, unknown, succeeded])
    const t = createLocale('zh')

    const view = render(<TaskBar actions={mock.actions} t={t} />)
    await waitFor(() => {
      expect(view.container.querySelector('[data-summary-running="1"]')).toBeTruthy()
    })
    expect(view.container.querySelector('[data-summary-queued="1"]')).toBeTruthy()
    expect(view.container.querySelector('[data-summary-attention="2"]')).toBeTruthy()
    expect(view.container.querySelector('[data-hua-tasks-drawer="true"]')).toBeNull()

    // Expand drawer
    fireEvent.click(view.container.querySelector('[data-action="toggle-drawer"]')!)
    expect(view.container.querySelector('[data-hua-tasks-drawer="true"]')).toBeTruthy()
    expect(view.getByText('64%')).toBeTruthy()
    expect(view.getByText(zh.errorDownloadFailed)).toBeTruthy()
    expect(view.getByText(zh.unknownNotice)).toBeTruthy()
    expect(view.container.querySelector('[data-task-media="true"] img')?.getAttribute('src')).toBe(`/hua/media/${mediaId}?v=thumb`)

    // Locate to node
    const runningRow = view.container.querySelector(`[data-task-id="${running.taskId}"]`)!
    fireEvent.click(runningRow.querySelector('[data-action="locate"]')!)
    expect(mock.locateNode).toHaveBeenCalledWith({ canvasId: running.canvasId, nodeId: running.nodeId })

    // Cancel running task
    fireEvent.click(runningRow.querySelector('[data-action="cancel"]')!)
    await waitFor(() => {
      expect(mock.cancelTask).toHaveBeenCalledWith(running.taskId)
    })

    // Retry failed task directly
    const failedRow = view.container.querySelector(`[data-task-id="${failed.taskId}"]`)!
    fireEvent.click(failedRow.querySelector('[data-action="retry"]')!)
    await waitFor(() => {
      expect(mock.retryTask).toHaveBeenCalledWith(failed.taskId, undefined)
    })

    // Retry unknown task requires confirmation dialog first
    const unknownRow = view.container.querySelector(`[data-task-id="${unknown.taskId}"]`)!
    fireEvent.click(unknownRow.querySelector('[data-action="retry"]')!)
    expect(view.queryByRole('dialog', { name: zh.unknownConfirmTitle })).toBeTruthy()
    expect(mock.retryTask).not.toHaveBeenCalledWith(unknown.taskId, expect.anything())

    // Cancel dialog does not call retry
    fireEvent.click(view.getByRole('button', { name: zh.unknownCancelAction }))
    expect(view.queryByRole('dialog', { name: zh.unknownConfirmTitle })).toBeNull()

    // Confirm dialog calls retry with confirmUnknown: true
    fireEvent.click(unknownRow.querySelector('[data-action="retry"]')!)
    fireEvent.click(view.getByRole('button', { name: zh.unknownConfirmAction }))
    await waitFor(() => {
      expect(mock.retryTask).toHaveBeenCalledWith(unknown.taskId, { confirmUnknown: true })
    })
  })

  it.each(['failed', 'unknown'] as const)('uses the localized fallback in the list and both notices for %s', async status => {
    const active = makeItem({ modelName: null, status: 'running', statusVersion: 1 })
    const mock = createMockActions([active])
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    onTestFinished(() => { hidden.mockRestore() })
    const view = render(<TaskBar actions={mock.actions} t={createLocale('en')} />)
    fireEvent.click(await view.findByRole('button', { name: en.toggleExpand }))
    expect(await view.findByText(en.unnamedModel)).toBeTruthy()
    act(() => { mock.emitTask({ kind: 'settled', task: { ...active, status, statusVersion: 2 } }) })
    expect(view.container.querySelector('[data-hua-tasks-toast]')?.textContent).toContain(en.unnamedModel)
    expect(mock.notifySystem).toHaveBeenCalledWith(status === 'failed' ? en.toastFailedTitle : en.toastUnknownTitle, en.unnamedModel)
  })

  it('shows completion toast on settled events and fires system notification when window is hidden', async () => {
    const active = makeItem({ modelName: 'Seedance 2.0', status: 'running', statusVersion: 1 })
    const mock = createMockActions([active])
    const t = createLocale('zh')
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    onTestFinished(() => { hidden.mockRestore() })

    const view = render(<TaskBar actions={mock.actions} t={t} />)
    await waitFor(() => {
      expect(view.container.querySelector('[data-summary-running="1"]')).toBeTruthy()
    })

    const settled: TaskQueueItem = { ...active, status: 'succeeded', statusVersion: 2, settledAt: Date.now() }
    act(() => {
      mock.emitTask({ kind: 'settled', task: settled })
    })

    const toast = view.container.querySelector('[data-hua-tasks-toast="true"]')
    expect(toast).toBeTruthy()
    expect(toast?.getAttribute('data-notice-status')).toBe('succeeded')
    expect(toast?.textContent).not.toMatch(/doubao|260128/i)
    expect(toast?.textContent).toContain('Seedance 2.0')
    expect(mock.notifySystem).toHaveBeenCalledWith(zh.toastSucceededTitle, 'Seedance 2.0')

    fireEvent.click(view.container.querySelector('[data-action="toast-locate"]')!)
    expect(mock.locateNode).toHaveBeenCalledWith({ canvasId: active.canvasId, nodeId: active.nodeId })

    fireEvent.click(view.container.querySelector('[data-action="toast-dismiss"]')!)
    expect(view.container.querySelector('[data-hua-tasks-toast="true"]')).toBeNull()
  })

  it('hides the bottom bar while idle and shows it when active tasks arrive or complete', async () => {
    const succeeded = makeItem({ modelName: 'GPT Image 1', status: 'succeeded', statusVersion: 2 })
    const mock = createMockActions([succeeded])
    const t = createLocale('zh')

    const view = render(<TaskBar actions={mock.actions} t={t} />)
    await waitFor(() => {
      expect(mock.listTasks).toHaveBeenCalledOnce()
    })
    expect(view.container.querySelector('[data-hua-tasks-bar="true"]')).toBeNull()

    const active = makeItem({ modelName: 'Seedance 2.0', status: 'running', statusVersion: 1 })
    act(() => {
      mock.emitTask({ kind: 'updated', task: active })
    })
    expect(view.container.querySelector('[data-hua-tasks-bar="true"]')).toBeTruthy()
    expect(view.container.querySelector('[data-summary-running="1"]')).toBeTruthy()

    act(() => {
      mock.emitTask({ kind: 'settled', task: { ...active, status: 'succeeded', statusVersion: 2, settledAt: Date.now() } })
    })
    expect(view.container.querySelector('[data-hua-tasks-toast="true"]')).toBeTruthy()

    fireEvent.click(view.container.querySelector('[data-action="toast-dismiss"]')!)
    expect(view.container.querySelector('[data-hua-tasks-bar="true"]')).toBeNull()
  })

  it('registers shell.bottom slot and emits hua/canvas/navigate via Client plugin apply()', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const locale = new LocaleRuntime(ctx)
    ctx.provide('locale', locale)

    const registeredSlots: { name: string; inject?: () => { actions: TaskBarActions } }[] = []
    ctx.provide('slots', {
      inject: (_name: string, factory: () => unknown) => { factory(); return () => {} },
      register: (meta: { name: string; inject?: () => { actions: TaskBarActions } }) => {
        registeredSlots.push(meta)
        return () => {}
      },
    })

    const list = vi.fn(async () => ({ ok: true as const, value: [] }))
    const cancel = vi.fn(async () => ({ ok: true as const, value: null }))
    const retry = vi.fn(async () => ({ ok: true as const, value: makeItem() }))
    const watch = vi.fn(async function* () { /* empty stream */ })
    const disposeMount = vi.fn(async () => {})
    ctx.provide('remote', {
      $mount: vi.fn(async () => {
        ctx.provide('remote.taskQueue', { list, cancel, retry, watch })
        return disposeMount
      }),
    })

    const navigated = vi.fn()
    ctx.on('hua/canvas/navigate', navigated)

    const dispose = await apply(ctx)
    await Promise.resolve()
    expect(registeredSlots).toHaveLength(1)
    expect(registeredSlots[0]?.name).toBe('shell.bottom')

    const injected = registeredSlots[0]?.inject?.()
    const target = { canvasId: newCanvasId(), nodeId: newNodeId() }
    injected?.actions.locateNode(target)
    expect(navigated).toHaveBeenCalledWith(target)

    await dispose()
    expect(disposeMount).toHaveBeenCalled()
  })
})
