// @vitest-environment jsdom
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ComponentProps } from 'react'
import type { GenTaskStatus } from '@hua/contracts'
import { newFlowRunId, type FlowRunStatus } from '@hua/flows'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import type { CardFlowRunSnapshot, CardTaskSnapshot } from '../src/types.ts'
import { FlowRunProjectionStore } from '../src/client/flow-projection.ts'
import { Card } from '../src/client/index.tsx'
import { en, zh } from '../src/client/locales.ts'
import { TaskProjectionStore } from '../src/client/task-projection.ts'

afterEach(cleanup)

function videoFixture(language: 'en' | 'zh' = 'en', overrides: Record<string, unknown> = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaCards', { en, zh }), 'test: video card dictionaries')
  locale.setLocale(language)
  const canvasId = newCanvasId()
  const nodeId = newNodeId()
  const taskId = newGenTaskId()
  const tasks = new TaskProjectionStore()
  const flows = new FlowRunProjectionStore()
  let emitSnapshot: ((snapshot: CardTaskSnapshot) => void) | undefined
  let emitError: (() => void) | undefined
  let emitReset: (() => void) | undefined
  const meta = {
    schema: 'hua.generate-video.v1',
    version: 1,
    taskId,
    jobId: 'job-video-1',
    canvasId,
    nodeId,
    status: 'queued' as GenTaskStatus,
    modelName: 'Seedance 1.0',
    estimate: { amount: 2.5, currency: 'CNY' },
    mediaIds: [],
    ...overrides,
  }
  const actions = {
    tasks,
    flows,
    canUndo: vi.fn(async () => ({ ok: true, value: 'available' })),
    undo: vi.fn(async () => ({ ok: true, value: 'undone' })),
    locate: vi.fn(async () => true),
    subscribe: vi.fn(() => vi.fn()),
    onReset: vi.fn((refresh: () => void) => {
      emitReset = refresh
      return () => { emitReset = undefined }
    }),
    openMedia: vi.fn(() => true),
    getTask: vi.fn<() => Promise<CardTaskSnapshot | null>>(async () => null),
    retryTask: vi.fn<() => Promise<CardTaskSnapshot>>(async () => ({
      taskId,
      status: 'queued',
      statusVersion: 10,
      source: 'byok',
      media: [],
    })),
    cancelTask: vi.fn<() => Promise<CardTaskSnapshot>>(async () => ({
      taskId,
      status: 'cancelled',
      statusVersion: 10,
      source: 'byok',
      media: [],
    })),
    watchTask: vi.fn((_target: unknown, onSnapshot: (s: CardTaskSnapshot) => void, onError: () => void) => {
      emitSnapshot = onSnapshot
      emitError = onError
      return () => {
        emitSnapshot = undefined
        emitError = undefined
      }
    }),
    getFlowRun: vi.fn(async () => null),
    cancelFlowRun: vi.fn(),
    watchFlowRun: vi.fn(() => vi.fn()),
  }
  const props = {
    actions,
    callId: 'video-call-1',
    toolName: 'generate_video',
    phase: 'result',
    block: { meta },
    fallback: <span>Generic tool result</span>,
    t: locale.bind('huaCards'),
  }
  return {
    actions,
    canvasId,
    nodeId,
    taskId,
    meta,
    props,
    emitSnapshot: (snapshot: CardTaskSnapshot) => { emitSnapshot?.(snapshot) },
    emitError: () => { emitError?.() },
    emitReset: () => { emitReset?.() },
  }
}

