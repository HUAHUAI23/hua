// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { newCanvasId, newNodeId } from '@hua/ids'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import type { CanvasFlowActions, CanvasNodeRunStateUpdate, CanvasNodeRunStatus } from '../src/types.ts'
import type { CanvasTranslate } from '../src/client/node-registry.ts'
import { NodeRunOverlay } from '../src/client/node-run-overlay.tsx'
import { createNodeRuntimeStore } from '../src/client/node-runtime.ts'
import { Surface, type CanvasGenerationBridge } from '../src/client/surface.tsx'
import type { Actions } from '../src/client/sync.ts'
import type { Images } from '../src/client/preview-host.ts'

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
  }
  if (typeof globalThis.DOMMatrixReadOnly === 'undefined') {
    vi.stubGlobal('DOMMatrixReadOnly', class {
      m22 = 1
    })
  }
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t: CanvasTranslate = (key: string) => key

function buildTextDoc(nodeId: ReturnType<typeof newNodeId>, title = 'Scene 1') {
  const doc = new Y.Doc()
  const node = new Y.Map()
  doc.getMap('nodes').set(nodeId, node)
  node.set('id', nodeId)
  node.set('createdBy', 'person')
  const data = new Y.Map()
  node.set('data', data)
  data.set('nodeType', 'text')
  data.set('title', title)
  data.set('text', new Y.Text('Opening shot description'))
  const frame = new Y.Map()
  doc.getMap('nodeFrames').set(nodeId, frame)
  frame.set('position', { x: 40, y: 60 })
  return doc
}

class AsyncQueue<T> {
  private readonly items: T[] = []
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = []
  private closed = false

  push(item: T): void {
    if (this.closed) return
    const waiter = this.waiters.shift()
    if (waiter) waiter({ value: item, done: false })
    else this.items.push(item)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    while (this.waiters.length) {
      this.waiters.shift()?.({ value: undefined, done: true })
    }
  }

