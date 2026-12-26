// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { PropsRenderSlots, SessionProviderComponent } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { chainDefinitions, ChainRegistry, createFakeChains, type ChainCompletion, type ChainRequest } from '@hua/chains'
import { createFakeDocuments, type CreateDocumentInput, type DocumentId, type DocumentScope } from '@hua/documents'
import { newCanvasId, newMediaObjectId, newNodeId, newProjectId, uuidv7, type CanvasId, type NodeId } from '@hua/ids'
import {
  createFakePlaybooks, defaultMethod, previewMethodImport,
  type CreateFromTextInput, type CreateScriptInput,
  type MethodDefinition,
  type MethodId,
  type Page,
  type PageOf,
  type MethodSummary,
  type Position,
  type RequestId,
  type RunView,
  type ScriptId,
  type ScriptView,
  type StageId,
  type StepId,
} from '@hua/playbooks'
import * as uiPlaybooks from '../src/client/index.ts'
import {
  createPlaybooksQueryClient,
  en,
  PLAYBOOKS_PANEL_ID,
  PlaybooksWorkspace,
  zh,
  type PlaybookCanvasSummary,
  type PlaybookNavigateTarget,
  type PlaybooksActions,
} from '../src/client/index.ts'

afterEach(cleanup)

const stageId = brandString<StageId>('drafting')
const stepId = brandString<StepId>('episode-script')

const SAMPLE_METHOD_DEF: MethodDefinition = {
  name: 'Short Episodic Method',
  formatVersion: 1,
  language: 'zh-Hans',
  delivery: { stageId, stepId },
  stages: [{
    id: stageId,
    title: 'Episode Drafting',
    episodic: { batchSize: 2, resumeStep: stepId, continuity: 1 },
    steps: [{
      id: stepId,
      title: 'Script Draft',
      instruction: 'Write one episode from the source text.',
      scope: 'episode',
      context: [{ kind: 'source' }, { kind: 'continuity', count: 1 }],
    }],
  }],
}

function createTranslator(language: 'en' | 'zh' = 'en') {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaPlaybooks', { en, zh }), 'test: playbooks dictionaries')
  locale.setLocale(language)
  return locale.bind('huaPlaybooks')
}

function createFakeSessionRef(sessionId: SessionId) {
  const release = vi.fn()
  const ref = {
    sessionId,
    ready: Promise.resolve({ sessionId }),
    release,
  } as unknown as SessionReference
  return { ref, release }
}

function createFakeWorkbench(canvases: readonly PlaybookCanvasSummary[]) {
  const documents = createFakeDocuments()
  const unused = (): never => { throw new Error('unused') }
  const execute = vi.fn(async (request: ChainRequest): Promise<ChainCompletion> => {
    if (request.chain !== 'screenplay') return unused()
    const { source, continuity = [] } = request.intent
    return {
      status: 'succeeded',
      usage: { currency: 'CNY', amount: 1, metrics: { calls: 1 } },
      diagnostics: [],
      candidate: { chain: 'screenplay', content: 'draft', basisRefs: [...(source ? [source] : []), ...continuity] },
    }
  })
  const registry = new ChainRegistry(chainDefinitions.map(({ key }) => ({
    key,
    execute,
    protocols: { en: { system: key, output: 'out' }, 'zh-Hans': { system: key, output: '输出' } },
  })))
  const quote = vi.fn(() => ({ currency: 'CNY', amount: 1, metrics: { calls: 1 } }))
  const { chains, playbooks: privileged } = createFakeChains({
    registry,
    canAccess: () => true,
    quote,
    approved: () => true,
    targets: {
      documents,
      storyAssets: { get: unused, manifest: unused, upsert: unused },
      styleProfiles: { read: unused, save: unused },
      insertPlan: unused,
      generation: { spec: unused },
      resolveBinding: unused,
    },
  })
  const playbooks = createFakePlaybooks({
    documents,
    canAccess: () => true,
    chains,
    playbookChains: privileged,
    approved: () => true,
    origin: () => ({ author: 'person' }),
  })

  const openCanvas = vi.fn()
  const openEpisodeStage = vi.fn<PlaybooksActions['openEpisodeStage']>(async () => {})
  const openDocuments = vi.fn()
  const retainSession = vi.fn((sessionId: SessionId) => createFakeSessionRef(sessionId).ref)
  const ensureMainSession = vi.fn(async (canvasId: CanvasId) => ({
    sessionId: SessionId(`sess-${canvasId}`),
  }))

  let navigateListener: ((target: PlaybookNavigateTarget) => void) | undefined

  const publishMethod = vi.fn(async (scope: DocumentScope, definition: MethodDefinition) => playbooks.publish(scope, definition))
  const actions: PlaybooksActions = {
    listCanvases: vi.fn(async () => canvases),
    listScripts: vi.fn(async (scope: DocumentScope, page?: Page) => playbooks.list(scope, page)),
    readScript: vi.fn(async (id: ScriptId, focus?: Position) => playbooks.read(id, focus)),
    createScript: vi.fn(async (scope: DocumentScope, input: CreateScriptInput) => playbooks.create(scope, input)),
    listMethods: vi.fn(async (scope: DocumentScope, page?: Page) => playbooks.listMethods(scope, page)),
    readMethod: vi.fn(async (id: MethodId) => playbooks.method(id)),
    publishMethod,
    copyMethod: async (scope, id, name) => playbooks.copyMethod(scope, id, name),
    renameMethod: async (scope, id, name) => playbooks.renameMethod(scope, id, name),
    deleteMethod: async (scope, id) => { playbooks.deleteMethod(scope, id) },
    setDefaultMethod: async (scope, id) => { playbooks.setDefaultMethod(scope, id) },
    previewMethodImport: async (_scope, json) => previewMethodImport(json),
    listSourceDocuments: vi.fn(async (scope: DocumentScope) => documents.list(scope)),
    createFromText: async (scope, input) => playbooks.createFromText(scope, input, 'person'),
    updateScript: async (edit, change) => playbooks.update(edit, change),
    removeScript: async edit => { playbooks.remove(edit) },
    readChainOutcome: async (_session, id) => chains.outcome(id) ?? null,
    readDraft: async (id, version) => documents.read(id, version === undefined ? undefined : { version }),
    draftStaleness: async id => documents.staleness(id),
    draftHistory: async id => documents.history(id),
    restoreDraft: async (id, version, expectedVersion) => {
      documents.restoreVersion(id, version, { expectedVersion, author: 'person' })
    },
    estimate: async step => playbooks.estimate(step),
    openModelPrice: vi.fn(),
    run: async (step, id, request) => playbooks.run(step, id, request),
    cancel: async id => playbooks.cancel(id),
    reconcile: async id => playbooks.reconcile(id),
    decide: async (edit, id, action) => playbooks.decide(edit, id, action),
    handoff: async (id, episode) => playbooks.handoff(id, episode),
    watchChain: async function* (_, id) {
      yield { run: chains.get(id), outcome: chains.outcome(id) ?? null }
    },
    amend: async (step, draft) => playbooks.amend(step, draft),
    ensureMainSession,
    retainSession,
    openCanvas,
    openEpisodeStage,
    openDocuments,
    onNavigate: listener => {
      navigateListener = listener
      return () => {
        if (navigateListener === listener) navigateListener = undefined
      }
    },
  }

  return {
    documents,
    execute,
    quote,
    playbooks,
    publishMethod,
    actions,
    openCanvas,
    openEpisodeStage,
    openDocuments,
    retainSession,
    ensureMainSession,
    emitNavigate: (target: PlaybookNavigateTarget) => { navigateListener?.(target) },
  }
}

