// @vitest-environment jsdom
import { newCanvasId, newMediaObjectId, newNodeId, newProjectId } from '@hua/ids'
import type { ComposeProgress, ComposeDraft, ComposeReply } from '@hua/compose/types'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ComposeEditor } from '../src/client/ComposeEditor.tsx'
import { createComposeSession, createComposeSessions } from '../src/client/composeSession.ts'
import { zh } from '../src/client/locales.ts'
import type { ComposeActions } from '../src/client/queries.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const idleTasks = {
  audio: async () => ({ items: [], x: 0 }), insertAudio: vi.fn(),
  async *watch(_owner: object, signal: AbortSignal) {
    yield []
    await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
  },
  onReset: vi.fn(), cancel: vi.fn(), save: vi.fn(), exportMaterials: vi.fn(),
}
const scope = { projectId: newProjectId(), canvasId: newCanvasId() }
const draft: ComposeDraft = {
  version: 1,
  clips: [0, 1].map(() => ({ mediaId: newMediaObjectId(), inMs: 0, outMs: 4000, audio: 'keep', dissolveMs: 0 })),
  tracks: [], captions: [], output: { size: '1920x1080', format: 'mp4', fps: 30 },
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const click = (name: string) => fireEvent.click(button(name))

it('从空态载入项目选版并在对应镜头下展示预检错误', async () => {
  const plan = vi.fn<ComposeActions['plan']>()
    .mockResolvedValueOnce({ kind: 'invalid', issues: [{ section: 'clips', index: 1, code: 'missing_output' }] })
    .mockResolvedValue({ kind: 'planned', draft })
  const actions: ComposeActions = {
    ...idleTasks,
    plan, create: vi.fn(),
    validate: async () => ({ kind: 'invalid', issues: [
      { section: 'clips', index: 0, code: 'outMs' }, { section: 'clips', index: 1, code: 'mediaId' },
    ] }),
  }
  render(<ComposeEditor actions={actions} session={createComposeSession()} scope={scope} t={key => zh[key]} />)
  expect(screen.getByText(zh.composeEmpty)).toBeTruthy()
  click(zh.composeLoad)
  expect((await screen.findByRole('alert')).textContent).toContain('片段 2')
  expect(plan).toHaveBeenCalledWith(scope)
  click(zh.composeLoad)
  await screen.findByText(zh.composeBadMedia)
  const clips = screen.getAllByRole('group', { name: /^片段/ })
  expect(clips.map(row => within(row).getByRole('alert').textContent)).toEqual([zh.composeBadRange, zh.composeBadMedia])
  expect(button(zh.composeCreate).disabled).toBe(true)
})

it('编辑使估算失效，校验中禁止提交，已提交快照只能复制后修改', async () => {
  const pending = Promise.withResolvers<ComposeReply>()
  const validate = vi.fn(() => pending.promise)
  const audio = newMediaObjectId()
  const create = vi.fn<ComposeActions['create']>().mockResolvedValue({ kind: 'submitted', taskId: 'receipt' })
  const actions: ComposeActions = {
    ...idleTasks,
    audio: async () => ({ items: [{ mediaId: audio, name: '雨声', source: 'asset', durationMs: 9200, mimeType: 'audio/wav' }], x: 0 }),
    plan: async () => ({ kind: 'planned', draft }), create,
    validate,
  }
  render(<ComposeEditor actions={actions} session={createComposeSession()} scope={scope} t={key => zh[key]} />)
  click(zh.composeLoad)
  const first = await screen.findByRole('group', { name: '片段 1' })
  fireEvent.keyDown(within(first).getByRole('button', { pressed: true }), { key: 'ArrowRight' })
  fireEvent.click(within(first).getByRole('button', { pressed: false }))
  fireEvent.click(screen.getAllByLabelText(zh.composeMute)[0]!)
  const change = (label: string, value: string) => fireEvent.change(screen.getAllByLabelText(label)[0]!, { target: { value } })
  change(zh.composeIn, '0.2')
  change(zh.composeFade, '0.8')
  change(zh.composeSize, '1080x1920')
  click('+ 配乐')
  fireEvent.click(await screen.findByRole('button', { name: '使用 雨声' }))
  click('+ 字幕')
  change(zh.composeText, '第一行\n第二行')
  expect(button(zh.composeCreate).disabled).toBe(true)
  click(zh.composeCreate)
  expect(create).not.toHaveBeenCalled()
  await waitFor(() => { expect(validate).toHaveBeenCalledOnce() })
  pending.resolve({ kind: 'validated', durationMs: 7000, requiredBytes: 1024 })
  await screen.findByText(/成片时长 7.0 秒/)
  fireEvent.click(screen.getByRole('button', { name: /雨声 ·/ }))
  change(zh.composeGain, '50')
  expect(button(zh.composeCreate).disabled).toBe(true)
  await screen.findByText(/成片时长 7.0 秒/)
  fireEvent.click(screen.getByRole('button', { name: /第一行/ }))
  click(zh.composeCreate)
  await screen.findByText(zh.composeCopy)
  expect(screen.queryByText(/receipt|只读/)).toBeNull()
  expect(screen.queryByLabelText(zh.composeText)).toBeNull()
  click(zh.composeCopy)
  change(zh.composeText, '副本')
  expect(button(zh.composeCreate).disabled).toBe(true)
  expect(create).toHaveBeenCalledWith({
    projectId: scope.projectId, canvasId: scope.canvasId,
    draft: {
      ...draft, clips: [{ ...draft.clips[1], inMs: 200, dissolveMs: 800, audio: 'mute' }, draft.clips[0]],
      tracks: [{ mediaId: audio, inMs: 0, outMs: 7000, atMs: 0, gain: 0.5 }],
      captions: [{ startMs: 0, endMs: 1000, text: '第一行\n第二行' }],
      output: { ...draft.output, size: '1080x1920' },
    },
  }, expect.stringMatching(/^[\da-f-]{36}$/))
})

it('独立画布清空入点后重启仍保留两段剪辑和字幕，补齐并重新校验后才能合成', async ({ onTestFinished }) => {
  const canvas = { canvasId: newCanvasId() }
  const validate = vi.fn<ComposeActions['validate']>().mockResolvedValue({
    kind: 'validated', durationMs: 7500, requiredBytes: 1024,
  })
  const actions = { ...idleTasks, plan: vi.fn(), create: vi.fn(), validate }
  const saved = { ...draft, captions: [{ startMs: 100, endMs: 900, text: '开场' }] }
  const session = createComposeSessions(localStorage)(canvas)
  onTestFinished(() => { session.update({ draft: undefined }) })
  session.update({ draft: saved })
  const editor = (current: typeof session) =>
    render(<ComposeEditor actions={actions} session={current} scope={canvas} t={key => zh[key]} />)
  const firstIn = () => screen.getAllByLabelText<HTMLInputElement>(zh.composeIn)[0]!
  const view = editor(session)
  fireEvent.change(firstIn(), { target: { value: '' } })
  view.unmount()

  const restored = createComposeSessions(localStorage)(canvas)
  editor(restored)
  expect(screen.queryByText(zh.composeStorageFailed)).toBeNull()
  expect(firstIn().value).toBe('')
  expect(screen.getByRole('button', { name: /开场/ })).toBeTruthy()
  expect(validate).not.toHaveBeenCalled()
  expect(button(zh.composeCreate).disabled).toBe(true)
  fireEvent.change(firstIn(), { target: { value: '0.5' } })
  expect(button(zh.composeCreate).disabled).toBe(true)
  await screen.findByText(/成片时长 7.5 秒/)
  expect(validate).toHaveBeenCalledWith({
    ...canvas, draft: { ...saved, clips: [{ ...draft.clips[0], inMs: 500 }, draft.clips[1]] },
  })
  expect(button(zh.composeCreate).disabled).toBe(false)
})

it('重连补读并忽略旧进度，失败保留上次预览，卸载只断开订阅', async () => {
  vi.stubGlobal('dshDesktop', {})
  const running: ComposeProgress = {
    taskId: 'current', statusVersion: 3, status: 'running', stage: 'transcode', completed: 1, total: 2,
  }
  const success: ComposeProgress = {
    ...running, taskId: 'previous', status: 'succeeded', previewUrl: '/hua/media/result',
  }
  let reset = () => {}
  const signals: AbortSignal[] = []
  const cancel = vi.fn<ComposeActions['cancel']>().mockResolvedValue('running')
  const save = vi.fn<ComposeActions['save']>().mockRejectedValueOnce(new Error()).mockResolvedValue({ kind: 'saved', fileName: '雨夜 (1).mp4' })
  const actions: ComposeActions = {
    ...idleTasks, plan: vi.fn(), create: vi.fn(), validate: vi.fn(), cancel, save,
    onReset(listener) { reset = listener; return () => { reset = () => {} } },
    async *watch(id, signal) {
      expect(id).toEqual({ projectId: scope.projectId })
      signals.push(signal)
      if (signals.length === 1) {
        yield [running, success]
        yield [{ ...running, statusVersion: 2, completed: 0 }, success]
      } else {
        yield [{ ...running, statusVersion: 4, status: 'failed', errorCode: 'HUA_COMPOSE_TIMEOUT' }]
      }
      await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    },
  }
  const view = render(<ComposeEditor actions={actions} session={createComposeSession()} scope={scope} t={key => zh[key]} />)
  await screen.findByText('转码 1/2')
  const player = screen.getByLabelText(zh.composePreview, { selector: 'video' })
  expect(player.getAttribute('src')).toBe(success.previewUrl)
  click(zh.cancel)
  expect(cancel).toHaveBeenCalledWith({ projectId: scope.projectId, taskId: running.taskId })
  expect(button(zh.composeCancelling).disabled).toBe(true)
  act(() => { reset() })
  await screen.findByText(zh.composeRetryTask)
  expect(signals[0]?.aborted).toBe(true)
  expect(screen.getByLabelText(zh.composePreview, { selector: 'video' })).toBe(player)
  click(zh.composeSave)
  await screen.findByText(zh.composeSaveFailed)
  click(zh.composeSave)
  await screen.findByText(zh.composeSaved + ' 雨夜 (1).mp4')
  expect(save).toHaveBeenCalledWith({ projectId: scope.projectId, taskId: success.taskId })
  view.unmount()
  expect(signals[1]?.aborted).toBe(true)
  expect(cancel).toHaveBeenCalledTimes(1)
})

it('运行中关闭面板只释放订阅，不请求取消', async () => {
  const cancel = vi.fn()
  const closed = vi.fn()
  const actions: ComposeActions = {
    ...idleTasks, plan: vi.fn(), create: vi.fn(), validate: vi.fn(), cancel,
    async *watch(_id, signal) {
      signal.addEventListener('abort', closed, { once: true })
      yield [{ taskId: 'running', statusVersion: 1, status: 'running', stage: 'mix', completed: 0, total: 1 }]
      await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    },
  }
  const view = render(<ComposeEditor actions={actions} session={createComposeSession()} scope={scope} t={key => zh[key]} />)
  await screen.findByText('混音 0/1')
  view.unmount()
  expect(closed).toHaveBeenCalledOnce()
  expect(cancel).not.toHaveBeenCalled()
})

it('快速编辑后忽略旧预检结果，过期错误不会覆盖新的估算', async () => {
  const old = Promise.withResolvers<ComposeReply>()
  const validate = vi.fn<ComposeActions['validate']>().mockReturnValueOnce(old.promise)
    .mockResolvedValue({ kind: 'validated', durationMs: 7800, requiredBytes: 1024 })
  const session = createComposeSession()
  session.update({ draft })
  render(<ComposeEditor actions={{ ...idleTasks, plan: vi.fn(), create: vi.fn(), validate }}
    session={session} scope={scope} t={key => zh[key]} />)
  await waitFor(() => { expect(validate).toHaveBeenCalledOnce() })
  fireEvent.change(screen.getByLabelText(zh.composeIn), { target: { value: '0.2' } })
  await screen.findByText(/成片时长 7.8 秒/)
  await act(async () => {
    old.resolve({ kind: 'invalid', issues: [{ section: 'clips', index: 0, code: 'outMs' }] })
    await old.promise
  })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(button(zh.composeCreate).disabled).toBe(false)
})

it('旧版毫秒草稿保留原精度，裁剪终点按十分之一秒调整且不越过原件', () => {
  const session = createComposeSession()
  const original = draft.clips[0]!
  session.update({ draft: { ...draft, clips: [{ ...original, inMs: 235 }] } })
  render(<ComposeEditor actions={{ ...idleTasks, plan: vi.fn(), create: vi.fn(), validate: vi.fn() }}
    sources={{ kind: 'planned', draft }} session={session} scope={scope} t={key => zh[key]} />)
  fireEvent.click(screen.getByLabelText(zh.composeMute))
  const end = button(zh.composeTrimEnd)
  fireEvent.keyDown(end, { key: 'ArrowLeft' })
  expect(session.read().draft?.clips[0]).toMatchObject({ inMs: 235, outMs: 3900, audio: 'mute' })
  fireEvent.keyDown(end, { key: 'ArrowRight' })
  fireEvent.keyDown(end, { key: 'ArrowRight' })
  expect(session.read().draft?.clips[0]?.outMs).toBe(4000)
})

it('同一项目有多份成片时优先预览并保存当前画布提交的版本', async () => {
  vi.stubGlobal('dshDesktop', {})
  const session = createComposeSession()
  session.update({ draft, result: { kind: 'submitted', taskId: 'mine' } })
  const save = vi.fn<ComposeActions['save']>().mockResolvedValue({ kind: 'saved', fileName: '雨夜 (1).mp4' })
  const actions: ComposeActions = {
    ...idleTasks, plan: vi.fn(), create: vi.fn(), validate: vi.fn(), save,
    async *watch(_owner, signal) {
      yield ['other', 'mine'].map((taskId): ComposeProgress => ({
        taskId, statusVersion: 1, status: 'succeeded', stage: 'import', completed: 1, total: 1,
        previewUrl: '/hua/media/' + taskId,
      }))
      await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    },
  }
  render(<ComposeEditor actions={actions} session={session} scope={scope} t={key => zh[key]} />)
  expect((await screen.findByLabelText(zh.composePreview)).getAttribute('src')).toBe('/hua/media/mine')
  click(zh.composeSave)
  await screen.findByText(zh.composeSaved + ' 雨夜 (1).mp4')
  expect(save).toHaveBeenCalledWith({ projectId: scope.projectId, taskId: 'mine' })
})

it('恢复旧配乐，列表、原件和上传失败时保留草稿，可换成较短的素材库声音', async () => {
  const canvas = { canvasId: newCanvasId() }
  const missing = newMediaObjectId()
  const asset = newMediaObjectId()
  const original = { ...draft, tracks: [{ mediaId: missing, inMs: 125, outMs: 2400, atMs: 300, gain: 0.63 }] }
  createComposeSessions(localStorage)(canvas).update({ draft: original })
  const session = createComposeSessions(localStorage)(canvas)
  const audio = vi.fn<ComposeActions['audio']>().mockRejectedValueOnce(new Error()).mockRejectedValueOnce(new Error())
    .mockResolvedValue({ items: [
      { mediaId: missing, source: 'canvas', name: '旧录音', durationMs: 0, mimeType: '' },
      { mediaId: asset, source: 'asset', name: '小雨', durationMs: 1427, mimeType: 'audio/wav' },
    ], x: 430 })
  const insertAudio = vi.fn<ComposeActions['insertAudio']>().mockRejectedValueOnce(new Error()).mockResolvedValue(undefined)
  const actions: ComposeActions = { ...idleTasks, audio, insertAudio, plan: vi.fn(), create: vi.fn(),
    validate: async () => ({ kind: 'invalid', issues: [{ section: 'tracks', index: 0, code: 'HUA_COMPOSE_MEDIA_UNAVAILABLE' }] }) }
  render(<ComposeEditor actions={actions} session={session} scope={canvas} t={key => zh[key]} />)
  fireEvent.click(screen.getByRole('button', { name: /配乐 1 ·/ }))
  await screen.findByText(zh.composeBadMusic)
  expect(screen.getByDisplayValue('63')).toBeTruthy()
  click(zh.composeReplace)
  await screen.findByText(zh.composeAudioLoad)
  click(zh.retry)
  await screen.findByText(zh.composeFromAssets)
  expect(button('使用 旧录音').disabled).toBe(true)
  expect(screen.getByLabelText('小雨').getAttribute('src')).toBe('/hua/media/' + asset)
  click('使用 小雨')
  await screen.findByText(zh.composeAudioSave)
  expect(session.read().draft).toEqual(original)
  click('使用 小雨')
  await screen.findByText('小雨', { exact: true })
  expect(insertAudio).toHaveBeenCalledWith(canvas.canvasId, {
    name: '小雨', mediaObjectId: asset, durationMs: 1427, mimeType: 'audio/wav', kind: 'audio',
  }, 430)
  expect(session.read().draft).toEqual({ ...draft, tracks: [{ mediaId: asset, inMs: 0, outMs: 1427, atMs: 0, gain: 0.63 }] })
})

it('拒绝不支持的格式、超大文件和伪装音频，取消不插入空轨道', async () => {
  const session = createComposeSession()
  session.update({ draft })
  const insertAudio = vi.fn()
  const actions = { ...idleTasks, insertAudio, plan: vi.fn(), create: vi.fn(),
    validate: vi.fn().mockResolvedValue({ kind: 'validated', durationMs: 8000, requiredBytes: 1024 }) }
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 415 }))
    .mockResolvedValueOnce(Response.json({ code: 'HUA_MEDIA_TOO_LARGE' }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ mediaObjectId: newMediaObjectId(), kind: 'video', mimeType: 'video/mp4', durationMs: 1234 }))
  vi.stubGlobal('fetch', fetch)
  try {
    render(<ComposeEditor actions={actions} session={session} scope={scope} t={key => zh[key]} />)
    click('+ 配乐')
    await screen.findByText(zh.composeNoAudio)
    const change = (name: string) => fireEvent.change(screen.getByLabelText(zh.composeUpload), {
      target: { files: [new File(['bytes'], name)] },
    })
    change('draft.txt')
    await screen.findByText(zh.composeAudioFormat)
    expect(fetch).not.toHaveBeenCalled()
    change('unsupported.wav')
    await screen.findByText(zh.composeAudioFormat)
    change('long.wav')
    await screen.findByText(zh.composeAudioLarge)
    change('video.m4a')
    await screen.findByText(zh.composeAudioFormat)
    click(zh.cancel)
    expect(session.read().draft).toBe(draft)
    expect(insertAudio).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('选片器与时间线对同名镜头显示一致序号，重启后不改动用户已排好的时间线', async ({ onTestFinished }) => {
  const canvas = { canvasId: newCanvasId() }
  const sources: Extract<ComposeReply, { kind: 'planned' }> = {
    kind: 'planned',
    draft,
    titles: ['生成视频', '生成视频'],
  }
  const validate = vi.fn<ComposeActions['validate']>().mockResolvedValue({
    kind: 'validated', durationMs: 8000, requiredBytes: 1024,
  })
  const actions: ComposeActions = { ...idleTasks, plan: vi.fn(), create: vi.fn(), validate }
  const sessions = createComposeSessions(localStorage)
  const session = sessions(canvas)
  onTestFinished(() => { session.update({ draft: undefined }) })

  const view = render(<ComposeEditor actions={actions} session={session} scope={canvas} sources={sources} t={key => zh[key]} />)
  expect(screen.getAllByRole('checkbox').map(box => box.closest('label')?.querySelector('strong')?.textContent)).toEqual([
    '生成视频 1',
    '生成视频 2',
  ])
  click(zh.composeAll)
  const timelineTitles = () =>
    screen.getAllByRole('group', { name: /^片段/ }).map(row => row.querySelector('strong')?.textContent)
  expect(timelineTitles()).toEqual(['生成视频 1', '生成视频 2'])

  // 用户手动把「生成视频 2」调到第一段，关闭重启并更新画布来源后，时间线顺序与序号映射保持不变。
  const firstClip = within(screen.getByRole('group', { name: '片段 1' })).getByRole('button', { pressed: true })
  fireEvent.keyDown(firstClip, { key: 'ArrowRight' })
  expect(timelineTitles()).toEqual(['生成视频 2', '生成视频 1'])
  view.unmount()

  const restored = createComposeSessions(localStorage)(canvas)
  render(<ComposeEditor actions={actions} session={restored} scope={canvas} sources={sources} t={key => zh[key]} />)
  expect(timelineTitles()).toEqual(['生成视频 2', '生成视频 1'])
})

it('桌面成片页可从草稿与已完成任务导出剪辑素材，并在未接入剪映扩展时提示素材包与手册步骤', async () => {
  vi.stubGlobal('dshDesktop', {})
  const exportMaterials = vi.fn<ComposeActions['exportMaterials']>()
    .mockRejectedValueOnce(new Error('disk error'))
    .mockResolvedValue({ kind: 'saved', totalItems: 3, hasSubtitles: true, jianyingConnected: false })
  const validate = vi.fn<ComposeActions['validate']>().mockResolvedValue({
    kind: 'validated', durationMs: 8000, requiredBytes: 1024,
  })
  const session = createComposeSession()
  session.update({ draft })
  const actions: ComposeActions = {
    ...idleTasks,
    exportMaterials,
    plan: vi.fn(),
    create: vi.fn(),
    validate,
    async *watch(_id, signal) {
      yield [{ taskId: 'done-1', statusVersion: 2, status: 'succeeded', stage: 'import', completed: 1, total: 1, previewUrl: '/hua/media/final' }]
      await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    },
  }
  const view = render(<ComposeEditor actions={actions} session={session} scope={scope}
    sources={{ kind: 'planned', draft, jianyingConnected: false }} t={key => zh[key]} />)
  await screen.findByText(/成片时长 8\.0 秒/)
  click(zh.composeExportMaterials)
  await screen.findByText(zh.composeMaterialsFailed)
  click(zh.composeExportMaterials)
  await screen.findByText(zh.composeMaterialsSaved)
  expect(screen.getByText(zh.composeMaterialsHint)).toBeTruthy()
  expect(exportMaterials).toHaveBeenLastCalledWith({ projectId: scope.projectId, canvasId: scope.canvasId, draft })

  view.unmount()
  const emptySession = createComposeSession()
  render(<ComposeEditor actions={actions} session={emptySession} scope={scope}
    sources={{ kind: 'planned', draft, jianyingConnected: false }} t={key => zh[key]} />)
  await screen.findByLabelText(zh.composePreview, { selector: 'video' })
  expect(screen.getByText(zh.composeMaterialsHint)).toBeTruthy()
  click(zh.composeExportMaterials)
  await screen.findByText(zh.composeMaterialsSaved)
  expect(exportMaterials).toHaveBeenLastCalledWith({ projectId: scope.projectId, taskId: 'done-1' })
})

it('单选共享媒体的副本、倒序添加及删除后，重开保留原节点和选片序号', async ({ onTestFinished }) => {
  const canvas = { canvasId: newCanvasId() }
  const nodes = [newNodeId(), newNodeId()]
  const sources = {
    kind: 'planned' as const, titles: ['镜头', '镜头'],
    draft: { ...draft, clips: nodes.map(nodeId => ({ ...draft.clips[0]!, nodeId })) },
  }
  const actions: ComposeActions = { ...idleTasks, plan: vi.fn(), create: vi.fn(), validate: vi.fn() }
  const session = createComposeSessions(localStorage)(canvas)
  onTestFinished(() => { session.update({ draft: undefined }) })
  const view = render(<ComposeEditor actions={actions} session={session} scope={canvas} sources={sources} t={key => zh[key]} />)
  const titles = () => screen.getAllByRole('group', { name: /^片段/ }).map(row => row.querySelector('strong')?.textContent)
  const choice = screen.getAllByRole('checkbox')[1]!
  const cover = choice.closest('label')!.querySelector('img')!
  expect(cover.src).toContain('?v=poster')
  fireEvent.error(cover)
  expect(choice.closest('label')?.querySelector('[data-video-poster="waiting"]')).toBeTruthy()
  fireEvent.click(choice)
  click(zh.composeAdd + ' (1)')
  expect(titles()).toEqual(['镜头 2'])
  const timeline = screen.getByRole('group', { name: '片段 1' })
  const frame = timeline.querySelector('img')!
  expect(frame.src).toBe(cover.src)
  fireEvent.error(frame)
  expect(timeline.querySelector('[data-video-poster="waiting"]')).toBeTruthy()
  click(zh.composeAdd)
  fireEvent.click(screen.getAllByRole('checkbox')[0]!)
  click(zh.composeAdd + ' (1)')
  expect(titles()).toEqual(['镜头 2', '镜头 1'])
  fireEvent.keyDown(within(screen.getByRole('group', { name: '片段 2' })).getByRole('button', { pressed: true }), { key: 'ArrowLeft' })
  expect(titles()).toEqual(['镜头 1', '镜头 2'])
  click(zh.composeRemove)
  expect(titles()).toEqual(['镜头 2'])
  view.unmount()
  const restored = createComposeSessions(localStorage)(canvas)
  render(<ComposeEditor actions={actions} session={restored} scope={canvas} t={key => zh[key]} />)
  expect(titles()).toEqual(['镜头 2'])
  expect(restored.read().draft?.clips).toMatchObject([{ nodeId: nodes[1], title: '镜头 2' }])
})

it('换序、再次导出和提交后忽略旧导出的成功、异常、取消及预检错误', async () => {
  vi.stubGlobal('dshDesktop', {})
  type Outcome = Awaited<ReturnType<ComposeActions['exportMaterials']>>
  const first = Promise.withResolvers<Outcome>()
  const second = Promise.withResolvers<Outcome>()
  const third = Promise.withResolvers<Outcome>()
  const fourth = Promise.withResolvers<Outcome>()
  const exportMaterials = vi.fn<ComposeActions['exportMaterials']>()
    .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    .mockReturnValueOnce(third.promise).mockReturnValueOnce(fourth.promise)
    .mockResolvedValueOnce({ kind: 'cancelled' })
    .mockResolvedValueOnce({ kind: 'saved', totalItems: 2, hasSubtitles: false, jianyingConnected: false })
  const session = createComposeSession()
  session.update({ draft })
  const actions: ComposeActions = {
    ...idleTasks, exportMaterials, plan: vi.fn(),
    validate: async () => ({ kind: 'validated', durationMs: 8000, requiredBytes: 1024 }),
    create: async () => ({ kind: 'submitted', taskId: 'new-task' }),
  }
  render(<ComposeEditor actions={actions} session={session} scope={scope} t={key => zh[key]} />)
  const start = async () => {
    await waitFor(() => { expect(button(zh.composeExportMaterials).disabled).toBe(false) })
    click(zh.composeExportMaterials)
  }
  const reorder = () => {
    const row = screen.getByRole('group', { name: '片段 1' })
    fireEvent.keyDown(within(row).getByRole('button', { pressed: true }), { key: 'ArrowRight' })
    fireEvent.click(within(row).getByRole('button', { pressed: false }))
  }
  await start()
  reorder()
  await start()
  await act(async () => { first.resolve({ kind: 'saved', totalItems: 2, hasSubtitles: false, jianyingConnected: true }) })
  expect(screen.queryByText(zh.composeMaterialsSaved)).toBeNull()
  expect(button(zh.composeExportingMaterials).disabled).toBe(true)
  reorder()
  await start()
  reorder()
  await start()
  click(zh.composeCreate)
  await screen.findByText(zh.composeCopy)
  await act(async () => {
    second.reject(new Error('offline'))
    third.resolve({ kind: 'cancelled' })
    fourth.resolve({ kind: 'invalid', issues: [] })
  })
  expect(session.read().result).toEqual({ kind: 'submitted', taskId: 'new-task' })
  click(zh.composeCopy)
  await start()
  await start()
  await screen.findByText(zh.composeMaterialsSaved)
  expect(screen.getByText(zh.composeMaterialsHint)).toBeTruthy()
  expect(exportMaterials).toHaveBeenCalledTimes(6)
})
