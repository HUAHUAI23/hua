// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Suspense, type ComponentProps } from 'react'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { VariantId } from '@hua/story-assets/types'
import type { GenTaskStatus } from '@hua/contracts'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import * as uiMedia from '@hua/ui-media/client'
import type { CardTaskSnapshot } from '../src/types.ts'
import * as uiCards from '../src/client/index.tsx'
import { Card, apply as applyCards } from '../src/client/index.tsx'
import { en, zh } from '../src/client/locales.ts'
import { TaskProjectionStore } from '../src/client/task-projection.ts'

afterEach(cleanup)

function fixture(language: 'en' | 'zh' = 'en', overrides: Record<string, unknown> = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaCards', { en, zh }), 'test: generate image card dictionaries')
  locale.setLocale(language)
  const canvasId = newCanvasId()
  const nodeId = newNodeId()
  const taskId = newGenTaskId()
  const tasks = new TaskProjectionStore()
  let emitSnapshot: ((snapshot: CardTaskSnapshot) => void) | undefined
  let emitError: (() => void) | undefined
  let emitReset: (() => void) | undefined
  const meta = {
    schema: 'hua.generate-image.v1',
    version: 1,
    taskId,
    jobId: 'job-1',
    canvasId,
    nodeId,
    status: 'queued' as GenTaskStatus,
    modelName: 'GPT Image 1',
    estimate: { amount: 0.25, currency: 'USD' },
    mediaIds: [],
    ...overrides,
  }
  const actions = {
    tasks,
    canUndo: vi.fn(async () => ({ ok: true, value: 'available' })),
    undo: vi.fn(async () => ({ ok: true, value: 'undone' })),
    locate: vi.fn(async () => true),
    subscribe: vi.fn(() => vi.fn()),
    onReset: vi.fn((refresh: () => void) => {
      emitReset = refresh
      return () => { emitReset = undefined }
    }),
    getTask: vi.fn<() => Promise<CardTaskSnapshot | null>>(async () => null),
    retryTask: vi.fn<() => Promise<CardTaskSnapshot>>(async () => ({
      taskId,
      status: 'queued',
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
  }
  const props = {
    actions,
    callId: 'gen-call-1',
    toolName: 'generate_image',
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

describe('GenerateImageCard', () => {
  it.each(['en', 'zh'] as const)('keeps an unpriced model distinct from a zero price in %s', async lang => {
    const { props } = fixture(lang, { estimate: { amount: 0, currency: 'UNPRICED' } })
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await act(async () => {})
    expect(view.container.textContent).toContain(lang === 'en' ? en.priceUnknown : zh.priceUnknown)
    expect(view.container.textContent).not.toContain('UNPRICED')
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
  ] as const)('renders persisted status %s without a canvas undo button', async (status, enLabel, zhLabel) => {
    for (const [lang, label] of [['en', enLabel], ['zh', zhLabel]] as const) {
      const { props, actions } = fixture(lang, { status })
      const view = render(<Card {...props as ComponentProps<typeof Card>} />)
      await act(async () => {})
      expect(view.container.textContent).toContain(label)
      expect(view.queryByRole('button', { name: lang === 'en' ? en.undo : zh.undo })).toBeNull()
      expect(actions.canUndo).not.toHaveBeenCalled()
      expect(actions.undo).not.toHaveBeenCalled()
      view.unmount()
    }
  })

  it.each(['byok', 'cloud'] as const)('shows the actual %s service before expanding the request', async source => {
    const { props, taskId, actions } = fixture('en')
    actions.getTask.mockResolvedValueOnce({
      taskId, source, status: 'running', statusVersion: 2, media: [], submission: {
        model: 'image/openai/gpt-image-1', prompt: 'Lake', references: [],
        serviceName: source === 'cloud' ? '云端 AI' : 'Backup', cloudService: source === 'cloud',
      },
    })
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    expect((await view.findByText(en.requestTitle)).closest('details')?.open).toBe(false)
    expect(view.container.querySelector('[data-task-id] > div > span > small')?.textContent)
      .toContain(source === 'cloud' ? en.requestCloud : 'Backup')
  })

  it.each(['queued', 'submitting', 'running', 'downloading', 'failed'] as const)('shows expandable submitted inputs while %s', async status => {
    const { props, taskId, actions } = fixture('zh')
    const url = '/hua/media/' + newMediaObjectId()
    actions.getTask.mockResolvedValueOnce({
      taskId, status, statusVersion: 2, media: [], submission: {
        model: 'image/openai/gpt-image-1', prompt: '湖面微光', resolution: '1024x1536',
        references: [{ kind: 'image', role: 'reference', url },
          { kind: 'audio', role: 'reference', url: '/hua/media/' + newMediaObjectId() }],
      },
    })
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    const summary = await view.findByText(zh.requestTitle)
    expect(summary.closest('details')?.open).toBe(false)
    expect(view.container.querySelector('[data-submission] audio')).toBeNull()
    fireEvent.click(summary)
    expect(summary.closest('details')?.open).toBe(true)
    await vi.waitFor(() => { expect(view.container.querySelector('[data-submission] audio')).toBeTruthy() })
    expect(view.getByText('湖面微光')).toBeTruthy()
    expect(view.getByText('GPT Image 1 · 1024x1536')).toBeTruthy()
    expect(view.container.querySelector('[data-submission] img')?.getAttribute('src')).toBe(url + '?v=thumb')
    expect(actions.retryTask).not.toHaveBeenCalled()
  })

  it('renders only one card per taskId and merges out-of-order and duplicate statusVersion events', async () => {
    const mediaId = newMediaObjectId()
    const { props, taskId, emitSnapshot } = fixture('en')
    const duplicateProps = { ...props, callId: 'gen-call-duplicate' }
    const view = render(<>
      <Card {...props as ComponentProps<typeof Card>} />
      <Card {...duplicateProps as ComponentProps<typeof Card>} />
    </>)
    await act(async () => {})
    expect(view.container.querySelectorAll(`[data-task-id="${taskId}"]`)).toHaveLength(1)

    act(() => {
      emitSnapshot({ taskId, status: 'running', statusVersion: 3, source: 'byok', media: [] })
      emitSnapshot({ taskId, status: 'queued', statusVersion: 1, source: 'byok', media: [] })
      emitSnapshot({ taskId, status: 'submitting', statusVersion: 2, source: 'byok', media: [] })
      emitSnapshot({ taskId, status: 'downloading', statusVersion: 3, source: 'byok', media: [] })
    })
    expect(view.container.querySelector(`[data-task-id="${taskId}"]`)?.getAttribute('data-task-status')).toBe('running')
    expect(view.container.textContent).toContain(en.statusRunning)
    expect(view.container.textContent).not.toContain(en.statusDownloading)

    act(() => {
      emitSnapshot({
        taskId,
        status: 'succeeded',
        statusVersion: 4,
        actualAmount: 0.13,
        source: 'cloud',
        media: [{
          id: mediaId,
          thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`,
          fullUrl: `/hua/media/${mediaId}`,
        }],
      })
    })
    expect(view.container.querySelectorAll(`[data-task-id="${taskId}"]`)).toHaveLength(1)
    expect(view.container.textContent).toContain(en.statusSucceeded)
    expect(view.container.textContent).toContain('Actual cost USD 0.13')
    expect(view.container.textContent).toContain(en.sourceCloud)
    const img = view.container.querySelector('img')
    expect(img?.getAttribute('src')).toBe(`/hua/media/${mediaId}?v=thumb&rev=1`)
  })

  it('hands off rendering and subscription to a remaining mounted card when the first unmounts', async () => {
    const mediaId = newMediaObjectId()
    const { props, actions, taskId, emitSnapshot } = fixture('en')
    const secondProps = { ...props, callId: 'gen-call-2' }
    const view = render(<>
      <Card key="first" {...props as ComponentProps<typeof Card>} />
      <Card key="second" {...secondProps as ComponentProps<typeof Card>} />
    </>)
    await act(async () => {})
    expect(view.container.querySelectorAll(`[data-task-id="${taskId}"]`)).toHaveLength(1)
    expect(actions.watchTask).toHaveBeenCalledTimes(1)

    act(() => {
      emitSnapshot({ taskId, status: 'running', statusVersion: 2, source: 'byok', media: [] })
    })
    expect(view.container.querySelector(`[data-task-id="${taskId}"]`)?.getAttribute('data-task-status')).toBe('running')

    // Unmount only the first card; the second mounted instance takes over display and watch subscription
    view.rerender(<Card key="second" {...secondProps as ComponentProps<typeof Card>} />)
    await act(async () => {})
    expect(view.container.querySelectorAll(`[data-task-id="${taskId}"]`)).toHaveLength(1)
    expect(view.container.querySelector(`[data-task-id="${taskId}"]`)?.getAttribute('data-task-status')).toBe('running')
    expect(actions.watchTask).toHaveBeenCalledTimes(2)

    act(() => {
      emitSnapshot({
        taskId,
        status: 'succeeded',
        statusVersion: 3,
        source: 'cloud',
        media: [{
          id: mediaId,
          thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`,
          fullUrl: `/hua/media/${mediaId}`,
        }],
      })
    })
    expect(view.container.querySelectorAll(`[data-task-id="${taskId}"]`)).toHaveLength(1)
    expect(view.container.querySelector(`[data-task-id="${taskId}"]`)?.getAttribute('data-task-status')).toBe('succeeded')
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe(`/hua/media/${mediaId}?v=thumb&rev=1`)
  })

  it('does not leak task ownership when a render is abandoned by Suspense before commit', async () => {
    const { props, actions, taskId, emitSnapshot } = fixture('en')
    const secondProps = { ...props, callId: 'gen-call-after-suspense' }
    const pending = new Promise<never>(() => {})
    function SuspendedSibling(): never {
      throw pending
    }

    const view = render(
      <Suspense fallback={<span>Loading fallback</span>}>
        <Card key="abandoned" {...props as ComponentProps<typeof Card>} />
        <SuspendedSibling />
      </Suspense>,
    )
    await act(async () => {})
    expect(view.getByText('Loading fallback')).toBeTruthy()
    expect(view.container.querySelectorAll(`[data-task-id="${taskId}"]`)).toHaveLength(0)
    expect(actions.watchTask).not.toHaveBeenCalled()

    // Replace the suspended subtree with a standalone card for the same taskId
    view.rerender(<Card key="committed" {...secondProps as ComponentProps<typeof Card>} />)
    await act(async () => {})
    expect(view.container.querySelectorAll(`[data-task-id="${taskId}"]`)).toHaveLength(1)
    expect(actions.watchTask).toHaveBeenCalledTimes(1)

    act(() => {
      emitSnapshot({ taskId, status: 'running', statusVersion: 2, source: 'byok', media: [] })
    })
    expect(view.container.querySelector(`[data-task-id="${taskId}"]`)?.getAttribute('data-task-status')).toBe('running')
  })

  it('loads same-origin thumb, opens media viewer, recovers from thumb error, and locates canvas node', async () => {
    const mediaId = newMediaObjectId()
    const { props, actions, canvasId, nodeId, taskId } = fixture('en')
    actions.getTask.mockResolvedValueOnce({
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
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    const openBtn = await view.findByRole('button', { name: en.openViewer })
    const thumb = openBtn.querySelector('img')!
    expect(thumb.getAttribute('src')).toBe(`/hua/media/${mediaId}?v=thumb&rev=1`)

    // Open and close media viewer dialog
    fireEvent.click(openBtn)
    const dialog = view.getByRole('dialog')
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe(`/hua/media/${mediaId}`)
    fireEvent.click(view.getByRole('button', { name: en.kitClose }))
    expect(view.queryByRole('dialog')).toBeNull()

    // Thumbnail load failure preserves status and supports retry
    fireEvent.error(thumb)
    expect(view.getByText(en.thumbUnavailable)).toBeTruthy()
    expect(view.queryByText(mediaId)).toBeNull()
    expect(view.container.textContent).toContain(en.statusSucceeded)
    fireEvent.click(view.getByRole('button', { name: en.retryThumb }))
    expect(view.getByRole('button', { name: en.openViewer }).querySelector('img')?.getAttribute('src'))
      .toBe(`/hua/media/${mediaId}?v=thumb&rev=1`)

    // Locate canvas node
    actions.locate.mockResolvedValueOnce(false)
    await act(async () => { fireEvent.click(view.getByRole('button', { name: en.viewCanvas })) })
    expect(actions.locate).toHaveBeenCalledWith(canvasId, nodeId)
    expect(view.getByText(en.unavailable)).toBeTruthy()
  })

  it('targets the selected result and retries attachment without creating a second asset', async () => {
    const { props, actions, canvasId, nodeId, taskId } = fixture()
    const sessionId = SessionId('image-results')
    const media = [newMediaObjectId(), newMediaObjectId()].map(id => ({
      id, thumbUrl: `/thumb/${id}`, fullUrl: `/original/${id}`,
    }))
    actions.getTask.mockResolvedValue({ taskId, media, status: 'succeeded', statusVersion: 2 })
    const variant = 'variant' as VariantId
    const results = {
      edit: vi.fn(async () => true),
      regenerate: vi.fn(async () => {}),
      createAsset: vi.fn(async () => variant),
      attachImage: vi.fn(async () => {}).mockRejectedValueOnce(new Error('offline')),
    }
    const view = render(<Card {...{ ...props, sessionId, actions: { ...actions, results } } as ComponentProps<typeof Card>} />)
    const figures = await view.findAllByRole('figure')
    expect(figures).toHaveLength(2)
    const second = within(figures[1]!)
    const item = media[1]!
    expect(second.getByRole('link', { name: en.downloadResult }).getAttribute('href')).toBe(item.fullUrl)
    await act(async () => { fireEvent.click(second.getByText(en.editResult)) })
    const ref = `@[Image 2 · ${item.id}](node:${nodeId})`
    expect(results.edit).toHaveBeenCalledWith(sessionId, canvasId, nodeId, 'Image 2', ref)
    await act(async () => { fireEvent.click(second.getByText(en.regenerate)) })
    expect(results.regenerate).toHaveBeenCalledWith(sessionId, expect.stringContaining(ref))
    expect(actions.retryTask).not.toHaveBeenCalled()
    fireEvent.click(second.getByText(en.saveResult))
    const type = second.getByRole('button', { name: en.assetType + ' ' + en.assetScene })
    fireEvent.click(type)
    fireEvent.click(view.getByRole('menuitem', { name: en.assetCharacter }))
    await act(async () => { fireEvent.click(second.getByText(en.save)) })
    expect(second.getByRole('alert').textContent).toBe(en.attachFailed)
    expect(type.hasAttribute('disabled')).toBe(true)
    await act(async () => { fireEvent.click(second.getByText(en.retry)) })
    expect(second.getByRole('status').textContent).toBe(en.saved)
    expect(results.createAsset).toHaveBeenCalledExactlyOnceWith(canvasId, 'character', 'Image 2', undefined)
    expect(results.attachImage).toHaveBeenCalledWith(variant, item.id)
    expect(results.attachImage).toHaveBeenCalledTimes(2)
  })

  it.each(['en', 'zh'] as const)('shows a media upload timeout in %s', async language => {
    const { props, taskId, emitSnapshot } = fixture(language)
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await act(async () => {})
    act(() => { emitSnapshot({ taskId, source: 'byok', status: 'failed', statusVersion: 3, media: [], errorCode: 'HUA_MEDIA_REVIEW_UPLOAD_TIMEOUT' }) })
    expect(view.getByRole('alert').textContent).toBe(language === 'en' ? en.mediaUploadTimeout : zh.mediaUploadTimeout)
  })

  it('offers local tracking controls for accepted tasks and ignores a late pause after resuming', async () => {
    const { props, actions, taskId, emitSnapshot } = fixture('zh')
    Object.assign(actions, { cancelTask: vi.fn() })
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await act(async () => {})
    const snapshot = { taskId, source: 'byok', status: 'running', statusVersion: 3, media: [] } as const
    const paused = { ...snapshot, modelDisplay: { revision: 1, unavailable: true } }
    act(() => { emitSnapshot(paused) })
    expect(view.getByText(zh.modelAccepted)).toBeTruthy()
    expect(view.container.querySelector('header')!.textContent).toContain(zh.statusPaused)
    expect(view.queryByRole('list')).toBeNull()
    expect(view.getByText(zh.stopTracking)).toBeTruthy()
    act(() => {
      emitSnapshot({ ...snapshot, modelDisplay: { revision: 2, unavailable: false } })
      emitSnapshot(paused)
    })
    expect(view.queryByText(zh.modelAccepted)).toBeNull()
    expect(view.getByRole('list')).toBeTruthy()
    act(() => { emitSnapshot({ ...snapshot, status: 'failed', statusVersion: 4, errorCode: 'HUA_GEN_MODEL_NOT_FOUND' }) })
    expect(view.getByRole('alert').textContent).toBe(zh.errorModelUnavailable)
  })

  it('allows unsent cancellation, hides it for missing receipts and warns after local cancellation', async () => {
    const { props, actions, taskId, emitSnapshot } = fixture('en')
    Object.assign(actions, { cancelTask: vi.fn() })
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await act(async () => {})
    const snapshot = { taskId, source: 'byok', media: [], modelDisplay: { revision: 1, unavailable: true } } as const
    act(() => { emitSnapshot({ ...snapshot, status: 'queued', statusVersion: 3 }) })
    expect(view.getByText(en.modelPaused)).toBeTruthy()
    expect(view.getByText(en.cancelTask)).toBeTruthy()
    act(() => { emitSnapshot({ ...snapshot, status: 'submitting', statusVersion: 4 }) })
    expect(view.getByText(en.modelPendingReceipt)).toBeTruthy()
    expect(view.queryByText(en.cancelTask)).toBeNull()
    expect(view.queryByText(en.stopTracking)).toBeNull()
    act(() => { emitSnapshot({ taskId, source: 'byok', status: 'cancelled', statusVersion: 6,
      media: [], errorCode: 'HUA_TASK_CANCELLED', localCancellation: true }) })
    expect(view.container.querySelector('header')!.textContent).toContain(en.trackingStopped)
    expect(view.getByText(en.pollingStopped)).toBeTruthy()
  })

  it('orders cloud updates within one status version and requests retrieval only', async () => {
    const { props, actions, taskId, emitSnapshot } = fixture('zh')
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await act(async () => {})
    const snapshot = { taskId, source: 'cloud', status: 'running', statusVersion: 3, media: [] } as const
    act(() => {
      emitSnapshot({ ...snapshot, cloudDisplay: { phase: 'cancel_pending', revision: 1 } })
      emitSnapshot({ ...snapshot, cloudDisplay: { phase: 'reconciling', revision: 2 } })
      emitSnapshot({ ...snapshot, cloudDisplay: { phase: 'running', revision: 1 } })
    })
    expect(view.container.textContent).toContain(zh.cloud_reconciling)
    act(() => { emitSnapshot({ ...snapshot, status: 'failed', statusVersion: 4, cloudDisplay: { phase: 'expired', revision: 3 } }) })
    expect(view.queryByText(zh.retry)).toBeNull()
    act(() => { emitSnapshot({ ...snapshot, status: 'failed', statusVersion: 5, cloudDisplay: { phase: 'download_failed', revision: 4 } }) })
    fireEvent.click(view.getByText(zh.retrieveAgain))
    await act(async () => {})
    expect(actions.retryTask).toHaveBeenCalledWith(expect.objectContaining({ taskId, downloadOnly: true }))
  })

  it('shows stable i18n error summary on failed state and submits retry on click', async () => {
    const { props, actions, canvasId, nodeId, taskId } = fixture('zh')
    actions.getTask.mockResolvedValueOnce({
      taskId,
      status: 'failed',
      statusVersion: 5,
      errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
      source: 'byok',
      media: [],
    })
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await view.findByText(zh.errorDownloadFailed)
    const retryBtn = view.getByRole('button', { name: zh.retry })
    await act(async () => { fireEvent.click(retryBtn) })
    expect(actions.retryTask).toHaveBeenCalledExactlyOnceWith({ canvasId, nodeId, taskId })
    expect(view.container.textContent).toContain(zh.statusQueued)
  })

  it('requires explicit user confirmation before retrying an unknown task', async () => {
    const { props, actions, canvasId, nodeId, taskId } = fixture('zh')
    actions.getTask.mockResolvedValueOnce({
      taskId,
      status: 'unknown',
      statusVersion: 2,
      source: 'byok',
      media: [],
    })
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await view.findByText(zh.unknownHint)
    const confirmBtn = view.getByRole('button', { name: zh.confirmRetry })
    expect(confirmBtn.hasAttribute('disabled')).toBe(true)
    expect(actions.retryTask).not.toHaveBeenCalled()

    fireEvent.click(view.getByRole('checkbox'))
    expect(confirmBtn.hasAttribute('disabled')).toBe(false)
    await act(async () => { fireEvent.click(confirmBtn) })
    expect(actions.retryTask).toHaveBeenCalledExactlyOnceWith({
      canvasId,
      nodeId,
      taskId,
      confirmUnknown: true,
    })
    expect(view.container.textContent).toContain(zh.statusQueued)
  })

  it('preserves last recorded state when events and remote queries fail, then recovers on refresh', async () => {
    const mediaId = newMediaObjectId()
    const { props, actions, taskId, emitError } = fixture('en', {
      status: 'running',
      statusVersion: 2,
    })
    actions.getTask.mockRejectedValueOnce(new Error('offline'))
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await view.findByText(en.taskSyncFailed)
    expect(view.container.textContent).toContain(en.statusRunning)
    expect(view.container.textContent).toContain('GPT Image 1')

    // Stream error falls back to getTask; if still failing, keeps recorded state
    actions.getTask.mockRejectedValueOnce(new Error('still offline'))
    await act(async () => { emitError() })
    expect(view.getByText(en.taskSyncFailed)).toBeTruthy()
    expect(view.container.textContent).toContain(en.statusRunning)

    // Manual refresh recovers latest persisted state
    actions.getTask.mockResolvedValueOnce({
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
    await act(async () => { fireEvent.click(view.getByRole('button', { name: en.refreshTask })) })
    expect(view.queryByText(en.taskSyncFailed)).toBeNull()
    expect(view.container.textContent).toContain(en.statusSucceeded)
  })

  it('re-subscribes watch after stream error and connection/reset when getTask still reports running, then receives succeeded', async () => {
    const mediaId = newMediaObjectId()
    const { props, actions, taskId, emitSnapshot, emitError, emitReset } = fixture('en')
    actions.getTask.mockResolvedValue({
      taskId,
      status: 'running',
      statusVersion: 2,
      source: 'byok',
      media: [],
    })
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await act(async () => {})
    expect(actions.getTask).toHaveBeenCalledTimes(1)
    expect(actions.watchTask).toHaveBeenCalledTimes(1)
    expect(view.container.querySelector(`[data-task-id="${taskId}"]`)?.getAttribute('data-task-status')).toBe('running')

    // Stream errors while task is still running: reconciles via getTask and re-subscribes watchTask
    await act(async () => { emitError() })
    expect(actions.getTask).toHaveBeenCalledTimes(2)
    expect(actions.watchTask).toHaveBeenCalledTimes(2)
    expect(view.queryByText(en.taskSyncFailed)).toBeNull()

    // connection/reset also reconciles and re-establishes watchTask
    await act(async () => { emitReset() })
    expect(actions.getTask).toHaveBeenCalledTimes(3)
    expect(actions.watchTask).toHaveBeenCalledTimes(3)

    // Subsequent completion snapshot arrives on the re-established watch subscription
    act(() => {
      emitSnapshot({
        taskId,
        status: 'succeeded',
        statusVersion: 3,
        source: 'cloud',
        media: [{
          id: mediaId,
          thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`,
          fullUrl: `/hua/media/${mediaId}`,
        }],
      })
    })
    expect(view.container.querySelector(`[data-task-id="${taskId}"]`)?.getAttribute('data-task-status')).toBe('succeeded')
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe(`/hua/media/${mediaId}?v=thumb&rev=1`)
  })

  it('keeps last state and manual refresh button when watch subscription stays unavailable while running', async () => {
    const mediaId = newMediaObjectId()
    const { props, actions, taskId } = fixture('en')
    actions.getTask.mockResolvedValue({
      taskId,
      status: 'running',
      statusVersion: 2,
      source: 'byok',
      media: [],
    })
    let failWatch = true
    let activeEmit: ((snapshot: CardTaskSnapshot) => void) | undefined
    actions.watchTask.mockImplementation((_target, onSnapshot, onError) => {
      if (failWatch) {
        onError()
        return () => {}
      }
      activeEmit = onSnapshot
      return () => { activeEmit = undefined }
    })

    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await view.findByText(en.taskSyncFailed)
    expect(view.container.querySelector(`[data-task-id="${taskId}"]`)?.getAttribute('data-task-status')).toBe('running')
    expect(view.getByRole('button', { name: en.refreshTask })).toBeTruthy()
    // Bounded recovery attempts without infinite polling
    expect(actions.watchTask).toHaveBeenCalledTimes(2)
    expect(actions.getTask).toHaveBeenCalledTimes(1)

    // Once subscription recovers, clicking manual refresh re-subscribes and receives completion
    failWatch = false
    await act(async () => { fireEvent.click(view.getByRole('button', { name: en.refreshTask })) })
    expect(view.queryByText(en.taskSyncFailed)).toBeNull()
    expect(actions.watchTask).toHaveBeenCalledTimes(3)
    act(() => {
      activeEmit?.({
        taskId,
        status: 'succeeded',
        statusVersion: 3,
        source: 'byok',
        media: [{
          id: mediaId,
          thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`,
          fullUrl: `/hua/media/${mediaId}`,
        }],
      })
    })
    expect(view.container.querySelector(`[data-task-id="${taskId}"]`)?.getAttribute('data-task-status')).toBe('succeeded')
  })

  it('recovers through plugin watchTask when the remote stream ends unexpectedly without abort', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const locale = new LocaleRuntime(ctx)
    locale.setLocale('en')
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const taskId = newGenTaskId()
    const mediaId = newMediaObjectId()

    let injectedActions: ComponentProps<typeof Card>['actions'] | undefined
    ctx.provide('locale', locale)
    ctx.provide('slots', {
      inject: (_name: string, factory: () => () => void) => factory(),
      register: (meta: { key: string; inject: () => { actions: ComponentProps<typeof Card>['actions'] } }) => {
        if (meta.key === 'generate_image') injectedActions = meta.inject().actions
        return () => {}
      },
    })
    let watchCalls = 0
    let pushSecond: ((snapshot: CardTaskSnapshot) => void) | undefined
    const get = vi.fn(async () => ({
      ok: true as const,
      value: {
        taskId,
        status: 'running' as const,
        statusVersion: 2,
        source: 'byok' as const,
        media: [],
      },
    }))
    const watch = vi.fn((_target: unknown, signal: AbortSignal) => {
      watchCalls += 1
      if (watchCalls === 1) {
        // Ends cleanly without abort (unexpected EOF)
        return (async function* () {
          yield {
            taskId,
            status: 'running' as const,
            statusVersion: 2,
            source: 'byok' as const,
            media: [],
          }
        })()
      }
      return (async function* () {
        const queue: CardTaskSnapshot[] = []
        let wake: (() => void) | undefined
        pushSecond = snapshot => {
          queue.push(snapshot)
          wake?.()
          wake = undefined
        }
        signal.addEventListener('abort', () => { wake?.(); wake = undefined }, { once: true })
        while (!signal.aborted) {
          const next = queue.shift()
          if (next) {
            yield next
            continue
          }
          await new Promise<void>(resolve => { wake = resolve })
        }
      })()
    })
    const cardTasks = { get, retry: vi.fn(), watch }
    ctx.provide('remote', { $mount: async () => async () => {}, cardTasks })
    ctx.provide('remote.cardTasks', cardTasks)
    ctx.provide('remote.chains', {})
    ctx.provide('remote.storyAssets', {})
    ctx.provide('remote.canvas', {
      canUndoAgentCall: vi.fn(),
      undoAgentCall: vi.fn(),
      hasNode: vi.fn(),
    })
    await applyCards(ctx)
    await vi.waitFor(() => { expect(injectedActions).toBeTruthy() })

    const cardProps = {
      actions: injectedActions!,
      callId: 'gen-call-eof',
      toolName: 'generate_image',
      phase: 'result',
      block: {
        meta: {
          schema: 'hua.generate-image.v1',
          version: 1,
          taskId,
          jobId: 'job-eof',
          canvasId,
          nodeId,
          status: 'queued',
          modelName: 'GPT Image 1',
          estimate: { amount: 0.25, currency: 'USD' },
          mediaIds: [],
        },
      },
      fallback: <span>Generic tool result</span>,
      t: locale.bind('huaCards'),
    }
    const view = render(<Card {...cardProps as ComponentProps<typeof Card>} />)
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    expect(watch).toHaveBeenCalledTimes(2)
    expect(get).toHaveBeenCalledTimes(2)

    await act(async () => {
      pushSecond?.({
        taskId,
        status: 'succeeded',
        statusVersion: 3,
        source: 'cloud',
        media: [{
          id: mediaId,
          thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`,
          fullUrl: `/hua/media/${mediaId}`,
        }],
      })
      await Promise.resolve()
    })
    expect(view.container.querySelector(`[data-task-id="${taskId}"]`)?.getAttribute('data-task-status')).toBe('succeeded')
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe(`/hua/media/${mediaId}?v=thumb&rev=1`)
  })

  it('caps watch recovery when repeated streams only yield the same initial snapshot before EOF, then recovers on manual refresh', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const locale = new LocaleRuntime(ctx)
    locale.setLocale('en')
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const taskId = newGenTaskId()
    const mediaId = newMediaObjectId()

    let injectedActions: ComponentProps<typeof Card>['actions'] | undefined
    ctx.provide('locale', locale)
    ctx.provide('slots', {
      inject: (_name: string, factory: () => () => void) => factory(),
      register: (meta: { key: string; inject: () => { actions: ComponentProps<typeof Card>['actions'] } }) => {
        if (meta.key === 'generate_image') injectedActions = meta.inject().actions
        return () => {}
      },
    })
    let stayOpen = false
    let pushRecovered: ((snapshot: CardTaskSnapshot) => void) | undefined
    const runningSnapshot: CardTaskSnapshot = {
      taskId,
      status: 'running',
      statusVersion: 2,
      source: 'byok',
      media: [],
    }
    const get = vi.fn(async () => ({ ok: true as const, value: runningSnapshot }))
    const watch = vi.fn((_target: unknown, signal: AbortSignal) => {
      if (!stayOpen) {
        return (async function* () {
          yield runningSnapshot
        })()
      }
      return (async function* () {
        yield runningSnapshot
        const queue: CardTaskSnapshot[] = []
        let wake: (() => void) | undefined
        pushRecovered = snapshot => {
          queue.push(snapshot)
          wake?.()
          wake = undefined
        }
        signal.addEventListener('abort', () => { wake?.(); wake = undefined }, { once: true })
        while (!signal.aborted) {
          const next = queue.shift()
          if (next) {
            yield next
            continue
          }
          await new Promise<void>(resolve => { wake = resolve })
        }
      })()
    })
    const cardTasks = { get, retry: vi.fn(), watch }
    ctx.provide('remote', { $mount: async () => async () => {}, cardTasks })
    ctx.provide('remote.cardTasks', cardTasks)
    ctx.provide('remote.chains', {})
    ctx.provide('remote.storyAssets', {})
    ctx.provide('remote.canvas', {
      canUndoAgentCall: vi.fn(),
      undoAgentCall: vi.fn(),
      hasNode: vi.fn(),
    })
    await applyCards(ctx)
    await vi.waitFor(() => { expect(injectedActions).toBeTruthy() })

    const cardProps = {
      actions: injectedActions!,
      callId: 'gen-call-repeated-eof',
      toolName: 'generate_image',
      phase: 'result',
      block: {
        meta: {
          schema: 'hua.generate-image.v1',
          version: 1,
          taskId,
          jobId: 'job-repeated-eof',
          canvasId,
          nodeId,
          status: 'queued',
          modelName: 'GPT Image 1',
          estimate: { amount: 0.25, currency: 'USD' },
          mediaIds: [],
        },
      },
      fallback: <span>Generic tool result</span>,
      t: locale.bind('huaCards'),
    }
    const view = render(<Card {...cardProps as ComponentProps<typeof Card>} />)
    for (let i = 0; i < 6; i++) {
      await act(async () => { await Promise.resolve() })
    }
    expect(watch).toHaveBeenCalledTimes(2)
    expect(get).toHaveBeenCalledTimes(2)
    expect(view.container.querySelector(`[data-task-id="${taskId}"]`)?.getAttribute('data-task-status')).toBe('running')
    expect(view.getByText(en.taskSyncFailed)).toBeTruthy()

    // Manual refresh re-subscribes and receives completion once stream stays open
    stayOpen = true
    await act(async () => { fireEvent.click(view.getByRole('button', { name: en.refreshTask })) })
    await act(async () => { await Promise.resolve() })
    expect(view.queryByText(en.taskSyncFailed)).toBeNull()
    expect(watch).toHaveBeenCalledTimes(3)

    await act(async () => {
      pushRecovered?.({
        taskId,
        status: 'succeeded',
        statusVersion: 3,
        source: 'cloud',
        media: [{
          id: mediaId,
          thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`,
          fullUrl: `/hua/media/${mediaId}`,
        }],
      })
      await Promise.resolve()
    })
    expect(view.container.querySelector(`[data-task-id="${taskId}"]`)?.getAttribute('data-task-status')).toBe('succeeded')
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe(`/hua/media/${mediaId}?v=thumb&rev=1`)
  })

  it('falls back to generic tool result for rejected or pending generate_image calls', () => {
    const { props, actions } = fixture('en')
    const errored = { ...props, block: { ...props.block, isError: true } }
    const view = render(<Card {...errored as ComponentProps<typeof Card>} />)
    expect(view.getByText('Generic tool result')).toBeTruthy()
    expect(actions.getTask).not.toHaveBeenCalled()
    expect(actions.watchTask).not.toHaveBeenCalled()
    expect(actions.retryTask).not.toHaveBeenCalled()
    view.unmount()

    const pending = { ...props, phase: 'running' }
    const pendingView = render(<Card {...pending as ComponentProps<typeof Card>} />)
    expect(pendingView.getByText('Generic tool result')).toBeTruthy()
    expect(actions.getTask).not.toHaveBeenCalled()
  })

  it('loads only thumbnails before click and opens originals in global @hua/ui-media viewer from mounted card plugin', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const { ctx } = runtime
    const locale = new LocaleRuntime(ctx)
    locale.setLocale('en')
    ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)

    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const taskId = newGenTaskId()
    const media1 = newMediaObjectId()
    const media2 = newMediaObjectId()

    const sessionId = await runtime.sessions.add({ id: 'card-global-viewer' })
    using session = runtime.sessions.retain(sessionId)
    await session.ready

    function TestHost({ renderSlot, SessionProvider }: PropsRenderSlots<'shell.overlay' | 'tool.call.toolview'>) {
      return (
        <div>
          <div data-testid="card-host">
            <SessionProvider session={session}>
              {renderSlot('tool.call.toolview', {
                callId: 'gen-call-global-viewer',
                toolName: 'generate_image',
                phase: 'result',
                block: {
                  meta: {
                    schema: 'hua.generate-image.v1',
                    version: 1,
                    taskId,
                    jobId: 'job-global-viewer',
                    canvasId,
                    nodeId,
                    status: 'running',
                    modelName: 'GPT Image 1',
                    estimate: { amount: 0.25, currency: 'USD' },
                    mediaIds: [],
                  },
                },
                fallback: <span>Generic tool result</span>,
              } as never, { entryKey: 'generate_image' })}
            </SessionProvider>
          </div>
          <div data-testid="overlay-host">{renderSlot('shell.overlay', {})}</div>
        </div>
      )
    }
    await runtime.root.declare({
      'shell.overlay': { kind: 'list', scope: 'root' },
      'tool.call.toolview': { kind: 'keyed', scope: 'session' },
    }, TestHost)

    const get = vi.fn(async () => ({
      ok: true as const,
      value: {
        taskId,
        status: 'succeeded' as const,
        statusVersion: 4,
        source: 'cloud' as const,
        media: [
          { id: media1, thumbUrl: `/hua/media/${media1}?v=thumb&rev=1`, fullUrl: `/hua/media/${media1}` },
          { id: media2, thumbUrl: `/hua/media/${media2}?v=thumb&rev=1`, fullUrl: `/hua/media/${media2}` },
        ],
      } satisfies CardTaskSnapshot,
    }))
    const watch = vi.fn((_target: unknown, signal?: AbortSignal) => ({
      [Symbol.asyncIterator]() {
        return {
          next: () => new Promise<IteratorResult<CardTaskSnapshot>>(resolve => {
            if (signal?.aborted) {
              resolve({ value: undefined, done: true })
              return
            }
            signal?.addEventListener('abort', () => { resolve({ value: undefined, done: true }) }, { once: true })
          }),
        }
      },
    }))

    vi.spyOn(runtime.remote, '$mount').mockResolvedValue(async () => {})
    runtime.remote.provideNamespaces({
      storyAssets: {},
      chains: {},
      cardTasks: { get, retry: vi.fn(), watch },
      canvas: {
        canUndoAgentCall: vi.fn(),
        undoAgentCall: vi.fn(),
        hasNode: vi.fn(),
      },
    })

    await runtime.mount(uiMedia)
    await runtime.mount(uiCards)

    const rootView = runtime.renderRoot()
    const cardHost = rootView.getByTestId('card-host')
    const overlayHost = rootView.getByTestId('overlay-host')
    expect(within(overlayHost).queryByTestId('hua-media-viewer')).toBeNull()

    const thumbButtons = await within(cardHost).findAllByRole('button', { name: en.openViewer })
    expect(thumbButtons).toHaveLength(2)
    // Before click: card loads ONLY thumbnail URLs, no original URLs
    const cardImgs = Array.from(cardHost.querySelectorAll('img')).map(img => img.getAttribute('src'))
    expect(cardImgs).toEqual([
      `/hua/media/${media1}?v=thumb&rev=1`,
      `/hua/media/${media2}?v=thumb&rev=1`,
    ])
    expect(within(overlayHost).queryByTestId('hua-media-viewer')).toBeNull()

    // Click first card thumbnail -> opens global viewer with original image, no local dialog
    await act(async () => { fireEvent.click(thumbButtons[0]!) })
    expect(cardHost.querySelector('dialog')).toBeNull()
    const viewer = within(overlayHost).getByTestId('hua-media-viewer')
    expect(viewer.getAttribute('data-source')).toBe('card')
    expect(within(viewer).getByTestId('hua-media-counter').textContent).toBe('1 / 2')
    expect(within(viewer).getByAltText('GPT Image 1').getAttribute('src')).toBe(`/hua/media/${media1}`)

    // ArrowRight navigates to the second generated image original
    await act(async () => { fireEvent.keyDown(window, { key: 'ArrowRight' }) })
    expect(within(viewer).getByTestId('hua-media-counter').textContent).toBe('2 / 2')
    expect(within(viewer).getByAltText('GPT Image 1').getAttribute('src')).toBe(`/hua/media/${media2}`)

    // Escape closes global viewer
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })
    expect(within(overlayHost).queryByTestId('hua-media-viewer')).toBeNull()
    rootView.unmount()
  })
})
