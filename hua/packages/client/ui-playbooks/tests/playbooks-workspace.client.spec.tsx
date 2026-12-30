// @vitest-environment jsdom
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { PropsRenderSlots, SessionProviderComponent } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { CreateDocumentInput, DocumentId, DocumentScope } from '@hua/documents'
import { newCanvasId, newMediaObjectId, newProjectId, uuidv7 } from '@hua/ids'
import type {
  CreateFromTextInput,
  CreateScriptInput,
  MethodDefinition,
  MethodId,
  Page,
  PageOf,
  MethodSummary,
  Position,
  RequestId,
  ScriptId,
  ScriptView,
  StageId,
  StepId,
} from '@hua/playbooks'
import { defaultMethod } from '@hua/playbooks'
import { en as documentsEn, zh as documentsZh } from '@hua/ui-documents/client'
import { StepPreview } from '../src/client/StepPreview.tsx'
import * as uiPlaybooks from '../src/client/index.ts'
import {
  createPlaybooksQueryClient,
  en,
  PLAYBOOKS_PANEL_ID,
  PlaybooksWorkspace,
  zh,
  type PlaybooksActions,
} from '../src/client/index.ts'
import { choose, createFakeWorkbench, createTranslator, documentCopy, SAMPLE_METHOD_DEF, stageId, stepId } from './workbench.client.ts'

// jsdom 没有实现 scrollIntoView。
beforeEach(() => { HTMLElement.prototype.scrollIntoView = vi.fn() })
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