function flowFixture(language: 'en' | 'zh' = 'en', overrides: Record<string, unknown> = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaCards', { en, zh }), 'test: flow card dictionaries')
  locale.setLocale(language)
  const canvasId = newCanvasId()
  const groupId = newNodeId()
  const runId = newFlowRunId()
  const tasks = new TaskProjectionStore()
  const flows = new FlowRunProjectionStore()
  let emitSnapshot: ((snapshot: CardFlowRunSnapshot) => void) | undefined
  let emitError: (() => void) | undefined
  let emitReset: (() => void) | undefined
  const meta = {
    schema: 'hua.flow.run.v1',
    version: 1,
    runId,
    jobId: 'job-flow-1',
    canvasId,
    groupId,
    status: 'running' as FlowRunStatus,
    nodeCount: 3,
    estimate: { amount: 1.5, currency: 'CNY' },
    ...overrides,
  }
  const actions = {
    tasks,
    flows,
    canUndo: vi.fn(async () => ({ ok: true, value: 'available' })),
    undo: vi.fn(async () => ({ ok: true, value: 'undone' })),
    locate: vi.fn(async () => true),
    subscribe: vi.fn(() => vi.fn()),
    onReset: vi.fn((refresh: () => void) => {
      emitReset = refresh
      return () => { emitReset = undefined }
    }),
    getTask: vi.fn(async () => null),
    retryTask: vi.fn(),
    watchTask: vi.fn(() => vi.fn()),
    getFlowRun: vi.fn<() => Promise<CardFlowRunSnapshot | null>>(async () => null),
    cancelFlowRun: vi.fn<() => Promise<CardFlowRunSnapshot>>(async () => ({
      runId,
      canvasId,
      status: 'cancelled',
      updatedAt: 500,
      settledAt: 500,
      nodes: [],
    })),
    watchFlowRun: vi.fn((_target: unknown, onSnapshot: (s: CardFlowRunSnapshot) => void, onError: () => void) => {
      emitSnapshot = onSnapshot
      emitError = onError
      return () => {
        emitSnapshot = undefined
        emitError = undefined
      }
    }),
  }
  const props = {
    actions,
    callId: 'flow-call-1',
    toolName: 'flow_run',
    phase: 'result',
    block: { meta },
    fallback: <span>Generic tool result</span>,
    t: locale.bind('huaCards'),
  }
  return {
    actions,
    canvasId,
    groupId,
    runId,
    meta,
    props,
    emitSnapshot: (snapshot: CardFlowRunSnapshot) => { emitSnapshot?.(snapshot) },
    emitError: () => { emitError?.() },
    emitReset: () => { emitReset?.() },
  }
}

describe('Composition cards', () => {
  it('renders a recorded compose result without reading task services', () => {
    const { props, actions, taskId } = videoFixture()
    const meta = {
      schema: 'hua.compose.final-cut.v1', version: 1,
      taskId, outputMediaId: newMediaObjectId(), jobId: 'recorded-job', status: 'succeeded', statusVersion: 3,
      durationMs: 8_000, shotCount: 2, outputSize: '1920x1080',
      progress: { stage: 'import', completed: 2, total: 2 }, summary: '合成完成。',
    }
    const cardProps = { ...props, toolName: 'compose_final_cut', block: { meta } }
    const view = render(<Card {...cardProps as ComponentProps<typeof Card>} />)
    expect(view.container.textContent).toContain(en.composeFinalCut)
    expect(view.container.textContent).toContain('2 shots')
    expect(actions.getTask).not.toHaveBeenCalled()
    expect(actions.watchTask).not.toHaveBeenCalled()
  })

  it('distinguishes a cancellation request from a settled cancellation', () => {
    const { props, actions, taskId } = videoFixture('zh')
    const meta = {
      schema: 'hua.compose.cancel.v1', version: 1, taskId, status: 'running', statusVersion: 2,
      durationMs: 8_000, progress: { stage: 'join', completed: 1, total: 2 }, summary: '已请求取消合成。',
    }
    const cardProps = { ...props, toolName: 'compose_cancel', block: { meta } }
    const view = render(<Card {...cardProps as ComponentProps<typeof Card>} />)
    expect(view.container.textContent).toContain(zh.composeCancelling)
    expect(view.container.textContent).toContain('拼接 · 1/2 · 8.0 秒')
    expect(actions.cancelTask).not.toHaveBeenCalled()
  })
})