  async *iterate(signal: AbortSignal): AsyncIterable<T> {
    const onAbort = () => { this.close() }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      while (!signal.aborted) {
        const next = this.items.shift()
        if (next !== undefined) {
          yield next
          continue
        }
        if (this.closed) break
        const result = await new Promise<IteratorResult<T>>(resolve => {
          this.waiters.push(resolve)
        })
        if (result.done) break
        yield result.value
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

describe('NodeRunOverlay states and interactions', () => {
  const nodeId = newNodeId()

  it.each(['queued', 'running', 'downloading', 'failed'] as const)('selects the node through its %s media overlay', status => {
    const select = vi.fn()
    render(<div onClick={select}>
      <NodeRunOverlay nodeId={nodeId} nodeType="video_generation" runtime={{ status }} t={t} />
    </div>)
    fireEvent.click(screen.getByTestId('node-run-bar'))
    expect(select).toHaveBeenCalledOnce()
  })

  it('explains a task paused by a removed model instead of showing progress, until it resumes', () => {
    const paused = { status: 'running', byok: true, modelDisplay: { revision: 1, unavailable: true } } as const
    const props = { nodeId, nodeType: 'image_generation', t } as const
    const view = render(<NodeRunOverlay {...props} runtime={paused} />)
    expect(screen.getByTestId('node-run-bar').textContent).toContain(t('modelAccepted'))
    expect(screen.getByTestId('node-run-badge').textContent).toContain(t('statusPaused'))
    expect(screen.queryByTestId('node-run-progress')).toBeNull()
    view.rerender(<NodeRunOverlay {...props} runtime={{ ...paused, status: 'submitting' }} />)
    expect(screen.getByTestId('node-run-bar').textContent).toContain(t('modelPendingReceipt'))
    view.rerender(<NodeRunOverlay {...props} runtime={{ ...paused, byok: false, cloudDisplay: { phase: 'running', revision: 1 } }} />)
    expect(screen.getByTestId('node-run-bar').textContent).toContain(t('modelCloudAccepted'))
    expect(screen.getByTestId('node-run-badge').textContent).toContain(t('statusPaused'))
    view.rerender(<NodeRunOverlay {...props} runtime={{ ...paused, modelDisplay: { revision: 2, unavailable: false } }} />)
    expect(screen.getByTestId('node-run-bar').textContent).not.toContain(t('modelAccepted'))
    expect(screen.getByTestId('node-run-progress')).toBeTruthy()
  })

  it('retains the possible charge warning after tracking stops locally', () => {
    render(<NodeRunOverlay nodeId={nodeId} nodeType="video_generation" t={t}
      runtime={{ status: 'cancelled', byok: true, errorCode: 'HUA_TASK_CANCELLED', error: 'private' }} />)
    expect(screen.getByTestId('node-run-bar').closest('[data-media-overlay]')).not.toBeNull()
    expect(screen.getByTestId('node-run-bar').textContent).toBe(t('pollingStopped'))
  })

  it.each(['cancelled', 'succeeded'] as const)('clears the overlay after %s', status => {
    render(<NodeRunOverlay nodeId={nodeId} nodeType="image_generation" runtime={{ status }} t={t} />)
    expect(screen.getByTestId('node-run-badge').textContent).toBe('')
    expect(screen.queryByTestId('node-run-bar')).toBeNull()
  })

  it.each<{
    status: CanvasNodeRunStatus
    expectedBadge: string
    hasProgress: boolean
    barTestId?: string
  }>([
    { status: 'queued', expectedBadge: 'queued', hasProgress: true },
    { status: 'submitting', expectedBadge: 'submitting', hasProgress: true },
    { status: 'running', expectedBadge: 'running', hasProgress: true },
    { status: 'downloading', expectedBadge: 'downloading', hasProgress: true },
    { status: 'failed', expectedBadge: 'runStateFailed', hasProgress: false, barTestId: 'node-run-error-summary' },
    { status: 'skipped', expectedBadge: '', hasProgress: false, barTestId: 'node-run-skipped-summary' },
    { status: 'unknown', expectedBadge: '', hasProgress: false, barTestId: 'node-run-unknown-summary' },
  ])('shows progress or recovery actions for $status', ({ status, expectedBadge, hasProgress, barTestId }) => {
    render(
      <NodeRunOverlay
        nodeId={nodeId}
        nodeType="video_generation"
        runtime={{
          runId: 'run-1',
          status,
          ...(status === 'failed' ? { errorCode: 'HUA_TASK_DEADLINE_EXCEEDED' } : {}),
          ...(status === 'skipped' ? { errorCode: 'HUA_FLOW_UPSTREAM_FAILED' } : {}),
        }}
        t={t}
      />,
    )

    const badge = screen.getByTestId('node-run-badge')
    expect(badge.getAttribute('data-run-status')).toBe(status)
    expect(badge.textContent).toBe(expectedBadge)

    const bar = screen.getByTestId('node-run-bar')
    expect(bar.getAttribute('data-run-status')).toBe(status)
    if (hasProgress) {
      expect(screen.getByTestId('node-run-progress').getAttribute('role')).toBe('progressbar')
    } else if (barTestId) {
      expect(screen.getByTestId(barTestId)).toBeTruthy()
    }
  })

  it('shows registration counts and identifies a rejected image without displaying internal codes', () => {
    const view = render(<NodeRunOverlay nodeId={nodeId} nodeType="video_generation" t={t}
      runtime={{ status: 'queued', modelDisplay: { revision: 1, unavailable: false, review: { ready: 2, total: 3 } } }} />)
    expect(screen.getByTestId('node-run-bar').textContent).toContain('reviewProgress 2/3')
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('67')
    view.rerender(<NodeRunOverlay nodeId={nodeId} nodeType="video_generation" t={t}
      runtime={{ status: 'failed', errorCode: 'HUA_TASK_MEDIA_REVIEW_FAILED', error: 'HUA_MEDIA_REVIEW_REJECTED:2' }} />)
    expect(screen.getByRole('alert').textContent).toContain('reviewImage 2 · reviewDenied')
  })

  it('only offers setup when the video model supports image registration', () => {
    const props = { nodeId, nodeType: 'video_generation' as const, t,
      runtime: { runId: 'old', status: 'failed' as const, errorCode: 'HUA_GEN_REAL_PERSON_REJECTED' },
      flows: { run: vi.fn(), cancel: vi.fn() } }
    const view = render(<NodeRunOverlay {...props} reviewStatus="missing" />)
    expect(screen.getByRole('button', { name: 'reviewConfigure' })).toBeTruthy()
    view.rerender(<NodeRunOverlay {...props} reviewStatus="unsupported" />)
    expect(screen.getByTestId('node-run-error-summary').textContent).toBe('reviewNotSupported')
    expect(screen.queryByTestId('node-run-retry-button')).toBeNull()
  })

  it('retries only the rejected video run with registration enabled', async () => {
    const run = vi.fn().mockResolvedValue({ id: 'new' })
    render(<NodeRunOverlay nodeId={nodeId} nodeType="video_generation" t={t} reviewStatus="ready"
      runtime={{ runId: 'old', status: 'failed', errorCode: 'HUA_GEN_REAL_PERSON_REJECTED' }}
      flows={{ run, cancel: vi.fn() }} />)
    fireEvent.click(screen.getByRole('button', { name: 'reviewRetry' }))
    await waitFor(() => { expect(run).toHaveBeenCalledExactlyOnceWith({ nodeId, reviewRetry: 'old' }) })
  })

  it.each([
    ['HUA_GEN_CONTENT_REJECTED', 'contentRejected', 'editRejectedPrompt'],
    ['HUA_GEN_REAL_PERSON_REJECTED', 'personRejected', 'editRejectedPerson'],
    ['PROVIDER_CONTENT_REJECTED', 'contentRejected', 'editRejectedPrompt'],
    ['OutputImageSensitiveContentDetected', 'contentRejected', 'editRejectedPrompt'],
    ['InputImageSensitiveContentDetected.PrivacyInformation', 'personRejected', 'editRejectedPerson'],
  ])('explains %s without retrying unchanged content', (errorCode, label, hint) => {
    render(<NodeRunOverlay nodeId={nodeId} nodeType="video_generation" runtime={{ status: 'failed', errorCode }}
      t={t} flows={{ run: vi.fn(), cancel: vi.fn() }} />)
    expect(screen.getByRole('alert').textContent).toContain(label)
    expect(screen.getByTestId('node-run-error-summary').textContent).toBe(hint)
    expect(screen.queryByTestId('node-run-retry-button')).toBeNull()
  })

  it.each([
    ['HUA_TASK_RESULT_EXPIRED', 'taskResultExpired'],
    ['HUA_MEDIA_REVIEW_UPLOAD_TIMEOUT', 'mediaUploadTimeout'],
    ['HUA_GEN_PROVIDER_FAILED', 'taskError'],
  ])('shows a localized summary and retries %s via flows.run', async (errorCode, summary) => {
    const runSpy = vi.fn().mockResolvedValue({ id: 'run-retry-1', createdAt: 2_000 })
    const flows: CanvasFlowActions = {
      run: runSpy,
      cancel: vi.fn(),
    }

    render(
      <NodeRunOverlay
        nodeId={nodeId}
        nodeType="image_generation"
        runtime={{
          runId: 'run-fail-1',
          status: 'failed',
          errorCode,
        }}
        t={t}
        flows={flows}
      />,
    )

    expect(screen.getByTestId('node-run-error-summary').textContent).toBe(summary)
    fireEvent.click(screen.getByTestId('node-run-retry-button'))
    await waitFor(() => {
      expect(runSpy).toHaveBeenCalledWith({ nodeId })
    })
  })

  it('resumes download via flows.retryDownload for HUA_TASK_DOWNLOAD_FAILED without calling flows.run', async () => {
    const runSpy = vi.fn()
    const retryDownloadSpy = vi.fn().mockResolvedValue({ id: 'run-dl-1', createdAt: 1_000 })
    const flows: CanvasFlowActions = {
      run: runSpy,
      retryDownload: retryDownloadSpy,
      cancel: vi.fn(),
    }

    render(
      <NodeRunOverlay
        nodeId={nodeId}
        nodeType="image_generation"
        runtime={{
          runId: 'run-dl-1',
          status: 'failed',
          errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
        }}
        t={t}
        flows={flows}
      />,
    )

    expect(screen.getByTestId('node-run-error-summary').textContent).toBe('taskDownloadFailed')
    fireEvent.click(screen.getByTestId('node-run-retry-button'))
    await waitFor(() => {
      expect(retryDownloadSpy).toHaveBeenCalledWith({ nodeId, runId: 'run-dl-1' })
    })
    expect(runSpy).not.toHaveBeenCalled()
  })

  it('reports explicit error and never falls back to flows.run when download recovery fails or is unavailable', async () => {
    const runSpy = vi.fn()
    const retryDownloadSpy = vi.fn().mockRejectedValue(Object.assign(new Error('HUA_TASK_STATE_CONFLICT'), { code: 'HUA_TASK_STATE_CONFLICT' }))
    const { rerender } = render(
      <NodeRunOverlay
        nodeId={nodeId}
        nodeType="image_generation"
        runtime={{
          runId: 'run-dl-2',
          status: 'failed',
          errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
        }}
        t={t}
        flows={{ run: runSpy, retryDownload: retryDownloadSpy, cancel: vi.fn() }}
      />,
    )

    fireEvent.click(screen.getByTestId('node-run-retry-button'))
    await waitFor(() => {
      expect(screen.getByTestId('node-run-error-summary').textContent).toBe('taskDownloadRecoveryFailed')
    })
    expect(runSpy).not.toHaveBeenCalled()

    // Also verify missing retryDownload handler never falls back to flows.run.
    rerender(
      <NodeRunOverlay
        nodeId={nodeId}
        nodeType="image_generation"
        runtime={{
          runId: 'run-dl-3',
          status: 'failed',
          errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
        }}
        t={t}
        flows={{ run: runSpy, cancel: vi.fn() }}
      />,
    )
    fireEvent.click(screen.getByTestId('node-run-retry-button'))
    await waitFor(() => {
      expect(screen.getByTestId('node-run-error-summary').textContent).toBe('taskDownloadRecoveryFailed')
    })
    expect(runSpy).not.toHaveBeenCalled()
  })

  it('opens confirmation dialog before retrying unknown state and only runs after explicit confirm', async () => {
    const runSpy = vi.fn().mockResolvedValue({ id: 'run-after-confirm', createdAt: 3_000 })
    const confirmSpy = vi.fn()
    const flows: CanvasFlowActions = {
      run: runSpy,
      cancel: vi.fn(),
      confirmUnknown: confirmSpy,
    }

    render(
      <NodeRunOverlay
        nodeId={nodeId}
        nodeType="video_generation"
        runtime={{
          runId: 'run-unknown-1',
          status: 'unknown',
        }}
        t={t}
        flows={flows}
      />,
    )

    // Clicking retry opens the alertdialog without calling run or confirmUnknown.
    fireEvent.click(screen.getByTestId('node-run-unknown-retry-button'))
    const dialog = screen.getByTestId('unknown-retry-dialog')
    expect(dialog.getAttribute('role')).toBe('alertdialog')
    expect(within(dialog).getByText('unknownConfirmTitle')).toBeTruthy()
    expect(within(dialog).getByText('unknownConfirmBody')).toBeTruthy()
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(runSpy).not.toHaveBeenCalled()

    // Cancelling closes the dialog with zero calls.
    fireEvent.click(screen.getByTestId('unknown-retry-cancel'))
    expect(screen.queryByTestId('unknown-retry-dialog')).toBeNull()
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(runSpy).not.toHaveBeenCalled()

    // Pressing Escape also dismisses the dialog.
    fireEvent.click(screen.getByTestId('node-run-unknown-retry-button'))
    expect(screen.getByTestId('unknown-retry-dialog')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('unknown-retry-dialog')).toBeNull()

    // Confirming calls confirmUnknown then runs.
    fireEvent.click(screen.getByTestId('node-run-unknown-retry-button'))
    fireEvent.click(screen.getByTestId('unknown-retry-confirm'))
    await waitFor(() => {
      expect(confirmSpy).toHaveBeenCalledWith({ nodeId, runId: 'run-unknown-1' })
      expect(runSpy).toHaveBeenCalledWith({ nodeId })
    })
  })
})

describe('Surface event-driven run-state subscription, reconnect, and Y.Doc isolation', () => {
  it('streams run-state transitions without polling, fetches latest state on reconnect, and never writes to Y.Doc', async () => {
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const doc = buildTextDoc(nodeId, 'Shot 1')
    const initialSnapshot = Y.encodeStateAsUpdate(doc)
    const initialNodesJson = doc.getMap('nodes').toJSON()

    const resetListeners = new Set<() => void>()
    const editSpy = vi.fn().mockResolvedValue({ ok: true, value: 2 })
    const actions: Actions = {
      changed: vi.fn(),
      snapshot: vi.fn().mockResolvedValue({ ok: true, value: { seq: 1, update: initialSnapshot } }),
      follow: vi.fn<Actions['follow']>((_id, _seq, signal) => ({
        send: vi.fn(),
        end: vi.fn(),
        dispose: vi.fn(),
        async *[Symbol.asyncIterator]() {
          await new Promise<void>(resolve => {
            signal.addEventListener('abort', () => { resolve() }, { once: true })
          })
        },
      })),
      edit: editSpy,
      onReset: listener => {
        resetListeners.add(listener)
        return () => { resetListeners.delete(listener) }
      },
    }
    const images: Images = {
      models: vi.fn().mockResolvedValue([]),
      run: vi.fn(),
      read: vi.fn(),
    }

    const snapshotResponses: CanvasNodeRunStateUpdate[][] = [
      [],
      [{
        nodeId,
        runId: 'run-2',
        status: 'skipped',
        errorCode: 'HUA_FLOW_UPSTREAM_FAILED',
        createdAt: 2_000,
        updatedAt: 2_100,
      }],
    ]
    let snapshotCallIndex = 0
    const queues: Array<{ queue: AsyncQueue<CanvasNodeRunStateUpdate>; signal: AbortSignal }> = []

    const nodeRunStatesSpy = vi.fn(async () => snapshotResponses[snapshotCallIndex++] ?? [])
    const runNodeSpy = vi.fn().mockResolvedValue({ id: 'run-3', createdAt: 3_000 })

    const generation: CanvasGenerationBridge = {
      models: vi.fn().mockResolvedValue([]),
      updateNode: vi.fn().mockResolvedValue(1),
      runNode: runNodeSpy,
      cancelRun: vi.fn().mockResolvedValue(undefined),
      nodeRunStates: nodeRunStatesSpy,
      followRuns: vi.fn<NonNullable<CanvasGenerationBridge['followRuns']>>((_cid, signal) => {
        const queue = new AsyncQueue<CanvasNodeRunStateUpdate>()
        queues.push({ queue, signal })
        return queue.iterate(signal)
      }),
    }

    render(
      <Surface
        canvasId={canvasId}
        actions={actions}
        images={images}
        generation={generation}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('Shot 1')).toBeTruthy()
      expect(nodeRunStatesSpy).toHaveBeenCalledTimes(1)
      expect(queues).toHaveLength(1)
    })

    // Stream event-driven transitions without any additional snapshot polling.
    const liveStatuses: CanvasNodeRunStateUpdate[] = [
      { nodeId, runId: 'run-1', status: 'queued', createdAt: 1_000, updatedAt: 1_001 },
      { nodeId, runId: 'run-1', status: 'submitting', createdAt: 1_000, updatedAt: 1_002 },
      { nodeId, runId: 'run-1', status: 'running', createdAt: 1_000, updatedAt: 1_003 },
      { nodeId, runId: 'run-1', status: 'downloading', createdAt: 1_000, updatedAt: 1_004 },
      { nodeId, runId: 'run-1', status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED', createdAt: 1_000, updatedAt: 1_005 },
    ]

    for (const update of liveStatuses) {
      act(() => { queues[0]!.queue.push(update) })
      await waitFor(() => {
        expect(screen.getByTestId('node-run-badge').getAttribute('data-run-status')).toBe(update.status)
      })
    }

    expect(screen.getByTestId('node-run-error-summary').textContent).toBe('taskDownloadFailed')
    // No polling occurred during live streaming.
    expect(nodeRunStatesSpy).toHaveBeenCalledTimes(1)

    // Reconnect (connection/reset) aborts old stream, opens a new one, and fetches latest snapshot.
    act(() => {
      for (const listener of resetListeners) listener()
    })

    await waitFor(() => {
      expect(queues[0]!.signal.aborted).toBe(true)
      expect(queues).toHaveLength(2)
      expect(nodeRunStatesSpy).toHaveBeenCalledTimes(2)
      expect(screen.getByTestId('node-run-badge').getAttribute('data-run-status')).toBe('skipped')
    })
    expect(screen.getByTestId('node-run-skipped-summary').textContent).toBe('upstreamFailed')

    // Transition to unknown via live stream on the reconnected channel, then confirm & retry via dialog.
    act(() => {
      queues[1]!.queue.push({
        nodeId,
        runId: 'run-2b',
        status: 'unknown',
        createdAt: 2_500,
        updatedAt: 2_500,
      })
    })

    await waitFor(() => {
      expect(screen.getByTestId('node-run-badge').getAttribute('data-run-status')).toBe('unknown')
    })

    fireEvent.click(screen.getByTestId('node-run-unknown-retry-button'))
    expect(screen.getByTestId('unknown-retry-dialog')).toBeTruthy()
    expect(runNodeSpy).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('unknown-retry-confirm'))
    await waitFor(() => {
      expect(runNodeSpy).toHaveBeenCalledWith(canvasId, nodeId)
    })

    // Y.Doc and canvas edits were never touched by run-state updates.
    expect(editSpy).not.toHaveBeenCalled()
    expect(doc.getMap('nodes').toJSON()).toEqual(initialNodesJson)
    expect(Array.from(Y.encodeStateAsUpdate(doc))).toEqual(Array.from(initialSnapshot))
  })

  it('retries HUA_TASK_DOWNLOAD_FAILED through retryNodeDownload on Surface and accepts same-run recovery stream without re-running generation', async () => {
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const doc = buildTextDoc(nodeId, 'Download Shot')
    const initialSnapshot = Y.encodeStateAsUpdate(doc)

    const actions: Actions = {
      changed: vi.fn(),
      snapshot: vi.fn().mockResolvedValue({ ok: true, value: { seq: 1, update: initialSnapshot } }),
      follow: vi.fn<Actions['follow']>((_id, _seq, signal) => ({
        send: vi.fn(),
        end: vi.fn(),
        dispose: vi.fn(),
        async *[Symbol.asyncIterator]() {
          await new Promise<void>(resolve => {
            signal.addEventListener('abort', () => { resolve() }, { once: true })
          })
        },
      })),
      edit: vi.fn().mockResolvedValue({ ok: true, value: 2 }),
      onReset: () => () => {},
    }
    const images: Images = {
      models: vi.fn().mockResolvedValue([]),
      run: vi.fn(),
      read: vi.fn(),
    }

    const queue = new AsyncQueue<CanvasNodeRunStateUpdate>()
    // Initial failed task represents 1 provider generation submission.
    let generationSubmitCount = 1
    const runNodeSpy = vi.fn(async () => {
      generationSubmitCount += 1
      return { id: 'run-new', createdAt: 9_000 }
    })
    const retryNodeDownloadSpy = vi.fn(async () => ({ id: 'run-dl-1', createdAt: 1_000 }))

    const generation: CanvasGenerationBridge = {
      models: vi.fn().mockResolvedValue([]),
      updateNode: vi.fn().mockResolvedValue(1),
      runNode: runNodeSpy,
      retryNodeDownload: retryNodeDownloadSpy,
      cancelRun: vi.fn().mockResolvedValue(undefined),
      nodeRunStates: vi.fn().mockResolvedValue([{
        nodeId,
        runId: 'run-dl-1',
        status: 'failed',
        errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
        createdAt: 1_000,
        updatedAt: 1_005,
      }]),
      followRuns: vi.fn<NonNullable<CanvasGenerationBridge['followRuns']>>((_cid, signal) => queue.iterate(signal)),
    }

    render(
      <Surface
        canvasId={canvasId}
        actions={actions}
        images={images}
        generation={generation}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('node-run-badge').getAttribute('data-run-status')).toBe('failed')
      expect(screen.getByTestId('node-run-error-summary').textContent).toBe('taskDownloadFailed')
    })

    fireEvent.click(screen.getByTestId('node-run-retry-button'))
    await waitFor(() => {
      expect(retryNodeDownloadSpy).toHaveBeenCalledWith(canvasId, nodeId, 'run-dl-1')
    })
    expect(runNodeSpy).not.toHaveBeenCalled()
    expect(generationSubmitCount).toBe(1)

    // Same-run recovery updates with strictly newer updatedAt advance failed -> downloading -> succeeded.
    act(() => {
      queue.push({ nodeId, runId: 'run-dl-1', status: 'downloading', createdAt: 1_000, updatedAt: 2_000 })
    })
    await waitFor(() => {
      expect(screen.getByTestId('node-run-badge').getAttribute('data-run-status')).toBe('downloading')
    })

    act(() => {
      queue.push({ nodeId, runId: 'run-dl-1', status: 'succeeded', createdAt: 1_000, updatedAt: 2_500 })
    })
    await waitFor(() => {
      expect(screen.getByTestId('node-run-badge').getAttribute('data-run-status')).toBe('succeeded')
    })
    expect(generationSubmitCount).toBe(1)
  })

