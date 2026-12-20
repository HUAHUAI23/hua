// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { newCanvasId, newMediaObjectId } from '@hua/ids'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { Connection, PanelActions } from '../src/client/actions.ts'
import { ReferencePanel } from '../src/client/panel.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)

function fixture(models: string[] = []) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaReference', { zh, en }), 'reference panel test')
  locale.setLocale('zh')
  const mediaId = newMediaObjectId()
  const id = newCanvasId()
  let reset: () => void
  const binding = { id: 'ref', documentId: 'd', mediaId, durationMs: 6000 }
  const api = {
    async *watch(signal: AbortSignal) {
      yield 'catalog' as const
      if (!signal.aborted) await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    },
    release: vi.fn(), upload: async () => mediaId, attach: async () => 'ref',
    list: async () => ({ videos: [{ id: mediaId, title: '视频' }], documents: [{ id: 'd', title: '分镜' }], bindings: [binding], models }),
    read: vi.fn<Connection['read']>().mockResolvedValue({
      shots: [{ id: 'R2', startMs: 4250, endMs: 5300, action: '推近' }], limitations: [],
    }),
    sample: vi.fn(async () => ({ sampleId: 'sample', times: [3000, 4210], limitations: [] })),
    estimate: vi.fn(async () => ({ source: 'byok', frameCount: 2, fingerprint: 'fp', summary: '发送静帧', amount: 2, currency: 'CNY' })),
    analyze: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
  } satisfies Connection
  const actions: PanelActions = {
    canvases: async () => [{ id, title: '我的画布', createdAt: 0, updatedAt: 0 }],
    connect: async () => api,
    reset: listener => { reset = listener; return () => true },
  }
  const panel = <ReferencePanel t={locale.bind('huaReference')} actions={actions} target={{}} />
  return { panel, api, reconnect: () => { act(() => { reset() }) } }
}

it('关闭只释放主会话引用，重连后重读同一绑定，明确取消才停止最新作业', async () => {
  const { panel, api, reconnect } = fixture()
  const run = { id: 'run', state: 'running' as const, done: 1, total: 3, seq: 2, unknownSpend: false }
  api.read.mockResolvedValue({ run, limitations: [], shots: [] })
  const first = render(panel)
  await first.findByText(/1\/3 批/)
  expect(first.getByText(zh.reference_sample).matches(':disabled')).toBe(true)
  expect(first.getByLabelText(/起点/).matches(':disabled')).toBe(true)
  first.unmount()
  expect(api.release).toHaveBeenCalledOnce()
  const next = render(panel)
  await next.findByText(/1\/3 批/)
  api.read.mockResolvedValue({ run: { ...run, done: 2, seq: 5 }, unreadableDraft: true, limitations: [], shots: [] })
  reconnect()
  await next.findByText(/2\/3 批/)
  expect(next.getByText(zh.unreadableDraft)).toBeTruthy()
  expect(next.queryByText(zh.offline)).toBeNull()
  expect(api.cancel).not.toHaveBeenCalled()
  expect(api.read).toHaveBeenLastCalledWith('ref')
  fireEvent.click(next.getByText(zh.cancel))
  await waitFor(() => { expect(api.cancel).toHaveBeenCalledWith('run') })
})

it('无视觉授权仍可采样，按原片绝对时间定位帧与镜头', async () => {
  const { panel, api } = fixture()
  const view = render(panel)
  const video = await view.findByLabelText(zh.preview) as HTMLVideoElement
  vi.spyOn(video, 'pause').mockImplementation(() => {})
  fireEvent.change(view.getByLabelText(/起点/), { target: { value: '3000' } })
  fireEvent.click(view.getByText(zh.reference_sample))
  fireEvent.click(await view.findByText('4.21s'))
  expect(video.currentTime).toBe(4.21)
  expect(api.sample).toHaveBeenCalledWith('ref', 3000, 6000)
  fireEvent.click(view.getByText(/R2/))
  expect(video.currentTime).toBe(4.25)
  video.currentTime = 6
  fireEvent.play(video)
  expect(video.currentTime).toBe(3)
  expect(view.getByText(zh.noModel)).toBeTruthy()
  expect(api.estimate).not.toHaveBeenCalled()
})

it('估价不外发，改选区后丢弃报价，重新确认才送出', async () => {
  const { panel, api } = fixture(['recorded/vision'])
  const view = render(panel)
  async function quote() {
    fireEvent.click(await view.findByText(zh.reference_sample))
    fireEvent.click(await view.findByText(zh.estimate))
    await view.findByText(/2 CNY/)
  }
  await quote()
  expect(view.getByText(/发送静帧/).textContent).toContain('2 帧')
  fireEvent.change(view.getByLabelText(/终点/), { target: { value: '5000' } })
  expect(view.queryByText(zh.approve)).toBeNull()
  expect(api.analyze).not.toHaveBeenCalled()
  await quote()
  fireEvent.click(view.getByText(zh.approve))
  await waitFor(() => { expect(api.analyze).toHaveBeenCalledOnce() })
})

it('本地采样尚未返回时仍可取消另一客户端启动的作业', async () => {
  const { panel, api } = fixture()
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.sample>>>()
  api.sample.mockReturnValueOnce(pending.promise)
  const initial = Promise.withResolvers<Awaited<ReturnType<typeof api.read>>>()
  api.read.mockReturnValueOnce(initial.promise)
  const view = render(panel)
  fireEvent.click(await view.findByText(zh.reference_sample))
  expect(api.sample).toHaveBeenCalledOnce()
  initial.resolve({
    run: { id: 'other', state: 'running', done: 1, total: 2, seq: 2, unknownSpend: false },
    shots: [], limitations: [],
  })
  fireEvent.click(await view.findByText(zh.cancel))
  expect(api.cancel).toHaveBeenCalledWith('other')
  await act(async () => { pending.reject(new Error('HUA_REF_BUSY')) })
})