describe('PlaybooksWorkspace empty, error, duplicate-submit, wizard, and round-trip flows', () => {
  it('filters works by workspace even when neither workspace has a canvas', async () => {
    const { actions, documents, playbooks } = createFakeWorkbench([])
    const currentProjectId = newProjectId()
    const other = { kind: 'project', id: newProjectId() } as const
    const directory = async () => ({
      items: [], views: [], currentProjectId,
      workspaces: [
        { projectId: currentProjectId, title: 'Harbor', registered: true },
        { projectId: other.id, title: 'Island', registered: true },
      ],
    })
    const method = playbooks.publish(other, SAMPLE_METHOD_DEF)
    const doc = documents.create(other, { title: 'Story', content: 'Sea', kind: 'text', author: 'person' })
    playbooks.create(other, { methodId: method.id, title: 'Voyage', source: { documentId: doc.id, version: 1 } })
    render(<PlaybooksWorkspace documentCopy={documentCopy} actions={{ ...actions, directory }}
      queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
    const filter = await screen.findByRole('button', { name: /Filter by workspace Current workspace/ })
    expect(screen.queryByText('Voyage')).toBeNull()
    fireEvent.click(filter)
    fireEvent.click(await screen.findByRole('menuitem', { name: en.allWorkspaces }))
    await screen.findByText('Voyage')
    expect(screen.getByText('Island')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Filter by workspace All workspaces/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en.currentWorkspace }))
    await waitFor(() => { expect(screen.queryByText('Voyage')).toBeNull() })
  })

  it.each([true, false])('空的「全部工作区」只在有当前工作区（%s）时提供新建作品', async hasCurrent => {
    const { actions, openCanvas } = createFakeWorkbench([])
    const project = newProjectId()
    const directory = async () => ({
      items: [], views: [], ...(hasCurrent && { currentProjectId: project }),
      workspaces: [{ projectId: project, title: 'Harbor', registered: true }],
    })
    render(<PlaybooksWorkspace documentCopy={documentCopy} actions={{ ...actions, directory }}
      queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
    if (hasCurrent) await screen.findByTestId('playbooks-scripts-empty')
    else await screen.findByTestId('playbooks-no-scope')
    fireEvent.click(screen.getByRole('button', { name: /Filter by workspace Current workspace/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en.allWorkspaces }))
    const empty = within(await screen.findByTestId('playbooks-scripts-empty'))
    expect(empty.getByText(hasCurrent ? en.activeEmptyHint : en.activeEmptyNoScopeHint)).toBeTruthy()
    expect(empty.getAllByRole('button')).toHaveLength(1)
    expect(screen.queryByTestId('playbooks-new-script-button') !== null).toBe(hasCurrent)
    fireEvent.click(empty.getByRole('button', { name: hasCurrent ? en.newScript : en.backToCanvas }))
    expect(screen.queryByTestId('create-script-modal') !== null).toBe(hasCurrent)
    expect(openCanvas).toHaveBeenCalledTimes(hasCurrent ? 0 : 1)
  })

  it('从作品菜单改名、归档、取消归档和确认删除保留原文', async () => {
    const id = newCanvasId()
    const scope = { kind: 'canvas', id } as const
    const { actions, playbooks, documents } = createFakeWorkbench([{ id, title: 'A' }])
    const method = playbooks.publish(scope, SAMPLE_METHOD_DEF)
    const doc = documents.create(scope, { title: 'Story', content: '# Harbor', kind: 'text', author: 'person' })
    const work = playbooks.create(scope, { methodId: method.id, title: 'Sea', source: { documentId: doc.id, version: 1 } })
    const readDraft = vi.spyOn(actions, 'readDraft')
    const readScript = vi.spyOn(actions, 'readScript')
    render(<PlaybooksWorkspace documentCopy={documentCopy} actions={actions} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
    const menu = async (title: string) => { fireEvent.click(await screen.findByLabelText(en.workActions + ' · ' + title)) }
    await screen.findByText('Sea')
    expect(screen.getByTestId('playbooks-script-grid').firstElementChild?.firstElementChild).toBe(screen.getByTestId('playbooks-new-script-card'))
    expect(screen.getByText('Recently updated · 1')).toBeTruthy()
    await menu('Sea')
    expect(readScript).not.toHaveBeenCalled()
    expect(readDraft).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(en.renameWork))
    const modal = within(await screen.findByTestId('edit-title'))
    fireEvent.change(modal.getByLabelText(en.fieldTitle), { target: { value: 'Sail' } })
    fireEvent.click(modal.getByText(en.saveTitle))
    await screen.findByText('Sail')
    await menu('Sail')
    fireEvent.click(screen.getByText(en.archiveWork))
    await waitFor(() => { expect(screen.queryByText('Sail')).toBeNull() })
    fireEvent.click(screen.getByText(en.archivedWorks))
    await menu('Sail')
    fireEvent.click(await screen.findByText(en.unarchiveWork))
    await screen.findByText(en.archivedEmpty)
    fireEvent.click(screen.getByText(en.activeWorks))
    await menu('Sail')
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
    const work = playbooks.create(scope, { methodId: method.id, title: 'Ferry', source: { documentId: doc.id, version: 1 } })
    render(<PlaybooksWorkspace documentCopy={documentCopy} actions={actions} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
    fireEvent.click(await screen.findByTestId(`playbook-script-card-${work.id}`))
    const total = await screen.findByLabelText(en.fieldEpisodes)
    expect(screen.queryByText(en.manageEpisodes)).toBeNull()
    expect(screen.queryByText(en.episodeStructure)).toBeNull()
    fireEvent.change(total, { target: { value: '1' } })
    fireEvent.click(screen.getByText(en.gateSubmit))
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

  it('renders empty states (no scope, empty scripts, empty methods, no source doc -> open DOC)', async () => {
    const t = createTranslator('en')
    const emptyCanvasBench = createFakeWorkbench([])

    render(
      <PlaybooksWorkspace
        documentCopy={documentCopy}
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
        documentCopy={documentCopy}
        actions={bench.actions}
        queryClient={createPlaybooksQueryClient()}
        t={t}
      />,
    )

    // 空列表只有空状态和「新建作品」，没有会话栏，也不绑定会话。
    const empty = await screen.findByTestId('playbooks-scripts-empty')
    expect(within(empty).getByText(en.activeEmpty)).toBeTruthy()
    expect(screen.queryByTestId('playbooks-script-grid')).toBeNull()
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
    render(<PlaybooksWorkspace documentCopy={documentCopy} actions={bench.actions} queryClient={createPlaybooksQueryClient()} t={createTranslator('zh')} />)

    fireEvent.click(within(await screen.findByTestId('playbooks-scripts-empty')).getByRole('button'))
    const modal = within(await screen.findByTestId('create-script-modal'))
    await waitFor(() => { expect(modal.getByTestId('playbook-method-picker-trigger').textContent).toContain('短剧创作') })
    expect(modal.queryByRole('radiogroup')).toBeNull()
    expect(modal.queryByLabelText(zh.fieldEpisodes)).toBeNull()

    // 必填项缺失时在字段上说明，不写任何数据。
    fireEvent.click(modal.getByRole('button', { name: zh.createSubmit }))
    expect(modal.getByText(zh.validationTitleRequired)).toBeTruthy()
    expect(modal.getByText(zh.validationStoryRequired)).toBeTruthy()
    expect(bench.publishMethod).not.toHaveBeenCalled()

    fireEvent.change(modal.getByLabelText(zh.fieldTitle), { target: { value: '雾港密信' } })
    fireEvent.change(modal.getByLabelText(zh.fieldSource), { target: { value: '第一集林岚抵达雾港。第二集渡船失联。' } })
    expect(modal.queryByLabelText(zh.fieldEpisodes)).toBeNull()
    fireEvent.click(modal.getByRole('button', { name: zh.createSubmit }))

    await waitFor(() => { expect(screen.getByTestId('script-detail-title').textContent).toBe('雾港密信') })
    const [document] = bench.documents.list(scope)
    expect(bench.documents.list(scope)).toHaveLength(1)
    expect(document).toMatchObject({ kind: 'text', title: '雾港密信' })
    const [script] = bench.playbooks.list(scope).items
    const view = bench.playbooks.read(script!.id)
    expect(view.source).toEqual({ documentId: document!.id, version: 1 })
    expect(view.episodes).toEqual([])
    expect(view.episodeKeys).toEqual([])
    expect(screen.queryByText(zh.episodeStructure)).toBeNull()
    expect(screen.queryByLabelText(zh.fieldEpisodes)).toBeNull()
    expect(bench.playbooks.listMethods(scope).items).toHaveLength(0)
    expect(view.method).toMatchObject({ name: '短剧创作', language: 'zh-Hans', stageCount: 4 })

    expect(view.method.stages.map(stage => stage.steps.length)).toEqual([5, 6, 6, 6])
    expect(view.method.modules).toHaveLength(41)

    // 回到列表后卡片给出简介，隐藏集数。
    fireEvent.click(screen.getByTestId('script-detail-back'))
    const card = await screen.findByTestId(`playbook-script-card-${script!.id}`)
    await waitFor(() => { expect(card.title).toContain('第一集林岚抵达雾港') })
    expect(card.textContent).not.toMatch(/共 \d+ 集/)
  })

  it('新建默认选 23 步，旧四步作品打开后仍按原快照续写', async () => {
    const scope: DocumentScope = { kind: 'canvas', id: newCanvasId() }
    const { playbooks, documents, actions } = createFakeWorkbench([{ id: scope.id, title: '旧作' }])
    const stages = ['synopsis', 'outline', 'beats', 'script'].map((key, index) => {
      const id = brandString<StepId>(key)
      return {
        id: brandString<StageId>(key), title: key,
        ...(index >= 2 && { episodic: { batchSize: 3, resumeStep: id, continuity: 1 } }),
        steps: [{
          id, title: key, instruction: key, scope: index >= 2 ? 'episode' as const : 'series' as const,
          context: [{ kind: 'source' as const }],
        }],
      }
    })
    const legacy = playbooks.publish(scope, {
      name: '四步短剧', language: 'zh-Hans', formatVersion: 1, stages,
      delivery: { stageId: stages[3]!.id, stepId: stages[3]!.steps[0]!.id },
    })
    const source = documents.create(scope, { kind: 'text', title: '原文', content: '雨夜渡口', author: 'person' })
    const work = playbooks.create(scope, {
      title: '渡口', methodId: legacy.id, source: { documentId: source.id, version: 1 },
    })
    playbooks.setDefaultMethod(scope, null)
    render(<PlaybooksWorkspace documentCopy={documentCopy} actions={actions} queryClient={createPlaybooksQueryClient()} t={createTranslator('zh')} />)
    fireEvent.click(await screen.findByTestId('playbooks-new-script-card'))
    const modal = within(await screen.findByTestId('create-script-modal'))
    await waitFor(() => { expect(modal.getByTestId('playbook-method-picker-trigger').textContent).toContain('短剧创作') })
    const picker = modal.getByTestId('playbook-method-picker-trigger')
    fireEvent.click(picker)
    fireEvent.click(await modal.findByRole('button', { name: /四步短剧/ }))
    expect(picker.textContent).toContain(legacy.name)
    fireEvent.click(modal.getByRole('button', { name: '取消' }))
    fireEvent.click(await screen.findByTestId(`playbook-script-card-${work.id}`))
    await screen.findByTestId('script-detail-title')
    const view = playbooks.read(work.id)
    expect(view.method).toEqual(legacy)
    const step = { scriptId: work.id, expectedRevision: view.revision, ...view.focus }
    const run = playbooks.run(step, playbooks.estimate(step).id, brandString<RequestId>(uuidv7()))
    await vi.waitFor(() => { expect(playbooks.reconcile(run.id).state).toBe('awaiting_checkpoint') })
    playbooks.decide(step, run.id, 'adopt')
    expect(playbooks.read(work.id).focus.stageId).toBe(stages[1]!.id)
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
    render(<PlaybooksWorkspace documentCopy={documentCopy} actions={bench.actions} queryClient={createPlaybooksQueryClient()} t={createTranslator('zh')} />)
    fireEvent.click(within(await screen.findByTestId('playbooks-scripts-empty')).getByRole('button'))
    const modal = within(await screen.findByTestId('create-script-modal'))
    fireEvent.click(modal.getByTestId('playbook-method-picker-trigger'))
    fireEvent.click(await modal.findByRole('button', { name: /随笔写作/ }))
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
    expect(bench.playbooks.read(script!.id).episodes).toHaveLength(0)
    fireEvent.click(screen.getByTestId('script-detail-back'))
    const card = await screen.findByTestId(`playbook-script-card-${script!.id}`)
    await waitFor(() => { expect(card.title).toContain('第八集的结尾') })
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
      <PlaybooksWorkspace documentCopy={documentCopy} actions={{ ...bench.actions, createFromText }} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />,
    )

    fireEvent.click(await screen.findByTestId('playbooks-new-script-button'))
    let modal = within(await screen.findByTestId('create-script-modal'))
    fireEvent.change(modal.getByLabelText(en.fieldTitle), { target: { value: 'Ferry' } })
    fireEvent.change(modal.getByLabelText(en.fieldSource), { target: { value: 'A ferry is lost.' } })
    await waitFor(() => { expect(modal.getByRole('button', { name: en.createSubmit })).toHaveProperty('disabled', false) })
    fireEvent.click(modal.getByRole('button', { name: en.createSubmit }))
    expect((await modal.findByRole('alert')).textContent).toBe(en.errorStorageFailed)

    expect(bench.documents.list(scope)).toEqual([])
    // 关闭后再打开，内容仍在。
    fireEvent.click(modal.getByRole('button', { name: en.kitCancel }))
    fireEvent.click(screen.getByTestId('playbooks-new-script-button'))
    modal = within(await screen.findByTestId('create-script-modal'))
    expect(modal.getByLabelText<HTMLInputElement>(en.fieldTitle).value).toBe('Ferry')
    expect(modal.queryByLabelText(en.fieldEpisodes)).toBeNull()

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
        documentCopy={documentCopy}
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
    render(<PlaybooksWorkspace documentCopy={documentCopy} actions={bench.actions} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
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
        documentCopy={documentCopy}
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
      expect(screen.getByTestId('playbooks-scripts-empty')).toBeTruthy()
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
    fireEvent.click(within(modal).getByRole('button', { name: en.createSubmit }))
    expect((await within(modal).findByRole('alert')).textContent).toContain('Failed to save or load Writing data.')

    // 4. Create succeeds -> navigate to script detail; also verify detail error + reload on an uncached script
    failCreate = false
    fireEvent.click(within(modal).getByRole('button', { name: en.createSubmit }))
    await waitFor(() => {
      expect(screen.getByTestId('script-detail-title').textContent).toBe('Rainy Night')
    })
    failRead = false
    fireEvent.click(within(await screen.findByTestId('script-detail-error')).getByRole('button', { name: 'Reload' }))
    await waitFor(() => { expect(screen.queryByTestId('script-detail-error')).toBeNull() })
    fireEvent.change(await screen.findByLabelText(en.fieldEpisodes), { target: { value: '2' } })
    fireEvent.click(screen.getByText(en.gateSubmit))
    await screen.findByTestId('writing-episode')
    const readsBeforeFocusChange = readScript.mock.calls.length
    await choose('writing-episode', /^Ep 2$/)
    await waitFor(() => {
      expect(screen.getByTestId('writing-episode').dataset.value).toBe('2')
      expect(readScript.mock.calls.length).toBeGreaterThan(readsBeforeFocusChange)
      expect(screen.queryByTestId('script-detail-error')).toBeNull()
      expect(screen.getByTestId('writing-primary').textContent).toBe('Go to: Ep 1 · Script Draft')
    })
    // Seed a second script directly in fake store (not cached in QueryClient) and open it while readScript fails
    bench.playbooks.create(scope, {
      title: 'Uncached Script',
      methodId: method.id,
      source: { documentId: source.id, version: source.currentVersion },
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
      expect(screen.getByTestId('writing-primary').textContent).toBe(en.gateSubmit)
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
        documentCopy={documentCopy}
        actions={actions}
        queryClient={createPlaybooksQueryClient()}
        t={t}
      />,
    )
    await waitFor(() => {
      expect(screen.getByTestId('playbooks-scripts-empty')).toBeTruthy()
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
        documentCopy={documentCopy}
        actions={actions}
        queryClient={createPlaybooksQueryClient()}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('playbooks-scripts-empty')).toBeTruthy()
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
    render(<PlaybooksWorkspace documentCopy={documentCopy} actions={bench.actions} queryClient={createPlaybooksQueryClient()} t={createTranslator('en')} />)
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
    fireEvent.click(within(await screen.findByTestId('playbooks-scripts-empty')).getByRole('button'))
    await waitFor(() => { expect(screen.getByTestId('playbook-method-picker-trigger').textContent).toContain('Custom') })
  })

  it('rejects invalid files, previews before importing, and allows cancel and retry of the same file', async () => {
    const scope = { kind: 'canvas', id: newCanvasId() } as const
    const bench = createFakeWorkbench([{ id: scope.id, title: 'Studio' }])
    render(<PlaybooksWorkspace documentCopy={documentCopy} actions={bench.actions} queryClient={createPlaybooksQueryClient()} t={createTranslator('en')} />)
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
        documentCopy={documentCopy}
        SessionProvider={MockSessionProvider}
        actions={bench.actions}
        queryClient={createPlaybooksQueryClient()}
        renderSlot={mockRenderSlot}
        t={t}
      />,
    )

    await screen.findByTestId('playbooks-scripts-empty')
    expect(screen.queryByTestId('mock-session-provider')).toBeNull()
    expect(bench.retainSession).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('playbooks-tab-methods'))
    fireEvent.click(await screen.findByText(method.name))
    await waitFor(() => {
      expect(screen.getByTestId('method-snapshot-detail')).toBeTruthy()
      expect(screen.getByText('Episode Drafting')).toBeTruthy()
    })
    expect(screen.getByTestId('method-snapshot-detail').textContent).toContain('Final output: Script Draft')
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
    render(<PlaybooksWorkspace documentCopy={documentCopy} actions={actions} queryClient={createPlaybooksQueryClient()} t={createTranslator()} />)
    expect((await screen.findByTestId('playbooks-canvas-menu')).textContent).toBe(`${en.canvasMenu} · Second`)
        await waitFor(() => { expect(listScripts).toHaveBeenCalledWith({ kind: 'canvas', id: second.id }, undefined) })
  })
})

describe('ui-playbooks Cordis client plugin registration', () => {
  async function mountPlugin() {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(async () => { await runtime.dispose() })
    const { ctx } = runtime
    const locale = new LocaleRuntime(ctx)
    ctx.effect(() => locale.register('huaDocuments', { en: documentsEn, zh: documentsZh }), 'test: documents dictionaries')
    ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)

    const canvasId = newCanvasId()
    const scope: DocumentScope = { kind: 'canvas', id: canvasId }
    const sessionId = SessionId('sess-plugin-1')
    const listed = Promise.withResolvers<undefined>()
    const waitForSession = vi.fn(() => listed.promise)
    ctx.on('hua/workspace/wait-for-session', waitForSession)
    const bench = createFakeWorkbench([{ id: canvasId, title: 'Plugin Canvas', sessionId }])
    const method = bench.playbooks.publish(scope, SAMPLE_METHOD_DEF)
    const source = bench.documents.create(scope, { title: 'Plugin Source', kind: 'text', content: 'Body', author: 'person' })
    const script = bench.playbooks.create(scope, {
      title: 'Plugin Seeded Script',
      methodId: method.id,
      source: { documentId: source.id, version: source.currentVersion },
    })
    const confirmed = bench.playbooks.update({ scriptId: script.id, expectedRevision: script.revision }, {
      kind: 'setEpisodeCount', count: 2, confirmed: false,
    })
    bench.playbooks.update({ scriptId: script.id, expectedRevision: confirmed.revision }, {
      kind: 'deleteEpisode', episode: 1, confirmed: false,
    })

    const selectedPanels: (MainPanelId | null)[] = []
    ctx.provide('layout', {
      selectPanel(id: MainPanelId | null) { selectedPanels.push(id) },
    } as never)

    const mountRemote = vi.spyOn(runtime.remote, '$mount').mockResolvedValue(async () => {})
    const plan = vi.fn().mockResolvedValue({ ok: true, value: { kind: 'invalid', issues: [] } })
    runtime.remote.provideNamespaces({
      writingContext: { follow: vi.fn(async function* () { yield true }) },
      storyAssets: { get: vi.fn(), manifest: vi.fn(), upsert: vi.fn() },
      chains: { watch: vi.fn(), outcome: vi.fn() },
      composeAudio: { list: vi.fn() },
      compose: { plan, validate: vi.fn(), create: vi.fn(), watch: async function* () { yield [] } },
      playbooks: {
        list: vi.fn(async (s?: DocumentScope, page?: Page) => ({ ok: true as const, value: bench.playbooks.list(s ?? scope, page) })),
        read: vi.fn(async (id: ScriptId, focus?: Position) => ({ ok: true as const, value: bench.playbooks.read(id, focus) })),
        createFromText: vi.fn(async (s: DocumentScope | null, input: CreateFromTextInput) =>
          ({ ok: true as const, value: bench.playbooks.createFromText(s ?? scope, input, 'person') })),
        create: vi.fn(async (s: DocumentScope | null, input: CreateScriptInput) => ({ ok: true as const, value: bench.playbooks.create(s ?? scope, input) })),
        listMethods: vi.fn(async (s?: DocumentScope, page?: Page) => ({ ok: true as const, value: bench.playbooks.listMethods(s ?? scope, page) })),
        method: vi.fn(async (id: MethodId) => ({ ok: true as const, value: bench.playbooks.method(id) })),
        publish: vi.fn(async (s: DocumentScope, definition: MethodDefinition) => ({ ok: true as const, value: bench.playbooks.publish(s, definition) })),
        watch: vi.fn(() => (async function* () {})()),
      },
      canvas: {
        list: vi.fn(async () => ({
          ok: true as const,
          value: { items: [{ id: canvasId, title: 'Plugin Canvas' }], views: [] },
        })),
        edit: vi.fn(),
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

    function MainHost({ renderSlot }: PropsRenderSlots<'main' | 'hua.canvas.actions'>) {
      return <div data-testid="main-host">
        {renderSlot('main', {}, { entryKey: PLAYBOOKS_PANEL_ID })}
        {renderSlot('hua.canvas.actions', { canvasId })}
      </div>
    }

    await runtime.root.declare({
      main: { kind: 'keyed', scope: 'root' },
      'hua.canvas.actions': { kind: 'list', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
    }, MainHost)

    await runtime.mount(uiPlaybooks)
    return { runtime, ctx, canvasId, plan, mountRemote, selectedPanels, scope, sessionId, waitForSession, listed }
  }

  it.each(['hua/canvas/changed', 'connection/reset'] as const)('refreshes clips when %s arrives during the initial plan', async event => {
    const { runtime, ctx, canvasId, plan } = await mountPlugin()
    const clips = [newMediaObjectId(), newMediaObjectId()].map(mediaId => ({
      mediaId, inMs: 0, outMs: 2000, audio: 'keep', dissolveMs: 0,
    }))
    const reply = (count: number) => ({ ok: true, value: { kind: 'planned', draft: {
      version: 1, clips: clips.slice(0, count), tracks: [], captions: [], output: { size: '1920x1080', format: 'mp4', fps: 30 },
    } } })
    const first = Promise.withResolvers<ReturnType<typeof reply>>()
    plan.mockReturnValueOnce(first.promise).mockResolvedValue(reply(2))
    const view = runtime.renderRoot()
    await waitFor(() => { expect(plan).toHaveBeenCalledTimes(1) })
    await act(async () => { ctx.emit('hua/canvas/changed', newCanvasId()) })
    expect(plan).toHaveBeenCalledTimes(1)
    await act(async () => {
      if (event === 'connection/reset') ctx.emit(event)
      else ctx.emit(event, canvasId)
    })
    await act(async () => { first.resolve(reply(1)) })
    const button = await view.findByTestId('canvas-compose')
    await waitFor(() => { expect(button.hasAttribute('disabled')).toBe(false) })
    fireEvent.click(button)
    const dialog = within(await view.findByTestId('canvas-compose-dialog'))
    expect(dialog.getAllByRole('checkbox')).toHaveLength(2)
  })

  it('mounts playbooks remote, registers main panel + sidebar entry + conversation slot, and handles canvas round-trip', async () => {
    const { runtime, ctx, mountRemote, selectedPanels, scope, sessionId, waitForSession, listed } = await mountPlugin()

    // Mount playbooks and compose (never re-mounting canvasRemote or documentsRemote)
    expect(mountRemote).toHaveBeenCalledTimes(3)

    // Emit hua/playbooks/navigate -> selects PLAYBOOKS_PANEL_ID
    ctx.emit('hua/playbooks/navigate', { view: 'scripts' })
    expect(selectedPanels).toEqual([PLAYBOOKS_PANEL_ID])

    const view = runtime.renderRoot()
    await waitFor(() => { expect(view.getByText('Plugin Seeded Script')).toBeTruthy() })
    expect(runtime.sessions.retainInfo(sessionId).getSnapshot().referenceCount).toBe(0)

    const browse = vi.fn()
    ctx.on('hua/documents/navigate', browse)
    fireEvent.click(view.getByTestId('writing-documents'))
    expect(browse).toHaveBeenCalledExactlyOnceWith({ scope })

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
    await waitFor(() => { expect(waitForSession).toHaveBeenCalledWith(sessionId, expect.any(AbortSignal)) })
    expect(runtime.sessions.retainInfo(sessionId).getSnapshot().referenceCount).toBe(0)
    await runtime.sessions.add({ id: sessionId })
    listed.resolve(undefined)
    await waitFor(() => { expect(runtime.sessions.retainInfo(sessionId).getSnapshot().referenceCount).toBeGreaterThan(0) })
    fireEvent.click(view.getByTestId('script-detail-back'))

  })
})

describe('method editor', () => {
  async function openMethod(builtin = false, shared = false) {
    const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
    HTMLElement.prototype.scrollIntoView = vi.fn()
    onTestFinished(() => {
      if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll)
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    })
    const t = createTranslator()
    const scope = { kind: 'canvas', id: newCanvasId() } as const
    const bench = createFakeWorkbench([{ id: scope.id, title: 'Studio' }])
    const delivery = brandString<StepId>('final')
    const method = bench.playbooks.publish(scope, {
      ...SAMPLE_METHOD_DEF,
      ...(shared && { formatVersion: 2, modules: [
        { key: 'shared', name: 'Tone', body: 'Be specific', isEnabled: true, version: 3, activateWhen: ['Dialogue'] },
      ] }),
      delivery: { stageId, stepId: delivery },
      stages: [{
        id: stageId, title: 'Writing',
        steps: [
          { id: stepId, title: 'Draft', ...(shared && { modules: ['shared'] }), instruction: 'Write', context: [{ kind: 'source' }], scope: 'series' },
          { id: delivery, title: 'Final', ...(shared && { mayActivate: ['shared'] }), instruction: 'Polish', context: [{ kind: 'step', stageId, stepId }], scope: 'series' },
        ],
      }],
    })
    const source = bench.documents.create(scope, { title: 'Story', kind: 'text', content: 'Rain', author: 'person' })
    const script = bench.playbooks.create(scope, {
      title: 'Existing', methodId: method.id, source: { documentId: source.id, version: source.currentVersion },
    })
    let reset: (() => void) | undefined
    const actions: PlaybooksActions = {
      ...bench.actions,
      listModels: async () => [{ provider: 'local', providerName: 'Local', model: 'writer', name: 'Writer' }],
      onReset(listener) {
        reset = listener
        return () => { reset = undefined }
      },
    }
    render(<PlaybooksWorkspace documentCopy={documentCopy} actions={actions} queryClient={createPlaybooksQueryClient()} t={t} />)
    fireEvent.click(await screen.findByTestId('playbooks-tab-methods'))
    fireEvent.click(await screen.findByText(builtin ? defaultMethod('en').name : method.name))
    return { bench, script, method, reset: () => reset?.() }
  }

  async function openEditor(builtin = false, shared = false) {
    const workspace = await openMethod(builtin, shared)
    fireEvent.click(await screen.findByText(en.editCopy))
    return { ...workspace, editor: within(screen.getByRole('dialog')) }
  }

  it('edits the step shown in the new detail after saving a method', async () => {
    await openMethod()
    fireEvent.click(await screen.findByRole('button', { name: '1.2 Final' }))
    fireEvent.click(screen.getByText(en.editCopy))
    expect(screen.getByRole('group', { name: '1.2 · Final' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en.methodName), { target: { value: 'Revised method' } })
    fireEvent.click(screen.getByText(en.publish))

    const detail = within(await screen.findByTestId('method-snapshot-detail'))
    expect(await detail.findByRole('button', { name: '1.1 Draft', current: 'step' })).toBeTruthy()
    fireEvent.click(detail.getByText(en.editCopy))
    expect(screen.getByRole('group', { name: '1.1 · Draft' })).toBeTruthy()
  })

  it('publishes the selected model IDs without the display names', async () => {
    const { bench, editor } = await openEditor()
    const row = editor.getByRole('group', { name: /1.1 · Draft/ })
    fireEvent.click(row.querySelector('summary')!)
    fireEvent.click(within(row).getByText(en.followWork))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Writer · Local' }))
    fireEvent.click(editor.getByText(en.publish))
    await waitFor(() => { expect(bench.publishMethod).toHaveBeenCalledOnce() })
    expect(bench.publishMethod.mock.calls[0]?.[1].stages[0]?.steps[0]?.model).toEqual({ provider: 'local', model: 'writer' })
  })

  it('publishes a copied built-in script stage with its own prior episodes', async () => {
    const { bench, editor, method } = await openEditor(true)
    fireEvent.click(editor.getAllByTitle(en.dragStage).at(-1)!)
    fireEvent.click(editor.getAllByTitle(en.copyStage).at(-1)!)
    fireEvent.click(editor.getByText(en.publish))
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: en.editorTitle })).toBeNull() })
    const saved = bench.playbooks.listMethods(method.scope).defaultMethod!
    const stages = bench.playbooks.method(saved.id).stages
    expect(stages).toHaveLength(defaultMethod('en').stages.length + 1)
    const copy = stages.at(-1)!
    expect(copy.id).not.toBe(stages.at(-2)!.id)
    expect(copy.steps).toHaveLength(6)
    for (const step of copy.steps) {
      expect(step.context).toContainEqual({ kind: 'continuity', stageId: copy.id, count: 3 })
    }
  })

  it.each([0, 5])('publishes the built-in script after disabling continuity and setting it to %i', async count => {
    const { bench, editor, method } = await openEditor(true)
    fireEvent.click(editor.getAllByTitle(en.dragStage).at(-1)!)
    const input = editor.getAllByText(en.continuity, { selector: 'label' }).at(-1)!.querySelector('input')!
    fireEvent.change(input, { target: { value: '0' } })
    if (count) fireEvent.change(input, { target: { value: String(count) } })
    fireEvent.click(editor.getByText(en.publish))
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: en.editorTitle })).toBeNull() })
    const saved = bench.playbooks.listMethods(method.scope).defaultMethod!
    const script = bench.playbooks.method(saved.id).stages.at(-1)!
    expect(script.episodic?.continuity).toBe(count)
    for (const step of script.steps) {
      expect(step.context.filter(ref => ref.kind === 'continuity')).toEqual(
        count ? [{ kind: 'continuity', stageId: script.id, count }] : [],
      )
    }
  })

  it('keeps paragraphs within the stage and step guidance and lists runtime inputs separately', () => {
    const method = SAMPLE_METHOD_DEF
    const step = { ...method.stages[0]!.steps[0]!, instruction: 'First\n\nSecond' }
    const stage = { ...method.stages[0]!, instruction: 'Setup\n\nPayoff', steps: [step], deliverable: 'Final draft' }
    const { container } = render(<StepPreview method={method} stage={stage} step={step} t={createTranslator()} />)
    expect([...container.querySelectorAll('pre')].map(node => node.textContent)).toEqual([
      '写作规则跟随当前提示词包',
      stage.instruction,
      'Script Draft\nFirst\n\nSecond\n\n交付成果 · Final draft',
      '写作时填入\n初始材料\nEpisode Drafting · 前 1 集\n当前集数\n创作备注（如有）\n本轮要求（如有）',
    ])
  })

  it('edits shared guidance, blocks referenced deletion and previews only enabled modules before saving', async () => {
    const { bench, editor, method } = await openEditor(false, true)
    const original = method
    const first = original.modules![0]!
    const step = original.stages[0]!.steps[0]!
    fireEvent.click(editor.getByText(en.moduleEditor))
    const search = editor.getByLabelText(en.searchModules)
    fireEvent.click(editor.getByText(en.unusedModules))
    expect(editor.queryByRole('button', { name: /^Tone Writing/ })).toBeNull()
    fireEvent.click(editor.getByText(en.usedModules))
    expect(editor.getByRole('button', { name: /^Tone Writing/ })).toBeTruthy()
    fireEvent.change(search, { target: { value: 'missing' } })
    expect(editor.queryByRole('button', { name: /^Tone Writing/ })).toBeNull()
    fireEvent.change(search, { target: { value: ' tone ' } })
    fireEvent.click(editor.getByRole('button', { name: /^Tone Writing/ }))
    fireEvent.click(editor.getByLabelText(en.kitDeleteModule))
    expect(editor.getByRole('alert').textContent).toContain(step.title)
    expect(editor.getByRole('alert').textContent).toContain('Final')
    fireEvent.click(editor.getByText(en.moduleEditor))
    fireEvent.click(editor.getByRole('button', { name: /^Tone Writing/ }))
    expect(editor.queryByRole('alert')).toBeNull()
    fireEvent.change(editor.getAllByLabelText(en.kitModuleName)[0]!, { target: { value: 'Voice' } })
    const discard = vi.spyOn(window, 'confirm').mockReturnValue(false)
    onTestFinished(() => { discard.mockRestore() })
    fireEvent.click(editor.getByLabelText(en.backMethods))
    expect(discard).toHaveBeenCalledWith(en.discardDraft)
    fireEvent.change(editor.getByLabelText(en.kitModuleContent), { target: { value: 'Use clear verbs' } })
    fireEvent.click(editor.getByRole('button', { name: /1 · Writing/ }))
    fireEvent.click(editor.getByText(step.title))
    fireEvent.click(editor.getAllByText(en.stepPreview)[0]!)
    expect(editor.getByText(en.systemRules)).toBeTruthy()
    expect(editor.getByText(en.stepGuidance)).toBeTruthy()
    expect(editor.getByText('Use clear verbs', { selector: 'pre' })).toBeTruthy()
    fireEvent.click(editor.getByText(en.moduleEditor))
    fireEvent.click(editor.getByRole('button', { name: /^Voice Writing/ }))
    fireEvent.change(editor.getByLabelText(en.conditions), { target: { value: 'Dialogue\nAction' } })
    fireEvent.click(editor.getByRole('switch', { name: en.kitModuleEnabled }))
    fireEvent.click(editor.getByText(en.backModules))
    expect(editor.getByText(en.kitModuleOff)).toBeTruthy()
    fireEvent.click(editor.getByRole('button', { name: /1 · Writing/ }))
    expect(editor.getByText(new RegExp(step.instruction), { selector: 'pre' })).toBeTruthy()
    expect(editor.queryByText(/Use clear verbs/)).toBeNull()
    fireEvent.click(editor.getByText(en.publish))
    await waitFor(() => { expect(bench.playbooks.listMethods(method.scope).items).toHaveLength(2) })
    const saved = bench.playbooks.method(bench.playbooks.listMethods(method.scope).items.find(item => item.id !== method.id)!.id)
    expect(saved.modules?.[0]).toMatchObject({ key: first.key, body: 'Use clear verbs', activateWhen: ['Dialogue', 'Action'], isEnabled: false, version: first.version + 1 })
    expect(bench.playbooks.method(method.id).modules?.[0]).toEqual(first)
  })

  it('requires the last delivery step when modules upgrade an earlier delivery', async () => {
    const { bench, editor, method } = await openEditor()
    choose(editor.getByLabelText(en.methodDelivery), /Writing \/ Draft/)
    fireEvent.click(editor.getByText(en.moduleEditor))
    fireEvent.click(editor.getByText(en.kitAddModule))
    fireEvent.click(editor.getByText(en.publish))
    const delivery = editor.getByLabelText(en.methodDelivery)
    await waitFor(() => { expect(document.activeElement).toBe(delivery) })
    expect(editor.getByText(en.deliveryMustBeLast)).toBeTruthy()
    expect(bench.publishMethod).not.toHaveBeenCalled()
    choose(delivery, /Writing \/ Final/)
    expect(editor.queryByText(en.deliveryMustBeLast)).toBeNull()
    fireEvent.click(editor.getByText(en.publish))
    await waitFor(() => { expect(bench.publishMethod).toHaveBeenCalledWith(method.scope, expect.objectContaining({
      formatVersion: 2, delivery: method.delivery, modules: [expect.anything()],
    })) })
  })

  it('keeps delivery on the new last step when appending with modules', async () => {
    const { bench, editor, method } = await openEditor(false, true)
    fireEvent.click(editor.getByText(en.addStep))
    const guide = within(screen.getByRole('dialog', { name: en.choosePurpose }))
    fireEvent.click(guide.getByText(en.combine))
    fireEvent.click(guide.getByText(en.addStep))
    fireEvent.click(screen.getByText(en.publish))
    await waitFor(() => { expect(bench.publishMethod).toHaveBeenCalledTimes(1) })
    const copy = bench.playbooks.listMethods(method.scope).items.find(item => item.id !== method.id)
    const saved = bench.playbooks.method(copy!.id)
    expect(saved.stages[0]!.steps).toHaveLength(3)
    expect(saved.delivery).toEqual({ stageId, stepId: saved.stages[0]!.steps[2]!.id })
  })

  it('adds a fixed module, changes participation and deletes it only after detaching', async () => {
    const { editor } = await openEditor(false)
    fireEvent.click(editor.getByText(en.moduleEditor))
    fireEvent.click(editor.getByText(en.kitAddModule))
    fireEvent.click(editor.getByRole('button', { name: /1 · Writing/ }))
    const row = within(editor.getByRole('group', { name: /1.1 ·/ }))
    expect(row.getByText(en.emptyModules)).toBeTruthy()
    fireEvent.click(row.getByText(en.moduleChoice))
    fireEvent.click(row.getByText(en.newModule))
    expect(row.getByText(en.fixedModule).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(row.getByText(en.optionalModule))
    fireEvent.click(editor.getByText(en.moduleEditor))
    fireEvent.click(editor.getByRole('button', { name: /^New module (Writing|No steps)/ }))
    fireEvent.change(editor.getByLabelText(en.conditions), { target: { value: 'Dialogue' } })
    fireEvent.click(editor.getByLabelText(en.kitDeleteModule))
    expect(editor.getByRole('alert').textContent).toContain(en.newModule)
    fireEvent.click(editor.getByRole('button', { name: /1 · Writing/ }))
    fireEvent.click(row.getByText(en.stepPreview))
    expect(row.getByText(/Dialogue/)).toBeTruthy()
    fireEvent.click(row.getByTitle(en.removeModule + ' · ' + en.newModule))
    fireEvent.click(editor.getByText(en.moduleEditor))
    fireEvent.click(editor.getByRole('button', { name: /^New module (Writing|No steps)/ }))
    fireEvent.click(editor.getByLabelText(en.kitDeleteModule))
    expect(editor.queryByRole('button', { name: /^New module/ })).toBeNull()
    expect(editor.queryByLabelText(en.kitModuleName)).toBeNull()
  })

  it('saves an edited built-in as a new default while keeping the old work and original instructions', async () => {
    const { bench, editor, method, script } = await openEditor(true)
    const original = defaultMethod('en')
    const first = within(editor.getByRole('group', { name: /1.1 ·/ })).getByLabelText(en.instruction)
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

  function choose(button: HTMLElement, name: string | RegExp) {
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name }))
  }

  it('reads earlier drafts for a combined step and only stage results in the next stage', async () => {
    const { editor, bench, method } = await openEditor()
    fireEvent.click(editor.getByText(en.addStep))
    const guide = within(screen.getByRole('dialog', { name: en.choosePurpose }))
    fireEvent.click(guide.getByText(en.combine))
    fireEvent.click(guide.getByText(en.addMaterial))
    fireEvent.change(guide.getByRole('searchbox'), { target: { value: 'final' } })
    const final = guide.getByRole<HTMLInputElement>('checkbox', { name: /Final/ })
    expect(final.checked).toBe(true)
    expect(guide.queryByRole('checkbox', { name: /Draft/ })).toBeNull()
    fireEvent.click(final)
    expect(final.checked).toBe(false)
    fireEvent.click(final)
    fireEvent.click(guide.getByText(en.addStep))
    fireEvent.click(screen.getByText(en.addStage))
    const next = within(screen.getByRole('dialog', { name: en.chooseStage }))
    fireEvent.change(next.getByLabelText(en.stageTitle), { target: { value: 'New' } })
    fireEvent.click(next.getByText(en.firstStep))
    fireEvent.click(next.getByText(en.analyze))
    fireEvent.click(next.getByText(en.addStage))
    expect(screen.getByRole('button', { name: /New.*1 steps/ }).getAttribute('aria-current')).toBe('page')
    fireEvent.click(screen.getByText(en.publish))
    await waitFor(() => { expect(bench.publishMethod).toHaveBeenCalledTimes(1) })
    const copy = bench.playbooks.listMethods(method.scope).items.find(item => item.id !== method.id)
    const saved = bench.playbooks.method(copy!.id)
    const combined = saved.stages[0]!.steps[2]!
    expect(combined.context).toEqual([{ kind: 'source' }, ...method.stages[0]!.steps.map(step => ({ kind: 'step', stageId, stepId: step.id }))])
    expect(saved.stages[1]!.steps[0]!.context).toEqual([{ kind: 'source' }, { kind: 'step', stageId, stepId: combined.id }])
  })

  it('opens module text, switches participation, removes and searches to add it again', async () => {
    const { editor } = await openEditor(true)
    const row = within(editor.getByRole('group', { name: /1.1 ·/ }))
    const list = within(row.getByRole('region', { name: en.stepModules }))
    const method = defaultMethod('en')
    const key = method.stages[0]!.steps[0]!.modules![0]
    const item = method.modules!.find(entry => entry.key === key)!
    fireEvent.click(list.getByText(item.name))
    expect(list.getByText(item.name).parentElement?.nextElementSibling?.textContent).toBe(item.body)
    fireEvent.click(list.getAllByText(en.optionalModule)[0]!)
    fireEvent.click(list.getByTitle(en.removeModule + ' · ' + item.name))
    expect(list.queryByText(item.name)).toBeNull()
    fireEvent.click(list.getByText(en.moduleChoice))
    fireEvent.change(list.getByRole('searchbox'), { target: { value: item.name } })
    fireEvent.click(list.getByText(item.name))
    expect(list.getByTitle(item.name)).toBeTruthy()
  })

  it('keeps a deleted input visible and focuses its consumer before any RPC', async () => {
    const { bench, editor } = await openEditor()
    fireEvent.click(within(editor.getByRole('group', { name: /1.1 · Draft/ })).getByTitle(en.removeStep))
    fireEvent.click(editor.getByText(en.publish))
    expect(document.activeElement).toBe(editor.getByTitle(en.removeMaterial + ' · ' + en.brokenRef))
    expect(editor.getByTitle(en.removeMaterial + ' · ' + en.brokenRef)).toBeTruthy()
    expect(bench.publishMethod).not.toHaveBeenCalled()
  })

  it('blocks a forward reference, then publishes reordered copies without changing existing scripts', async () => {
    const { bench, method, script, editor } = await openEditor()
    fireEvent.click(within(editor.getByRole('group', { name: /1.1 ·/ })).getByTitle(en.moveDown))
    fireEvent.click(editor.getByText(en.publish))
    expect(editor.getByTitle(en.removeMaterial + ' · ' + en.brokenRef)).toBeTruthy()
    expect(bench.publishMethod).not.toHaveBeenCalled()
    fireEvent.click(within(editor.getByRole('group', { name: /1.1 ·/ })).getByTitle(en.moveDown))
    fireEvent.click(editor.getByTitle(en.copyStage))
    const [moveStage] = editor.getAllByTitle(en.moveDown)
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
    fireEvent.click(editor.getByRole('button', { name: '1.2 Final' }))
    fireEvent.click(within(editor.getByRole('group', { name: /1.2 · Final/ })).getByTitle(en.removeStep))
    fireEvent.click(editor.getByText(en.publish))
    expect(document.activeElement).toBe(editor.getByLabelText(en.methodDelivery))
    expect(bench.publishMethod).not.toHaveBeenCalled()
    choose(editor.getByLabelText(en.methodDelivery), /Writing \/ Draft/)
    choose(editor.getByLabelText(en.stepScope), en.episode)
    fireEvent.change(editor.getByLabelText(en.batch), { target: { value: '3' } })
    fireEvent.change(editor.getByLabelText(en.continuity), { target: { value: '5' } })
    fireEvent.click(editor.getByTitle(en.removeMaterial + ' · ' + en.sourceText))
    fireEvent.click(editor.getByText(en.addMaterial))
    fireEvent.click(editor.getByLabelText(en.priorEpisodes + ' (5)'))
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

  it('requires an earlier draft and saves the continuation, result name and confirmation mode', async () => {
    const { bench, editor, method } = await openEditor()
    fireEvent.click(editor.getByText(en.addStep))
    const guide = within(screen.getByRole('dialog', { name: en.choosePurpose }))
    fireEvent.click(guide.getByText(en.continueWriting))
    const add = guide.getByRole<HTMLButtonElement>('button', { name: en.addStep })
    expect(add.disabled).toBe(true)
    fireEvent.click(guide.getByTitle(en.removeMaterial + ' · 1.2 · Writing / Final'))
    choose(guide.getByLabelText(en.originalDraft), /Writing \/ Draft/)
    expect(guide.queryByTitle(en.removeMaterial + ' · 1.1 · Writing / Draft')).toBeNull()
    choose(guide.getByLabelText(en.continuationMode), en.withOriginal)
    fireEvent.click(add)
    const row = within(screen.getByRole('group', { name: /1.3 · 续写/ }))
    fireEvent.change(row.getByLabelText(en.resultTitle), { target: { value: 'Closing' } })
    fireEvent.click(row.getByText(en.addMaterial))
    expect(row.getByRole('heading', { name: '1 · Writing', hidden: true })).toBeTruthy()
    fireEvent.click(row.getByText(en.clearSelection))
    expect(row.queryByTitle(en.removeMaterial + ' · ' + en.sourceText)).toBeNull()
    fireEvent.click(row.getByText(en.selectPreceding))
    expect(row.getByTitle(en.removeMaterial + ' · ' + en.sourceText)).toBeTruthy()
    fireEvent.click(row.getByTitle(en.removeMaterial + ' · 1.2 · Writing / Final'))
    fireEvent.click(row.getByText(en.autoConfirm))
    expect(row.getByText(en.autoConfirm).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByText(en.publish))
    await waitFor(() => { expect(bench.publishMethod).toHaveBeenCalledTimes(1) })
    const copy = bench.playbooks.listMethods(method.scope).items.find(item => item.id !== method.id)
    const saved = bench.playbooks.method(copy!.id)
    expect(saved.stages[0]?.deliverable).toBe('Closing')
    expect(saved.stages[0]?.steps.at(-1)?.instruction).toContain('原文加续写')
    expect(saved.stages[0]?.steps.at(-1)).toMatchObject({
      id: saved.delivery.stepId, checkpoint: 'auto_if_ready',
      context: [{ kind: 'source' }, { kind: 'step', stageId, stepId }],
    })
  })

  it('drags a step and a stage independently and keeps the reference with its consumer', async () => {
    const { editor } = await openEditor()
    fireEvent.click(editor.getByTitle(en.copyStage))
    const nav = within(editor.getByRole('navigation', { name: en.stageList }))
    const transfer = { dataTransfer: { setData: vi.fn() } }
    fireEvent.dragStart(nav.getByRole('button', { name: '1.1 Draft' }), transfer)
    fireEvent.drop(nav.getByRole('button', { name: '1.2 Final' }), transfer)
    fireEvent.click(nav.getByRole('button', { name: '1.1 Final' }))
    expect(editor.getByRole('group', { name: /1.1 · Final/ }).textContent).toContain(en.brokenRef)
    fireEvent.dragStart(nav.getByRole('button', { name: /^1 · Writing/ }), transfer)
    fireEvent.drop(nav.getByRole('button', { name: /^2 · Writing/ }), transfer)
    expect(editor.getByRole('group', { name: /2.1 · Final/ }).textContent).toContain(en.brokenRef)
  })

  it('keeps the editor open when Escape cancels the stage guide', async () => {
    const { editor } = await openEditor()
    fireEvent.click(editor.getByText(en.addStage))
    const guide = screen.getByRole('dialog', { name: en.chooseStage })
    fireEvent.keyDown(guide, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: en.chooseStage })).toBeNull()
    expect(screen.getByDisplayValue('Write')).toBeTruthy()
    expect(screen.getByRole('dialog', { name: en.editorTitle })).toBeTruthy()
  })

  it('handles Escape without publishing', async () => {
    const { bench } = await openEditor()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(bench.publishMethod).not.toHaveBeenCalled()
  })
})