  it('clears storage failure error and retry action on reconnect when recovered output succeeds, while blocking stale snapshots', async () => {
    // Unit-level store checks: accept confirmed succeeded recovery even with an earlier updatedAt,
    // while keeping stale-snapshot protection against overwriting newer live events.
    const store = createNodeRuntimeStore()
    const unitNodeId = newNodeId()
    store.setRemote(
      unitNodeId,
      { runId: 'run-rec', status: 'downloading', createdAt: 1_000, updatedAt: 2_000 },
      { source: 'live', syncEpoch: 1 },
    )
    // Stale same-epoch snapshot must not regress live downloading -> running.
    store.setRemote(
      unitNodeId,
      { runId: 'run-rec', status: 'running', createdAt: 1_000, updatedAt: 1_500 },
      { source: 'snapshot', syncEpoch: 1 },
    )
    expect(store.get(unitNodeId)?.status).toBe('downloading')

    // Storage write fails with a later timestamp than task completion.
    store.setRemote(
      unitNodeId,
      {
        runId: 'run-rec',
        status: 'failed',
        errorCode: 'HUA_FLOW_STORAGE_FAILED',
        error: 'disk full',
        createdAt: 1_000,
        updatedAt: 2_505,
      },
      { source: 'live', syncEpoch: 1 },
    )
    expect(store.get(unitNodeId)?.status).toBe('failed')
    expect(store.get(unitNodeId)?.errorCode).toBe('HUA_FLOW_STORAGE_FAILED')

    // Reconnect snapshot delivers persisted succeeded state at original task completion time.
    store.setRemote(
      unitNodeId,
      { runId: 'run-rec', status: 'succeeded', createdAt: 1_000, updatedAt: 2_500 },
      { source: 'snapshot', syncEpoch: 2 },
    )
    expect(store.get(unitNodeId)).toEqual({
      runId: 'run-rec',
      status: 'succeeded',
      createdAt: 1_000,
      updatedAt: 2_500,
    })

    // Once succeeded, a stale failed snapshot cannot regress it even with a newer timestamp.
    store.setRemote(
      unitNodeId,
      {
        runId: 'run-rec',
        status: 'failed',
        errorCode: 'HUA_FLOW_STORAGE_FAILED',
        createdAt: 1_000,
        updatedAt: 3_000,
      },
      { source: 'snapshot', syncEpoch: 2 },
    )
    expect(store.get(unitNodeId)?.status).toBe('succeeded')

    // Surface + NodeRunOverlay integration: reconnect clears error summary and retry button without re-running.
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const doc = buildTextDoc(nodeId, 'Storage Recovery Shot')
    const initialSnapshot = Y.encodeStateAsUpdate(doc)
    const resetListeners = new Set<() => void>()
    const actions: Actions = {
      changed: vi.fn(),
      snapshot: vi.fn().mockResolvedValue({ ok: true, value: { seq: 1, update: initialSnapshot } }),
      follow: vi.fn<Actions['follow']>((_id, _seq, signal) => ({
        send: vi.fn(),
        end: vi.fn(),
        dispose: vi.fn(),
        async *[Symbol.asyncIterator]() {
          await new Promise<void>(resolve => {
            signal.addEventListener('abort', () => { resolve() }, { once: true })
          })
        },
      })),
      edit: vi.fn().mockResolvedValue({ ok: true, value: 2 }),
      onReset: listener => {
        resetListeners.add(listener)
        return () => { resetListeners.delete(listener) }
      },
    }
    const images: Images = {
      models: vi.fn().mockResolvedValue([]),
      run: vi.fn(),
      read: vi.fn(),
    }

    let generationSubmitCount = 1
    const runNodeSpy = vi.fn(async () => {
      generationSubmitCount += 1
      return { id: 'run-rebill', createdAt: 9_000 }
    })
    let snapshotCall = 0
    const nodeRunStatesSpy = vi.fn(async (): Promise<CanvasNodeRunStateUpdate[]> => {
      snapshotCall += 1
      if (snapshotCall === 1) {
        return [{
          nodeId,
          runId: 'run-rec-ui',
          status: 'failed',
          errorCode: 'HUA_FLOW_STORAGE_FAILED',
          error: 'disk full',
          createdAt: 1_000,
          updatedAt: 2_505,
        }]
      }
      return [{
        nodeId,
        runId: 'run-rec-ui',
        status: 'succeeded',
        createdAt: 1_000,
        updatedAt: 2_500,
      }]
    })
    const generation: CanvasGenerationBridge = {
      models: vi.fn().mockResolvedValue([]),
      updateNode: vi.fn().mockResolvedValue(1),
      runNode: runNodeSpy,
      cancelRun: vi.fn().mockResolvedValue(undefined),
      nodeRunStates: nodeRunStatesSpy,
      followRuns: vi.fn<NonNullable<CanvasGenerationBridge['followRuns']>>((_cid, signal) => new AsyncQueue<CanvasNodeRunStateUpdate>().iterate(signal)),
    }

    render(
      <Surface
        canvasId={canvasId}
        actions={actions}
        images={images}
        generation={generation}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('node-run-badge').getAttribute('data-run-status')).toBe('failed')
      expect(screen.getByTestId('node-run-error-summary')).toBeTruthy()
      expect(screen.getByTestId('node-run-retry-button')).toBeTruthy()
    })