describe.each(['image', 'video'])('Cloud %s card', kind => {
  describe.each(['failed', 'unknown'] as const)('%s', status => {
    it.each(['reset', 'error'])('tracks account changes after a watch %s', async interruption => {
      const { props, actions, taskId, emitSnapshot, emitReset, emitError } = videoFixture('zh', {
        schema: `hua.generate-${kind}.v1`,
      })
      const cardProps = { ...props, toolName: `generate_${kind}` }
      const task = { taskId, source: 'cloud', status, statusVersion: 3, media: [] } as const
      const retry = status === 'failed' ? zh.retry : zh.confirmRetry
      const interrupt = interruption === 'reset' ? emitReset : emitError
      actions.getTask.mockResolvedValue({ ...task, cloudDisplay: { phase: status, revision: 1 } })
      const view = render(<Card {...cardProps as ComponentProps<typeof Card>} />)
      await act(async () => {})
      await act(async () => { interrupt() })
      expect(view.getByRole('button', { name: retry })).toBeTruthy()

      act(() => { emitSnapshot({ ...task, cloudDisplay: { phase: status, revision: 2, pause: 'account_mismatch' } }) })
      expect(view.container.textContent).toContain(zh.cloudHint_account_mismatch)
      expect(view.queryByRole('button', { name: retry })).toBeNull()

      actions.getTask.mockResolvedValue({ ...task, cloudDisplay: { phase: status, revision: 3, pause: 'signed_out' } })
      await act(async () => { interrupt() })
      expect(view.container.textContent).toContain(zh.cloudHint_signed_out)
      expect(view.queryByRole('button', { name: retry })).toBeNull()

      act(() => { emitSnapshot({ ...task, cloudDisplay: { phase: status, revision: 4 } }) })
      expect(view.container.textContent).not.toContain(zh.cloudHint_signed_out)
      expect(view.getByRole('button', { name: retry })).toBeTruthy()
    })
  })

  it.each(['reset', 'error'])('resumes retrieval after a watch %s and sign-in', async interruption => {
    const { props, actions, taskId, emitSnapshot, emitReset, emitError } = videoFixture('zh', {
      schema: `hua.generate-${kind}.v1`,
    })
    const cardProps = { ...props, toolName: `generate_${kind}` }
    const failed = { taskId, source: 'cloud', status: 'failed', statusVersion: 3, media: [] } as const
    actions.getTask.mockResolvedValue({
      ...failed, cloudDisplay: { phase: 'download_failed', revision: 1, pause: 'signed_out' },
    })
    const view = render(<Card {...cardProps as ComponentProps<typeof Card>} />)
    await act(async () => {})
    const interrupt = interruption === 'reset' ? emitReset : emitError
    await act(async () => { interrupt() })
    expect(view.container.textContent).toContain(zh.cloudHint_signed_out)
    expect(view.queryByText(zh.retrieveAgain)).toBeNull()

    act(() => { emitSnapshot({ ...failed, cloudDisplay: { phase: 'download_failed', revision: 2 } }) })
    expect(view.container.textContent).not.toContain(zh.cloudHint_signed_out)
    await act(async () => { fireEvent.click(view.getByRole('button', { name: zh.retrieveAgain })) })
    expect(actions.retryTask).toHaveBeenCalledWith(expect.objectContaining({ taskId, downloadOnly: true }))
  })
})

