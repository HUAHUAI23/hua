// @vitest-environment jsdom
import { newCanvasId, newMediaObjectId, newProjectId } from '@hua/ids'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { QueryClientProvider } from '@tanstack/react-query'
import { CanvasCompose } from '../src/client/CanvasCompose.tsx'
import { EpisodeLibrary } from '../src/client/EpisodeLibrary.tsx'
import { createComposeSessions } from '../src/client/composeSession.ts'
import { createPlaybooksQueryClient, zh, type PlaybooksActions } from '../src/client/index.ts'
import { at, choose, createFakeWorkbench, createTranslator, SAMPLE_METHOD_DEF, STAGED_METHOD } from './workbench.client.ts'

afterEach(cleanup)

function setup(method = STAGED_METHOD) {
  const canvas = { id: newCanvasId(), projectId: newProjectId(), title: '雾港' }
  const scope = { kind: 'project', id: canvas.projectId } as const
  const bench = createFakeWorkbench([canvas])
  const source = bench.documents.create(scope, { title: '原文', kind: 'text', content: '雾', author: 'person' })
  const work = bench.playbooks.create(scope, {
    title: '雾港密信', methodId: bench.playbooks.publish(scope, method).id, source: { documentId: source.id, version: 1 },
    episodes: [{ episode: 1, title: '来信' }, { episode: 2, title: '渡口' }],
  })
  const compose = {
    watch: async function* (_owner: object, signal: AbortSignal) {
      yield []
      await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    },
    onReset: vi.fn(), cancel: vi.fn(), save: vi.fn(),
    plan: vi.fn().mockResolvedValue({ kind: 'planned', draft: {
      version: 1, tracks: [], captions: [], output: { size: '1920x1080', format: 'mp4', fps: 30 },
      clips: [{ mediaId: newMediaObjectId(), inMs: 0, outMs: 4000, audio: 'keep', dissolveMs: 0 }],
    } }),
    validate: vi.fn().mockResolvedValue({ kind: 'validated', durationMs: 3770, requiredBytes: 1024 }),
    create: vi.fn().mockResolvedValue({ kind: 'submitted', taskId: 'receipt-A' }),
  }
  const actions: PlaybooksActions = { ...bench.actions, compose }
  const composeSessions = createComposeSessions()
  const mount = () => {
    const queryClient = createPlaybooksQueryClient()
    const t = createTranslator('zh')
    return render(<QueryClientProvider client={queryClient}>
      <EpisodeLibrary actions={actions} canvasId={canvas.id} scope={scope} t={t} />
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
  return { ...bench, actions, canvas, scope, work, compose, panel, mount, open, close }
}

it('按作品和分集打开资产与分镜阶段，失败时提示并可重试', async () => {
  const { open, openEpisodeStage, canvas, scope, work } = setup()
  const dialog = await open('writing-episodes')
  await dialog.findByTestId('production-episode')
  await choose('production-episode', /^第 2 集/)
  openEpisodeStage.mockRejectedValueOnce(new Error('offline'))
  fireEvent.click(dialog.getByRole('button', { name: '本集分镜视频' }))
  expect((await dialog.findByRole('alert')).textContent).toBe(zh.stageOpenFailed)
  fireEvent.click(dialog.getByRole('button', { name: '本集资产' }))
  await waitFor(() => { expect(screen.queryByTestId('writing-episodes-dialog')).toBeNull() })
  const target = { canvasId: canvas.id, scope, scriptId: work.id, episodeKey: 2, scriptTitle: '雾港密信', position: at.episode(2) }
  expect(openEpisodeStage.mock.calls).toEqual([[{ ...target, kind: 'episode_shots' }], [{ ...target, kind: 'episode_assets' }]])
})

it('关闭弹窗后保留成片草稿、提交回执和只读快照', async () => {
  const { open, close, compose, canvas } = setup()
  let dialog = await open()
  fireEvent.click(await dialog.findByText(zh.composeLoad))
  fireEvent.change(await dialog.findByLabelText(zh.composeIn), { target: { value: '230' } })
  await close()

  dialog = await open()
  expect((await dialog.findByLabelText<HTMLInputElement>(zh.composeIn)).value).toBe('230')
  fireEvent.click(dialog.getByText(zh.composeCheck))
  await dialog.findByText(/3770 ms/)
  fireEvent.click(dialog.getByText(zh.composeCreate))
  await dialog.findByText(/receipt-A/)
  await close()

  dialog = await open()
  expect(await dialog.findByText(/receipt-A/)).toBeTruthy()
  expect(dialog.getByLabelText(zh.composeIn).matches(':disabled')).toBe(true)
  expect(compose.plan).toHaveBeenLastCalledWith({ projectId: canvas.projectId, canvasId: canvas.id })
})

it('提交期间关闭弹窗或离开画布，重开后不能重复提交，返回后显示原回执', async () => {
  const { open, close, mount, panel, compose } = setup()
  const pending = Promise.withResolvers<{ kind: 'submitted', taskId: string }>()
  compose.create.mockReturnValueOnce(pending.promise)
  let dialog = await open()
  fireEvent.click(await dialog.findByText(zh.composeLoad))
  fireEvent.click(await dialog.findByText(zh.composeCheck))
  await dialog.findByText(/3770 ms/)
  fireEvent.click(dialog.getByText(zh.composeCreate))
  await close()

  const submit = () => dialog.getByRole<HTMLButtonElement>('button', { name: zh.composeCreate })
  dialog = await open()
  expect(await dialog.findByText(zh.composeBusy)).toBeTruthy()
  expect(submit().disabled).toBe(true)
  expect(dialog.getByRole<HTMLButtonElement>('button', { name: zh.composeCheck }).disabled).toBe(true)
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
  expect(await dialog.findByText(/receipt-B/)).toBeTruthy()
  expect(dialog.queryByText(zh.composeBusy)).toBeNull()
  expect(dialog.queryByText(zh.composeCreate)).toBeNull()
  expect(dialog.getByLabelText(zh.composeIn).matches(':disabled')).toBe(true)
  expect(compose.create).toHaveBeenCalledTimes(1)
})

it('方法不分集时说明没有分集，没有作品时引导先写作', async () => {
  const stage = SAMPLE_METHOD_DEF.stages[0]!
  const { episodic: _, ...whole } = stage
  const { open } = setup({
    ...SAMPLE_METHOD_DEF,
    stages: [{ ...whole, steps: [{ ...stage.steps[0]!, scope: 'series', context: [{ kind: 'source' }] }] }],
  })
  const dialog = await open('writing-episodes')
  expect(await dialog.findByText(zh.productionNoEpisodes)).toBeTruthy()
  cleanup()
  const canvas = { id: newCanvasId(), title: '空画布' }
  render(<QueryClientProvider client={createPlaybooksQueryClient()}>
    <EpisodeLibrary actions={createFakeWorkbench([canvas]).actions} canvasId={canvas.id}
      scope={{ kind: 'canvas', id: canvas.id }} t={createTranslator('zh')} />
  </QueryClientProvider>)
  fireEvent.click(screen.getByTestId('writing-episodes'))
  expect(await screen.findByText(zh.productionNoWork)).toBeTruthy()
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
  fireEvent.change(await screen.findByLabelText(zh.composeIn), { target: { value: '450' } })
  const restored = createComposeSessions(localStorage)
  const state = restored({ canvasId: canvas.id }).read()
  expect(state.draft?.clips[0]?.inMs).toBe(450)
  expect(state.result).toBeUndefined()
  expect(restored({ canvasId: newCanvasId() }).read().draft).toBeUndefined()
})
