// @vitest-environment jsdom
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ChainRunId } from '@hua/chains/types'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { DocumentIdSchema, PlanNodeKeySchema, ModelKeySchema, ShotIdSchema } from '@hua/contracts'
import { newCanvasId, newMediaObjectId, newNodeId } from '@hua/ids'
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
    insert: vi.fn<Connection['insert']>(), preview: vi.fn<Connection['preview']>(),
    canvasId: id, compile: vi.fn<Connection['compile']>(),
    release: vi.fn(), upload: async () => mediaId, attach: async () => 'ref',
    list: async () => ({ videos: [{ id: mediaId, title: '视频' }], documents: [{ id: 'd', title: '分镜' }], bindings: [binding], models }),
    read: vi.fn<Connection['read']>().mockResolvedValue({
      shots: [{ id: 'R2', startMs: 4250, endMs: 5300, action: '推近' }], limitations: [],
    }),
    readEditor: vi.fn<Connection['readEditor']>().mockResolvedValue({ source: 'document', version: 3, documentId: DocumentIdSchema.parse(id),
      shots: [{ shotId: ShotIdSchema.parse('R2'), startMs: 4250, endMs: 5300, action: '推近', framing: '', camera: '', transition: '', refs: [], frameMs: [], limitations: [], videoPrompt: '手动改稿' }] }),
    compare: vi.fn<Connection['compare']>(), save: vi.fn<Connection['save']>(),
    sample: vi.fn(async () => ({ sampleId: 'sample', times: [3000, 4210], limitations: [] })),
    estimate: vi.fn(async () => ({ source: 'byok', frameCount: 2, fingerprint: 'fp', summary: '发送静帧', amount: 2, currency: 'CNY' })),
    analyze: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    openModelPrice: vi.fn(),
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
  fireEvent.click(view.getByText('4.25–5.3s'))
  expect(video.currentTime).toBe(4.25)
  video.currentTime = 6
  fireEvent.play(video)
  expect(video.currentTime).toBe(3)
  expect(view.getByText(zh.noModel)).toBeTruthy()
  expect(api.estimate).not.toHaveBeenCalled()
})

it('采样后显示外发范围，改选区后重新采样，一次发起分析', async () => {
  const { panel, api } = fixture(['recorded/vision', 'recorded/other'])
  const view = render(panel)
  fireEvent.click(await view.findByText(zh.reference_sample))
  expect((await view.findByText(/发送静帧 ·/)).textContent).toContain('2 帧')
  expect(view.queryByText(/2 CNY/)).toBeNull()
  fireEvent.change(view.getByLabelText(/终点/), { target: { value: '5000' } })
  expect(view.queryByText(zh.analyze)).toBeNull()
  expect(api.analyze).not.toHaveBeenCalled()
  fireEvent.click(view.getByText(zh.reference_sample))
  await view.findByText(zh.analyze)
  fireEvent.change(view.getByLabelText(zh.model), { target: { value: 'recorded/other' } })
  fireEvent.click(await view.findByText(zh.analyze))
  await waitFor(() => { expect(api.analyze).toHaveBeenCalledOnce() })
  expect(api.analyze).toHaveBeenCalledWith(expect.objectContaining({ model: 'recorded/other' }), expect.objectContaining({ fingerprint: 'fp' }))
})

it('预览后改价只点一次分析，提交最新指纹和金额', async () => {
  const { panel, api } = fixture(['recorded/vision'])
  const view = render(panel)
  fireEvent.click(await view.findByText(zh.reference_sample))
  const analyze = await view.findByText(zh.analyze)
  const latest = { source: 'byok', frameCount: 2, fingerprint: 'updated', summary: '发送静帧', amount: 3, currency: 'CNY' }
  api.estimate.mockResolvedValue(latest)
  fireEvent.click(analyze)
  await waitFor(() => { expect(api.analyze).toHaveBeenCalledOnce() })
  expect(api.analyze).toHaveBeenCalledWith({ referenceId: 'ref', sampleId: 'sample', model: 'recorded/vision' }, latest)
  expect(view.queryByRole('alert')).toBeNull()
})

