// @vitest-environment jsdom
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ChainRunId } from '@hua/chains/types'
import { Context } from '@deepseek-ai/cordis'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { DocumentIdSchema, PlanNodeKeySchema, ModelKeySchema, ShotIdSchema } from '@hua/contracts'
import { newCanvasId, newMediaObjectId, newNodeId } from '@hua/ids'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createPanelActions, type Connection, type PanelActions } from '../src/client/actions.ts'
import { ReferencePanel } from '../src/client/panel.tsx'
import { en, zh } from '../src/client/locales.ts'

type SessionId = NonNullable<Awaited<ReturnType<PanelActions['canvases']>>[number]['sessionId']>

afterEach(cleanup)

it('参考片等到画布主会话进入列表才获取引用，关闭后释放', async () => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const sessionId = brandString<SessionId>('canvas-ref')
  const listed = Promise.withResolvers<undefined>()
  const waitForSession = vi.fn(() => listed.promise)
  runtime.ctx.on('hua/workspace/wait-for-session', waitForSession)
  runtime.remote.provideNamespaces({
    reference: {},
    canvasLayout: { ensureMainSession: async () => ({ ok: true, value: { sessionId } }) },
  })
  const signal = new AbortController().signal
  const opening = createPanelActions(runtime.ctx).connect(newCanvasId(), sessionId, signal)
  await waitFor(() => { expect(waitForSession).toHaveBeenCalledWith(sessionId, signal) })
  const info = runtime.sessions.retainInfo(sessionId)
  expect(info.getSnapshot().referenceCount).toBe(0)
  await runtime.sessions.add({ id: sessionId })
  listed.resolve(undefined)
  const connection = await opening
  expect(info.getSnapshot().referenceCount).toBe(1)
  connection.release()
  expect(info.getSnapshot().referenceCount).toBe(0)
})

function fixture(models: string[] = []) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaReference', { zh, en }), 'reference panel test')
  locale.setLocale('zh')
  const mediaId = newMediaObjectId()
  const id = newCanvasId()
  let reset: () => void
  const session = brandString<SessionId>('original')
  const binding = { id: 'ref', documentId: 'd', mediaId, durationMs: 6000 }
  const api = {
    async *watch(signal: AbortSignal) {
      yield 'catalog' as const
      if (!signal.aborted) await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    },
    readPlan: vi.fn<Connection['readPlan']>(), adjustDurations: vi.fn<Connection['adjustDurations']>(),
    insert: vi.fn<Connection['insert']>(), preview: vi.fn<Connection['preview']>(),
    canvasId: id, compile: vi.fn<Connection['compile']>(),
    release: vi.fn(),
    readBrief: vi.fn<Connection['readBrief']>().mockResolvedValue({
      rev: 1, focus: ['structure'], style: '暖色', structure: '先慢后快', narrative: '回家', cast: '旅人', replacements: '',
    }),
    saveBrief: vi.fn<Connection['saveBrief']>(),
    list: async () => ({ videos: [{ id: mediaId, title: '视频' }], documents: [{ id: 'd', title: '分镜' }], bindings: [binding], models }),
    read: vi.fn<Connection['read']>().mockResolvedValue({
      shots: [{ id: 'R2', startMs: 4250, endMs: 5300, action: '推近' }], limitations: [],
    }),
    readEditor: vi.fn<Connection['readEditor']>().mockResolvedValue({ source: 'document', version: 3, documentId: DocumentIdSchema.parse(id),
      shots: [{ shotId: ShotIdSchema.parse('R2'), startMs: 4250, endMs: 5300, action: '推近', framing: '', camera: '', transition: '', refs: [], frameMs: [], limitations: [], videoPrompt: '手动改稿' }] }),
    compare: vi.fn<Connection['compare']>(), save: vi.fn<Connection['save']>(),
    cancel: vi.fn(async () => {}),
    openModelPrice: vi.fn(),
  } satisfies Connection
  const actions: PanelActions = {
    canvases: async () => [{ id, sessionId: session, title: '我的画布', createdAt: 0, updatedAt: 0 }],
    connect: async () => api,
    reset: listener => { reset = listener; return () => true },
  }
  const panel = <ReferencePanel t={locale.bind('huaReference')} actions={actions} target={{ id: 'ref', session, drafts: new Map() }} />
  return { panel, api, reconnect: () => { act(() => { reset() }) } }
}