    // Reconnect after storage recovers: Surface shows succeeded and clears error + retry button.
    act(() => {
      for (const listener of resetListeners) listener()
    })

    await waitFor(() => {
      expect(nodeRunStatesSpy).toHaveBeenCalledTimes(2)
      expect(screen.getByTestId('node-run-badge').getAttribute('data-run-status')).toBe('succeeded')
    })
    expect(screen.queryByTestId('node-run-bar')).toBeNull()
    expect(screen.queryByTestId('node-run-error-summary')).toBeNull()
    expect(screen.queryByTestId('node-run-retry-button')).toBeNull()
    expect(runNodeSpy).not.toHaveBeenCalled()
    expect(generationSubmitCount).toBe(1)
  })

  it('retries HUA_FLOW_STORAGE_FAILED via retrySave without re-running generation, preserves error while storage fails, and clears on recovery', async () => {
    const nodeId = newNodeId()
    const runId = 'run-save-1'
    let generationSubmitCount = 1
    let failWrite = true
    const persistedVersions: string[] = []

    const store = createNodeRuntimeStore()
    store.setRemote(
      nodeId,
      {
        runId,
        status: 'failed',
        errorCode: 'HUA_FLOW_STORAGE_FAILED',
        error: 'disk full',
        createdAt: 1_000,
        updatedAt: 2_500,
      },
      { source: 'live', syncEpoch: 1 },
    )

    const rawRunSpy = vi.fn(async () => {
      generationSubmitCount += 1
      return { id: 'run-rebill', createdAt: 9_000 }
    })
    const rawRetrySaveSpy = vi.fn(async (): Promise<CanvasNodeRunStateUpdate> => {
      if (failWrite) {
        throw Object.assign(new Error('HUA_FLOW_STORAGE_FAILED'), { code: 'HUA_FLOW_STORAGE_FAILED' })
      }
      if (!persistedVersions.length) persistedVersions.push('version-1')
      return {
        nodeId,
        runId,
        status: 'succeeded',
        createdAt: 1_000,
        updatedAt: 2_500,
      }
    })
    const wrappedFlows = store.wrapFlows({
      run: rawRunSpy,
      retrySave: rawRetrySaveSpy,
      cancel: vi.fn(),
    })

    const { rerender } = render(
      <NodeRunOverlay
        nodeId={nodeId}
        nodeType="image_generation"
        runtime={store.get(nodeId)}
        t={t}
        flows={wrappedFlows}
      />,
    )

    // Storage still full: retry only attempts save, preserves clear localized error, and never submits generation.
    fireEvent.click(screen.getByTestId('node-run-retry-button'))
    await waitFor(() => {
      expect(rawRetrySaveSpy).toHaveBeenCalledTimes(1)
      expect(rawRetrySaveSpy).toHaveBeenCalledWith({ nodeId, runId })
    })
    expect(screen.getByTestId('node-run-error-summary').textContent).toBe('flowStorageFailed')
    expect(store.get(nodeId)?.status).toBe('failed')
    expect(persistedVersions).toHaveLength(0)
    expect(rawRunSpy).not.toHaveBeenCalled()
    expect(generationSubmitCount).toBe(1)

    // Storage recovers: retry saves once, updates store to succeeded, and clears error + retry button.
    failWrite = false
    fireEvent.click(screen.getByTestId('node-run-retry-button'))
    await waitFor(() => {
      expect(rawRetrySaveSpy).toHaveBeenCalledTimes(2)
      expect(store.get(nodeId)?.status).toBe('succeeded')
    })
    rerender(
      <NodeRunOverlay
        nodeId={nodeId}
        nodeType="image_generation"
        runtime={store.get(nodeId)}
        t={t}
        flows={wrappedFlows}
      />,
    )
    expect(screen.getByTestId('node-run-badge').getAttribute('data-run-status')).toBe('succeeded')
    expect(screen.queryByTestId('node-run-error-summary')).toBeNull()
    expect(screen.queryByTestId('node-run-retry-button')).toBeNull()
    expect(persistedVersions).toHaveLength(1)
    expect(rawRunSpy).not.toHaveBeenCalled()
    expect(generationSubmitCount).toBe(1)

    // Missing retrySave handler never falls back to flows.run.
    rerender(
      <NodeRunOverlay
        nodeId={nodeId}
        nodeType="image_generation"
        runtime={{ runId, status: 'failed', errorCode: 'HUA_FLOW_STORAGE_FAILED', createdAt: 1_000, updatedAt: 2_500 }}
        t={t}
        flows={{ run: rawRunSpy, cancel: vi.fn() }}
      />,
    )
    fireEvent.click(screen.getByTestId('node-run-retry-button'))
    await waitFor(() => {
      expect(screen.getByTestId('node-run-error-summary').textContent).toBe('flowStorageFailed')
    })
    expect(rawRunSpy).not.toHaveBeenCalled()
    expect(generationSubmitCount).toBe(1)
  })

  it('routes Surface retry on HUA_FLOW_STORAGE_FAILED through retryNodeSave without calling runNode', async () => {
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const doc = buildTextDoc(nodeId, 'Direct Retry Save Shot')
    const initialSnapshot = Y.encodeStateAsUpdate(doc)
    const actions: Actions = {
      changed: vi.fn(),
      snapshot: vi.fn().mockResolvedValue({ ok: true, value: { seq: 1, update: initialSnapshot } }),
      follow: vi.fn<Actions['follow']>((_id, _seq, signal) => ({
        send: vi.fn(),
        end: vi.fn(),
        dispose: vi.fn(),
        async *[Symbol.asyncIterator]() {
          await new Promise<void>(resolve => {
            signal.addEventListener('abort', () => { resolve() }, { once: true })
          })
        },
      })),
      edit: vi.fn().mockResolvedValue({ ok: true, value: 2 }),
      onReset: () => () => undefined,
    }
    const images: Images = {
      models: vi.fn().mockResolvedValue([]),
      run: vi.fn(),
      read: vi.fn(),
    }

    let generationSubmitCount = 1
    let failWrite = true
    const runNodeSpy = vi.fn(async () => {
      generationSubmitCount += 1
      return { id: 'run-rebill-2', createdAt: 9_000 }
    })
    const retryNodeSaveSpy = vi.fn(async (): Promise<CanvasNodeRunStateUpdate> => {
      if (failWrite) {
        throw Object.assign(new Error('HUA_FLOW_STORAGE_FAILED'), { code: 'HUA_FLOW_STORAGE_FAILED' })
      }
      return {
        nodeId,
        runId: 'run-save-surface',
        status: 'succeeded',
        createdAt: 1_000,
        updatedAt: 2_500,
      }
    })
    const generation: CanvasGenerationBridge = {
      models: vi.fn().mockResolvedValue([]),
      updateNode: vi.fn().mockResolvedValue(1),
      runNode: runNodeSpy,
      retryNodeSave: retryNodeSaveSpy,
      cancelRun: vi.fn().mockResolvedValue(undefined),
      nodeRunStates: vi.fn().mockResolvedValue([{
        nodeId,
        runId: 'run-save-surface',
        status: 'failed',
        errorCode: 'HUA_FLOW_STORAGE_FAILED',
        error: 'disk full',
        createdAt: 1_000,
        updatedAt: 2_500,
      }]),
      followRuns: vi.fn<NonNullable<CanvasGenerationBridge['followRuns']>>((_cid, signal) => new AsyncQueue<CanvasNodeRunStateUpdate>().iterate(signal)),
    }

    render(
      <Surface
        canvasId={canvasId}
        actions={actions}
        images={images}
        generation={generation}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('node-run-badge').getAttribute('data-run-status')).toBe('failed')
      expect(screen.getByTestId('node-run-retry-button')).toBeTruthy()
    })

    // First click while storage is still full preserves error and never submits a new run.
    fireEvent.click(screen.getByTestId('node-run-retry-button'))
    await waitFor(() => {
      expect(retryNodeSaveSpy).toHaveBeenCalledTimes(1)
      expect(retryNodeSaveSpy).toHaveBeenCalledWith(canvasId, nodeId, 'run-save-surface')
    })
    expect(screen.getByTestId('node-run-error-summary').textContent).toBe('flowStorageFailed')
    expect(runNodeSpy).not.toHaveBeenCalled()
    expect(generationSubmitCount).toBe(1)

    // Second click after storage recovers clears error and retry button.
    failWrite = false
    fireEvent.click(screen.getByTestId('node-run-retry-button'))
    await waitFor(() => {
      expect(retryNodeSaveSpy).toHaveBeenCalledTimes(2)
      expect(screen.getByTestId('node-run-badge').getAttribute('data-run-status')).toBe('succeeded')
    })
    expect(screen.queryByTestId('node-run-bar')).toBeNull()
    expect(screen.queryByTestId('node-run-error-summary')).toBeNull()
    expect(screen.queryByTestId('node-run-retry-button')).toBeNull()
    expect(runNodeSpy).not.toHaveBeenCalled()
    expect(generationSubmitCount).toBe(1)
  })
})