describe('PlaybooksWorkspace empty, error, duplicate-submit, wizard, and round-trip flows', () => {
  it('卡片直接显示摘要，改名、归档、取消归档和确认删除保留原文', async () => {
    const id = newCanvasId()
    const scope = { kind: 'canvas', id } as const
    const { actions, playbooks, documents } = createFakeWorkbench([{ id, title: 'A' }])
    const method = playbooks.publish(scope, SAMPLE_METHOD_DEF)
    const doc = documents.create(scope, { title: 'Story', content: '# Harbor', kind: 'text', author: 'person' })
    const work = playbooks.create(scope, { methodId: method.id, title: 'Sea', source: { documentId: doc.id, version: 1 },
      episodes: [{ episode: 1, title: 'One' }] })
    const readDraft = vi.spyOn(actions, 'readDraft')
    const readScript = vi.spyOn(actions, 'readScript')
    render(<PlaybooksWorkspace actions={actions} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
    await screen.findByText('Harbor')
    expect(readScript).not.toHaveBeenCalled()
    expect(readDraft).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(en.renameWork))
    const modal = within(await screen.findByTestId('edit-title'))
    fireEvent.change(modal.getByLabelText(en.fieldTitle), { target: { value: 'Sail' } })
    fireEvent.click(modal.getByText(en.saveTitle))
    await screen.findByText('Sail')
    fireEvent.click(screen.getByText(en.archiveWork))
    await waitFor(() => { expect(screen.queryByText('Sail')).toBeNull() })
    fireEvent.click(screen.getByText(en.archivedWorks))
    fireEvent.click(await screen.findByText(en.unarchiveWork))
    await screen.findByText(en.archivedEmpty)
    fireEvent.click(screen.getByText(en.activeWorks))
    fireEvent.click(await screen.findByText(en.deleteWork))
    const confirm = within(await screen.findByTestId('confirm-delete'))
    expect(playbooks.read(work.id).title).toBe('Sail')
    fireEvent.click(confirm.getByText(en.deleteWork))
    await waitFor(() => { expect(screen.queryByText('Sail')).toBeNull() })
    expect(documents.read(doc.id).content).toBe('# Harbor')
  })

  it('工作台修改分集标题、增加与确认删除分集，至少保留一集', async () => {
    const id = newCanvasId()
    const scope = { kind: 'canvas', id } as const
    const { actions, playbooks, documents } = createFakeWorkbench([{ id, title: 'A' }])
    const method = playbooks.publish(scope, SAMPLE_METHOD_DEF)
    const doc = documents.create(scope, { title: 'Story', content: 'Sea', kind: 'text', author: 'person' })
    const work = playbooks.create(scope, { methodId: method.id, title: 'Ferry', source: { documentId: doc.id, version: 1 },
      episodes: [{ episode: 1, title: 'One' }] })
    render(<PlaybooksWorkspace actions={actions} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
    fireEvent.click(await screen.findByTestId(`playbook-script-card-${work.id}`))
    fireEvent.click(await screen.findByText(en.manageEpisodes))
    const manager = async () => within(await screen.findByTestId('manage-episodes'))
    expect((await manager()).getByText(en.deleteWork).closest('button')).toHaveProperty('disabled', true)
    fireEvent.click((await manager()).getByText(en.renameWork))
    const modal = within(await screen.findByTestId('edit-title'))
    fireEvent.change(modal.getByLabelText(en.episodeTitle), { target: { value: 'Port' } })
    fireEvent.click(modal.getByText(en.saveTitle))
    await (await manager()).findByText(/Port/)
    fireEvent.click((await manager()).getByText(en.addEpisode))
    fireEvent.click(within(await screen.findByTestId('edit-title')).getByText(en.saveTitle))
    await waitFor(() => { expect(within(screen.getByTestId('manage-episodes')).getAllByText(en.deleteWork)).toHaveLength(2) })
    fireEvent.click((await manager()).getAllByText(en.deleteWork)[1]!)
    fireEvent.click(within(await screen.findByTestId('confirm-delete')).getByText(en.deleteWork))
    await waitFor(() => { expect(playbooks.read(work.id).episodes).toEqual([{ episode: 1, title: 'Port' }]) })
  })

  async function openProjectScript() {
    const a = { id: newCanvasId(), projectId: newProjectId(), title: 'A' }
    const b = { id: newCanvasId(), projectId: newProjectId(), title: 'B' }
    const canvases = [a, b]
    const bench = createFakeWorkbench(canvases)
    const scope: DocumentScope = { kind: 'project', id: a.projectId }
    const method = bench.playbooks.publish(scope, SAMPLE_METHOD_DEF)
    const source = bench.documents.create(scope, { title: 'Novel', kind: 'text', content: 'Story', author: 'person' })
    const script = bench.playbooks.create(scope, {
      title: 'Script A', methodId: method.id,
      source: { documentId: source.id, version: source.currentVersion },
      episodes: [{ episode: 1, title: 'One' }, { episode: 2, title: 'Two' }],
    })
    let reset: () => void
    const compose = {
      watch: async function* (_id: string, signal: AbortSignal) {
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
    const actions: PlaybooksActions = {
      ...bench.actions, compose, listCanvases: async () => [...canvases],
      onReset: listener => { reset = listener; return () => {} },
    }
    render(<PlaybooksWorkspace actions={actions} queryClient={createPlaybooksQueryClient()} t={createTranslator('en')} />)
    fireEvent.click(await screen.findByTestId(`playbook-script-card-${script.id}`))
    fireEvent.click(await screen.findByText(en.composeTitle))
    return { a, b, canvases, compose, reset: () => { reset() } }
  }

  it('切换分集保留成片草稿、任务回执和只读快照', async () => {
    const { compose } = await openProjectScript()
    const switchEpisode = async (value: string) => {
      fireEvent.change(screen.getByLabelText(en.detailEpisodeLabel), { target: { value } })
      await waitFor(() => { expect(screen.getByLabelText<HTMLSelectElement>(en.detailEpisodeLabel).value).toBe(value) })
    }
    fireEvent.click(screen.getByText(en.composeLoad))
    fireEvent.change(await screen.findByLabelText(en.composeIn), { target: { value: '230' } })
    await switchEpisode('2')
    expect(screen.getByLabelText<HTMLInputElement>(en.composeIn).value).toBe('230')
    fireEvent.click(screen.getByText(en.composeCheck))
    await screen.findByText(/3770 ms/)
    fireEvent.click(screen.getByText(en.composeCreate))
    await screen.findByText(/receipt-A/)
    await switchEpisode('1')
    expect(screen.getByText(/receipt-A/)).toBeTruthy()
    expect(screen.getByLabelText(en.composeIn).matches(':disabled')).toBe(true)
    expect(screen.getByLabelText<HTMLInputElement>(en.composeIn).value).toBe('230')
    expect(compose.plan).toHaveBeenCalledTimes(1)
  })

  it('重连换序后继续使用作品原画布，画布改属或移除后要求重新选择', async () => {
    const { a, b, canvases, compose, reset } = await openProjectScript()
    canvases.reverse()
    act(reset)
    expect(screen.queryByTestId('playbooks-canvas-menu')).toBeNull()
    fireEvent.click(screen.getByText(en.composeLoad))
    await screen.findByText(en.composeCheck)
    expect(compose.plan).toHaveBeenCalledWith({ projectId: a.projectId, canvasId: a.id })
    fireEvent.click(screen.getByText(en.composeCheck))
    await screen.findByText(/3770 ms/)
    fireEvent.click(screen.getByText(en.composeCreate))
    await screen.findByText(/receipt-A/)
    expect(compose.create).toHaveBeenCalledWith(expect.objectContaining({ projectId: a.projectId }), expect.any(String))

    canvases[1] = { ...a, projectId: b.projectId }
    act(reset)
    await screen.findByText(en.canvasUnavailable)
    expect(screen.queryByText(en.composeTitle)).toBeNull()
    canvases.pop()
    act(reset)
    fireEvent.click(await screen.findByTestId('playbooks-canvas-menu'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'B' }))
    await screen.findByTestId('playbooks-new-script-card')
    expect(screen.queryByTestId('playbook-script-detail')).toBeNull()
  })

  it('reviews the focused chain candidate without consuming its checkpoint', async () => {
    const scope = { kind: 'canvas', id: newCanvasId() } as const
    const bench = createFakeWorkbench([{ id: scope.id, title: 'Canvas' }])
    const { documents, playbooks, actions } = bench
    const source = documents.create(scope, { title: 'Novel', kind: 'text', content: 'Opening', author: 'person' })
    const method = playbooks.publish(scope, SAMPLE_METHOD_DEF)
    const work = playbooks.create(scope, {
      title: 'Rain', methodId: method.id, source: { documentId: source.id, version: 1 },
      episodes: [{ episode: 1, title: 'First' }, { episode: 2, title: 'Second' }],
    })
    const first = { stageId, stepId, episode: 1 }
    const step = { ...first, scriptId: work.id, expectedRevision: work.revision }
    const run = playbooks.run(step, playbooks.estimate(step).id, brandString<RequestId>(uuidv7()))
    await vi.waitFor(() => { expect(playbooks.reconcile(run.id).state).toBe('awaiting_checkpoint') })
    const read = vi.spyOn(actions, 'readChainOutcome')
    render(<PlaybooksWorkspace actions={actions} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
    fireEvent.click(await screen.findByRole('button', { name: /Continue writing: Rain/ }))
    const toggle = await screen.findByText(en.chainDiff)
    expect(read).not.toHaveBeenCalled()
    fireEvent.click(toggle)
    expect(await screen.findByText(/Used 1 CNY/)).toBeTruthy()
    expect(screen.getByText(en.chainAfter).nextElementSibling?.textContent).toBe('draft')
    expect(read).toHaveBeenCalledWith(SessionId(`sess-${scope.id}`), playbooks.read(work.id).activeRun?.chainRunId)
    expect(playbooks.read(work.id, first).checkpoints).toHaveLength(0)
    expect(playbooks.read(work.id).activeRun?.state).toBe('awaiting_checkpoint')
  })

  async function startWriting(pending = false, failure?: 'failed' | 'interrupted') {
    const scope = { kind: 'canvas', id: newCanvasId() } as const
    const bench = createFakeWorkbench([{ id: scope.id, title: 'Canvas' }])
    const { actions, documents, playbooks, execute } = bench
    const delivery = Promise.withResolvers<boolean>()
    const settled = Promise.withResolvers<RunView>()
    if (failure) {
      actions.watchScript = async function* () {
        const result = await settled.promise
        yield { kind: 'run', epoch: 'test', sequence: 1, event: { ...result, runId: result.id } }
      }
      execute.mockResolvedValueOnce({
        status: failure, errorCode: failure === 'failed' ? 'HUA_CHAIN_OUTPUT_INVALID' : 'HUA_CHAIN_INTERRUPTED',
        usage: { currency: 'CNY', amount: 0.5, metrics: { calls: 1 } }, diagnostics: [],
      })
      const stream = actions.watchChain.bind(actions)
      actions.watchChain = async function* (session, id, signal) {
        await delivery.promise
        yield* stream(session, id, signal)
      }
    }
    if (pending) execute.mockImplementationOnce(() => new Promise<ChainCompletion>(() => {}))
    const source = documents.create(scope, { title: 'Novel', kind: 'text', content: 'Opening', author: 'person' })
    const work = playbooks.create(scope, {
      title: 'Rain', methodId: playbooks.publish(scope, SAMPLE_METHOD_DEF).id,
      source: { documentId: source.id, version: 1 }, episodes: [{ episode: 1, title: 'First' }],
    })
    const run = vi.spyOn(actions, 'run')
    const open = async () => {
      const panel = render(<PlaybooksWorkspace actions={actions} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
      fireEvent.click(await screen.findByTestId(`playbook-script-card-${work.id}`))
      return panel
    }
    const panel = await open()
    const start = await screen.findByText(en.writingStart)
    expect(screen.getByText(`${en.basisSource} · v1`)).toBeTruthy()
    expect(screen.queryByText(/Cost limit/)).toBeNull()
    expect(run).not.toHaveBeenCalled()
    fireEvent.click(start)
    await screen.findByText(en.writingReconcile)
    expect(screen.queryByText(en.writingAdopt)).toBeNull()
    return { ...bench, work, panel, open, run, source, settled, delivery }
  }

  function writingPreview() {
    const scope = { kind: 'canvas', id: newCanvasId() } as const
    const { actions, documents, playbooks, quote } = createFakeWorkbench([{ id: scope.id, title: 'Canvas' }])
    const source = documents.create(scope, { title: 'Novel', kind: 'text', content: 'Opening', author: 'person' })
    const work = playbooks.create(scope, {
      title: 'Rain', methodId: playbooks.publish(scope, SAMPLE_METHOD_DEF).id,
      source: { documentId: source.id, version: 1 }, episodes: [{ episode: 1, title: 'First' }],
    })
    const run = vi.spyOn(actions, 'run')
    render(<PlaybooksWorkspace actions={actions} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
    return { actions, playbooks, quote, run, work }
  }

  it('主会话恢复完成后才预览写作材料，不发起写作', async () => {
    const { actions, work, run } = writingPreview()
    const session = Promise.withResolvers<{ sessionId: SessionId }>()
    const ensure = vi.spyOn(actions, 'ensureMainSession').mockReturnValueOnce(session.promise)
    const estimate = vi.spyOn(actions, 'estimate')
    fireEvent.click(await screen.findByTestId(`playbook-script-card-${work.id}`))
    await waitFor(() => { expect(ensure).toHaveBeenCalledOnce() })
    await screen.findByTestId('script-detail-title')
    expect(estimate).not.toHaveBeenCalled()
    await act(async () => { session.resolve({ sessionId: SessionId('restored') }) })
    await screen.findByText(en.writingStart)
    expect(estimate).toHaveBeenCalledOnce()
    expect(run).not.toHaveBeenCalled()
  })

  it('预览因缺价失败时可打开对应模型价格，重新读取后只预览不写作', async () => {
    const { actions, work, run } = writingPreview()
    vi.spyOn(actions, 'estimate').mockRejectedValueOnce({
      code: 'HUA_PLY_APPROVAL_REQUIRED', details: { model: 'local/writer', priceMissing: true },
    })
    fireEvent.click(await screen.findByTestId(`playbook-script-card-${work.id}`))
    fireEvent.click(await screen.findByText(en.writingPriceSettings))
    expect(actions.openModelPrice).toHaveBeenCalledWith('local/writer')
    expect(screen.queryByText(en.errorApprovalRequired)).toBeNull()
    fireEvent.click(screen.getByText(en.detailReload))
    await screen.findByText(en.writingStart)
    expect(screen.queryByText(en.writingPriceSettings)).toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it('模型缺价时按材料快照一次发起写作', async () => {
    const { actions, playbooks, run, work } = writingPreview()
    vi.spyOn(actions, 'estimate').mockImplementation(async step => ({
      ...playbooks.estimate(step), ceiling: { amount: 0, currency: 'UNPRICED', metrics: {} },
    }))
    fireEvent.click(await screen.findByTestId(`playbook-script-card-${work.id}`))
    fireEvent.click(await screen.findByText(en.writingStart))
    await waitFor(() => { expect(run).toHaveBeenCalledOnce() })
    expect(actions.openModelPrice).not.toHaveBeenCalled()
  })

  it.each([
    ['HUA_PLY_BUDGET_EXCEEDED', en.errorBudgetExceeded],
    ['HUA_PLY_BUDGET_UNAVAILABLE', en.errorBudgetUnavailable],
  ])('写作被预算拦截时显示原因，重新读取前不重复派发 %s', async (code, message) => {
    const { work, run } = writingPreview()
    run.mockRejectedValueOnce({ code })
    fireEvent.click(await screen.findByTestId(`playbook-script-card-${work.id}`))
    fireEvent.click(await screen.findByText(en.writingStart))
    await screen.findByText(message)
    expect(screen.getByText(en.writingStart).hasAttribute('disabled')).toBe(true)
    expect(screen.queryByText(en.errorApprovalRequired)).toBeNull()
    expect(run).toHaveBeenCalledOnce()
  })

  it('预览后改价时按新报价一次启动写作，无需审批', async () => {
    const { work, quote, run } = writingPreview()
    fireEvent.click(await screen.findByTestId(`playbook-script-card-${work.id}`))
    const start = await screen.findByText(en.writingStart)
    quote.mockReturnValue({ currency: 'CNY', amount: 3, metrics: { calls: 1 } })
    fireEvent.click(start)
    await screen.findByText(en.writingReconcile)
    expect(run).toHaveBeenCalledOnce()
    expect(screen.queryByText(en.errorApprovalRequired)).toBeNull()
  })

  it.each(['材料', '目标', '采纳方式'])('%s变化时先更新说明，启动失败重试时重新取价', async field => {
    const { actions, playbooks, work, run } = writingPreview()
    const estimate = vi.spyOn(actions, 'estimate').mockImplementationOnce(async step => {
      const initial = playbooks.estimate(step)
      if (field === '采纳方式') return { ...initial, checkpoint: 'auto_if_ready' }
      if (field === '目标') return { ...initial, target: { kind: 'create', title: 'Previous draft' } }
      return { ...initial, materials: initial.materials.map(material => ({ ...material, version: 2 })) }
    })
    fireEvent.click(await screen.findByTestId(`playbook-script-card-${work.id}`))
    const start = await screen.findByText(en.writingStart)
    const previous = field === '采纳方式' ? en.writingAuto : field === '目标' ? `${en.writingTarget} · Previous draft` : `${en.basisSource} · v2`
    expect(screen.getByText(previous)).toBeTruthy()
    fireEvent.click(start)
    await screen.findByText(en.writingScopeChanged)
    expect(screen.queryByText(previous)).toBeNull()
    expect(run).not.toHaveBeenCalled()
    run.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(screen.getByText(en.writingStart))
    fireEvent.click(await screen.findByText(en.detailReload))
    const retry = await screen.findByText(en.writingStart)
    estimate.mockClear()
    fireEvent.click(retry)
    await screen.findByText(en.writingReconcile)
    expect(run).toHaveBeenCalledTimes(2)
    expect(estimate).toHaveBeenCalledOnce()
  })

  it.each(['failed', 'interrupted'] as const)('后台 %s 的原因和费用保留到下一次写作，无需手动核对', async status => {
    const { work, playbooks, run, actions, settled, delivery, execute } = await startWriting(false, status)
    const check = vi.spyOn(actions, 'reconcile')
    const active = playbooks.read(work.id).activeRun!
    const reason = status === 'failed' ? 'HUA_CHAIN_OUTPUT_INVALID' : 'HUA_CHAIN_INTERRUPTED'
    if (status === 'failed') {
      delivery.resolve(true)
      await screen.findByText(new RegExp(reason))
    }
    const result = playbooks.reconcile(active.id)
    expect(result.state).toBe(status)
    settled.resolve(result)
    await screen.findByText(en.writingStart)
    delivery.resolve(true)
    expect(await screen.findByText(new RegExp(reason))).toHaveProperty('textContent', `${en[status]} · ${reason}`)
    expect(screen.getByText('Spent · 0.5 CNY')).toBeTruthy()
    expect(check).not.toHaveBeenCalled()
    expect(run).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText(en.writingStart))
    await screen.findByText(en.writingReconcile)
    expect(run).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(new RegExp(reason))).toBeNull()
    expect(screen.queryByText('Spent · 0.5 CNY')).toBeNull()
  })

  it('重开核对同一运行，完整候选采纳后按确切版本交接', async () => {
    const { panel, open, actions, run, work, playbooks } = await startWriting()
    const active = playbooks.read(work.id).activeRun!
    const check = vi.spyOn(actions, 'reconcile')
    panel.unmount()
    await open()
    fireEvent.click(await screen.findByText(en.writingReconcile))
    expect(check).toHaveBeenCalledWith(active.id)
    expect(await screen.findByText('draft')).toBeTruthy()
    expect(run).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText(en.writingAdopt))
    fireEvent.click(await screen.findByText(en.writingHandoff))
    const ref = playbooks.handoff(work.id, 1)
    expect(await screen.findByText(`${ref.documentId} · v1`)).toBeTruthy()
  })

  it('已进入待审但链订阅只有进度帧时，采纳保持禁用', async () => {
    const { actions } = await startWriting()
    const stream = actions.watchChain.bind(actions)
    vi.spyOn(actions, 'watchChain').mockImplementation(async function* (session, id, signal) {
      for await (const item of stream(session, id, signal)) {
        yield { run: { ...item.run, status: 'running' as const }, outcome: null }
      }
    })
    fireEvent.click(screen.getByText(en.writingReconcile))
    await screen.findByText(en.writingDisconnected)
    expect(screen.getByText(en.writingAdopt).hasAttribute('disabled')).toBe(true)
    expect(screen.queryByText('draft')).toBeNull()
  })

  it('流式运行不能采纳，取消不写入稿件', async () => {
    const { work, playbooks, actions } = await startWriting(true)
    const cancel = vi.spyOn(actions, 'cancel')
    fireEvent.click(screen.getByText(en.writingCancel))
    await screen.findByText(en.cancelled)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(playbooks.read(work.id).checkpoints).toHaveLength(0)
  })

  it('待审时上游变化仍可查看与拒绝，禁止采纳', async () => {
    const { work, playbooks, documents, source } = await startWriting()
    documents.save(source.id, 'Revised', { expectedVersion: 1, author: 'person' })
    fireEvent.click(screen.getByText(en.writingReconcile))
    await screen.findByText('draft')
    expect(screen.getByText(en.writingAdopt).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByText(en.writingReject))
    await screen.findByText(en.writingStart)
    expect(playbooks.read(work.id).checkpoints).toHaveLength(0)
  })

  async function adoptedEpisodes() {
    const scope = { kind: 'canvas', id: newCanvasId() } as const
    const bench = createFakeWorkbench([{ id: scope.id, title: 'Canvas' }])
    const { documents, playbooks, actions } = bench
    const source = documents.create(scope, { title: 'Novel', kind: 'text', content: 'Opening', author: 'person' })
    const method = playbooks.publish(scope, SAMPLE_METHOD_DEF)
    const work = playbooks.create(scope, {
      title: 'Rain', methodId: method.id, source: { documentId: source.id, version: 1 },
      episodes: [{ episode: 1, title: 'First' }, { episode: 2, title: 'Second' }],
    })
    const first = { stageId, stepId, episode: 1 }
    const second = { stageId, stepId, episode: 2 }
    for (const position of [first, second]) {
      const step = { ...position, scriptId: work.id, expectedRevision: playbooks.read(work.id).revision }
      const run = playbooks.run(step, playbooks.estimate(step).id, brandString<RequestId>(uuidv7()))
      await vi.waitFor(() => { expect(playbooks.reconcile(run.id).state).toBe('awaiting_checkpoint') })
      playbooks.decide(step, run.id, 'adopt')
    }
    return { playbooks, work, first, second, documents, actions, bench, scope }
  }

  it('shows a deleted input without a navigation target and allows writing from the updated inputs', async () => {
    const { playbooks, work, actions } = await adoptedEpisodes()
    playbooks.update({ scriptId: work.id, expectedRevision: playbooks.read(work.id).revision }, {
      kind: 'deleteEpisode', episode: 1, confirmed: true,
    })
    render(<PlaybooksWorkspace actions={actions} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
    fireEvent.click(await screen.findByRole('button', { name: /Continue writing: Rain/ }))
    fireEvent.click(await screen.findByRole('button', { name: /Basis & review/ }))
    const deleted = await screen.findAllByRole<HTMLButtonElement>('button', { name: /Deleted episode/ })
    expect(deleted).toHaveLength(2)
    expect(deleted.every(button => button.disabled)).toBe(true)
    const run = vi.spyOn(actions, 'run')
    fireEvent.click(await screen.findByRole('button', { name: en.writingStart }))
    await waitFor(() => { expect(run).toHaveBeenCalledOnce() })
  })

  it('locates the earliest stale episode, compares unconfirmed edits and explicitly adopts a restored DOC revision', async () => {
    const { playbooks, work, first, second, documents, actions, bench, scope } = await adoptedEpisodes()
    const id = playbooks.read(work.id, first).checkpoints[0]!.documentId
    documents.save(id, 'First edit', { expectedVersion: 1, author: 'person' })
    documents.save(playbooks.read(work.id, second).checkpoints[0]!.documentId, 'Second edit', { expectedVersion: 1, author: 'person' })
    render(<PlaybooksWorkspace actions={actions} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
    fireEvent.click(await screen.findByRole('button', { name: /Continue writing: Rain/ }))
    fireEvent.change(await screen.findByLabelText('Episode'), { target: { value: '2' } })
    expect(await screen.findByText('Second edit')).toBeTruthy()
    expect(screen.getByText(en.writingHandoff).hasAttribute('disabled')).toBe(true)
    const steps = screen.getByRole('button', { name: 'Stages & steps' })
    const currentStep = screen.getByRole('button', { current: 'step' })
    const scrollIntoView = vi.fn()
    currentStep.scrollIntoView = scrollIntoView
    fireEvent.click(steps)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'center' })
    expect(document.activeElement?.getAttribute('aria-current')).toBe('step')
    const basis = screen.getByRole('button', { name: /Basis & review/ })
    fireEvent.click(basis)
    expect(basis.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: /First change.*Ep 1.*v1 → v2/ }))
    expect(await screen.findByText('First edit')).toBeTruthy()
    expect(document.activeElement?.textContent).toContain('Ep 1')
    expect(await screen.findByText('draft')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Edit in Documents' }))
    expect(bench.openDocuments).toHaveBeenCalledWith(scope, id)
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Restore v1 as a new draft' }).hasAttribute('disabled')).toBe(false) })
    fireEvent.click(screen.getByRole('button', { name: 'Restore v1 as a new draft' }))
    expect(await screen.findByText(/Current v3 · unconfirmed/)).toBeTruthy()
    expect(documents.read(id).content).toBe('draft')
    expect(playbooks.read(work.id, first).checkpoints).toHaveLength(1)
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Confirm v3' }).hasAttribute('disabled')).toBe(false) })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm v3' }))
    expect(await screen.findByText('Adopted v3')).toBeTruthy()
    expect(playbooks.read(work.id, first).checkpoints.map(cp => cp.version)).toEqual([1, 3])
    expect(playbooks.read(work.id, second).checkpoints).toHaveLength(1)
  })

  it('keeps restored source references and requires DOC sync before confirmation', async () => {
    const scope = { kind: 'canvas', id: newCanvasId() } as const
    const { documents, playbooks, actions, openDocuments } = createFakeWorkbench([{ id: scope.id, title: 'Canvas' }])
    const source = documents.create(scope, { title: 'Novel', kind: 'text', content: 'Opening', author: 'person' })
    const method = playbooks.publish(scope, SAMPLE_METHOD_DEF)
    const work = playbooks.create(scope, {
      title: 'Rain', methodId: method.id, source: { documentId: source.id, version: 1 },
      episodes: [{ episode: 1, title: 'First' }],
    })
    const first = { stageId, stepId, episode: 1 }
    for (const version of [1, 2]) {
      if (version === 2) documents.save(source.id, 'Updated', { expectedVersion: 1, author: 'person' })
      const step = { ...first, scriptId: work.id, expectedRevision: playbooks.read(work.id).revision }
      const run = playbooks.run(step, playbooks.estimate(step).id, brandString<RequestId>(uuidv7()))
      await vi.waitFor(() => { expect(playbooks.reconcile(run.id).state).toBe('awaiting_checkpoint') })
      playbooks.decide(step, run.id, 'adopt')
    }
    const id = playbooks.read(work.id, first).checkpoints[0]!.documentId
    render(<PlaybooksWorkspace actions={actions} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
    fireEvent.click(await screen.findByRole('button', { name: /Continue writing: Rain/ }))
    const restore = await screen.findByRole('button', { name: 'Restore v1 as a new draft' })
    await waitFor(() => { expect(restore.hasAttribute('disabled')).toBe(false) })
    fireEvent.click(restore)
    expect(await screen.findByRole('button', { name: /First change.*Source.*v1 → v2/ })).toBeTruthy()
    expect(screen.getByText('Inputs for adopted v2')).toBeTruthy()
    expect(screen.getByText('Inputs for unconfirmed v3')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Confirm v3' }).hasAttribute('disabled')).toBe(true)
    expect(documents.read(id).basisRefs).toEqual([{ documentId: source.id, version: 1 }])
    fireEvent.click(screen.getByRole('button', { name: /sync basis in Documents/ }))
    expect(openDocuments).toHaveBeenCalledWith(scope, id)
  })

  it('renders empty states (no scope, empty scripts, empty methods, no source doc -> open DOC)', async () => {
    const t = createTranslator('en')
    const emptyCanvasBench = createFakeWorkbench([])

    render(
      <PlaybooksWorkspace
        actions={emptyCanvasBench.actions}
        queryClient={createPlaybooksQueryClient()}
        t={t}
      />,
    )
    await waitFor(() => {
      expect(screen.getByTestId('playbooks-no-scope')).toBeTruthy()
    })
    fireEvent.click(within(screen.getByTestId('playbooks-no-scope')).getByRole('button', { name: 'Open canvas' }))
    expect(emptyCanvasBench.openCanvas).toHaveBeenCalledTimes(1)
    cleanup()

    const canvasId = newCanvasId()
    const bench = createFakeWorkbench([{ id: canvasId, title: 'Story Canvas', sessionId: SessionId('sess-1') }])

    render(
      <PlaybooksWorkspace
        actions={bench.actions}
        queryClient={createPlaybooksQueryClient()}
        t={t}
      />,
    )

    // 空列表只有「新建作品」卡片，没有会话栏，也不绑定会话。
    const grid = await screen.findByTestId('playbooks-script-grid')
    expect(grid.children).toHaveLength(1)
    expect(screen.queryByTestId('playbooks-conversation-pane')).toBeNull()
    expect(bench.retainSession).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('playbooks-tab-methods'))
    await waitFor(() => {
      expect(screen.getByText(defaultMethod('en').name)).toBeTruthy()
    })
  })

  it('creates a script from a pasted story when the scope has no documents or methods', async () => {
    const canvasId = newCanvasId()
    const scope: DocumentScope = { kind: 'canvas', id: canvasId }
    const bench = createFakeWorkbench([{ id: canvasId, title: '雾港' }])
    render(<PlaybooksWorkspace actions={bench.actions} queryClient={createPlaybooksQueryClient()} t={createTranslator('zh')} />)

    fireEvent.click(await screen.findByTestId('playbooks-new-script-card'))
    const modal = within(await screen.findByTestId('create-script-modal'))
    const count = () => modal.getByLabelText<HTMLInputElement>(zh.fieldEpisodes).value
    await waitFor(() => { expect(modal.getByTestId('playbook-method-picker-trigger').textContent).toContain(defaultMethod('zh-Hans').name) })
    expect(modal.queryByRole('radiogroup')).toBeNull()
    expect(count()).toBe('5')

    // 必填项缺失时在字段上说明，不写任何数据。
    fireEvent.click(modal.getByRole('button', { name: zh.createSubmit }))
    expect(modal.getByText(zh.validationTitleRequired)).toBeTruthy()
    expect(modal.getByText(zh.validationStoryRequired)).toBeTruthy()
    expect(bench.publishMethod).not.toHaveBeenCalled()

    fireEvent.change(modal.getByLabelText(zh.fieldTitle), { target: { value: '雾港密信' } })
    fireEvent.change(modal.getByLabelText(zh.fieldSource), { target: { value: '第一集林岚抵达雾港。第二集渡船失联。' } })
    expect(count()).toBe('2')
    fireEvent.click(modal.getByRole('button', { name: zh.createSubmit }))

    await waitFor(() => { expect(screen.getByTestId('script-detail-title').textContent).toBe('雾港密信') })
    const [document] = bench.documents.list(scope)
    expect(bench.documents.list(scope)).toHaveLength(1)
    expect(document).toMatchObject({ kind: 'text', title: '雾港密信' })
    const [script] = bench.playbooks.list(scope).items
    const view = bench.playbooks.read(script!.id)
    expect(view.source).toEqual({ documentId: document!.id, version: 1 })
    expect(view.episodes).toEqual([{ episode: 1, title: '第 1 集' }, { episode: 2, title: '第 2 集' }])
    expect(bench.playbooks.listMethods(scope).items).toHaveLength(0)
    expect(view.method).toMatchObject({ name: defaultMethod('zh-Hans').name, language: 'zh-Hans', stageCount: 4 })

    // 回到列表后卡片给出简介和集数。
    fireEvent.click(screen.getByTestId('script-detail-back'))
    const card = await screen.findByTestId(`playbook-script-card-${script!.id}`)
    await waitFor(() => { expect(card.textContent).toContain('第一集林岚抵达雾港') })
    expect(card.textContent).toContain('共 2 集')
  })

  it('hides episode controls and totals for a whole-work method even when the source mentions episodes', async () => {
    const scope: DocumentScope = { kind: 'canvas', id: newCanvasId() }
    const bench = createFakeWorkbench([{ id: scope.id, title: '随笔' }])
    bench.playbooks.publish(scope, {
      ...SAMPLE_METHOD_DEF,
      name: '随笔写作',
      stages: [{
        id: stageId, title: '正文',
        steps: [{ id: stepId, title: '初稿', instruction: '根据原文写一篇随笔。', scope: 'series', context: [{ kind: 'source' }] }],
      }],
    })
    render(<PlaybooksWorkspace actions={bench.actions} queryClient={createPlaybooksQueryClient()} t={createTranslator('zh')} />)
    fireEvent.click(await screen.findByTestId('playbooks-new-script-card'))
    const modal = within(await screen.findByTestId('create-script-modal'))
    fireEvent.change(modal.getByLabelText(zh.fieldTitle), { target: { value: '观后感' } })
    fireEvent.change(modal.getByLabelText(zh.fieldSource), { target: { value: '第八集的结尾' } })
    const submit = modal.getByRole<HTMLButtonElement>('button', { name: '新建作品' })
    await waitFor(() => { expect(submit.disabled).toBe(false) })
    expect(modal.queryByLabelText(zh.fieldEpisodes)).toBeNull()
    fireEvent.click(submit)
    expect((await screen.findByTestId('script-detail-title')).textContent).toBe('观后感')
    expect(screen.queryByLabelText(zh.detailEpisodeLabel)).toBeNull()
    expect(screen.queryByText(zh.manageEpisodes)).toBeNull()
    const [script] = bench.playbooks.list(scope).items
    expect(bench.playbooks.read(script!.id).episodes).toHaveLength(1)
    fireEvent.click(screen.getByTestId('script-detail-back'))
    const card = await screen.findByTestId(`playbook-script-card-${script!.id}`)
    await waitFor(() => { expect(card.textContent).toContain('第八集的结尾') })
    expect(card.textContent).not.toMatch(/共 \d+ 集/)
  })

  it('keeps the form after a failed creation and reuses the request ID on retry', async () => {
    const canvasId = newCanvasId()
    const scope: DocumentScope = { kind: 'canvas', id: canvasId }
    const bench = createFakeWorkbench([{ id: canvasId, title: 'Retry' }])
    const createFromText = vi.fn((s: DocumentScope, input: CreateFromTextInput) => Promise.resolve(bench.playbooks.createFromText(s, input, 'person')))
    const failure = Object.assign(new Error('disk full'), { code: 'HUA_PLY_STORAGE_FAILED' })
    createFromText.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure)
    render(
      <PlaybooksWorkspace actions={{ ...bench.actions, createFromText }} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />,
    )

    fireEvent.click(await screen.findByTestId('playbooks-new-script-button'))
    let modal = within(await screen.findByTestId('create-script-modal'))
    fireEvent.change(modal.getByLabelText(en.fieldTitle), { target: { value: 'Ferry' } })
    fireEvent.change(modal.getByLabelText(en.fieldSource), { target: { value: 'A ferry is lost.' } })
    fireEvent.change(modal.getByLabelText(en.fieldEpisodes), { target: { value: '5' } })
    await waitFor(() => { expect(modal.getByRole('button', { name: en.createSubmit })).toHaveProperty('disabled', false) })
    fireEvent.click(modal.getByRole('button', { name: en.createSubmit }))
    expect((await modal.findByRole('alert')).textContent).toBe(en.errorStorageFailed)

    expect(bench.documents.list(scope)).toEqual([])
    // 关闭后再打开，内容仍在。
    fireEvent.click(modal.getByRole('button', { name: en.kitCancel }))
    fireEvent.click(screen.getByTestId('playbooks-new-script-button'))
    modal = within(await screen.findByTestId('create-script-modal'))
    expect(modal.getByLabelText<HTMLInputElement>(en.fieldTitle).value).toBe('Ferry')
    expect(modal.getByLabelText<HTMLInputElement>(en.fieldEpisodes).value).toBe('5')

    const submit = async () => {
      await waitFor(() => { expect(modal.getByRole('button', { name: en.createSubmit })).toHaveProperty('disabled', false) })
      fireEvent.click(modal.getByRole('button', { name: en.createSubmit }))
    }
    await submit()
    expect((await modal.findByRole('alert')).textContent).toBe(en.errorStorageFailed)
    fireEvent.change(modal.getByLabelText(en.fieldSource), { target: { value: 'A ferry is found.' } })
    await submit()
    await waitFor(() => { expect(screen.getByTestId('script-detail-title').textContent).toBe('Ferry') })

    const [document, ...extra] = bench.documents.list(scope)
    const keys = createFromText.mock.calls.map(([, input]) => input.requestId)
    expect(keys[0]).toBe(keys[1])
    expect(keys[1]).not.toBe(keys[2])
    expect(extra).toEqual([])
    expect(bench.documents.read(document!.id)).toMatchObject({ version: 1, content: 'A ferry is found.' })
    expect(bench.publishMethod).toHaveBeenCalledTimes(1)
  })

  /** 打开新建弹窗并填好标题；首次创建失败，之后走真实的内存服务。 */
  async function openFailingOnce(bench: ReturnType<typeof createFakeWorkbench>, overrides: Partial<PlaybooksActions> = {}) {
    const createScript = vi.fn((s: DocumentScope, input: CreateScriptInput) => Promise.resolve(bench.playbooks.create(s, input)))
    createScript.mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'HUA_PLY_STORAGE_FAILED' }))
    render(
      <PlaybooksWorkspace
        actions={{ ...bench.actions, createScript, ...overrides }}
        queryClient={createPlaybooksQueryClient()}
        t={createTranslator()}
      />,
    )
    fireEvent.click(await screen.findByTestId('playbooks-new-script-button'))
    const modal = within(await screen.findByTestId('create-script-modal'))
    fireEvent.change(modal.getByLabelText(en.fieldTitle), { target: { value: 'Ferry' } })
    const submit = async () => {
      await waitFor(() => { expect(modal.getByRole('button', { name: en.createSubmit })).toHaveProperty('disabled', false) })
      fireEvent.click(modal.getByRole('button', { name: en.createSubmit }))
    }
    return { modal, submit, createScript }
  }

  it('keeps the chosen document when a refresh reorders the list, and asks again once it is gone', async () => {
    const canvasId = newCanvasId()
    const scope: DocumentScope = { kind: 'canvas', id: canvasId }
    const bench = createFakeWorkbench([{ id: canvasId, title: 'Reorder' }])
    const create = (title: string) => bench.documents.create(scope, { title, kind: 'text', content: title, author: 'person' })
    const [a, b] = [create('Story A'), create('Story B')]
    let listed = [a, b]
    const { modal, submit, createScript } = await openFailingOnce(bench, { listSourceDocuments: async () => listed })
    fireEvent.click(await modal.findByRole('radio', { name: en.sourceExisting }))
    const chosen = () => modal.getByTestId('create-script-document')
    expect(chosen().dataset.value).toBe(a.id)

    // 提交触发的刷新把 B 排到首位。
    listed = [b, a]
    await submit()
    expect((await modal.findByRole('alert')).textContent).toBe(en.errorStorageFailed)
    expect(chosen().dataset.value).toBe(a.id)

    listed = [b]
    createScript.mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'HUA_PLY_STORAGE_FAILED' }))
    await submit()
    expect(await modal.findByText(en.sourceMissing)).toBeTruthy()
    expect(createScript.mock.calls.map(([, input]) => input.source.documentId)).toEqual([a.id, a.id])
    await submit()
    expect(createScript).toHaveBeenCalledTimes(2)

    fireEvent.click(chosen())
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Story B' }))
    expect(modal.queryByText(en.sourceMissing)).toBeNull()
    await submit()
    await waitFor(() => { expect(createScript.mock.calls.at(-1)![1].source.documentId).toBe(b.id) })
  })

  it('locks the form while a creation is pending and unlocks it after a failure', async () => {
    const canvasId = newCanvasId()
    const scope: DocumentScope = { kind: 'canvas', id: canvasId }
    const bench = createFakeWorkbench([{ id: canvasId, title: 'Pending' }])
    bench.documents.create(scope, { title: 'Treatment', kind: 'text', content: 'Act 1', author: 'person' })
    let fail: ((error: Error) => void) | undefined
    const createScript = vi.fn(() => new Promise<ScriptView>((_resolve, reject) => { fail = reject }))
    const { modal, submit } = await openFailingOnce(bench, { createScript, createFromText: createScript })
    const locked = () => [
      modal.getByLabelText(en.fieldTitle),
      modal.getByLabelText(en.fieldEpisodes),
      modal.getByTestId('playbook-method-picker-trigger'),
      ...modal.getAllByRole('radio'),
      modal.queryByTestId('create-script-story') ?? modal.getByTestId('create-script-document'),
    ].map(control => (control as HTMLInputElement).disabled)

    await modal.findByRole('radio', { name: en.sourceExisting })
    fireEvent.change(modal.getByLabelText(en.fieldSource), { target: { value: 'My story' } })
    for (const mode of [en.sourcePaste, en.sourceExisting]) {
      fireEvent.click(modal.getByRole('radio', { name: mode }))
      const calls = createScript.mock.calls.length
      fireEvent.click(modal.getByTestId('playbook-method-picker-trigger'))
      modal.getByTestId('playbook-method-picker-popover')
      await submit()
      await waitFor(() => { expect(createScript).toHaveBeenCalledTimes(calls + 1) })
      expect(new Set(locked())).toEqual(new Set([true]))
      expect(modal.queryByTestId('playbook-method-picker-popover')).toBeNull()
      await act(async () => { fail?.(new Error('offline')) })
      await modal.findByRole('alert')
      expect(new Set(locked())).toEqual(new Set([false]))
      expect(modal.queryByTestId('playbook-method-picker-popover')).toBeNull()
    }
    fireEvent.click(modal.getByTestId('playbook-method-picker-trigger'))
    modal.getByTestId('playbook-method-picker-popover')
    expect(modal.getByLabelText<HTMLInputElement>(en.fieldTitle).value).toBe('Ferry')
  })

  it('closes only the method list with Escape, then the dialog', async () => {
    const canvasId = newCanvasId()
    const bench = createFakeWorkbench([{ id: canvasId, title: 'Keys' }])
    render(<PlaybooksWorkspace actions={bench.actions} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
    fireEvent.click(await screen.findByTestId('playbooks-new-script-button'))
    const modal = await screen.findByTestId('create-script-modal')
    expect(document.activeElement).toBe(within(modal).getByLabelText(en.fieldTitle))
    fireEvent.click(within(modal).getByTestId('playbook-method-picker-trigger'))
    fireEvent.keyDown(await within(modal).findByRole('searchbox'), { key: 'Escape' })
    expect(within(modal).queryByTestId('playbook-method-picker-popover')).toBeNull()
    expect(screen.queryByTestId('create-script-modal')).toBeTruthy()
    fireEvent.keyDown(within(modal).getByLabelText(en.fieldTitle), { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByTestId('create-script-modal')).toBeNull() })
  })

  it('recovers from scope, script list, method library, create, and script detail failures', async () => {
    const t = createTranslator('en')
    const canvasId = newCanvasId()
    const scope: DocumentScope = { kind: 'canvas', id: canvasId }
    const bench = createFakeWorkbench([{ id: canvasId, title: 'Retry Canvas' }])
    const method = bench.playbooks.publish(scope, SAMPLE_METHOD_DEF)
    const source = bench.documents.create(scope, { title: 'Novel Outline', kind: 'text', content: 'Chapter 1', author: 'person' })

    let failScopes = true
    let failScripts = true
    let failCreate = true
    let failRead = true

    const readScript = vi.fn(async (id: ScriptId, focus?: Position) => {
      if (failRead) throw Object.assign(new Error('storage unavailable'), { code: 'HUA_PLY_STORAGE_FAILED' })
      return bench.playbooks.read(id, focus)
    })
    const flakyActions: PlaybooksActions = {
      ...bench.actions,
      listCanvases: vi.fn(async () => {
        if (failScopes) throw new Error('HUA_PLY_STORAGE_FAILED')
        return [{ id: canvasId, title: 'Retry Canvas' }]
      }),
      listScripts: vi.fn(async (s: DocumentScope, page?: Page) => {
        if (failScripts) throw new Error('HUA_PLY_STORAGE_FAILED')
        return bench.playbooks.list(s, page)
      }),
      createScript: vi.fn(async (s: DocumentScope, input: CreateScriptInput) => {
        if (failCreate) throw Object.assign(new Error('disk full'), { code: 'HUA_PLY_STORAGE_FAILED' })
        return bench.playbooks.create(s, input)
      }),
      readScript,
    }

    const queryClient = createPlaybooksQueryClient()
    render(
      <PlaybooksWorkspace
        actions={flakyActions}
        queryClient={queryClient}
        t={t}
      />,
    )

    // 1. Scope load failure -> retry
    await waitFor(() => {
      expect(screen.getByTestId('playbooks-scope-error')).toBeTruthy()
    })
    failScopes = false
    fireEvent.click(within(screen.getByTestId('playbooks-scope-error')).getByRole('button', { name: 'Retry' }))

    // 2. Script list failure -> retry
    await waitFor(() => {
      expect(screen.getByTestId('playbooks-scripts-error')).toBeTruthy()
    })
    failScripts = false
    fireEvent.click(within(screen.getByTestId('playbooks-scripts-error')).getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(screen.getByTestId('playbooks-new-script-card')).toBeTruthy()
    })

    // 3. Create work failure -> safe localized alert, modal stays open
    fireEvent.click(screen.getByTestId('playbooks-new-script-button'))
    const modal = await screen.findByTestId('create-script-modal')
    fireEvent.change(within(modal).getByLabelText(en.fieldTitle), { target: { value: 'Rainy Night' } })
    fireEvent.click(await within(modal).findByRole('radio', { name: en.sourceExisting }))
    fireEvent.click(within(modal).getByTestId('playbook-method-picker-trigger'))
    const popover = await screen.findByTestId('playbook-method-picker-popover')
    fireEvent.click(await within(popover).findByRole('button', { name: new RegExp(method.name) }))
    await waitFor(() => {
      expect(within(modal).getByTestId('create-script-document').textContent).toContain(source.title)
    })
    fireEvent.change(within(modal).getByLabelText(en.fieldEpisodes), { target: { value: '2' } })
    fireEvent.click(within(modal).getByRole('button', { name: en.createSubmit }))
    expect((await within(modal).findByRole('alert')).textContent).toContain('Failed to save or load Writing data.')

    // 4. Create succeeds -> navigate to script detail; also verify detail error + reload on an uncached script
    failCreate = false
    fireEvent.click(within(modal).getByRole('button', { name: en.createSubmit }))
    await waitFor(() => {
      expect(screen.getByTestId('script-detail-title').textContent).toBe('Rainy Night')
    })
    const episodeSelect = screen.getByLabelText<HTMLSelectElement>('Episode')
    failRead = false
    const readsBeforeFocusChange = readScript.mock.calls.length
    fireEvent.change(episodeSelect, { target: { value: '2' } })
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLSelectElement>('Episode').value).toBe('2')
      expect(readScript.mock.calls.length).toBeGreaterThan(readsBeforeFocusChange)
      expect(screen.queryByTestId('script-detail-error')).toBeNull()
      expect(screen.getByText(/Focused step:/)).toBeTruthy()
    })
    // Seed a second script directly in fake store (not cached in QueryClient) and open it while readScript fails
    bench.playbooks.create(scope, {
      title: 'Uncached Script',
      methodId: method.id,
      source: { documentId: source.id, version: source.currentVersion },
      episodes: [{ episode: 1, title: 'Ep 1' }],
    })
    fireEvent.click(screen.getByTestId('script-detail-back'))
    await act(async () => {
      await queryClient.invalidateQueries()
    })
    const uncachedCard = await screen.findByRole('button', { name: /Continue writing: Uncached Script/ })
    failRead = true
    fireEvent.click(uncachedCard)
    await waitFor(() => {
      expect(screen.getByTestId('script-detail-error')).toBeTruthy()
    })
    failRead = false
    expect(screen.getByTestId('script-detail-error').textContent).toContain('Failed to save or load Writing data.')
    const readsBeforeReload = readScript.mock.calls.length
    fireEvent.click(within(screen.getByTestId('script-detail-error')).getByRole('button', { name: 'Reload' }))
    await waitFor(() => {
      expect(readScript.mock.calls.length).toBeGreaterThan(readsBeforeReload)
      expect(screen.getByTestId('script-detail-title').textContent).toBe('Uncached Script')
      expect(screen.getByText(/Focused step:/)).toBeTruthy()
    })
  })

  it('keeps a requested method selected while the cold method list loads', async () => {
    const t = createTranslator('en')
    const canvasId = newCanvasId()
    const scope: DocumentScope = { kind: 'canvas', id: canvasId }
    const bench = createFakeWorkbench([{ id: canvasId, title: 'Method Canvas' }])
    const first = bench.playbooks.publish(scope, SAMPLE_METHOD_DEF)
    const target = bench.playbooks.publish(scope, {
      ...SAMPLE_METHOD_DEF,
      name: 'Target Method',
    })
    let resolveMethods: (page: PageOf<MethodSummary>) => void = () => {}
    const actions: PlaybooksActions = {
      ...bench.actions,
      listMethods: vi.fn(() => new Promise<PageOf<MethodSummary>>(resolve => { resolveMethods = resolve })),
    }
    render(
      <PlaybooksWorkspace
        actions={actions}
        queryClient={createPlaybooksQueryClient()}
        t={t}
      />,
    )
    await waitFor(() => {
      expect(screen.getByTestId('playbooks-new-script-card')).toBeTruthy()
    })
    await act(async () => {
      bench.emitNavigate({ view: 'methods', methodId: target.id })
    })
    await screen.findByTestId('methods-loading')
    expect(first.id).not.toBe(target.id)
    resolveMethods(bench.playbooks.listMethods(scope))
    await waitFor(() => {
      expect(screen.getByTestId('method-snapshot-detail').textContent).toContain('Target Method')
    })
  })

  it('prevents duplicate script submissions while a creation request is in flight', async () => {
    const t = createTranslator('en')
    const canvasId = newCanvasId()
    const scope: DocumentScope = { kind: 'canvas', id: canvasId }
    const bench = createFakeWorkbench([{ id: canvasId, title: 'Dedup Canvas' }])
    const method = bench.playbooks.publish(scope, SAMPLE_METHOD_DEF)
    const source = bench.documents.create(scope, { title: 'Treatment', kind: 'text', content: 'Act 1', author: 'person' })

    let resolveCreate: ((view: ScriptView) => void) | undefined
    const createSpy = vi.fn((s: DocumentScope, input: CreateScriptInput) => new Promise<ScriptView>(resolve => {
      resolveCreate = resolve
      void s
      void input
    }))

    const actions: PlaybooksActions = {
      ...bench.actions,
      createScript: createSpy,
    }

    render(
      <PlaybooksWorkspace
        actions={actions}
        queryClient={createPlaybooksQueryClient()}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('playbooks-new-script-card')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('playbooks-new-script-button'))
    const modal = await screen.findByTestId('create-script-modal')
    fireEvent.change(within(modal).getByLabelText(en.fieldTitle), { target: { value: 'Double Click Test' } })
    fireEvent.click(await within(modal).findByRole('radio', { name: en.sourceExisting }))
    fireEvent.click(within(modal).getByTestId('playbook-method-picker-trigger'))
    const popover = await screen.findByTestId('playbook-method-picker-popover')
    fireEvent.click(await within(popover).findByRole('button', { name: new RegExp(method.name) }))
    await waitFor(() => {
      expect(within(modal).getByTestId('create-script-document').textContent).toContain(source.title)
    })

    // Configure 2 episodes
    fireEvent.change(within(modal).getByLabelText(en.fieldEpisodes), { target: { value: '2' } })

    const submitButton = within(modal).getByRole<HTMLButtonElement>('button', { name: en.createSubmit })
    await waitFor(() => { expect(submitButton.disabled).toBe(false) })

    // Fire rapid double-submit before the first request settles
    fireEvent.click(submitButton)
    fireEvent.submit(modal)
    fireEvent.click(submitButton)

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(1)
      expect(submitButton.disabled).toBe(true)
    })

    const actualCreated = bench.playbooks.create(scope, {
      title: 'Double Click Test',
      methodId: method.id,
      source: { documentId: source.id, version: source.currentVersion },
      episodes: [
        { episode: 1, title: 'Episode 1' },
        { episode: 2, title: 'Episode 2' },
      ],
    })

    await act(async () => {
      resolveCreate?.(actualCreated)
    })

    await waitFor(() => {
      expect(screen.getByTestId('script-detail-title').textContent).toBe('Double Click Test')
    })
  })

  it('method cards keep the built-in read only, copy, rename, activate and confirm deletion', async () => {
    const scope = { kind: 'canvas', id: newCanvasId() } as const
    const bench = createFakeWorkbench([{ id: scope.id, title: 'Studio' }])
    bench.playbooks.publish(scope, SAMPLE_METHOD_DEF)
    render(<PlaybooksWorkspace actions={bench.actions} queryClient={createPlaybooksQueryClient()} t={createTranslator('en')} />)
    fireEvent.click(await screen.findByTestId('playbooks-tab-methods'))
    const menu = async (name: string) => {
      const button = await screen.findByRole('button', { name: 'More actions for ' + name })
      await waitFor(() => { expect(button.hasAttribute('disabled')).toBe(false) })
      fireEvent.click(button)
    }
    const choose = async (name: string) => { fireEvent.click(await screen.findByRole('menuitem', { name })) }
    await menu(defaultMethod('en').name)
    expect(screen.queryByText(en.methodDelete)).toBeNull()
    expect(screen.queryByText(en.methodRename)).toBeNull()
    await choose(en.methodCopy)
    await menu(defaultMethod('en').name + ' (copy)')
    await choose(en.methodRename)
    const rename = within(await screen.findByRole('dialog'))
    fireEvent.change(rename.getByLabelText(en.methodName), { target: { value: 'Custom' } })
    fireEvent.click(rename.getByRole('button', { name: en.methodRename }))
    await menu('Custom')
    await choose(en.methodSetDefault)
    await waitFor(() => { expect(bench.playbooks.listMethods(scope).defaultMethod?.name).toBe('Custom') })
    await menu(SAMPLE_METHOD_DEF.name)
    await choose(en.methodDelete)
    expect(bench.playbooks.listMethods(scope).items).toHaveLength(2)
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.methodDelete }))
    await waitFor(() => { expect(bench.playbooks.listMethods(scope).items).toHaveLength(1) })
    fireEvent.click(screen.getByTestId('playbooks-tab-scripts'))
    fireEvent.click(await screen.findByTestId('playbooks-new-script-card'))
    await waitFor(() => { expect(screen.getByTestId('playbook-method-picker-trigger').textContent).toContain('Custom') })
  })

  it('rejects invalid files, previews before importing, and allows cancel and retry of the same file', async () => {
    const scope = { kind: 'canvas', id: newCanvasId() } as const
    const bench = createFakeWorkbench([{ id: scope.id, title: 'Studio' }])
    render(<PlaybooksWorkspace actions={bench.actions} queryClient={createPlaybooksQueryClient()} t={createTranslator('en')} />)
    fireEvent.click(await screen.findByTestId('playbooks-tab-methods'))
    const input = await screen.findByLabelText(en.methodImport)
    const load = (text: string) => { fireEvent.change(input, { target: { files: [{ text: async () => text }] } }) }
    load('{')
    await screen.findByText(en.methodInvalidFile)
    const json = JSON.stringify({ format: 'hua.script-playbook.v1', definition: SAMPLE_METHOD_DEF })
    load(json)
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByText(SAMPLE_METHOD_DEF.name)).toBeTruthy()
    fireEvent.click(dialog.getByText(en.cancel))
    expect(bench.publishMethod).not.toHaveBeenCalled()
    load(json)
    fireEvent.click(within(await screen.findByRole('dialog')).getByText(en.methodConfirm))
    await waitFor(() => { expect(bench.publishMethod).toHaveBeenCalledTimes(1) })
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(bench.playbooks.listMethods(scope).items[0]?.name).toBe(SAMPLE_METHOD_DEF.name)
  })

  it('supports method library inspection, using a method to create, and conversation that appears once a script is open', async () => {
    const t = createTranslator('en')
    const canvasId = newCanvasId()
    const scope: DocumentScope = { kind: 'canvas', id: canvasId }
    const sessionId = SessionId('sess-main-1')
    const bench = createFakeWorkbench([{ id: canvasId, title: 'Main Canvas', sessionId }])
    const method = bench.playbooks.publish(scope, SAMPLE_METHOD_DEF)
    bench.documents.create(scope, { title: 'Source Story', kind: 'text', content: 'Once upon a time', author: 'person' })

    const MockSessionProvider: SessionProviderComponent = ({ session, children }) => (
      <div data-session-bound={session?.sessionId ?? 'none'} data-testid="mock-session-provider">
        {children}
      </div>
    )
    const mockRenderSlot: PropsRenderSlots<'hua.playbooks.conversation'>['renderSlot'] = () => (
      <div data-testid="embedded-conversation">Active conversation stream</div>
    )

    render(
      <PlaybooksWorkspace
        SessionProvider={MockSessionProvider}
        actions={bench.actions}
        queryClient={createPlaybooksQueryClient()}
        renderSlot={mockRenderSlot}
        t={t}
      />,
    )

    await screen.findByTestId('playbooks-new-script-card')
    expect(screen.queryByTestId('mock-session-provider')).toBeNull()
    expect(bench.retainSession).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('playbooks-tab-methods'))
    fireEvent.click(await screen.findByText(method.name))
    await waitFor(() => {
      expect(screen.getByTestId('method-snapshot-detail')).toBeTruthy()
      expect(screen.getByText('Episode Drafting')).toBeTruthy()
    })
    expect(screen.getByTestId('method-snapshot-detail').textContent).toContain('Chinese · ' + en.methodDelivery + ': Episode Drafting / Script Draft')
    fireEvent.click(screen.getByTestId('method-use-to-create'))

    const modal = await screen.findByTestId('create-script-modal')
    expect(within(modal).getByTestId('playbook-method-picker-trigger').textContent).toContain(method.name)
    fireEvent.change(within(modal).getByLabelText(en.fieldTitle), { target: { value: 'Midnight Train' } })
    fireEvent.click(await within(modal).findByRole('radio', { name: en.sourceExisting }))
    const submit = within(modal).getByRole<HTMLButtonElement>('button', { name: en.createSubmit })
    await waitFor(() => { expect(submit.disabled).toBe(false) })
    fireEvent.click(submit)

    await waitFor(() => {
      expect(screen.getByTestId('script-detail-title').textContent).toBe('Midnight Train')
    })

    await waitFor(() => {
      expect(screen.getByTestId('mock-session-provider').getAttribute('data-session-bound')).toBe(sessionId)
      expect(screen.getByTestId('embedded-conversation')).toBeTruthy()
    })
    expect(bench.retainSession).toHaveBeenCalledWith(sessionId)

    await act(async () => {
      bench.emitNavigate({ view: 'methods', methodId: method.id })
    })
    await waitFor(() => {
      expect(screen.getByTestId('method-library-view')).toBeTruthy()
    })
    expect(screen.queryByTestId('playbooks-conversation-pane')).toBeNull()
  })

  it('starts on the canvas the canvas panel showed last', async () => {
    const first = { id: newCanvasId(), title: 'First' }
    const second = { id: newCanvasId(), title: 'Second' }
    const bench = createFakeWorkbench([first, second])
    const listScripts = vi.fn((scope: DocumentScope, page?: Page) => Promise.resolve(bench.playbooks.list(scope, page)))
    const actions: PlaybooksActions = { ...bench.actions, listScripts, currentCanvas: () => second.id }
    render(<PlaybooksWorkspace actions={actions} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
    expect((await screen.findByTestId('playbooks-canvas-menu')).textContent).toBe(`${en.canvasMenu} · Second`)
        await waitFor(() => { expect(listScripts).toHaveBeenCalledWith({ kind: 'canvas', id: second.id }, undefined) })
  })
})

