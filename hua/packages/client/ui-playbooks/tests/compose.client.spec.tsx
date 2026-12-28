// @vitest-environment jsdom
import { newCanvasId, newMediaObjectId, newProjectId } from '@hua/ids'
import type { ComposeProgress, ComposeDraft, ComposeReply } from '@hua/compose/types'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ComposeEditor } from '../src/client/ComposeEditor.tsx'
import { createComposeSession, createComposeSessions } from '../src/client/composeSession.ts'
import { zh } from '../src/client/locales.ts'
import type { ComposeActions } from '../src/client/queries.ts'

afterEach(cleanup)

const idleTasks = {
  async *watch(_owner: object, signal: AbortSignal) {
    yield []
    await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
  },
  onReset: vi.fn(), cancel: vi.fn(), save: vi.fn(),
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
  const create = vi.fn<ComposeActions['create']>().mockResolvedValue({ kind: 'submitted', taskId: 'receipt' })
  const actions: ComposeActions = {
    ...idleTasks,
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
  const audio = newMediaObjectId()
  change(zh.composeMedia, audio)
  click('+ 字幕')
  change(zh.composeText, '第一行\n第二行')
  expect(button(zh.composeCreate).disabled).toBe(true)
  click(zh.composeCreate)
  expect(create).not.toHaveBeenCalled()
  await waitFor(() => { expect(validate).toHaveBeenCalledOnce() })
  pending.resolve({ kind: 'validated', durationMs: 7000, requiredBytes: 1024 })
  await screen.findByText(/成片时长 7.0 秒/)
  fireEvent.click(screen.getByRole('button', { name: /配乐 1 ·/ }))
  change(zh.composeGain, '0.5')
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
    projectId: scope.projectId,
    draft: {
      ...draft, clips: [{ ...draft.clips[1], inMs: 200, dissolveMs: 800, audio: 'mute' }, draft.clips[0]],
      tracks: [{ mediaId: audio, inMs: 0, outMs: 1000, atMs: 0, gain: 0.5 }],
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
  const running: ComposeProgress = {
    taskId: 'current', statusVersion: 3, status: 'running', stage: 'transcode', completed: 1, total: 2,
  }
  const success: ComposeProgress = {
    ...running, taskId: 'previous', status: 'succeeded', previewUrl: '/hua/media/result',
  }
  let reset = () => {}
  const signals: AbortSignal[] = []
  const cancel = vi.fn<ComposeActions['cancel']>().mockResolvedValue('running')
  const save = vi.fn<ComposeActions['save']>().mockRejectedValueOnce(new Error()).mockResolvedValue('saved')
  const actions: ComposeActions = {
    plan: vi.fn(), create: vi.fn(), validate: vi.fn(), cancel, save,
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
  await screen.findByText(zh.composeSaved)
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
  const session = createComposeSession()
  session.update({ draft, result: { kind: 'submitted', taskId: 'mine' } })
  const save = vi.fn<ComposeActions['save']>().mockResolvedValue('saved')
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
  await screen.findByText(zh.composeSaved)
  expect(save).toHaveBeenCalledWith({ projectId: scope.projectId, taskId: 'mine' })
})