it('关闭只释放主会话引用，重连后重读同一绑定，明确取消才停止最新作业', async () => {
  const { panel, api, reconnect } = fixture()
  const run = { id: 'run', state: 'running' as const, done: 1, total: 3, seq: 2, unknownSpend: false }
  api.read.mockResolvedValue({ run, limitations: [], shots: [] })
  const first = render(panel)
  await first.findByText(/1\/3 批/)
  expect(first.queryByText(zh.reference_sample)).toBeNull()
  expect(first.queryByLabelText(/起点/)).toBeNull()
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

it('从原会话直接打开，修改复刻范围和四项摘要，点击镜号展开原片并定位', async () => {
  const { panel, api } = fixture()
  const view = render(panel)
  const video = await view.findByLabelText(zh.preview) as HTMLVideoElement
  vi.spyOn(video, 'pause').mockImplementation(() => {})
  const play = vi.spyOn(video, 'play').mockResolvedValue(undefined)
  fireEvent.click(view.getByText(zh.collapse))
  expect(video.hidden).toBe(true)
  fireEvent.click(await view.findByLabelText('播放第 1 镜'))
  expect(video.hidden).toBe(false)
  expect(video.currentTime).toBe(4.25)
  expect(play).toHaveBeenCalledOnce()
  expect(view.queryByRole('combobox')).toBeNull()
  fireEvent.click(view.getByRole('button', { name: zh.cast }))
  for (const key of ['cast', 'narrative', 'structure', 'style', 'replacements'] as const) {
    fireEvent.change(view.getByLabelText(zh[key]), { target: { value: zh[key] + '修改' } })
  }
  api.saveBrief.mockImplementation(async (_, input) => ({ ...await api.readBrief('ref'), ...input, rev: 2 }))
  fireEvent.click(view.getByText(zh.saveBrief))
  await view.findByText(zh.saved)
  expect(api.saveBrief).toHaveBeenCalledWith('ref', {
    rev: 1, focus: ['structure', 'cast'], style: '画面风格修改', structure: '结构与节奏修改',
    narrative: '叙事修改', cast: '出场修改', replacements: '出场替换修改',
  })
})

it('相同绑定版本重拆后保留风格草稿，核对后仅向新候选提交风格', async () => {
  const { panel, api } = fixture()
  const first = { ...await api.readBrief('ref'), candidateId: 'A' }
  const latest = { ...first, candidateId: 'B', structure: '快切', narrative: '离开', cast: '船长' }
  api.readBrief.mockResolvedValue(first)
  const view = render(panel)
  fireEvent.change(await view.findByLabelText(zh.style), { target: { value: '冷色' } })
  api.readBrief.mockResolvedValue(latest)
  api.saveBrief.mockRejectedValueOnce(new Error('HUA_DOC_VERSION_CONFLICT'))
    .mockResolvedValue({ ...latest, rev: 2, style: '冷色' })
  fireEvent.click(view.getByText(zh.saveBrief))
  fireEvent.click(await view.findByText(zh.keepChanges))
  expect(view.getByDisplayValue('冷色')).toBeTruthy()
  expect(view.getByDisplayValue('快切')).toBeTruthy()
  fireEvent.click(view.getByText(zh.saveBrief))
  await view.findByText(zh.saved)
  expect(api.saveBrief.mock.calls).toEqual(['A', 'B'].map(candidateId => ['ref', { rev: 1, candidateId, style: '冷色' }]))
})

it('摘要冲突时保留本地和最新内容，核对后可重新读取', async () => {
  const { panel, api } = fixture()
  const view = render(panel)
  fireEvent.change(await view.findByLabelText(zh.style), { target: { value: '冷色' } })
  api.readBrief.mockResolvedValue({ ...await api.readBrief('ref'), rev: 2, style: '暖橙' })
  api.saveBrief.mockRejectedValue(new Error('HUA_DOC_VERSION_CONFLICT'))
  fireEvent.click(view.getByText(zh.saveBrief))
  await view.findByText(zh.briefError)
  expect(view.getByText(/画面风格 · 冷色/)).toBeTruthy()
  expect(view.getByText(/画面风格 · 暖橙/)).toBeTruthy()
  fireEvent.click(view.getByText(zh.reload))
  expect(view.getByDisplayValue('暖橙')).toBeTruthy()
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

it('一次点击只编译选中的已存手改，不携带原片或抽帧', async () => {
  const { panel, api } = fixture()
  const base = await api.readEditor('ref')
  const shot = { ...base.shots[0]!, imagePrompt: '晨光', frameMs: [4400] }
  api.readEditor.mockResolvedValue({ ...base, shots: [shot, { ...shot, shotId: ShotIdSchema.parse('R3') }] })
  const usage = { amount: 2, currency: 'CNY', metrics: {} }
  api.compile.mockResolvedValue({
    status: 'succeeded', runId: brandString<ChainRunId>('run'), receipts: [], diagnostics: [], usage,
    candidate: { chain: 'shots_compile', graph: { items: [{
      identity: { kind: 'shot', documentId: base.documentId, shotId: shot.shotId }, inputFingerprint: 'a'.repeat(64), nodes: [], edges: [],
      report: { adjustments: [], blockedRefs: [], issues: [{ severity: 'error', code: 'automatic_duration_required', message: 'R2' }] },
    }] } },
  })
  const view = render(panel)
  fireEvent.click(await view.findByText('镜头 1', { selector: 'button[aria-pressed]' }))
  fireEvent.change(view.getByLabelText(zh.videoModel), { target: { value: 'video' } })
  fireEvent.change(view.getByLabelText(zh.imageModel), { target: { value: 'image' } })
  expect(api.compile).not.toHaveBeenCalled()
  fireEvent.change(view.getByLabelText(zh.videoModel), { target: { value: 'video2' } })
  fireEvent.click(view.getByText(zh.startCompile))
  expect(api.compile).toHaveBeenCalledOnce()
  await view.findByText(zh.shotAuto)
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
  fireEvent.click(view.getByText(zh.refresh))
  await view.findByText(zh.cancel)
  api.read.mockResolvedValue({ run: { ...run, id: 'B' }, shots: [], limitations: [] })
  api.readEditor.mockResolvedValue({ ...base, source: 'candidate', runId: brandString<Run>('B'), shots: [b] })
  fireEvent.click(view.getByText(zh.refresh))
  await view.findByDisplayValue('新候选')
  await act(async () => { late.resolve(old) })
  expect(view.queryByText(zh.save)).toBeNull()
  expect(view.queryByText(/手动改稿/)).toBeNull()
  api.compare.mockResolvedValue({ shots: [b], changes: [{ shotId: b.shotId, after: b }] })
  api.save.mockResolvedValue(4)
  fireEvent.click(view.getByText(zh.changes))
  await view.findByText(/视频提示词 · 新候选/)
  fireEvent.click(view.getByText(zh.save))
  fireEvent.click(await view.findByText('镜头 1', { selector: 'button[aria-pressed]' }))
  const edits = [{ kind: 'adopt', runId: 'B', shotId: 'R3' }]
  expect(api.compare).toHaveBeenLastCalledWith('ref', 3, edits)
  expect(api.save).toHaveBeenCalledWith('ref', 3, edits)
  fireEvent.change(view.getByLabelText(zh.videoModel), { target: { value: 'video' } })
  fireEvent.click(view.getByText(zh.startCompile))
  expect(api.compile.mock.calls[0]![0].intent).toMatchObject({
    storyboard: { version: 4 }, shotIds: ['R3'], edits: [{ shotId: 'R3', body: '新候选' }],
  })
})

it('原卡重开时显示最新取消状态和上次成功的可编辑分镜，不重复展示预览', async () => {
  const { panel, api } = fixture()
  const base = await api.readEditor('ref')
  api.read.mockResolvedValue({
    run: { id: 'B', state: 'cancelled', done: 0, total: 2, seq: 2, unknownSpend: false },
    shots: [{ id: 'R2', startMs: 4250, endMs: 5300, action: '推近' }], limitations: [],
  })
  api.readBrief.mockResolvedValue({ ...await api.readBrief('ref'), candidateId: 'A' })
  api.readEditor.mockResolvedValue({ ...base, source: 'candidate', runId: brandString<NonNullable<typeof base.runId>>('A') })
  const view = render(panel)
  await view.findByText(zh.candidate)
  expect(view.getByText(/已取消 · 0\/2 批/)).toBeTruthy()
  expect(view.getByDisplayValue('手动改稿')).toBeTruthy()
  expect(view.queryByText('镜头 1 · 4.25–5.3s')).toBeNull()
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
  const play = vi.spyOn(video, 'play').mockResolvedValue(undefined)
  fireEvent.click(view.getByText('镜头 1 · 4.25–5.3s'))
  expect(play).toHaveBeenCalledOnce()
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

it.each([false, true])('参考片整批就近调整混合时长，重验后再单独插入，其他阻塞为 %s', async blocked => {
  const { panel, api } = fixture()
  const base = await api.readEditor('ref')
  const shots = [2, 3, 6].map((_, i) => ({ ...base.shots[0]!, shotId: ShotIdSchema.parse('R' + String(i + 1)) }))
  api.readEditor.mockResolvedValue({ ...base, shots })
  const runId = brandString<ChainRunId>('run')
  function result(adjusted: boolean): Awaited<ReturnType<Connection['adjustDurations']>> {
    return {
      status: 'succeeded', runId, receipts: [], diagnostics: [], usage: { amount: 0, currency: 'CNY', metrics: {} },
      candidate: { chain: 'shots_compile', graph: { items: shots.map(({ shotId }, i) => {
        const before = [2, 3, 6][i]!
        return {
          identity: { kind: 'shot', documentId: base.documentId, shotId }, inputFingerprint: 'a'.repeat(64), edges: [],
          nodes: [{ key: PlanNodeKeySchema.parse(shotId + '-video'), nodeType: 'video_generation', title: '渡口',
            prompt: '雨夜推近', model: ModelKeySchema.parse('video'), params: {}, bindings: [] }],
          report: {
            mode: 'text_to_video', durationSeconds: Math.max(4, before),
            availableDurationSeconds: i === 2 ? Array.from({ length: 12 }, (_, n) => n + 4) : [4, 6, 8],
            adjustments: adjusted || before >= 4 ? [] : [{ code: 'duration_clamped', before, after: 4 }],
            issues: blocked && i === 2 ? [{ severity: 'error', code: 'missing_first_frame_model' }] : [], blockedRefs: [],
          },
        }
      }) } },
    }
  }
  api.compile.mockResolvedValue(result(false))
  api.adjustDurations.mockResolvedValue(result(true))
  api.insert.mockResolvedValue({ canvasId: api.canvasId, orphanNodeIds: [], seq: 5, items: [] })
  const view = render(panel)
  for (const index of shots.keys()) fireEvent.click(await view.findByText('镜头 ' + String(index + 1), { selector: 'button[aria-pressed]' }))
  fireEvent.change(view.getByLabelText(zh.videoModel), { target: { value: 'video' } })
  fireEvent.click(view.getByText(zh.startCompile))
  await view.findByText(zh.adjustDurations)
  api.readPlan.mockResolvedValue(result(false))
  fireEvent.click(view.getByText(zh.refresh))
  await waitFor(() => { expect(api.readPlan).toHaveBeenCalledExactlyOnceWith(runId) })
  const adjust = await view.findByText(zh.adjustDurations)
  expect(api.compile).toHaveBeenCalledOnce()
  expect(view.getByText(zh.insert).matches(':disabled')).toBe(true)
  expect(view.getByText(/镜头 1 · 渡口 · 文字生成视频 · 时长需要调整/)).toBeTruthy()
  expect(view.getByText(/要求 6 秒 · 可选 4–15 秒/)).toBeTruthy()
  expect(view.container.textContent?.includes(zh.shotFrame)).toBe(blocked)
  expect(view.container.textContent).not.toMatch(/duration_clamped|text_to_video|missing_first_frame_model|阻塞/)
  expect(view.getByText(/要求 2 秒 · 可选 4、6、8 秒 · 最近可用 4 秒/)).toBeTruthy()
  expect(view.getByText(/要求 3 秒 · 可选 4、6、8 秒 · 最近可用 4 秒/)).toBeTruthy()
  fireEvent.click(adjust)
  await waitFor(() => { expect(view.queryByText(zh.adjustDurations)).toBeNull() })
  expect(api.adjustDurations).toHaveBeenCalledExactlyOnceWith(runId)
  api.readPlan.mockResolvedValue(result(true))
  fireEvent.click(view.getByText(zh.refresh))
  await waitFor(() => { expect(api.readPlan).toHaveBeenCalledTimes(2) })
  await view.findByText(/要求 6 秒/)
  expect(view.getAllByText(/要求 4 秒/)).toHaveLength(2)
  expect(view.getByText(/要求 6 秒/)).toBeTruthy()
  expect(api.insert).not.toHaveBeenCalled()
  expect(view.getByText(zh.insert).matches(':disabled')).toBe(blocked)
  if (!blocked) {
    fireEvent.click(view.getByText(zh.insert))
    await view.findByText(zh.inserted)
    expect(api.insert).toHaveBeenCalledExactlyOnceWith(runId)
  }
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
  fireEvent.click(await view.findByText('镜头 1', { selector: 'button[aria-pressed]' }))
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
  fireEvent.click(view.getByText('镜头 1 · ' + zh.goCanvas))
  expect(api.preview).toHaveBeenCalledWith(mode === 'group' ? groupId : nodeId)
})