describe('分集画布阶段', () => {
  it('按当前分集打开阶段，失败时提示并可重试', async () => {
    const canvasId = newCanvasId()
    const scope: DocumentScope = { kind: 'canvas', id: canvasId }
    const bench = createFakeWorkbench([{ id: canvasId, title: '雾港' }])
    const method = bench.playbooks.publish(scope, SAMPLE_METHOD_DEF)
    const source = bench.documents.create(scope, { title: '原文', kind: 'text', content: '雾', author: 'person' })
    const script = bench.playbooks.create(scope, {
      title: '雾港密信', methodId: method.id, source: { documentId: source.id, version: source.currentVersion },
      episodes: [{ episode: 1, title: '来信' }, { episode: 2, title: '渡口' }],
    })
    render(<PlaybooksWorkspace actions={bench.actions} queryClient={createPlaybooksQueryClient()} t={key => zh[key]} />)
    await waitFor(() => { expect(screen.getByTestId('playbooks-workspace')).toBeTruthy() })
    act(() => { bench.emitNavigate({ canvasId, scope, scriptId: script.id, position: { stageId, stepId, episode: 2 } }) })

    bench.openEpisodeStage.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(await screen.findByRole('button', { name: '本集分镜视频' }))
    expect((await screen.findByRole('alert')).textContent).toBe(zh.stageOpenFailed)
    fireEvent.click(screen.getByRole('button', { name: '本集资产' }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
    const target = { canvasId, scope, scriptId: script.id, episodeKey: 2, scriptTitle: '雾港密信', position: { stageId, stepId, episode: 2 } }
    expect(bench.openEpisodeStage.mock.calls).toEqual([
      [{ ...target, kind: 'episode_shots' }], [{ ...target, kind: 'episode_assets' }],
    ])
  })
})

describe('ui-playbooks Cordis client plugin registration', () => {
  it('mounts playbooks remote, registers main panel + sidebar entry + conversation slot, and handles canvas round-trip', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(async () => { await runtime.dispose() })
    const { ctx } = runtime
    const locale = new LocaleRuntime(ctx)
    ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)

    const canvasId = newCanvasId()
    const scope: DocumentScope = { kind: 'canvas', id: canvasId }
    const sessionId = SessionId('sess-plugin-1')
    await runtime.sessions.add({ id: sessionId })
    const bench = createFakeWorkbench([{ id: canvasId, title: 'Plugin Canvas', sessionId }])
    const method = bench.playbooks.publish(scope, SAMPLE_METHOD_DEF)
    const source = bench.documents.create(scope, { title: 'Plugin Source', kind: 'text', content: 'Body', author: 'person' })
    const script = bench.playbooks.create(scope, {
      title: 'Plugin Seeded Script',
      methodId: method.id,
      source: { documentId: source.id, version: source.currentVersion },
      episodes: [{ episode: 1, title: 'Episode 1' }, { episode: 2, title: 'Episode 2' }],
    })
    bench.playbooks.update({ scriptId: script.id, expectedRevision: script.revision }, {
      kind: 'deleteEpisode', episode: 1, confirmed: false,
    })

    const selectedPanels: (MainPanelId | null)[] = []
    ctx.provide('layout', {
      selectPanel(id: MainPanelId | null) { selectedPanels.push(id) },
    } as never)

    const sections = { episode_assets: newNodeId(), episode_shots: newNodeId() }
    const edit = vi.fn(async (_target: unknown, { kind }: { kind: keyof typeof sections }) =>
      ({ ok: true as const, value: { seq: 1, nodeId: sections[kind] } }))
    const mountRemote = vi.spyOn(runtime.remote, '$mount').mockResolvedValue(async () => {})
    runtime.remote.provideNamespaces({
      chains: { watch: vi.fn(), outcome: vi.fn() },
      compose: { plan: vi.fn(), validate: vi.fn(), create: vi.fn() },
      playbooks: {
        list: vi.fn(async (s?: DocumentScope, page?: Page) => ({ ok: true as const, value: bench.playbooks.list(s ?? scope, page) })),
        read: vi.fn(async (id: ScriptId, focus?: Position) => ({ ok: true as const, value: bench.playbooks.read(id, focus) })),
        createFromText: vi.fn(async (s: DocumentScope | null, input: CreateFromTextInput) =>
          ({ ok: true as const, value: bench.playbooks.createFromText(s ?? scope, input, 'person') })),
        create: vi.fn(async (s: DocumentScope | null, input: CreateScriptInput) => ({ ok: true as const, value: bench.playbooks.create(s ?? scope, input) })),
        listMethods: vi.fn(async (s?: DocumentScope, page?: Page) => ({ ok: true as const, value: bench.playbooks.listMethods(s ?? scope, page) })),
        method: vi.fn(async (id: MethodId) => ({ ok: true as const, value: bench.playbooks.method(id) })),
        watch: vi.fn(() => (async function* () {})()),
      },
      canvas: {
        list: vi.fn(async () => ({
          ok: true as const,
          value: { items: [{ id: canvasId, title: 'Plugin Canvas', sessionId }], views: [] },
        })),
        edit,
      },
      documents: {
        // 与 Remote 客户端一致，实参个数须等于声明的参数个数。
        list: vi.fn(async (...args: [DocumentScope, undefined]) => {
          if (args.length !== 2) throw new Error(`documents/list expected 2 argument(s), got ${String(args.length)}`)
          return { ok: true as const, value: bench.documents.list(args[0]) }
        }),
        read: vi.fn(async (id: DocumentId) => ({ ok: true as const, value: bench.documents.read(id) })),
        create: vi.fn(async (s: DocumentScope, input: CreateDocumentInput) =>
          ({ ok: true as const, value: bench.documents.create(s, input) })),
      },
      canvasLayout: {
        ensureMainSession: vi.fn(async () => ({ ok: true as const, value: { sessionId } })),
      },
    })

    let pinned: NodeId | undefined
    ctx.on('hua/canvas/navigate', target => {
      expect(target).toEqual({ canvasId, nodeId: target.nodeId, pinned: true })
      pinned = target.nodeId
    })
    function MainHost({ renderSlot }: PropsRenderSlots<'main' | 'hua.canvas.stage'>) {
      const [section, show] = useState<NodeId>()
      return <div data-testid="main-host">
        {renderSlot('main', {}, { entryKey: PLAYBOOKS_PANEL_ID })}
        <button onClick={() => { show(pinned) }} type="button">refresh stage</button>
        {section && renderSlot('hua.canvas.stage', { canvasId, sectionNodeId: section })}
      </div>
    }

    await runtime.root.declare({
      main: { kind: 'keyed', scope: 'root' },
      'hua.canvas.stage': { kind: 'single', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
    }, MainHost)

    await runtime.mount(uiPlaybooks)

    // Mount playbooks and compose (never re-mounting canvasRemote or documentsRemote)
    expect(mountRemote).toHaveBeenCalledTimes(2)

    // Emit hua/playbooks/navigate -> selects PLAYBOOKS_PANEL_ID
    ctx.emit('hua/playbooks/navigate', { view: 'scripts' })
    expect(selectedPanels).toEqual([PLAYBOOKS_PANEL_ID])

    const view = runtime.renderRoot()
    await waitFor(() => { expect(view.getByText('Plugin Seeded Script')).toBeTruthy() })
    expect(runtime.sessions.retainInfo(sessionId).getSnapshot().referenceCount).toBe(0)

    // 新建作品的原文来自 DOC Remote，粘贴的内容经它存为文档。
    const updated = vi.fn()
    ctx.on('hua/documents/client-updated', updated)
    fireEvent.click(view.getByTestId('playbooks-new-script-button'))
    const form = within(await view.findByTestId('create-script-modal'))
    fireEvent.click(await form.findByRole('radio', { name: 'Existing document' }))
    expect(form.getByTestId('create-script-document').textContent).toContain('Plugin Source')
    fireEvent.click(form.getByRole('radio', { name: 'Paste text' }))
    fireEvent.change(form.getByLabelText('Title'), { target: { value: 'Pasted' } })
    fireEvent.change(form.getByLabelText('Story or source text'), { target: { value: 'A new story' } })
    const submit = form.getByRole<HTMLButtonElement>('button', { name: 'Create work' })
    await waitFor(() => { expect(submit.disabled).toBe(false) })
    fireEvent.click(submit)
    await waitFor(() => { expect(view.getByTestId('script-detail-title').textContent).toBe('Pasted') })
    expect(updated).toHaveBeenCalledTimes(1)
    await waitFor(() => { expect(runtime.sessions.retainInfo(sessionId).getSnapshot().referenceCount).toBeGreaterThan(0) })
    fireEvent.click(view.getByTestId('script-detail-back'))

    // 从分集打开分镜视频，固定进入 Host 返回的分区。
    fireEvent.click(await view.findByRole('button', { name: /Continue writing: Plugin Seeded Script/ }))
    fireEvent.click(await view.findByRole('button', { name: 'Episode shots' }))
    await waitFor(() => { expect(pinned).toBe(sections.episode_shots) })
    expect(edit).toHaveBeenLastCalledWith({ canvasId }, {
      op: 'ensure_section', kind: 'episode_shots', scriptId: script.id, episode: 2, title: 'Ep. 1 · Episode shots',
    })
    fireEvent.click(view.getByText('refresh stage'))
    const bar = within(await view.findByTestId('episode-stage-bar'))
    expect(bar.getByRole('button', { name: 'Episode shots' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(bar.getByRole('button', { name: 'Episode assets' }))
    await waitFor(() => { expect(pinned).toBe(sections.episode_assets) })
    expect(edit).toHaveBeenLastCalledWith({ canvasId }, {
      op: 'ensure_section', kind: 'episode_assets', scriptId: script.id, episode: 2, title: 'Ep. 1 · Episode assets',
    })

    // 返回文字创作，回到原作品和原分集。
    const navigated = vi.fn()
    ctx.on('hua/playbooks/navigate', navigated)
    fireEvent.click(view.getByText('refresh stage'))
    await waitFor(() => { expect(view.getByTestId('episode-stage-bar')).toBeTruthy() })
    fireEvent.click(within(view.getByTestId('episode-stage-bar')).getByRole('button', { name: 'Back to Writing' }))
    expect(navigated).toHaveBeenCalledExactlyOnceWith({ canvasId, scope, scriptId: script.id, position: { stageId, stepId, episode: 1 } })
    expect(selectedPanels.at(-1)).toBe(PLAYBOOKS_PANEL_ID)
  })
})

describe('method editor', () => {
  async function openEditor(builtin = false) {
    // jsdom has no native modal lifecycle.
    const proto = HTMLDialogElement.prototype
    const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
    HTMLElement.prototype.scrollIntoView = vi.fn()
    const original = Object.getOwnPropertyDescriptors(proto)
    Object.assign(proto, {
      showModal(this: HTMLDialogElement) { this.open = true },
      close(this: HTMLDialogElement) { this.open = false },
    })
    onTestFinished(() => {
      if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll)
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
      Reflect.deleteProperty(proto, 'showModal')
      Reflect.deleteProperty(proto, 'close')
      Object.defineProperties(proto, original)
    })
    const t = createTranslator()
    const scope = { kind: 'canvas', id: newCanvasId() } as const
    const bench = createFakeWorkbench([{ id: scope.id, title: 'Studio' }])
    const delivery = brandString<StepId>('final')
    const method = bench.playbooks.publish(scope, {
      ...SAMPLE_METHOD_DEF,
      delivery: { stageId, stepId: delivery },
      stages: [{
        id: stageId, title: 'Writing',
        steps: [
          { id: stepId, title: 'Draft', instruction: 'Write', context: [{ kind: 'source' }], scope: 'series' },
          { id: delivery, title: 'Final', instruction: 'Polish', context: [{ kind: 'step', stageId, stepId }], scope: 'series' },
        ],
      }],
    })
    const source = bench.documents.create(scope, { title: 'Story', kind: 'text', content: 'Rain', author: 'person' })
    const script = bench.playbooks.create(scope, {
      title: 'Existing', methodId: method.id, source: { documentId: source.id, version: source.currentVersion },
      episodes: [{ episode: 1, title: 'Pilot' }],
    })
    let reset: (() => void) | undefined
    const actions: PlaybooksActions = {
      ...bench.actions,
      onReset(listener) {
        reset = listener
        return () => { reset = undefined }
      },
    }
    render(<PlaybooksWorkspace actions={actions} queryClient={createPlaybooksQueryClient()} t={t} />)
    fireEvent.click(await screen.findByTestId('playbooks-tab-methods'))
    fireEvent.click(await screen.findByText(builtin ? defaultMethod('en').name : method.name))
    fireEvent.click(await screen.findByText(en.editCopy))
    return { bench, script, method, reset: () => reset?.(), editor: within(screen.getByRole('dialog')) }
  }

  it('saves an edited built-in as a new default while keeping the old work and original instructions', async () => {
    const { bench, editor, method, script } = await openEditor(true)
    const original = defaultMethod('en')
    const first = editor.getAllByLabelText(en.instruction)[0]
    if (!first) throw new Error('Missing writing instructions')
    fireEvent.change(first, { target: { value: 'My opening' } })
    fireEvent.click(editor.getByText(en.publish))
    const name = original.name + ' (my version)'
    await waitFor(() => { expect(bench.playbooks.listMethods(method.scope).defaultMethod?.name).toBe(name) })
    expect(bench.playbooks.read(script.id).method).toEqual(method)
    const saved = bench.playbooks.listMethods(method.scope).defaultMethod!
    const copy = bench.playbooks.method(saved.id)
    const stage = original.stages[0]!
    const steps = stage.steps.with(0, { ...stage.steps[0]!, instruction: 'My opening' })
    expect(copy.stages).toEqual(original.stages.with(0, { ...stage, steps }))
    expect(copy.modules).toEqual(original.modules)
    expect(defaultMethod('en')).toEqual(original)
  })

  it.each([
    ['listMethods', en.methodsError],
    ['listCanvases', en.scopeError],
  ] as const)('keeps unpublished instructions through a failed %s refresh and retry', async (list, message) => {
    const { bench, editor, reset } = await openEditor()
    const instruction = editor.getByDisplayValue('Write')
    fireEvent.change(instruction, { target: { value: 'Unsaved writing instructions' } })
    const request = vi.mocked(bench.actions[list])
    request.mockRejectedValueOnce(new Error('Offline'))
    act(reset)
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText(message)).toBeTruthy()
    expect(screen.getByDisplayValue('Unsaved writing instructions')).toBe(instruction)
    const calls = request.mock.calls.length
    fireEvent.click(within(screen.getByRole('dialog')).getByText(en.retry))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
    expect(request).toHaveBeenCalledTimes(calls + 1)
    expect(screen.getByDisplayValue('Unsaved writing instructions')).toBe(instruction)
    expect(bench.publishMethod).not.toHaveBeenCalled()
  })

  it('keeps a deleted input visible and focuses its consumer before any RPC', async () => {
    const { bench, editor } = await openEditor()
    fireEvent.click(within(editor.getByRole('group', { name: /1.1 · Draft/ })).getByText(en.removeStep))
    fireEvent.click(editor.getByText(en.publish))
    expect(document.activeElement).toBe(editor.getByLabelText(en.inputMaterial))
    expect(editor.getByText(en.brokenRef)).toBeTruthy()
    expect(bench.publishMethod).not.toHaveBeenCalled()
  })

  it('blocks a forward reference, then publishes reordered copies without changing existing scripts', async () => {
    const { bench, method, script, editor } = await openEditor()
    fireEvent.click(within(editor.getByRole('group', { name: /1.1 ·/ })).getByText(en.moveDown))
    fireEvent.click(editor.getByText(en.publish))
    expect(editor.getByText(en.brokenRef)).toBeTruthy()
    expect(bench.publishMethod).not.toHaveBeenCalled()
    fireEvent.click(within(editor.getByRole('group', { name: /1.1 ·/ })).getByText(en.moveDown))
    fireEvent.click(editor.getByText(en.copyStage))
    const [moveStage] = editor.getAllByText(en.moveDown)
    if (!moveStage) throw new Error('Missing stage control')
    fireEvent.click(moveStage)
    fireEvent.change(editor.getByLabelText(en.methodName), { target: { value: 'Revised' } })
    fireEvent.click(editor.getByText(en.publish))
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: en.editorTitle })).toBeNull() })
    expect(bench.publishMethod).toHaveBeenCalledTimes(1)
    const summary = bench.playbooks.listMethods(method.scope).items.find(item => item.name === 'Revised')
    const published = summary && bench.playbooks.method(summary.id)
    if (!published) throw new Error('Missing published snapshot')
    expect(published.id).not.toBe(method.id)
    expect(published.stages[1]).toEqual(method.stages[0])
    const copy = published.stages[0]
    if (!copy?.steps[0] || !copy.steps[1]) throw new Error('Missing copied steps')
    expect(copy.id).not.toBe(stageId)
    expect(copy.steps[1].context).toEqual([{ kind: 'step', stageId: copy.id, stepId: copy.steps[0].id }])
    expect(bench.playbooks.read(script.id).method).toEqual(method)
    expect((await screen.findByTestId('method-snapshot-detail')).textContent).toContain('Revised')
  })

  it('requires a replacement delivery and publishes the first episode step with its continuity window', async () => {
    const { bench, editor, method } = await openEditor()
    fireEvent.click(within(editor.getByRole('group', { name: /1.2 · Final/ })).getByText(en.removeStep))
    fireEvent.click(editor.getByText(en.publish))
    expect(document.activeElement).toBe(editor.getByLabelText(en.methodDelivery))
    expect(bench.publishMethod).not.toHaveBeenCalled()
    fireEvent.change(editor.getByLabelText(en.methodDelivery), { target: { value: stepId } })
    fireEvent.change(editor.getByLabelText(en.stepScope), { target: { value: 'episode' } })
    fireEvent.change(editor.getByLabelText(en.batch), { target: { value: '3' } })
    fireEvent.change(editor.getByLabelText(en.continuity), { target: { value: '5' } })
    const previous = editor.getByRole<HTMLOptionElement>('option', { name: en.priorEpisodes + ' (5)' })
    fireEvent.change(editor.getByLabelText(en.inputMaterial), { target: { value: previous.value } })
    fireEvent.click(editor.getByText(en.publish))
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: en.editorTitle })).toBeNull() })
    expect(bench.publishMethod).toHaveBeenCalledWith(method.scope, expect.objectContaining({
      delivery: { stageId, stepId },
      stages: [expect.objectContaining({
        episodic: { batchSize: 3, continuity: 5, resumeStep: stepId },
        steps: [expect.objectContaining({ context: [{ kind: 'continuity', count: 5 }] })],
      })],
    }))
  })

  it('handles the native Escape cancel event without publishing', async () => {
    const { bench } = await openEditor()
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(bench.publishMethod).not.toHaveBeenCalled()
  })
})