it('帧数变化时先更新说明，启动失败后可用同一采样重试', async () => {
  const { panel, api } = fixture(['recorded/vision'])
  const view = render(panel)
  fireEvent.click(await view.findByText(zh.reference_sample))
  const analyze = await view.findByText(zh.analyze)
  api.estimate.mockResolvedValue({ source: 'byok', frameCount: 3, fingerprint: 'new', summary: '发送静帧', amount: 2, currency: 'CNY' })
  fireEvent.click(analyze)
  await view.findByText(/发送静帧 · 3 帧/)
  expect(api.analyze).not.toHaveBeenCalled()
  api.analyze.mockRejectedValueOnce(new Error('offline'))
  fireEvent.click(view.getByText(zh.analyze))
  const retry = await view.findByText(zh.retry)
  expect(view.queryByText(zh.analyze)).toBeNull()
  fireEvent.click(retry)
  fireEvent.click(await view.findByText(zh.analyze))
  await waitFor(() => { expect(api.analyze).toHaveBeenCalledTimes(2) })
  expect(api.sample).toHaveBeenCalledOnce()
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

it('离开前确认，版本冲突并排保留手改和新版', async () => {
  const { panel, api } = fixture()
  const view = render(panel)
  const prompt = await view.findByLabelText(zh.videoPrompt)
  fireEvent.change(prompt, { target: { value: '慢推近' } })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  fireEvent.click(view.getByText(zh.refresh))
  expect(confirm).toHaveBeenCalledWith(zh.discard)
  const base = await api.readEditor('ref')
  api.readEditor.mockResolvedValue({ ...base, version: 4 })
  api.compare.mockRejectedValue(new Error('HUA_DOC_VERSION_CONFLICT'))
  fireEvent.click(view.getByText(zh.changes))
  await view.findByText(zh.conflict)
  expect(view.getByText(/视频提示词 · 慢推近/)).toBeTruthy()
  expect(view.getByText(/视频提示词 · 手动改稿/)).toBeTruthy()
  expect(api.save).not.toHaveBeenCalled()
  confirm.mockReturnValue(true)
  fireEvent.click(view.getByText(zh.reload))
  confirm.mockRestore()
})

it('引用修改与拆合按顺序预览，确认时提交 Host 分配的镜号', async () => {
  const { panel, api } = fixture()
  const view = render(panel)
  const base = await api.readEditor('ref')
  const shot = base.shots[0]!
  const left = { ...shot, refs: ['@char_hero'], endMs: 4700 }
  const right = { ...left, shotId: ShotIdSchema.parse('sh_new'), startMs: 4700, endMs: shot.endMs }
  api.compare.mockResolvedValueOnce({ shots: [left, right], changes: [{ shotId: right.shotId, after: right }] })
  const merged = { ...shot, refs: left.refs }
  api.compare.mockResolvedValueOnce({ shots: [merged], changes: [{ shotId: shot.shotId, before: shot, after: merged }] })
  api.save.mockResolvedValue(4)
  fireEvent.change(await view.findByLabelText(zh.refs), { target: { value: '@char_hero' } })
  fireEvent.change(view.getByLabelText(zh.cut), { target: { value: '4700' } })
  fireEvent.click(view.getByText(zh.split))
  fireEvent.click(await view.findByText(zh.merge))
  await waitFor(() => { expect(view.queryByText(zh.merge)).toBeNull() })
  fireEvent.click(view.getByText(zh.save))
  await view.findByText('第 4 版')
  expect(api.save).toHaveBeenCalledWith('ref', 3, [
    { kind: 'update', shotId: 'R2', fields: { refs: ['@char_hero'] } },
    { kind: 'split', shotId: 'R2', atMs: 4700 },
    { kind: 'merge', left: 'R2', right: 'sh_new' },
  ])
})

it('一次编译选中的已存手改，运行不携带原片或抽帧', async () => {
  const { panel, api } = fixture()
  const base = await api.readEditor('ref')
  const shot = { ...base.shots[0]!, imagePrompt: '晨光', frameMs: [4400] }
  api.readEditor.mockResolvedValue({ ...base, shots: [shot, { ...shot, shotId: ShotIdSchema.parse('R3') }] })
  const usage = { amount: 2, currency: 'CNY', metrics: {} }
  api.compile.mockResolvedValue({
    status: 'succeeded', runId: brandString<ChainRunId>('run'), receipts: [], diagnostics: [], usage,
    candidate: { chain: 'shots_compile', graph: { items: [{
      identity: { kind: 'shot', documentId: base.documentId, shotId: shot.shotId }, inputFingerprint: 'a'.repeat(64), nodes: [], edges: [],
      report: { adjustments: [], blockedRefs: [], issues: [{ severity: 'error', code: 'MODEL_LIMIT', message: '需调整时长' }] },
    }] } },
  })
  const view = render(panel)
  fireEvent.click(await view.findByText('R2'))
  fireEvent.change(view.getByLabelText(zh.videoModel), { target: { value: 'video' } })
  fireEvent.change(view.getByLabelText(zh.imageModel), { target: { value: 'image' } })
  expect(api.compile).not.toHaveBeenCalled()
  fireEvent.change(view.getByLabelText(zh.videoModel), { target: { value: 'video2' } })
  fireEvent.click(view.getByText(zh.startCompile))
  expect(api.compile).toHaveBeenCalledOnce()
  await view.findByText(/需调整时长/)
  expect(view.getByText(zh.insert).matches(':disabled')).toBe(true)
  const request = api.compile.mock.calls[0]![0]
  expect(request.intent).toEqual({
    canvasId: api.canvasId, storyboard: { documentId: base.documentId, version: 3 }, shotIds: ['R2'],
    video: { model: 'video2', params: {} }, firstFrame: { model: 'image', params: {} }, assets: { includeImages: true },
    edits: [{ shotId: 'R2', body: '手动改稿', firstFrame: '晨光' }],
  })
  expect(api.compile).toHaveBeenCalledWith(request, expect.any(AbortSignal))
})

it('按完整引用替换本镜的清单和提示词，保留相似名称', async () => {
  const { panel, api } = fixture()
  const base = await api.readEditor('ref')
  const shot = { ...base.shots[0]!, refs: ['@char_lin'], videoPrompt: '@char_lin 与 @char_lin2' }
  api.readEditor.mockResolvedValue({ ...base, shots: [shot] })
  const view = render(panel)
  fireEvent.change(await view.findByLabelText('@char_lin'), { target: { value: '@char_yun' } })
  fireEvent.click(view.getAllByText(zh.replace)[0]!)
  expect(view.getByDisplayValue('@char_yun 与 @char_lin2')).toBeTruthy()
  expect(view.getByDisplayValue('@char_yun')).toBeTruthy()
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  view.unmount()
  confirm.mockRestore()
})

it('新运行清除旧差异并忽略迟到的比较，只采纳和编译重新确认的镜头', async () => {
  const { panel, api } = fixture()
  const base = await api.readEditor('ref')
  const run = { id: 'A', state: 'succeeded' as const, done: 1, total: 1, seq: 2, unknownSpend: false }
  const a = base.shots[0]!
  const b = { ...a, shotId: ShotIdSchema.parse('R3'), videoPrompt: '新候选' }
  type Run = NonNullable<typeof base.runId>
  api.read.mockResolvedValue({ run, shots: [], limitations: [] })
  api.readEditor.mockResolvedValue({ ...base, source: 'candidate', runId: brandString<Run>('A') })
  const old = { shots: [a], changes: [{ shotId: a.shotId, after: a }] }
  const late = Promise.withResolvers<typeof old>()
  api.compare.mockResolvedValueOnce(old).mockReturnValueOnce(late.promise)
  const view = render(panel)
  fireEvent.click(await view.findByText(zh.changes))
  await view.findByText(zh.save)
  fireEvent.click(view.getByText(zh.changes))
  api.read.mockResolvedValue({ run: { ...run, id: 'B', state: 'running', seq: 1, done: 0 }, shots: [], limitations: [] })
  api.readEditor.mockResolvedValue({ ...base, shots: [] })
  fireEvent.click(view.getByText(zh.reference_sample))
  await view.findByText(zh.empty)
  api.read.mockResolvedValue({ run: { ...run, id: 'B' }, shots: [], limitations: [] })
  api.readEditor.mockResolvedValue({ ...base, source: 'candidate', runId: brandString<Run>('B'), shots: [b] })
  fireEvent.click(view.getByText(zh.cancel))
  await view.findByDisplayValue('新候选')
  await act(async () => { late.resolve(old) })
  expect(view.queryByText(zh.save)).toBeNull()
  expect(view.queryByText(/手动改稿/)).toBeNull()
  api.compare.mockResolvedValue({ shots: [b], changes: [{ shotId: b.shotId, after: b }] })
  api.save.mockResolvedValue(4)
  fireEvent.click(view.getByText(zh.changes))
  await view.findByText(/视频提示词 · 新候选/)
  fireEvent.click(view.getByText(zh.save))
  fireEvent.click(await view.findByText('R3'))
  const edits = [{ kind: 'adopt', runId: 'B', shotId: 'R3' }]
  expect(api.compare).toHaveBeenLastCalledWith('ref', 3, edits)
  expect(api.save).toHaveBeenCalledWith('ref', 3, edits)
  fireEvent.change(view.getByLabelText(zh.videoModel), { target: { value: 'video' } })
  fireEvent.click(view.getByText(zh.startCompile))
  expect(api.compile.mock.calls[0]![0].intent).toMatchObject({
    storyboard: { version: 4 }, shotIds: ['R3'], edits: [{ shotId: 'R3', body: '新候选' }],
  })
})

it('空分镜在第二批失败后仍可只读定位首批镜头，不能采纳', async () => {
  const { panel, api } = fixture()
  const base = await api.readEditor('ref')
  api.readEditor.mockResolvedValue({ ...base, shots: [] })
  api.read.mockResolvedValue({
    run: { id: 'partial', state: 'failed', done: 1, total: 2, seq: 3, unknownSpend: false },
    shots: [{ id: 'R2', startMs: 4250, endMs: 5300, action: '推近' }], limitations: [], unreadableDraft: false,
  })
  const view = render(panel)
  await view.findByText(/1\/2 批/)
  const video = view.getByLabelText(zh.preview) as HTMLVideoElement
  const pause = vi.spyOn(video, 'pause').mockImplementation(() => {})
  fireEvent.click(view.getByText('R2 · 4.25–5.3s'))
  expect(pause).toHaveBeenCalledOnce()
  expect(video.currentTime).toBe(4.25)
  expect(view.getByText('推近')).toBeTruthy()
  for (const text of [zh.empty, zh.candidate, zh.changes, zh.save]) expect(view.queryByText(text)).toBeNull()
  expect(view.queryByLabelText(zh.videoPrompt)).toBeNull()
})

it.each(['保存', '拆分'])('刷新同一绑定后旧%s返回，离开仍提示且取消丢弃可恢复最新手改', async operation => {
  const { panel, api } = fixture()
  const base = await api.readEditor('ref')
  const shot = { ...base.shots[0]!, videoPrompt: '旧手改' }
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(true).mockReturnValue(false)
  onTestFinished(() => { confirm.mockRestore() })
  const view = render(panel)
  fireEvent.change(await view.findByLabelText(zh.videoPrompt), { target: { value: shot.videoPrompt } })
  const late = Promise.withResolvers<number>()
  if (operation === '保存') {
    api.compare.mockResolvedValue({ shots: [shot], changes: [{ shotId: shot.shotId, after: shot }] })
    api.save.mockReturnValue(late.promise)
    fireEvent.click(view.getByText(zh.changes))
    fireEvent.click(await view.findByText(zh.save))
    expect(api.save).toHaveBeenCalledOnce()
    api.readEditor.mockResolvedValue({ ...base, version: 4, shots: [shot] })
  } else {
    const right = { ...shot, shotId: ShotIdSchema.parse('R3'), startMs: 4775 }
    api.compare.mockReturnValue(late.promise.then(() => ({
      shots: [{ ...shot, endMs: right.startMs }, right], changes: [{ shotId: right.shotId, after: right }],
    })))
    fireEvent.click(view.getByText(zh.split))
    expect(api.compare).toHaveBeenCalledOnce()
  }
  fireEvent.click(view.getByText(zh.refresh))
  expect(confirm).toHaveBeenCalledWith(zh.discard)
  await view.findByText(operation === '保存' ? '第 4 版' : '第 3 版')
  fireEvent.change(view.getByLabelText(zh.videoPrompt), { target: { value: '最新手改' } })
  await act(async () => { late.resolve(4) })
  confirm.mockClear()
  view.unmount()
  expect(confirm).toHaveBeenCalledWith(zh.discard)
  const reopened = render(panel)
  await reopened.findByDisplayValue('最新手改')
  expect(reopened.getAllByLabelText(zh.videoPrompt)).toHaveLength(1)
  confirm.mockReturnValue(true)
  reopened.unmount()
})

it.each(['group', 'node', 'stale', 'fingerprint', 'pending'])('确认后只按回执定位，重试不重复编译，过期需重编 %s', async mode => {
  const { panel, api } = fixture()
  const base = await api.readEditor('ref')
  const runId = brandString<ChainRunId>('run')
  const usage = { amount: 2, currency: 'CNY', metrics: {} }
  const identity = { kind: 'shot' as const, documentId: base.documentId, shotId: base.shots[0]!.shotId }
  const inputFingerprint = 'a'.repeat(64)
  const key = PlanNodeKeySchema.parse('R2-video')
  const nodeId = newNodeId()
  const groupId = newNodeId()
  api.compile.mockResolvedValue({
    status: 'succeeded', runId, receipts: [], diagnostics: [], usage,
    candidate: { chain: 'shots_compile', graph: { items: [{
      identity, inputFingerprint, edges: [], report: { adjustments: [], blockedRefs: [], issues: [] },
      nodes: [{ key, nodeType: 'video_generation', title: '镜二', prompt: '雨夜推近', model: ModelKeySchema.parse('video'), params: {}, bindings: [] }],
    }] } },
  })
  const staleCode = mode === 'stale' ? 'HUA_CHAIN_STALE_INPUT'
    : mode === 'fingerprint' ? 'HUA_CANVAS_FINGERPRINT_CONFLICT' : undefined
  api.insert.mockRejectedValueOnce(new Error(staleCode ?? 'offline'))
  if (mode === 'pending') api.insert.mockRejectedValueOnce(new Error('HUA_CHAIN_WRITE_CONFLICT'))
  api.insert.mockResolvedValue({
    canvasId: api.canvasId, orphanNodeIds: [], seq: 5, items: [{
      identity, inputFingerprint, ...(mode === 'group' && { groupId }),
      nodes: [{ key, nodeId, action: 'skipped', skipReason: 'prompt_edited', staleOutput: true }],
    }],
  })
  const view = render(panel)
  fireEvent.click(await view.findByText('R2'))
  fireEvent.change(view.getByLabelText(zh.videoModel), { target: { value: 'video' } })
  fireEvent.click(view.getByText(zh.startCompile))
  await view.findByText('雨夜推近')
  expect(api.insert).not.toHaveBeenCalled()
  fireEvent.click(view.getByText(zh.insert))
  expect(api.insert).toHaveBeenCalledWith(runId)
  if (staleCode) {
    await view.findByText(zh.stalePlan)
    expect(view.getByText(zh.insert).matches(':disabled')).toBe(true)
    return
  }
  await view.findByText(zh.insertError)
  fireEvent.click(view.getByText(zh.insert))
  if (mode === 'pending') {
    await view.findByText(zh.pendingReceipt)
    expect(view.getByText(zh.insert).matches(':disabled')).toBe(false)
    fireEvent.click(view.getByText(zh.insert))
  }
  await view.findByText(zh.inserted)
  expect(api.insert.mock.calls).toEqual(mode === 'pending' ? [[runId], [runId], [runId]] : [[runId], [runId]])
  expect(api.compile).toHaveBeenCalledOnce()
  expect(view.queryByText(zh.insert)).toBeNull()
  expect(view.getByText(zh.preserved)).toBeTruthy()
  expect(view.getByText(zh.staleOutput)).toBeTruthy()
  expect(api.preview).not.toHaveBeenCalled()
  fireEvent.click(view.getByText('R2 · ' + zh.goCanvas))
  expect(api.preview).toHaveBeenCalledWith(mode === 'group' ? groupId : nodeId)
})

it('缺价时指明模型并提供价格设置入口，填好返回后可重试', async () => {
  const { panel, api } = fixture(['recorded/vision'])
  api.estimate.mockRejectedValueOnce(Object.assign(new Error('HUA_REF_APPROVAL_REQUIRED'), {
    details: { model: 'recorded/vision', priceMissing: true },
  }))
  const view = render(panel)
  fireEvent.click(await view.findByText(zh.reference_sample))
  await view.findByText(zh.priceMissing.replace('{model}', 'vision'))
  fireEvent.click(view.getByText(zh.priceSettings))
  expect(api.openModelPrice).toHaveBeenCalledWith('recorded/vision')
  fireEvent.click(view.getByText(zh.retry))
  await view.findByText(zh.analyze)
  expect(view.queryByText(zh.priceSettings)).toBeNull()
})