describe('GenerateVideoCard', () => {
  it('shows live status in a branch and keeps task controls in the source conversation', async () => {
    const { props, taskId, actions, emitSnapshot } = videoFixture('zh', { status: 'running' })
    const task = { taskId, ownerSessionId: SessionId('source'), media: [] }
    actions.getTask.mockResolvedValue({ ...task, status: 'running', statusVersion: 1 })
    const card = { ...props, sessionId: SessionId('branch') }
    const view = render(<Card {...card as ComponentProps<typeof Card>} />)
    expect(view.queryByRole('button', { name: zh.cancelTask })).toBeNull()
    await view.findByText(zh.originalSessionTask)
    expect(view.queryByRole('button', { name: zh.cancelTask })).toBeNull()
    act(() => { emitSnapshot({ ...task, status: 'unknown', statusVersion: 2 }) })
    expect(view.container.textContent).toContain(zh.statusUnknown)
    expect(view.queryByRole('checkbox')).toBeNull()
    expect(view.queryByRole('button', { name: zh.confirmRetry })).toBeNull()
    act(() => { emitSnapshot({ ...task, status: 'failed', statusVersion: 3 }) })
    expect(view.queryByRole('button', { name: zh.retry })).toBeNull()
    view.rerender(<Card {...card as ComponentProps<typeof Card>} sessionId={task.ownerSessionId} />)
    expect(view.getByRole('button', { name: zh.retry })).toBeTruthy()
  })

  it.each([
    ['queued', en.statusQueued, zh.statusQueued],
    ['submitting', en.statusSubmitting, zh.statusSubmitting],
    ['running', en.statusRunning, zh.statusRunning],
    ['downloading', en.statusDownloading, zh.statusDownloading],
    ['succeeded', en.statusSucceeded, zh.statusSucceeded],
    ['failed', en.statusFailed, zh.statusFailed],
    ['cancelled', en.statusCancelled, zh.statusCancelled],
    ['unknown', en.statusUnknown, zh.statusUnknown],
  ] as const)('renders persisted video status %s without a canvas undo button', async (status, enLabel, zhLabel) => {
    for (const [lang, label] of [['en', enLabel], ['zh', zhLabel]] as const) {
      const { props, actions } = videoFixture(lang, { status })
      const view = render(<Card {...props as ComponentProps<typeof Card>} />)
      await act(async () => {})
      expect(view.container.textContent).toContain(label)
      expect(view.queryByRole('button', { name: lang === 'en' ? en.undo : zh.undo })).toBeNull()
      expect(actions.canUndo).not.toHaveBeenCalled()
      view.unmount()
    }
  })

  it('tracks async video stages, deduplicates by taskId, and ignores out-of-order events', async () => {
    const mediaId = newMediaObjectId()
    const { props, taskId, emitSnapshot } = videoFixture('en', { status: 'queued' })
    const duplicateProps = { ...props, callId: 'video-call-dup' }
    const view = render(
      <>
        <Card {...props as ComponentProps<typeof Card>} />
        <Card {...duplicateProps as ComponentProps<typeof Card>} />
      </>,
    )
    await act(async () => {})
    expect(view.container.querySelectorAll(`[data-task-id="${taskId}"]`)).toHaveLength(1)

    await act(async () => {
      emitSnapshot({ taskId, status: 'running', statusVersion: 3, source: 'cloud', media: [] })
    })
    expect(view.container.querySelector('[data-stage="queued"]')?.getAttribute('data-state')).toBe('done')
    expect(view.container.querySelector('[data-stage="submitting"]')?.getAttribute('data-state')).toBe('done')
    expect(view.container.querySelector('[data-stage="running"]')?.getAttribute('data-state')).toBe('active')
    expect(view.container.querySelector('[data-stage="downloading"]')?.getAttribute('data-state')).toBe('pending')

    // Out-of-order lower statusVersion is ignored
    await act(async () => {
      emitSnapshot({ taskId, status: 'submitting', statusVersion: 2, source: 'cloud', media: [] })
    })
    expect(view.container.querySelector('[data-stage="running"]')?.getAttribute('data-state')).toBe('active')

    // Advance to succeeded with cover media
    await act(async () => {
      emitSnapshot({
        taskId,
        status: 'succeeded',
        statusVersion: 5,
        source: 'cloud',
        media: [{
          id: mediaId,
          thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`,
          fullUrl: `/hua/media/${mediaId}`,
        }],
      })
    })
    expect(view.container.querySelector('[data-stage]')).toBeNull()
    expect(view.getByRole('button', { name: en.openVideoPlayer })).toBeTruthy()
  })

  it('opens @hua/ui-media video player on expand and falls back to inline video dialog when unavailable', async () => {
    const mediaId = newMediaObjectId()
    const { props, actions, taskId, emitSnapshot } = videoFixture('en')
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await act(async () => {
      emitSnapshot({
        taskId,
        status: 'succeeded',
        statusVersion: 4,
        source: 'byok',
        media: [{
          id: mediaId,
          thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`,
          fullUrl: `/hua/media/${mediaId}`,
        }],
      })
    })

    const playBtn = view.getByRole('button', { name: en.openVideoPlayer })
    fireEvent.click(playBtn)
    expect(actions.openMedia).toHaveBeenCalledWith({
      items: [{
        mediaId,
        src: `/hua/media/${mediaId}`,
        thumbSrc: `/hua/media/${mediaId}?v=thumb&rev=1`,
        posterSrc: `/hua/media/${mediaId}?v=thumb&rev=1`,
        kind: 'video',
        title: 'Seedance 1.0',
      }],
      index: 0,
      source: 'card',
    })

    // Fallback dialog when openMedia returns false
    actions.openMedia.mockReturnValue(false)
    fireEvent.click(playBtn)
    const dialog = view.getByRole('dialog', { hidden: true })
    expect(dialog.querySelector('video')?.getAttribute('src')).toBe(`/hua/media/${mediaId}`)
    expect(dialog.querySelector('video')?.getAttribute('poster')).toBe(`/hua/media/${mediaId}?v=thumb&rev=1`)
    fireEvent.click(within(dialog).getByRole('button', { name: en.kitClose, hidden: true }))
    expect(view.queryByRole('dialog', { hidden: true })).toBeNull()
  })

  it('cancels an in-progress video task and shows unconfirmed cancellation warning when applicable', async () => {
    const { props, actions, canvasId, nodeId, taskId } = videoFixture('en', { status: 'running' })
    actions.getTask.mockResolvedValue({ taskId, status: 'running', statusVersion: 3, media: [] })
    actions.cancelTask.mockResolvedValue({
      taskId,
      status: 'cancelled',
      statusVersion: 4,
      errorCode: 'HUA_TASK_CANCEL_UNCONFIRMED',
      source: 'byok',
      media: [],
    })
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await act(async () => {})

    const cancelBtn = view.getByRole('button', { name: en.cancelTask })
    await act(async () => {
      fireEvent.click(cancelBtn)
    })
    expect(actions.cancelTask).toHaveBeenCalledWith({ canvasId, nodeId, taskId })
    expect(view.container.textContent).toContain(en.statusCancelled)
    expect(view.container.textContent).toContain(en.errorCancelUnconfirmed)
    expect(view.queryByRole('button', { name: en.cancelTask })).toBeNull()
  })

  it('recovers inline playback failure and stream disconnection on reset', async () => {
    const mediaId = newMediaObjectId()
    const { props, actions, taskId, emitSnapshot, emitError, emitReset } = videoFixture('en', { status: 'running' })
    actions.getTask.mockRejectedValueOnce(new Error('offline'))
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await act(async () => {})
    expect(view.container.textContent).toContain(en.taskSyncFailed)

    actions.getTask.mockResolvedValue({
      taskId,
      status: 'succeeded',
      statusVersion: 5,
      source: 'byok',
      media: [{
        id: mediaId,
        thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`,
        fullUrl: `/hua/media/${mediaId}`,
      }],
    })
    await act(async () => {
      emitError()
      emitReset()
    })
    const player = view.container.querySelector('video')
    vi.useFakeTimers()
    try {
      const cover = view.container.querySelector('img')!
      fireEvent.error(cover)
      expect(view.getByText(en.videoPosterLoading)).toBeTruthy()
      act(() => { vi.advanceTimersByTime(1000) })
      const retry = view.container.querySelector('img')!
      expect(retry).not.toBe(cover)
      fireEvent.load(retry)
      expect(player?.getAttribute('poster')).toBe(retry.getAttribute('src'))
      expect(view.container.querySelector('video')).toBe(player)
    } finally {
      vi.useRealTimers()
    }
    const img = view.container.querySelector('video')
    expect(img).toBeTruthy()
    if (img) fireEvent.error(img)
    expect(view.container.textContent).toContain(en.videoCoverUnavailable)
    expect(view.container.textContent).not.toContain(mediaId)
    fireEvent.click(view.getByRole('button', { name: en.retryThumb }))
    expect(view.container.querySelector('video')).toBeTruthy()
    await act(async () => {
      emitSnapshot({ taskId, status: 'running', statusVersion: 1, media: [] })
    })
    expect(view.container.textContent).toContain(en.statusSucceeded)
  })
})

describe('FlowRunCard', () => {
  it.each(['en', 'zh'] as const)('copies the selected member before and after binding in %s', async lang => {
    const nodeId = newNodeId()
    const single = lang === 'en'
    const { props, canvasId, runId, emitSnapshot } = flowFixture(lang, single ? { nodeId, groupId: undefined, nodeCount: 1 } : {})
    const writeText = vi.fn()
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    onTestFinished(() => {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
      else Reflect.deleteProperty(navigator, 'clipboard')
    })
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    const node = { nodeId, title: 'Shot', status: 'running' as const, updatedAt: 20 }
    const other = { ...node, nodeId: newNodeId(), submission: { model: 'image', prompt: 'Other', references: [] } }
    const planned = { model: 'video', prompt: 'Sky', durationSeconds: 8, planned: true,
      references: [{ kind: 'image', role: 'first_frame' }] } as const
    const bound = { model: 'video', prompt: 'Sunset', durationSeconds: 6,
      references: [{ kind: 'image', role: 'first_frame', url: '/hua/media/frame' }] } as const
    const send = (submission: typeof planned | typeof bound) => act(async () => {
      emitSnapshot({ runId, canvasId, status: 'running', updatedAt: 20,
        nodes: [...(single ? [] : [other]), { ...node, submission }] })
    })
    await send(planned)
    const details = view.container.querySelector<HTMLDetailsElement>(`[data-node-id="${nodeId}"] details`)!
    fireEvent.click(details.querySelector('summary')!)
    expect(details.open).toBe(true)
    const copy = () => act(async () => { fireEvent.click(details.querySelector('button')!) })
    await copy()
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining((single ? en : zh).requestPending))
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Sky'))
    await send(bound)
    await send(planned)
    await copy()
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining('Sunset'))
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining('/hua/media/frame'))
    expect(details.textContent).not.toContain('Other')
  })

  it.each([
    ['running', en.flowStatusRunning, zh.flowStatusRunning],
    ['succeeded', en.flowStatusSucceeded, zh.flowStatusSucceeded],
    ['failed', en.flowStatusFailed, zh.flowStatusFailed],
    ['cancelled', en.flowStatusCancelled, zh.flowStatusCancelled],
    ['unknown', en.flowStatusUnknown, zh.flowStatusUnknown],
  ] as const)('renders persisted flow status %s without a canvas undo button', async (status, enLabel, zhLabel) => {
    for (const [lang, label] of [['en', enLabel], ['zh', zhLabel]] as const) {
      const { props, actions } = flowFixture(lang, { status })
      const view = render(<Card {...props as ComponentProps<typeof Card>} />)
      await act(async () => {})
      expect(view.container.textContent).toContain(label)
      expect(view.queryByRole('button', { name: lang === 'en' ? en.undo : zh.undo })).toBeNull()
      expect(actions.canUndo).not.toHaveBeenCalled()
      view.unmount()
    }
  })

  it('deduplicates by runId, shows succeeded/failed/skipped counts, ignores out-of-order events, and locates nodes', async () => {
    const nodeA = newNodeId()
    const nodeB = newNodeId()
    const nodeC = newNodeId()
    const { props, actions, canvasId, groupId, runId, emitSnapshot } = flowFixture('en')
    const duplicateProps = { ...props, callId: 'flow-call-dup' }
    const view = render(
      <>
        <Card {...props as ComponentProps<typeof Card>} />
        <Card {...duplicateProps as ComponentProps<typeof Card>} />
      </>,
    )
    await act(async () => {})
    expect(view.container.querySelectorAll(`[data-run-id="${runId}"]`)).toHaveLength(1)

    await act(async () => {
      emitSnapshot({
        runId,
        canvasId,
        status: 'failed',
        updatedAt: 300,
        settledAt: 300,
        nodes: [
          { nodeId: nodeA, title: 'Shot 1', status: 'succeeded', stale: true, updatedAt: 150 },
          { nodeId: nodeB, title: 'Shot 2', status: 'failed', errorCode: 'HUA_FLOW_TASK_FAILED', updatedAt: 250 },
          { nodeId: nodeC, title: 'Shot 3', status: 'skipped', errorCode: 'HUA_FLOW_UPSTREAM_FAILED', updatedAt: 300 },
        ],
      })
    })
    expect(view.container.textContent).toContain('1 done · 1 failed · 1 skipped')
    expect(view.container.textContent).toContain('Shot 1')
    expect(view.container.textContent).toContain(en.flowNodeStale)
    expect(view.container.textContent).toContain(en.flowErrorTaskFailed)
    expect(view.container.textContent).toContain(en.flowErrorUpstreamFailed)

    // Out-of-order older snapshot is ignored
    await act(async () => {
      emitSnapshot({
        runId,
        canvasId,
        status: 'running',
        updatedAt: 200,
        nodes: [
          { nodeId: nodeA, title: 'Shot 1', status: 'running', updatedAt: 200 },
        ],
      })
    })
    expect(view.container.textContent).toContain('1 done · 1 failed · 1 skipped')

    // Locate group and locate individual node
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: en.locateGroup }))
    })
    expect(actions.locate).toHaveBeenCalledWith(canvasId, groupId)

    fireEvent.click(view.getByLabelText(en.failedOnly))
    expect(view.container.querySelectorAll('[data-node-status]')).toHaveLength(1)
    expect(view.container.textContent).toContain('1 done · 1 failed · 1 skipped')
    const nodeBRow = view.container.querySelector(`[data-node-id="${nodeB}"]`) as HTMLElement
    await act(async () => {
      fireEvent.click(within(nodeBRow).getByRole('button', { name: en.locate }))
    })
    expect(actions.locate).toHaveBeenCalledWith(canvasId, nodeB)
  })

  it('cancels a running flow and handles stream recovery on reset', async () => {
    const nodeA = newNodeId()
    const { props, actions, canvasId, runId, emitReset } = flowFixture('en', { status: 'running' })
    actions.getFlowRun.mockRejectedValueOnce(new Error('offline'))
    actions.cancelFlowRun.mockResolvedValue({
      runId,
      canvasId,
      status: 'cancelled',
      updatedAt: 400,
      settledAt: 400,
      nodes: [{ nodeId: nodeA, title: 'Shot 1', status: 'cancelled', updatedAt: 400 }],
    })
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await act(async () => {})
    expect(view.container.textContent).toContain(en.flowSyncFailed)

    actions.getFlowRun.mockResolvedValue({
      runId,
      canvasId,
      status: 'running',
      updatedAt: 200,
      nodes: [{ nodeId: nodeA, title: 'Shot 1', status: 'running', updatedAt: 200 }],
    })
    await act(async () => {
      emitReset()
    })
    expect(view.container.textContent).not.toContain(en.flowSyncFailed)

    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: en.cancelFlow }))
    })
    expect(actions.cancelFlowRun).toHaveBeenCalledWith({ canvasId, runId })
    expect(view.container.textContent).toContain(en.flowStatusCancelled)
    expect(view.queryByRole('button', { name: en.cancelFlow })).toBeNull()
  })
})
