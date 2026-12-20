// @vitest-environment jsdom
import { newCanvasId, newMediaObjectId, newProjectId } from '@hua/ids'
import type { ComposeDraft, ComposeReply } from '@hua/compose/types'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ComposeEditor } from '../src/client/ComposeEditor.tsx'
import { zh } from '../src/client/locales.ts'
import type { ComposeActions } from '../src/client/queries.ts'

afterEach(cleanup)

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
    plan, create: vi.fn(),
    validate: async () => ({ kind: 'invalid', issues: [
      { section: 'clips', index: 0, code: 'outMs' }, { section: 'clips', index: 1, code: 'mediaId' },
    ] }),
  }
  render(<ComposeEditor actions={actions} scope={scope} t={key => zh[key]} />)
  expect(screen.getByText(zh.composeEmpty)).toBeTruthy()
  click(zh.composeLoad)
  expect((await screen.findByRole('alert')).textContent).toContain('镜头 2')
  expect(plan).toHaveBeenCalledWith(scope)
  click(zh.composeLoad)
  await screen.findByText(zh.composeCheck)
  click(zh.composeCheck)
  await screen.findByText(/outMs/)
  const clips = screen.getAllByRole('group', { name: /^镜头/ })
  expect(clips.map(row => within(row).getByRole('alert').textContent)).toEqual(['请检查此项 · outMs', '请检查此项 · mediaId'])
  expect(button(zh.composeCreate).disabled).toBe(true)
})

it('编辑使估算失效，校验中禁止提交，已提交快照只能复制后修改', async () => {
  const pending = Promise.withResolvers<ComposeReply>()
  const create = vi.fn<ComposeActions['create']>().mockResolvedValue({ kind: 'submitted', taskId: 'receipt' })
  const actions: ComposeActions = {
    plan: async () => ({ kind: 'planned', draft }), create,
    validate: vi.fn(() => pending.promise),
  }
  render(<ComposeEditor actions={actions} scope={scope} t={key => zh[key]} />)
  click(zh.composeLoad)
  await screen.findByText(zh.composeCheck)
  fireEvent.click(screen.getAllByText(zh.composeDown)[0]!)
  fireEvent.click(screen.getAllByLabelText(zh.composeMute)[0]!)
  const change = (label: string, value: string) => fireEvent.change(screen.getAllByLabelText(label)[0]!, { target: { value } })
  change(zh.composeIn, '200')
  change(zh.composeFade, '800')
  change(zh.composeSize, '1080x1920')
  click('+ 配乐')
  const audio = newMediaObjectId()
  change(zh.composeMedia, audio)
  click('+ 字幕')
  change(zh.composeText, '第一行\n第二行')
  click(zh.composeCheck)
  expect(button(zh.composeCreate).disabled).toBe(true)
  click(zh.composeCreate)
  expect(create).not.toHaveBeenCalled()
  pending.resolve({ kind: 'validated', durationMs: 7000, requiredBytes: 1024 })
  await screen.findByText(/7000 ms/)
  change(zh.composeGain, '0.5')
  expect(button(zh.composeCreate).disabled).toBe(true)
  click(zh.composeCheck)
  await screen.findByText(/7000 ms/)
  click(zh.composeCreate)
  await screen.findByText(/receipt/)
  expect(screen.getByLabelText(zh.composeText).matches(':disabled')).toBe(true)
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
