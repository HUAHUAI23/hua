// @vitest-environment jsdom
import { newCanvasId, newMediaObjectId, newProjectId } from '@hua/ids'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { QueryClientProvider } from '@tanstack/react-query'
import { CanvasCompose } from '../src/client/CanvasCompose.tsx'
import { createComposeSessions } from '../src/client/composeSession.ts'
import { createPlaybooksQueryClient, zh, type PlaybooksActions } from '../src/client/index.ts'
import { createFakeWorkbench, createTranslator } from './workbench.client.ts'

afterEach(cleanup)

function setup() {
  const canvas = { id: newCanvasId(), projectId: newProjectId(), title: '雾港' }
  const bench = createFakeWorkbench([canvas])
  const compose = {
    watch: async function* (_owner: object, signal: AbortSignal) {
      yield []
      await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    },
    onReset: vi.fn(), cancel: vi.fn(), save: vi.fn(), exportMaterials: vi.fn(),
    audio: async () => ({ items: [], x: 0 }), insertAudio: vi.fn(),
    plan: vi.fn().mockResolvedValue({ kind: 'planned', draft: {
      version: 1, tracks: [], captions: [], output: { size: '1920x1080', format: 'mp4', fps: 30 },
      clips: [{ mediaId: newMediaObjectId(), inMs: 0, outMs: 4000, audio: 'keep', dissolveMs: 0 }],
    } }),
    validate: vi.fn().mockResolvedValue({ kind: 'validated', durationMs: 3800, requiredBytes: 1024 }),
    create: vi.fn().mockResolvedValue({ kind: 'submitted', taskId: 'receipt-A' }),
  }
  const actions: PlaybooksActions = { ...bench.actions, compose }
  const composeSessions = createComposeSessions()
  const mount = () => {
    const queryClient = createPlaybooksQueryClient()
    const t = createTranslator('zh')
    return render(<QueryClientProvider client={queryClient}>
      <CanvasCompose actions={actions} canvasId={canvas.id} composeSessions={composeSessions} queryClient={queryClient} t={t} />
    </QueryClientProvider>)
  }
  const panel = mount()
  const open = async (id = 'canvas-compose') => {
    const button = await screen.findByTestId<HTMLButtonElement>(id)
    await waitFor(() => { expect(button.disabled).toBe(false) })
    fireEvent.click(button)
    return within(await screen.findByTestId(id + '-dialog'))
  }
  const close = async () => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByTestId('canvas-compose-dialog')).toBeNull() })
  }
  return { ...bench, actions, canvas, compose, panel, mount, open, close }
}

it('关闭弹窗后保留成片草稿、提交回执并可继续修改', async () => {
  const { open, close, compose, canvas } = setup()
  let dialog = await open()
  fireEvent.click(await dialog.findByText(zh.composeLoad))
  fireEvent.change(await dialog.findByLabelText(zh.composeIn), { target: { value: '0.2' } })
  await close()

  dialog = await open()
  expect((await dialog.findByLabelText<HTMLInputElement>(zh.composeIn)).value).toBe('0.2')
  await dialog.findByText(/成片时长 3.8 秒/)
  fireEvent.click(dialog.getByText(zh.composeCreate))
  await dialog.findByText(zh.composeCopy)
  await close()

  dialog = await open()
  expect(await dialog.findByText(zh.composeCopy)).toBeTruthy()
  expect(dialog.queryByText(/receipt-|只读/)).toBeNull()
  expect(compose.plan).toHaveBeenLastCalledWith({ projectId: canvas.projectId, canvasId: canvas.id })
})

it('提交期间关闭弹窗或离开画布，重开后不能重复提交，返回后可继续修改', async () => {
  const { open, close, mount, panel, compose } = setup()
  const pending = Promise.withResolvers<{ kind: 'submitted', taskId: string }>()
  compose.create.mockReturnValueOnce(pending.promise)
  let dialog = await open()
  fireEvent.click(await dialog.findByText(zh.composeLoad))
  await dialog.findByText(/成片时长 3.8 秒/)
  fireEvent.click(dialog.getByText(zh.composeCreate))
  await close()

  const submit = () => dialog.getByRole<HTMLButtonElement>('button', { name: zh.composeCreate })
  dialog = await open()
  expect(await dialog.findByText(zh.composeBusy)).toBeTruthy()
  expect(submit().disabled).toBe(true)
  fireEvent.click(submit())
  await close()
  panel.unmount()

  mount()
  dialog = await open()
  expect(await dialog.findByText(zh.composeBusy)).toBeTruthy()
  fireEvent.click(submit())
  await close()
  pending.resolve({ kind: 'submitted', taskId: 'receipt-B' })
  await pending.promise

  dialog = await open()
  expect(await dialog.findByText(zh.composeCopy)).toBeTruthy()
  expect(dialog.queryByText(zh.composeBusy)).toBeNull()
  expect(dialog.queryByText(zh.composeCreate)).toBeNull()
  expect(dialog.queryByText(/receipt-|只读/)).toBeNull()
  expect(compose.create).toHaveBeenCalledTimes(1)
})

it('独立画布没有视频时禁用成片，导入后可选片且草稿按画布恢复', async () => {
  const { actions, panel, compose } = setup()
  compose.plan.mockResolvedValueOnce({ kind: 'invalid', issues: [] })
  panel.unmount()
  const canvas = { id: newCanvasId(), title: '独立画布' }
  const client = createPlaybooksQueryClient()
  render(<CanvasCompose actions={{ ...actions, listCanvases: async () => [canvas] }} canvasId={canvas.id}
    composeSessions={createComposeSessions(localStorage)} queryClient={client} t={createTranslator('zh')} />)
  await waitFor(() => { expect(client.isFetching()).toBe(0) })
  const button = screen.getByTestId<HTMLButtonElement>('canvas-compose')
  expect(button.disabled).toBe(true)
  expect(button.title).toBe(zh.composeNeedsVideo)
  fireEvent.click(button)
  expect(screen.queryByTestId('canvas-compose-dialog')).toBeNull()
  await client.invalidateQueries()
  await waitFor(() => { expect(button.disabled).toBe(false) })
  fireEvent.click(button)
  fireEvent.click(await screen.findByText(zh.composeAll))
  fireEvent.change(await screen.findByLabelText(zh.composeIn), { target: { value: '0.5' } })
  const restored = createComposeSessions(localStorage)
  const state = restored({ canvasId: canvas.id }).read()
  expect(state.draft?.clips[0]?.inMs).toBe(500)
  expect(state.result).toBeUndefined()
  expect(restored({ canvasId: newCanvasId() }).read().draft).toBeUndefined()
})
