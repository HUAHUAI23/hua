// @vitest-environment jsdom
import { EMPTY_CHAT_SNAPSHOT } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ChainCompletion } from '@hua/chains'
import type { BasisRef } from '@hua/documents'
import { newCanvasId, uuidv7 } from '@hua/ids'
import { brandString } from '@deepseek-ai/dsh-brand'
import { WRITING_SCOPE, writingSessionId } from '@hua/playbooks/types'
import type { CheckpointId, Position, RequestId, RunId, ScriptId } from '@hua/playbooks'
import { UnconfirmedReferences } from '../src/client/handoffLibraries.ts'
import { ChangeCard } from '../src/client/ChangeCard.tsx'
import { WritingChanges, WritingResults } from '../src/client/WritingPresentation.tsx'
import { HandoffDialog } from '../src/client/HandoffDialog.tsx'
import { QueryClientProvider } from '@tanstack/react-query'
import { findDocumentOwner } from '../src/client/document-owner.ts'
import { useManuscript } from '../src/client/useManuscript.ts'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createPlaybooksQueryClient, PlaybooksWorkspace, zh, type PlaybooksActions } from '../src/client/index.ts'
import { createConversationDock } from '../src/client/conversationDock.tsx'
import { createPlaceStore, type PlaceStore } from '../src/client/place.ts'
import { at, passageComposer, choose, createFakeSessionRef, createFakeWorkbench, createTranslator, documentCopy, FOLLOWING_METHOD, SAMPLE_METHOD_DEF, STAGED_METHOD } from './workbench.client.ts'

// jsdom 不支持编辑器所需的选区接口，这里用文本框代替，编辑器由 ui-documents 自行测试。
vi.mock('@hua/ui-documents/client', async importOriginal => ({
  ...await importOriginal<typeof import('@hua/ui-documents/client')>(),
  DocumentPlateEditor: ({ ariaLabel, content, readOnly, onChange, scrollRef }: {
    scrollRef?: React.Ref<HTMLTextAreaElement>
    ariaLabel: string, content: string, readOnly?: boolean, onChange?: (text: string) => void
  }) => <textarea ref={scrollRef} aria-label={ariaLabel} data-testid="editor" onChange={event => { onChange?.(event.target.value) }} readOnly={readOnly} value={content} />,
  VersionDiffView: ({ baseVersion, targetVersion, beforeContent, afterContent }: {
    baseVersion: number, targetVersion: number, beforeContent?: string, afterContent: string
  }) => <div data-testid="diff">{`v${String(baseVersion)} ${beforeContent ?? ''} -> v${String(targetVersion)} ${afterContent}`}</div>,
}))

beforeEach(() => { HTMLElement.prototype.scrollIntoView = vi.fn() })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

const primary = () => screen.getByTestId<HTMLButtonElement>('writing-primary')
const editor = () => screen.getByTestId<HTMLTextAreaElement>('editor')
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const steps = () => within(screen.getByRole('navigation', { name: zh.stepNav })).getAllByRole<HTMLButtonElement>('button')
/** 进度卡列出的本阶段稿件。 */
const cardSteps = () => within(within(screen.getByTestId('writing-card')).getByRole('list', { name: zh.cardSteps }))
  .getAllByRole('button').map(item => item.querySelector('span:last-child')!.previousSibling!.textContent)
const stages = () => within(screen.getByRole('navigation', { name: zh.stageNav })).getAllByRole<HTMLButtonElement>('button')

function observeWorkspaceWidth() {
  const resized = new Set<(width: number) => void>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: (entries: { contentRect: { width: number } }[]) => void) {}
    private readonly resize = (width: number) => { this.callback([{ contentRect: { width } }]) }
    observe(element: Element) { if (element.matches('[data-testid="playbook-script-detail"]')) resized.add(this.resize) }
    unobserve() {}
    disconnect() { resized.delete(this.resize) }
  })
  onTestFinished(() => { vi.unstubAllGlobals() })
  return (width: number) => { act(() => { for (const resize of resized) resize(width) }) }
}

const destination = brandString<WorkspaceId>('workspace-a')
const second = brandString<WorkspaceId>('workspace-b')
const destinations = { items: [
  { title: '雾港', path: '/a', workspaceId: destination },
  { title: '雾港', path: '/b', workspaceId: second },
] }

/** 每次运行依次返回「稿件 1」「稿件 2」…。 */
function setup({ method = STAGED_METHOD, episodes = 2 } = {}) {
  const canvasId = newCanvasId()
  const scope = WRITING_SCOPE
  const bench = createFakeWorkbench([{ id: canvasId, title: '雾港', sessionId: brandString<SessionId>('sess-main') }])
  const { documents, playbooks } = bench
  let count = 0
  bench.execute.mockImplementation(async request => {
    if (request.chain !== 'screenplay') throw new Error('unused')
    const { source, continuity = [] } = request.intent
    count += 1
    return {
      status: 'succeeded', usage: { currency: 'CNY', amount: 1, metrics: { calls: 1 } }, diagnostics: [],
      candidate: { chain: 'screenplay', content: `稿件 ${String(count)}`, basisRefs: [...(source ? [source] : []), ...continuity] },
    }
  })
  const source = documents.create(scope, { title: '原文', kind: 'text', content: '雾港', author: 'person' })
  const created = playbooks.create(scope, {
    title: '雾港密信', methodId: playbooks.publish(scope, method).id, source: { documentId: source.id, version: 1 },
  })
  const confirm = () => {
    let next = playbooks.read(created.id)
    if (!next.suggestedEpisodeCount) return next
    next = playbooks.update({ scriptId: created.id, expectedRevision: next.revision }, {
      kind: 'setEpisodeCount', count: episodes, confirmed: false,
    })
    for (const { episode } of next.episodes) {
      next = playbooks.update({ scriptId: created.id, expectedRevision: next.revision }, {
        kind: 'renameEpisode', episode, title: '标题 ' + String(episode),
      })
    }
    return next
  }
  const work = confirm()
  /** 不经过界面写好一个步骤并采用。 */
  const adopt = async (position: Position) => {
    const step = { ...position, scriptId: work.id, expectedRevision: playbooks.read(work.id).revision }
    const run = playbooks.run(step, playbooks.estimate(step).id, brandString<RequestId>(uuidv7()))
    await vi.waitFor(() => { expect(playbooks.reconcile(run.id).state).toBe('awaiting_checkpoint') })
    playbooks.decide(step, run.id, 'adopt')
    confirm()
  }
  const dock = createConversationDock()
  const follow = vi.fn<NonNullable<PlaybooksActions['followWriting']>>(async function* (_session, _focus, signal) {
    yield true
    if (!signal.aborted) await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
  })
  bench.actions.followWriting = follow
  bench.openDocuments.mockImplementation(async (scriptId, documentId, version) => {
    const owner = await findDocumentOwner(bench.actions, { scriptId, documentId, ...(version !== undefined && { version }) })
    if (owner) bench.emitNavigate(owner)
    return !!owner
  })
  const composer = () => screen.getByLabelText<HTMLTextAreaElement>('会话')
  const takeDraft = () => {
    const input = composer()
    return { text: input.value, clear: () => { input.value = '' } }
  }
  const attach = (element: HTMLDivElement | null) => {
    dock.set(element ? { element, append: () => false, takeDraft } : undefined)
  }
  const mount = (place: PlaceStore = createPlaceStore(), actions: PlaybooksActions = bench.actions, locale: 'zh' | 'en' = 'zh') => render(
    <PlaybooksWorkspace actions={actions} destinations={destinations} dock={dock} documentCopy={documentCopy} place={place} queryClient={createPlaybooksQueryClient()}
      renderSlot={() => <div data-composer-seat=""><div ref={attach} /><textarea data-composer-input="" aria-label="会话" /></div>}
      SessionProvider={({ children }) => <>{children}</>} t={createTranslator(locale)} />,
  )
  const open = async (place?: PlaceStore, actions?: PlaybooksActions) => {
    const panel = mount(place, actions)
    fireEvent.click(await screen.findByTestId(`playbook-script-card-${work.id}`))
    await waitFor(() => { expect(primary().disabled).toBe(false) })
    return panel
  }
  const revise = async (authorRequest: string) => {
    const focus = follow.mock.calls.at(-1)![1]
    const { scriptId, position, expectedRevision, candidateRunId, candidateText } = focus
    expect(candidateRunId).toBe(playbooks.read(work.id).activeRun!.id)
    const quote = await bench.actions.estimate({
      scriptId, expectedRevision, ...position, authorRequest,
      candidate: { runId: candidateRunId!, ...(candidateText !== undefined && { text: candidateText }) },
    })
    await bench.actions.run(quote.step, quote.id, brandString<RequestId>(uuidv7()))
  }
  return { ...bench, canvasId, scope, source, work, adopt, mount, open, composer, revise, follow }
}

describe('写作', () => {
  it.each([
    { provider: 'elsewhere', expected: 'writer' },
    { provider: 'local', expected: 'test-model' },
  ])('本机只有 $provider 提供 writer 时，写作输入框显示 $expected', async ({ provider, expected }) => {
    const model = { provider: 'elsewhere', model: 'writer' }
    const { open, actions } = setup({ method: {
      ...STAGED_METHOD,
      stages: STAGED_METHOD.stages.map(stage => ({ ...stage, steps: stage.steps.map(step => ({ ...step, model })) })),
    } })
    await open(undefined, { ...actions, listModels: async () => [
      { provider, providerName: 'Provider', model: 'writer', name: 'Writer' },
    ] })
    const notice = 'writer · ' + zh.missingModel
    if (expected === 'test-model') expect(await screen.findByText(notice)).toBeTruthy()
    else expect((await screen.findByTitle(expected)).textContent).toContain(expected)
    if (expected === 'writer') expect(screen.queryByText(notice)).toBeNull()
    expect(primary().disabled).toBe(false)
  })

  it('没有画布也能写作和导出，缺稿时只下载确认过的阶段成果', async () => {
    const { open, adopt, actions, work } = setup()
    const canvases = vi.spyOn(actions, 'listCanvases').mockResolvedValue([])
    await adopt(at.outline)
    await adopt(at.cast)
    await adopt(at.episode(1))
    const read = vi.spyOn(actions, 'exportWork')
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const blob = vi.fn((_file: Blob | MediaSource) => 'blob:work')
    vi.stubGlobal('URL', class extends URL {
      static override createObjectURL = blob
      static override revokeObjectURL = vi.fn()
    })
    try {
      await open()
      fireEvent.click(button(zh.exportWork))
      const dialog = within(await screen.findByTestId('export-work'))
      fireEvent.click(dialog.getByText('Markdown'))
      const submit = () => { fireEvent.click(dialog.getByRole('button', { name: zh.exportWork })) }
      submit()
      await dialog.findByText(/第 2 集 · 标题 2 · 缺稿/)
      expect(read).toHaveBeenCalledWith(work.id, { format: 'md', range: 'final' })
      expect(click).not.toHaveBeenCalled()
      fireEvent.click(dialog.getByText(zh.exportAll))
      submit()
      fireEvent.click(await dialog.findByRole('button', { name: zh.exportContinue }))
      expect(read).toHaveBeenCalledTimes(2)
      expect(click).toHaveBeenCalledTimes(1)
      expect(click.mock.instances[0]).toMatchObject({ download: '雾港密信.md' })
      const file = blob.mock.calls[0]![0]
      if (!(file instanceof Blob)) throw new Error('未下载作品文件')
      const reader = new FileReader()
      reader.readAsText(file)
      await waitFor(() => { expect(reader.readyState).toBe(FileReader.DONE) })
      expect(canvases).not.toHaveBeenCalled()
      expect(reader.result).toBe('# 雾港密信\n\n## 故事梳理\n\n稿件 2\n\n## 分集写作\n\n### 第 1 集 · 标题 1\n\n稿件 3\n')
    } finally {
      click.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('空会话列出本阶段步骤，开始对话后收起说明并保留输入', async () => {
    const { actions, work } = setup()
    const dock = createConversationDock()
    render(<PlaybooksWorkspace actions={actions} dock={dock} documentCopy={documentCopy} place={createPlaceStore()}
      queryClient={createPlaybooksQueryClient()} t={createTranslator('zh')}
      SessionProvider={({ children }) => <>{children}</>}
      renderSlot={() => <div><div data-testid="intro-host" /><textarea aria-label="会话" /></div>} />)
    fireEvent.click(await screen.findByTestId(`playbook-script-card-${work.id}`))
    const input = await screen.findByLabelText<HTMLTextAreaElement>('会话')
    const introHost = screen.getByTestId('intro-host')
    const target = { element: document.createElement('div'), append: () => true }
    act(() => { dock.set({ ...target, introHost }) })
    expect(within(introHost).getAllByRole('listitem').map(item => item.textContent))
      .toEqual(STAGED_METHOD.stages[0]!.steps.map(step => step.title))
    fireEvent.change(input, { target: { value: '加入伏笔' } })
    act(() => { dock.set(target) })
    expect(screen.queryByTestId('stage-intro')).toBeNull()
    expect(screen.getByLabelText('会话')).toBe(input)
    expect(input.value).toBe('加入伏笔')
  })

  it('一次点击开始写作，确认后接着写下一步', async () => {
    const { open, settle, work, playbooks, actions } = setup()
    const run = vi.spyOn(actions, 'run')
    await open()
    expect(stages().map(item => item.textContent)).toEqual(['故事梳理'])
    expect(screen.queryByText(zh.episodeStructure)).toBeNull()
    expect(steps().map(item => item.dataset.status)).toEqual(['ready', 'waiting'])
    expect(screen.queryByTestId('writing-card')).toBeNull()
    expect(screen.queryByTestId('writing-episode')).toBeNull()
    expect(screen.queryByTestId('manuscript-panel')).toBeNull()
    expect(primary().textContent).toBe('开始写作：故事梗概')

    fireEvent.change(screen.getByLabelText('会话'), { target: { value: '多写悬念' } })
    fireEvent.click(primary())
    await waitFor(() => { expect(steps()[0]!.dataset.status).toBe('writing') })
    expect(run.mock.calls[0]![0]).toMatchObject({ ...at.outline, authorRequest: '多写悬念' })
    expect(screen.queryByTestId('writing-primary')).toBeNull()

    await settle(work.id)
    await waitFor(() => { expect(editor()).toMatchObject({ value: '稿件 1', readOnly: false }) })
    // 稿件面板打开时卡片不重复正文，收起后才显示摘要。确认只在底部。
    const card = within(screen.getByTestId('writing-card'))
    expect(card.queryByTestId('candidate-excerpt')).toBeNull()
    expect(card.queryByRole('textbox')).toBeNull()
    expect(screen.getByLabelText<HTMLTextAreaElement>('会话').value).toBe('')
    expect(card.getByRole('button', { name: zh.discardCandidate })).toBeTruthy()
    expect(card.getByRole('button', { name: zh.rewrite })).toBeTruthy()
    fireEvent.click(button(zh.manuscriptClose))
    expect(card.queryByTestId('candidate-excerpt')).toBeNull()
    fireEvent.click(card.getByRole('button', { name: zh.cardSteps }))
    expect(card.getByTestId('candidate-excerpt').textContent).toBe('稿件 1')
    fireEvent.click(card.getByRole('button', { name: zh.openManuscript }))
    expect(card.queryByTestId('candidate-excerpt')).toBeNull()
    expect(primary().textContent).toBe('确认并继续：人物设定')
    expect(document.body.textContent).not.toMatch(/CNY|费用/)

    fireEvent.click(primary())
    await waitFor(() => { expect(steps().map(item => item.dataset.status)).toEqual(['done', 'writing']) })
    expect(playbooks.read(work.id, at.outline).checkpoints).toHaveLength(1)
    await settle(work.id)
    fireEvent.click(await screen.findByRole('button', { name: zh.barConfirmStage.replace('{stage}', '故事梳理') }))

    const next = await screen.findByRole<HTMLButtonElement>('button', { name: zh.gateSubmit })
    const total = screen.getByLabelText<HTMLInputElement>(zh.fieldEpisodes)
    expect(total.value).toBe('2')
    for (const value of ['', '0', '2.5', '101']) {
      fireEvent.change(total, { target: { value } })
      expect(next.disabled).toBe(true)
    }
    fireEvent.change(total, { target: { value: '3' } })
    expect(playbooks.read(work.id).episodes).toEqual([])
    expect(run).toHaveBeenCalledTimes(2)
    fireEvent.click(next)
    await waitFor(() => { expect(screen.getByTestId('writing-episode').dataset.value).toBe('1') })
    expect(playbooks.read(work.id).episodeCount).toBe(3)
    expect(primary().textContent).toBe('开始写作：分集正文')
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('切到已采用步骤时更新会话上下文，保留未发送的草稿', async () => {
    const { open, adopt, composer, follow, work } = setup()
    await adopt(at.outline)
    await open()
    fireEvent.change(composer(), { target: { value: '缩短开头' } })
    const previous = follow.mock.calls.at(-1)![2]
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(follow.mock.calls.at(-1)![1]).toMatchObject({ scriptId: work.id, position: at.outline }) })
    expect(previous.aborted).toBe(true)
    expect(follow.mock.calls.at(-1)![1]).not.toHaveProperty('candidateRunId')
    expect(composer().value).toBe('缩短开头')
    fireEvent.click(button(zh.cardSteps))
    expect(cardSteps()).toEqual(['故事梗概'])
  })

  it('候选稿手改与建议共用撤销，保留修改稿不请求第二次写作', async () => {
    const { open, work, settle, execute, playbooks, documents } = setup()
    await open()
    fireEvent.click(primary())
    await waitFor(() => { expect(execute).toHaveBeenCalledTimes(1) })
    await settle(work.id)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.change(editor(), { target: { value: '渡船靠岸' } })
    fireEvent.change(editor(), { target: { value: '渡船靠岸。' } })
    fireEvent.click(button(zh.undoCandidate))
    expect(editor().value).toBe('稿件 1')
    fireEvent.click(button(zh.redoCandidate))
    expect(editor().value).toBe('渡船靠岸。')
    fireEvent.click(button(zh.saveCandidate))
    await waitFor(() => { expect(primary().textContent).toBe(zh.barAmend) })
    expect(editor().value).toBe('渡船靠岸。')
    fireEvent.click(primary())
    await waitFor(() => { expect(playbooks.read(work.id, at.outline).checkpoints).toHaveLength(2) })
    const latest = playbooks.read(work.id, at.outline).checkpoints.at(-1)!
    expect(documents.read(latest.documentId).content).toBe('渡船靠岸。')
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('长稿对照折叠未改行，逐处跳转并只强调实际变动的文字', () => {
    const middle = Array.from({ length: 18 }, (_, i) => '场景' + String(i)).join('\n')
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockClear()
    render(<ChangeCard title="剧本" before={`天黑风大\n${middle}\n船靠岸`} after={`天亮风小\n${middle}\n船离岸`}
      status="applied" from={4} to={5} documentCopy={documentCopy} t={createTranslator('zh')} />)
    fireEvent.click(screen.getByTestId('writing-change'))
    const dialog = screen.getByTestId('writing-comparison')
    expect(dialog.textContent).toContain('v4 → v5')
    expect(Array.from(dialog.querySelectorAll('mark'), mark => mark.textContent)).toEqual(['黑', '大', '亮', '小', '靠', '离'])
    expect(dialog.textContent).not.toContain('场景8')
    fireEvent.click(button('diffExpandLines'))
    expect(dialog.textContent).toContain('场景8')
    expect(button(zh.previousChange).disabled).toBe(true)
    fireEvent.click(button(zh.nextChange))
    expect(button(zh.nextChange).disabled).toBe(true)
    expect(dialog.textContent).toContain('2 / 2')
    fireEvent.click(button(zh.previousChange))
    expect(dialog.textContent).toContain('1 / 2')
    expect(scroll).toHaveBeenCalledTimes(2)
  })

  it.each(['adopt', 'reject'] as const)('手改第一行再改第二行，%s 后重新打开只算第二行', async action => {
    const { work, playbooks, actions, execute, settle } = setup()
    const step = { ...work.focus, scriptId: work.id, expectedRevision: work.revision }
    const write = async (content: string, edit: Parameters<typeof playbooks.estimate>[0]) => {
      execute.mockResolvedValueOnce({
        status: 'succeeded', usage: { currency: 'CNY', amount: 1, metrics: { calls: 1 } }, diagnostics: [],
        candidate: { chain: 'screenplay', content, basisRefs: [work.source] },
      })
      const run = playbooks.run(edit, playbooks.estimate(edit).id, brandString<RequestId>(uuidv7()))
      await settle(work.id)
      return run
    }
    const first = await write('原开场\n原结尾', step)
    const revised = await write('作者开场\n新结尾', {
      ...step, candidate: { runId: first.id, text: '作者开场\n原结尾' }, authorRequest: '换结尾',
    })
    const check = async (status: string, target: string) => {
      const view = playbooks.read(work.id)
      const panel = render(<QueryClientProvider client={createPlaybooksQueryClient()}>
        <WritingResults value={{ view, actions, sessionId: writingSessionId(work.id), place: createPlaceStore(),
          t: createTranslator('zh'), documentCopy, open: vi.fn() }}><WritingChanges /></WritingResults>
      </QueryClientProvider>)
      await waitFor(() => { expect(screen.getAllByTestId('writing-change')).toHaveLength(2) })
      const card = screen.getAllByTestId('writing-change')[1]!
      expect(card.textContent).toContain(status + '+1−1')
      fireEvent.click(card)
      const comparison = screen.getByTestId('writing-comparison')
      expect(comparison.textContent).toContain('手改候选稿 → ' + target)
      expect(comparison.textContent).toContain('作者开场')
      expect(comparison.textContent).not.toContain('原开场')
      panel.unmount()
    }
    await check(zh.viewChanges, '候选稿')
    playbooks.decide(step, revised.id, action)
    await check(action === 'adopt' ? zh.changeApplied : zh.changeDiscarded, action === 'adopt' ? 'v1' : '候选稿')
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('已有稿件连续改写后采用，只有文档底稿和实际写入的结果标版本', async () => {
    const { work, playbooks, actions, adopt, settle } = setup()
    await adopt(at.outline)
    const step = { ...at.outline, scriptId: work.id, expectedRevision: playbooks.read(work.id).revision }
    const write = async (input: Parameters<typeof playbooks.estimate>[0]) => {
      const run = playbooks.run(input, playbooks.estimate(input).id, brandString<RequestId>(uuidv7()))
      await settle(work.id)
      return run.id
    }
    const first = await write({ ...step, authorRequest: '改开场' })
    const second = await write({ ...step, candidate: { runId: first }, authorRequest: '改中段' })
    const last = await write({ ...step, candidate: { runId: second }, authorRequest: '改结尾' })
    playbooks.decide(step, last, 'adopt')
    render(<QueryClientProvider client={createPlaybooksQueryClient()}>
      <WritingResults value={{ view: playbooks.read(work.id), actions, sessionId: writingSessionId(work.id), place: createPlaceStore(),
        t: createTranslator('zh'), documentCopy, open: vi.fn() }}><WritingChanges /></WritingResults>
    </QueryClientProvider>)
    await waitFor(() => { expect(screen.getAllByTestId('writing-change')).toHaveLength(4) })
    const headings = ['空白 → v1', 'v1 → 候选稿', '上一版候选稿 → 候选稿', '上一版候选稿 → v2']
    for (const [index, card] of screen.getAllByTestId('writing-change').entries()) {
      fireEvent.click(card)
      const dialog = screen.getByTestId('writing-comparison')
      expect(dialog.textContent).toContain(headings[index])
      expect(dialog.textContent).toContain('稿件 ' + String(index + 1))
      fireEvent.keyDown(dialog, { key: 'Escape' })
    }
  })

  it('手改候选随修改意见提交，能在版本中取回原稿，重写不传旧稿', async () => {
    const { open, revise, mount, settle, work, playbooks, actions, execute } = setup()
    const decide = vi.spyOn(actions, 'decide')
    const storage = new Map<string, string>()
    const store = () => createPlaceStore({ getItem: key => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value) } })
    const panel = await open(store())
    fireEvent.click(primary())
    await waitFor(() => { expect(execute).toHaveBeenCalledTimes(1) })
    await settle(work.id)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    const first = playbooks.read(work.id).activeRun!.id
    fireEvent.click(screen.getByRole('tab', { name: zh.tabVersions }))
    expect(button(zh.writingCandidate).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('稿件 1')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: zh.tabText }))
    fireEvent.change(editor(), { target: { value: '作者写的开场' } })
    expect(primary().disabled).toBe(true)
    panel.unmount()
    mount(store())
    await waitFor(() => { expect(editor().value).toBe('作者写的开场') })
    expect(execute).toHaveBeenCalledTimes(1)
    fireEvent.click(button(zh.candidateReset))
    expect(editor().value).toBe('稿件 1')
    fireEvent.change(editor(), { target: { value: '作者写的开场' } })
    await act(() => revise('换个结尾'))
    await waitFor(() => { expect(execute).toHaveBeenCalledTimes(2) })
    expect(decide).not.toHaveBeenCalled()
    expect(execute.mock.calls[1]![0].intent).toMatchObject({
      authorRequest: '换个结尾', step: { current: { text: '作者写的开场', authorEdits: ['作者写的开场'] } },
    })
    await settle(work.id)
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    fireEvent.click(screen.getByRole('tab', { name: zh.tabVersions }))
    await screen.findByText('稿件 1')
    expect(screen.queryByText(zh.draftError)).toBeNull()
    fireEvent.click(button(zh.candidateRestore))
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    expect(playbooks.read(work.id).activeRun?.id).toBe(first)
    fireEvent.click(button(zh.rewrite))
    await waitFor(() => { expect(execute).toHaveBeenCalledTimes(3) })
    expect(execute.mock.calls[2]![0].intent).not.toHaveProperty('step.current')
  })

  it('不满意时带着要求重写，旧候选稿不写入稿件', async () => {
    const { open, revise, settle, work, playbooks, actions } = setup()
    const run = vi.spyOn(actions, 'run')
    await open()
    fireEvent.click(primary())
    await waitFor(() => { expect(run).toHaveBeenCalledTimes(1) })
    await settle(work.id)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    await act(() => revise('更紧凑'))
    await waitFor(() => { expect(run).toHaveBeenCalledTimes(2) })
    expect(run.mock.calls[1]![0]).toMatchObject({ ...at.outline, authorRequest: '更紧凑' })
    await settle(work.id)
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    expect(playbooks.read(work.id, at.outline).checkpoints).toHaveLength(0)
    fireEvent.click(primary())
    await waitFor(() => { expect(run).toHaveBeenCalledTimes(3) })
    expect(playbooks.read(work.id, at.outline).checkpoints).toHaveLength(1)
  })

  it('下一集缺前置稿时确认后先去补，不发起写作', async () => {
    const { open, adopt, settle, work, playbooks, actions } = setup({ method: FOLLOWING_METHOD })
    for (const item of work.stages) await adopt(item.resume)
    const [, , beats, script] = playbooks.read(work.id).stages.map(item => item.resume)
    await adopt(beats!)
    const run = vi.spyOn(actions, 'run')
    await open()
    fireEvent.click(stages()[3]!)
    await waitFor(() => { expect(primary().textContent).toBe('开始写作：分集剧本') })
    fireEvent.click(primary())
    await waitFor(() => { expect(run).toHaveBeenCalledTimes(1) })
    await settle(work.id)
    const missing = '第 2 集 · 分集细纲'
    fireEvent.click(await screen.findByRole('button', { name: zh.barConfirmMissing.replace('{step}', missing) }))

    await waitFor(() => { expect(primary().textContent).toBe('开始写作：分集细纲') })
    expect(screen.getByTestId('writing-episode').dataset.value).toBe('2')
    expect(playbooks.read(work.id, script).checkpoints).toHaveLength(1)
    expect(run).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).toBeNull()

    // 回到已完成的第 1 集正文，主操作同样指向缺少的细纲。
    fireEvent.click(stages()[3]!)
    await choose('writing-episode', /^第 1 集/)
    await waitFor(() => { expect(primary().textContent).toBe(zh.barPrerequisite.replace('{step}', missing)) })
  })

  it.each(['估价前', '派发前', '并发编辑', '结算后编辑', '结果未知'])('确认并继续遇到人物整理结算：%s', async phase => {
    const { open, settle, work, playbooks, actions, execute } = setup()
    await open()
    fireEvent.click(primary())
    await waitFor(() => { expect(execute).toHaveBeenCalledOnce() })
    await settle(work.id)
    const decide = vi.spyOn(actions, 'decide')
    const run = vi.spyOn(actions, 'run')
    // 测试工作台不启动后台模型，用同一作品的真实修订模拟人物入库与并发编辑。
    const estimate = vi.spyOn(actions, 'estimate').mockImplementationOnce(async step => {
      const quoted = phase === '派发前' || phase === '结果未知' ? playbooks.estimate(step) : undefined
      if (phase !== '并发编辑') {
        playbooks.update(step, { kind: 'addCharacter', profile: { name: '林岚' } })
        vi.spyOn(actions, 'readScript').mockImplementation(async (id, focus) => ({
          ...playbooks.read(id, focus), characterSync: [],
        }))
      }
      if (phase === '并发编辑' || phase === '结算后编辑') {
        playbooks.update({ scriptId: work.id, expectedRevision: playbooks.read(work.id).revision },
          { kind: 'setCreativeNotes', text: '改为第一人称' })
      }
      return quoted ?? playbooks.estimate(step)
    })
    if (phase === '结果未知') run.mockRejectedValueOnce(new Error('HUA_PLY_OUTCOME_UNKNOWN'))
    fireEvent.click(await screen.findByRole('button', { name: '确认并继续：人物设定' }))
    if (phase !== '估价前' && phase !== '派发前') {
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toBe(phase === '结果未知' ? zh.errorOutcomeUnknown : zh.errorRevisionConflict)
      expect(estimate).toHaveBeenCalledOnce()
      expect(execute).toHaveBeenCalledOnce()
    } else {
      await waitFor(() => { expect(execute).toHaveBeenCalledTimes(2) })
      expect(estimate).toHaveBeenCalledTimes(2)
      expect(playbooks.read(work.id).activeRun?.position).toEqual(at.cast)
      expect(new Set(run.mock.calls.map(call => call[2])).size).toBe(1)
      expect(screen.queryByRole('alert')).toBeNull()
    }
    expect(decide).toHaveBeenCalledOnce()
    expect(playbooks.read(work.id, at.outline).checkpoints).toHaveLength(1)
  })

  it('采用失败显示在原步骤，下一步启动失败显示在下一步', async () => {
    const { open, settle, work, playbooks, actions } = setup()
    const failure = Object.assign(new Error('disk full'), { code: 'HUA_PLY_STORAGE_FAILED' })
    const decide = vi.spyOn(actions, 'decide').mockRejectedValueOnce(failure)
    const run = vi.spyOn(actions, 'run')
    await open()
    fireEvent.click(primary())
    await waitFor(() => { expect(run).toHaveBeenCalledTimes(1) })
    await settle(work.id)
    const confirm = '确认并继续：人物设定'
    // 放大时会话隐藏，失败提示不能放在其中。
    fireEvent.click(await screen.findByRole('button', { name: zh.manuscriptExpand }))
    fireEvent.click(await screen.findByRole('button', { name: confirm }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(zh.errorStorageFailed)
    expect(screen.getByTestId('playbooks-conversation-pane').contains(alert)).toBe(false)
    expect(steps()[0]!.getAttribute('aria-current')).toBe('step')
    expect(playbooks.read(work.id, at.outline).checkpoints).toHaveLength(0)

    vi.spyOn(actions, 'estimate').mockRejectedValueOnce(failure)
    await waitFor(() => { expect(button(confirm).disabled).toBe(false) })
    fireEvent.click(button(confirm))
    await waitFor(() => { expect(steps()[1]!.getAttribute('aria-current')).toBe('step') })
    expect((await screen.findByRole('alert')).textContent).toBe(zh.errorStorageFailed)
    expect(steps().map(item => item.dataset.status)).toEqual(['done', 'ready'])
    expect(primary()).toMatchObject({ textContent: '开始写作：人物设定', disabled: false })
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(primary().textContent).toBe(zh.barNextStep.replace('{step}', '人物设定')) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(decide).toHaveBeenCalledTimes(2)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('放弃候选稿后保留已采用的稿件，可继续编辑，不重新写', async () => {
    const { open, adopt, settle, work, playbooks, actions } = setup()
    await adopt(at.outline)
    const saved = playbooks.read(work.id, at.outline).checkpoints
    const run = vi.spyOn(actions, 'run')
    await open()
    fireEvent.click(steps()[0]!)
    fireEvent.change(await screen.findByLabelText('会话'), { target: { value: '暂不发送' } })
    const bar = within(screen.getByRole('toolbar', { name: zh.barLabel }))
    expect(bar.getByRole('button', { name: zh.stepHistory }).querySelector('svg')).toBeTruthy()
    await waitFor(() => { expect(button(zh.rerun).disabled).toBe(false) })
    fireEvent.click(bar.getByRole('button', { name: zh.rerun }))
    const preview = within(await screen.findByTestId('rerun-step'))
    fireEvent.click(preview.getByRole('button', { name: zh.rerun }))
    await waitFor(() => { expect(run).toHaveBeenCalledTimes(1) })
    expect(run.mock.calls[0]![0].authorRequest).toBeUndefined()
    await settle(work.id)
    await waitFor(() => { expect(editor()).toMatchObject({ value: '稿件 2', readOnly: false }) })

    fireEvent.click(button(zh.discardCandidate))
    await waitFor(() => { expect(editor()).toMatchObject({ value: '稿件 1', readOnly: false }) })
    expect(within(screen.getByTestId('writing-card')).queryByRole('button', { name: zh.discardCandidate })).toBeNull()
    expect(playbooks.read(work.id, at.outline)).toMatchObject({ activeRun: null, checkpoints: saved })
    expect(run).toHaveBeenCalledTimes(1)
    fireEvent.click(primary())
    await waitFor(() => { expect(primary()).toMatchObject({ textContent: '开始写作：人物设定', disabled: false }) })
  })

  it('缺价时指明模型并提供价格设置入口，填好后可直接再写', async () => {
    const { open, actions } = setup()
    vi.spyOn(actions, 'estimate').mockRejectedValueOnce(Object.assign(new Error('HUA_PLY_APPROVAL_REQUIRED'), {
      code: 'HUA_PLY_APPROVAL_REQUIRED', details: { model: 'local/unpriced', priceMissing: true },
    }))
    await open()
    fireEvent.click(primary())
    await screen.findByText(zh.writingPriceMissing.replace('{model}', 'unpriced'))
    fireEvent.click(button(zh.writingPriceSettings))
    expect(actions.openModelPrice).toHaveBeenCalledWith('local/unpriced')
    fireEvent.click(primary())
    await waitFor(() => { expect(steps()[0]!.dataset.status).toBe('writing') })
    expect(screen.queryByText(zh.writingPriceSettings)).toBeNull()
  })

  it.each([
    ['HUA_PLY_BUDGET_EXCEEDED', zh.errorBudgetExceeded],
    ['HUA_PLY_BUDGET_UNAVAILABLE', zh.errorBudgetUnavailable],
  ])('写作被预算拦截时显示原因，不自动重复派发 %s', async (code, message) => {
    const { open, actions } = setup()
    const run = vi.spyOn(actions, 'run').mockRejectedValueOnce(Object.assign(new Error(code), { code }))
    await open()
    fireEvent.click(primary())
    expect((await screen.findByRole('alert')).textContent).toBe(message)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('未计价的写作在依据页显示输入和输出 token', async () => {
    const { open, settle, work, execute, source } = setup()
    execute.mockResolvedValueOnce({
      status: 'succeeded', diagnostics: [],
      usage: { currency: 'CNY', amount: 0, metrics: { calls: 1, unpriced: 1, inputTokens: 12, outputTokens: 34 } },
      candidate: { chain: 'screenplay', content: '稿件', basisRefs: [{ documentId: source.id, version: 1 }] },
    })
    await open()
    fireEvent.click(primary())
    await waitFor(() => { expect(steps()[0]!.dataset.status).toBe('writing') })
    await settle(work.id)
    fireEvent.click(await screen.findByRole('tab', { name: zh.tabBasis }))
    expect(screen.getByText(zh.writingTokens.replace('{input}', '12').replace('{output}', '34'))).toBeTruthy()
    expect(screen.queryByText(/CNY/)).toBeNull()
  })

  it.each([
    ['failed', zh.writeInvalid, '直接'],
    ['interrupted', zh.writeInterrupted, '直接'],
    ['failed', zh.writeInvalid, '重开作品后'],
    ['interrupted', zh.writeInterrupted, '关闭状态从步骤找回后'],
  ] as const)('写作 %s 后说明原因，%s，%s重试沿用本轮要求', async (status, copy, path) => {
    const { open, settle, work, execute, composer, actions, playbooks } = setup()
    const estimate = vi.spyOn(actions, 'estimate')
    const authorRequest = '只用第一人称，结尾留悬念'
    execute.mockResolvedValueOnce({
      status, errorCode: status === 'failed' ? 'HUA_CHAIN_OUTPUT_INVALID' : 'HUA_CHAIN_INTERRUPTED',
      usage: { currency: 'CNY', amount: 1, metrics: { calls: 1 } }, diagnostics: [],
    })
    const panel = await open()
    fireEvent.change(composer(), { target: { value: authorRequest } })
    fireEvent.click(primary())
    await waitFor(() => { expect(steps()[0]!.dataset.status).toBe('writing') })
    await settle(work.id, status)
    await screen.findByText(copy)
    expect(composer().value).toBe('')
    expect(primary()).toMatchObject({ textContent: '开始写作：故事梗概', disabled: false })
    const stopped = playbooks.read(work.id).stoppedRun!
    if (path === '重开作品后') {
      panel.unmount()
      await open()
    } else if (path === '关闭状态从步骤找回后') {
      fireEvent.click(button(zh.dismissWriting))
      expect(screen.queryByText(copy)).toBeNull()
      fireEvent.click(steps()[0]!)
    }
    await screen.findByText(copy)
    fireEvent.change(composer(), { target: { value: '给下一轮的草稿' } })
    const retry = within(screen.getByTestId('writing-card')).getByRole('button', { name: zh.retry })
    fireEvent.click(retry)
    fireEvent.click(retry)
    await waitFor(() => { expect(execute).toHaveBeenCalledTimes(2) })
    expect(execute.mock.calls[1]![0].intent).toMatchObject({ authorRequest })
    expect(estimate).toHaveBeenCalledTimes(2)
    expect(estimate.mock.calls[1]![0]).toMatchObject({ scriptId: work.id, ...at.outline, retryFrom: stopped.runId })
    expect(composer().value).toBe('给下一轮的草稿')
    await waitFor(() => { expect(screen.queryByText(copy)).toBeNull() })
  })

  it('会话接通前不能开始写作，并说明原因', async () => {
    const { mount, actions, work } = setup()
    let connect = () => {}
    const ready = new Promise<void>(resolve => { connect = resolve })
    vi.spyOn(actions, 'retainSession').mockImplementation(id => createFakeSessionRef(id, ready).ref)
    const place = createPlaceStore()
    place.write({ open: { scriptId: work.id, title: work.title } })
    mount(place)
    await waitFor(() => { expect(primary().disabled).toBe(true) })
    expect(within(screen.getByRole('toolbar', { name: zh.barLabel })).getByText(new RegExp(zh.conversationRestoring))).toBeTruthy()
    connect()
    await waitFor(() => { expect(primary().disabled).toBe(false) })
  })

  it('会话恢复失败时能停止正在写的一步，不能开始下一次写作', async () => {
    const { open, mount, actions, work, playbooks, execute } = setup()
    execute.mockImplementationOnce(() => new Promise<ChainCompletion>(() => {}))
    const place = createPlaceStore()
    const panel = await open(place)
    fireEvent.click(primary())
    await screen.findByRole('button', { name: zh.writingCancel })
    panel.unmount()
    vi.spyOn(actions, 'retainSession').mockImplementation(id => createFakeSessionRef(id, Promise.reject(new Error('offline'))).ref)
    const cancel = vi.spyOn(actions, 'cancel')
    mount(place)
    await within(await screen.findByTestId('playbooks-conversation-pane')).findByText(zh.conversationError)
    fireEvent.click(await screen.findByRole('button', { name: zh.writingCancel }))
    await screen.findByText(zh.stoppedCancelled)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(playbooks.read(work.id).activeRun).toBeNull()
    expect(primary().disabled).toBe(true)
  })

  it('停止写作不写入稿件', async () => {
    const { open, work, playbooks, execute } = setup()
    execute.mockImplementationOnce(() => new Promise<ChainCompletion>(() => {}))
    await open()
    fireEvent.click(primary())
    fireEvent.click(await screen.findByRole('button', { name: zh.writingCancel }))
    await screen.findByText(zh.stoppedCancelled)
    expect(playbooks.read(work.id).checkpoints).toHaveLength(0)
  })

  it('候选稿所依据的内容变化后只能重写', async () => {
    const { open, settle, work, documents, source, playbooks } = setup()
    await open()
    fireEvent.click(primary())
    await waitFor(() => { expect(steps()[0]!.dataset.status).toBe('writing') })
    documents.save(source.id, '改过的原文', { expectedVersion: 1, author: 'person' })
    await settle(work.id)
    await screen.findByText(zh.cardOutdated)
    expect(primary().textContent).toBe('重写：故事梗概')
    expect(playbooks.read(work.id).checkpoints).toHaveLength(0)
  })

  it('助手在会话中开始另一步时跟随到该步', async () => {
    const { open, adopt, settle, work, playbooks } = setup()
    await adopt(at.outline)
    await open()
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(steps()[0]!.getAttribute('aria-current')).toBe('step') })
    await screen.findByRole('button', { name: zh.barNextStep.replace('{step}', '人物设定') })
    const step = { ...at.cast, scriptId: work.id, expectedRevision: playbooks.read(work.id).revision }
    playbooks.run(step, playbooks.estimate(step).id, brandString<RequestId>(uuidv7()))
    await settle(work.id)
    await waitFor(() => { expect(steps()[1]!.getAttribute('aria-current')).toBe('step') })
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
  })
})

describe('写作过程', () => {
  /** 停在写作中，由测试逐帧给出正文。 */
  async function writing({ place, adoptFirst = false, closed = false }: { place?: PlaceStore, adoptFirst?: boolean, closed?: boolean } = {}) {
    const bench = setup()
    const { execute, open, adopt, work } = bench
    if (adoptFirst) await adopt(at.outline)
    const pending = Promise.withResolvers<ChainCompletion>()
    let basisRefs: BasisRef[] = []
    execute.mockImplementationOnce(request => {
      if (request.chain !== 'screenplay') throw new Error('unused')
      const { source, continuity = [] } = request.intent
      basisRefs = [...(source ? [source] : []), ...continuity]
      return pending.promise
    })
    const store = place ?? createPlaceStore()
    if (closed) store.write({ panel: { width: 46, closed: { [work.id]: '' } } })
    await open(store)
    fireEvent.click(primary())
    await screen.findByTestId('live-manuscript')
    const deliver = async (content: string) => {
      pending.resolve({
        status: 'succeeded', usage: { currency: 'CNY', amount: 1, metrics: { calls: 1 } }, diagnostics: [],
        candidate: { chain: 'screenplay', content, basisRefs },
      })
      await bench.settle(work.id)
    }
    return { ...bench, deliver, place: store, write: (live: Parameters<typeof bench.announceWriting>[1]) => bench.announceWriting(work.id, live) }
  }
  const live = () => screen.getByTestId('live-manuscript')
  const card = () => within(screen.getByTestId('writing-card'))

  it('开始写作即展开稿件，正文逐段出现并显示字数，写好后换成候选稿', async () => {
    const { write, deliver } = await writing({ place: createPlaceStore() })
    expect(live().textContent).toBe(zh.liveEmpty)
    expect(card().getByRole('status').textContent).toBe(zh.phaseReading)
    await write({ text: '雾港的清晨。', elapsedMs: 65_000 })
    await waitFor(() => { expect(live().textContent).toBe('雾港的清晨。') })
    expect(screen.getByTestId('live-characters').textContent).toBe('6 字符')
    expect(card().getByText('已用 1 分 05 秒')).toBeTruthy()
    await write({ text: '雾港的清晨。\n\n林岚下船。' })
    await waitFor(() => { expect(live().querySelectorAll('p')).toHaveLength(2) })

    // 「正在写」只在进度卡说明，停止也只有一处。
    expect(screen.getAllByRole('button', { name: zh.writingCancel })).toHaveLength(1)
    expect(screen.getAllByText(zh.phaseWriting)).toHaveLength(1)
    expect(screen.queryByTestId('writing-primary')).toBeNull()
    expect(steps()[0]!.querySelector('[class*="srOnly"]')!.textContent).toBe(zh.stepWriting)

    await deliver('雾港的清晨。\n\n林岚下船。')
    await waitFor(() => { expect(editor().value).toBe('雾港的清晨。\n\n林岚下船。') })
    expect(screen.queryByTestId('live-manuscript')).toBeNull()
  })

  it('向上翻时停在原处，点回到最新后继续跟随', async () => {
    const { write } = await writing()
    await write({ text: '第一段' })
    const body = live()
    let height = 1000
    Object.defineProperties(body, { scrollHeight: { get: () => height }, clientHeight: { get: () => 400 } })
    height = 1200
    await write({ text: '第一段。第二段' })
    await waitFor(() => { expect(body.scrollTop).toBe(1200) })
    body.scrollTop = 800
    fireEvent.scroll(body)
    expect(screen.queryByRole('button', { name: zh.liveLatest })).toBeNull()

    body.scrollTop = 300
    fireEvent.scroll(body)
    height = 1600
    await write({ text: '第一段。第二段。第三段' })
    await waitFor(() => { expect(body.textContent).toContain('第三段') })
    expect(body.scrollTop).toBe(300)
    fireEvent.click(button(zh.liveLatest))
    expect(body.scrollTop).toBe(1600)
    expect(screen.queryByRole('button', { name: zh.liveLatest })).toBeNull()
  })

  it('没有正文时说明阶段、已读取的材料和思考，久无输出时提示仍可等待', async () => {
    const { write } = await writing()
    await write({ phase: 'thinking', thinking: '先交代雾港的处境', idleMs: 3000, elapsedMs: 5000 })
    await waitFor(() => { expect(card().getByRole('status').textContent).toBe(zh.phaseThinking) })
    expect(card().queryByText('先交代雾港的处境')).toBeNull()
    fireEvent.click(card().getByRole('button', { name: zh.writingProcess }))
    expect(card().getByText('先交代雾港的处境')).toBeTruthy()
    expect(card().getByTestId('writing-process').textContent).toContain('已读取：' + zh.basisSource)
    expect(card().queryByText(zh.writingQuiet)).toBeNull()
    await write({ phase: 'thinking', thinking: '先交代雾港的处境', idleMs: 21_000, elapsedMs: 26_000 })
    await waitFor(() => { expect(card().getByText(zh.writingQuiet)).toBeTruthy() })
    await write({ phase: 'repairing', thinking: '先交代雾港的处境', text: '草稿' })
    await waitFor(() => { expect(card().getByText(zh.processRepairing)).toBeTruthy() })
  })

  it('断线后自动重新订阅，恢复全部正文', async () => {
    const { write, setConnected, watchWriting: watch } = await writing()
    await write({ text: '断线前' })
    await waitFor(() => { expect(live().textContent).toBe('断线前') })
    const count = watch.mock.calls.length
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await setConnected(false)
    expect(live().textContent).toBe('断线前')
    await write({ text: '断线前。断线时写的' })
    await setConnected(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    vi.useRealTimers()
    await waitFor(() => { expect(live().textContent).toBe('断线前。断线时写的') })
    expect(watch.mock.calls.length).toBeGreaterThan(count)
  })

  it.each([zh.tabBasis, zh.tabVersions])('在%s页启动新一轮时切回正文，此后保留手动切换的页签', async tab => {
    const { open, execute, settle, work, revise, announceWriting } = setup()
    await open()
    fireEvent.click(primary())
    await waitFor(() => { expect(execute).toHaveBeenCalledTimes(1) })
    await settle(work.id)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    const other = () => screen.getByRole('tab', { name: tab })
    fireEvent.click(other())
    execute.mockImplementationOnce(() => new Promise<ChainCompletion>(() => {}))
    if (tab === zh.tabBasis) fireEvent.click(button(zh.rewrite))
    else {
      await act(() => revise('缩短开场'))
      await settle(work.id, 'running')
    }
    await screen.findByTestId('live-manuscript')
    expect(screen.getByRole('tab', { name: zh.tabText }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(other())
    await announceWriting(work.id, { text: '第二稿' })
    expect(other().getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByTestId('live-manuscript')).toBeNull()
  })

  it('写作途中收起后保持收起，重新打开作品仍可接着看', async () => {
    const { write, place, mount } = await writing({ closed: true })
    await write({ text: '第一段' })
    fireEvent.click(button(zh.manuscriptClose))
    expect(within(screen.getByLabelText(zh.stageOutputs)).getByText(zh.episodeStateWriting)).toBeTruthy()
    expect(screen.queryByTestId('live-manuscript')).toBeNull()
    await waitFor(() => { expect(card().getByText('3 字符')).toBeTruthy() })

    cleanup()
    mount(place)
    await screen.findByTestId('playbook-script-detail')
    await write({ text: '第一段。第二段' })
    await waitFor(() => { expect(card().getByText('7 字符')).toBeTruthy() })
    expect(screen.queryByTestId('live-manuscript')).toBeNull()
    fireEvent.click(card().getByRole('button', { name: '故事梗概' }))
    expect((await screen.findByTestId('live-manuscript')).textContent).toBe('第一段。第二段')
  })

  it.each(['放大稿件', '窗口变窄'])('%s时进度移到底栏，仍只有一个停止按钮', async how => {
    const resize = observeWorkspaceWidth()
    await writing()
    const pane = screen.getByTestId('playbooks-conversation-pane')
    expect(pane.contains(screen.getByTestId('writing-card'))).toBe(true)
    if (how === '放大稿件') fireEvent.click(button(zh.manuscriptExpand))
    else resize(600)
    expect(screen.getByTestId('manuscript-panel').contains(screen.getByTestId('writing-card'))).toBe(false)
    expect(screen.getByRole('toolbar', { name: zh.barLabel }).contains(screen.getByTestId('writing-card'))).toBe(true)
    expect(screen.getAllByRole('button', { name: zh.writingCancel })).toHaveLength(1)
  })

  it('写作途中查看其他步骤时进度仍在，点进度卡回到正在写的稿件', async () => {
    const { write } = await writing({ adoptFirst: true })
    await write({ text: '人物小传' })
    expect(card().queryByRole('list')).toBeNull()
    fireEvent.click(button(zh.writingProcess))
    expect(cardSteps()).toEqual(['故事梗概', '人物设定'])
    fireEvent.click(within(card().getByRole('list')).getByRole('button', { name: /故事梗概/ }))
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    expect(editor().readOnly).toBe(false)
    fireEvent.change(editor(), { target: { value: '保留对梗概的修改' } })
    expect(editor().value).toBe('保留对梗概的修改')
    expect(card().getByRole('button', { name: zh.writingCancel })).toBeTruthy()
    expect(primary().textContent).toBe('查看：人物设定')
    fireEvent.click(card().getByRole('button', { name: '人物设定' }))
    await waitFor(() => { expect(live().textContent).toBe('人物小传') })
  })

  it('写作中原文与备注只读，前一步只展示已采用版本', async () => {
    const { work, playbooks, documents } = await writing({ adoptFirst: true })
    const id = playbooks.read(work.id, at.outline).checkpoints[0]!.documentId
    documents.save(id, '尚未采用', { author: 'person', expectedVersion: 1 })
    fireEvent.click(button(zh.materials))
    const dialog = within(await screen.findByRole('dialog', { name: zh.materials }))
    expect(dialog.getByText(zh.materialsLocked)).toBeTruthy()
    expect(await dialog.findByDisplayValue('雾港')).toMatchObject({ readOnly: true })
    fireEvent.click(dialog.getByRole('button', { name: '故事梗概 故事梳理 · v1' }))
    expect(await dialog.findByDisplayValue('稿件 1')).toMatchObject({ readOnly: true })
    fireEvent.click(dialog.getByRole('button', { name: zh.creativeNotes }))
    expect(dialog.getByRole('textbox')).toMatchObject({ readOnly: true })
  })

  it('写作中和待确认时只改本机草稿，采用人物设定后再保存并采用梗概', async () => {
    const { actions, deliver, documents, execute, place, playbooks, work } = await writing({ adoptFirst: true })
    const id = playbooks.read(work.id, at.outline).checkpoints[0]!.documentId
    const save = vi.spyOn(actions, 'saveSource')
    const impact = vi.spyOn(actions, 'previewReopen')
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.change(editor(), { target: { value: '写作中手改' } })
    fireEvent.keyDown(editor(), { key: 's', ctrlKey: true })
    expect(screen.getByText(zh.impactDeferred)).toBeTruthy()
    expect(place.read().drafts[id]?.content).toBe('写作中手改')
    expect(save).not.toHaveBeenCalled()
    await deliver('人物小传')
    await screen.findByRole('button', { name: '查看：人物设定' })
    expect(editor().value).toBe('写作中手改')
    fireEvent.change(editor(), { target: { value: '待确认时再改' } })
    fireEvent.keyDown(editor(), { key: 's', metaKey: true })
    expect(screen.getByText(zh.draftLocal)).toBeTruthy()
    expect(impact).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    expect(documents.read(id).version).toBe(1)
    fireEvent.click(steps()[1]!)
    fireEvent.click(await screen.findByRole('button', { name: zh.barConfirmStage.replace('{stage}', '故事梳理') }))
    await waitFor(() => { expect(playbooks.read(work.id, at.cast).checkpoints).toHaveLength(1) })
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(editor().value).toBe('待确认时再改') })
    expect((await screen.findByText(zh.downstream)).textContent).toContain('人物设定')
    fireEvent.click(button(zh.barAmend))
    await screen.findByText('已采用 v2')
    expect(documents.read(id)).toMatchObject({ version: 2, content: '待确认时再改' })
    expect(save).toHaveBeenCalledOnce()
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('接受梗概建议后不抢先自动保存，放弃候选稿即使修订号不变也重新核对并自动保存', async () => {
    const { actions, announceRun, deliver, documents, place, playbooks, work } = await writing({ adoptFirst: true })
    const id = playbooks.read(work.id, at.outline).checkpoints[0]!.documentId
    const save = vi.spyOn(actions, 'saveSource')
    const impact = vi.spyOn(actions, 'previewReopen')
    place.write({ reviews: { [id]: { key: id, source: '稿件 1', instruction: '改标题', start: 0, end: 2,
      versions: ['梗概'], index: 0 } } })
    fireEvent.click(steps()[0]!)
    const accept = await screen.findByRole<HTMLButtonElement>('button', { name: zh.acceptPassage })
    await waitFor(() => { expect(accept.disabled).toBe(false) })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.click(accept)
    expect(editor().value).toBe('梗概 1')
    await act(async () => { await vi.advanceTimersByTimeAsync(4100) })
    vi.useRealTimers()
    await deliver('人物小传')
    const view = playbooks.read(work.id)
    await screen.findByText(zh.impactDeferred)
    expect(save).not.toHaveBeenCalled()
    expect(impact).not.toHaveBeenCalled()
    await actions.decide({ scriptId: work.id, expectedRevision: view.revision }, view.activeRun!.id, 'reject')
    await announceRun(playbooks.reconcile(view.activeRun!.id))
    await waitFor(() => { expect(impact).toHaveBeenCalled() })
    expect(playbooks.read(work.id).revision).toBe(view.revision)
    await screen.findByText(zh.draftSaved, {}, { timeout: 6000 })
    expect(documents.read(id)).toMatchObject({ version: 2, content: '梗概 1' })
    expect(save).toHaveBeenCalledOnce()
  }, 15000)

  it('去看别处的稿件后不随助手的下一次写作切走', async () => {
    const { write, deliver, playbooks, work, settle } = await writing({ adoptFirst: true })
    await write({ text: '人物小传' })
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    await deliver('人物小传')
    const view = playbooks.read(work.id)
    playbooks.decide({ scriptId: work.id, expectedRevision: view.revision }, view.activeRun!.id, 'reject')
    const step = { ...at.cast, scriptId: work.id, expectedRevision: playbooks.read(work.id).revision }
    playbooks.run(step, playbooks.estimate(step).id, brandString<RequestId>(uuidv7()))
    await settle(work.id)
    await screen.findByRole('button', { name: '查看：人物设定' })
    expect(steps()[0]!.getAttribute('aria-current')).toBe('step')
    expect(editor().value).toBe('稿件 1')
  })

  it('停下后仍可查看和复制已写出的内容，并按新要求接着写', async () => {
    const { open, actions, playbooks, follow, composer } = setup()
    const runId = brandString<RunId>(uuidv7())
    actions.readScript = async (id, focus) => {
      const view = playbooks.read(id, focus)
      return view.activeRun ? view : { ...view, unfinished: { runId, state: 'cancelled', text: '林岚下船。', continuable: true } }
    }
    const estimate = vi.spyOn(actions, 'estimate').mockImplementation(async ({ continueFrom: _kept, ...step }) => playbooks.estimate(step))
    const copy = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } })
    onTestFinished(() => { Reflect.deleteProperty(navigator, 'clipboard') })
    await open()
    expect((await screen.findByTestId('unfinished-manuscript')).textContent).toBe('林岚下船。')
    let panel = within(screen.getByTestId('manuscript-panel'))
    expect(panel.queryByText(zh.unfinishedDraft)).toBeNull()
    expect(panel.getByText(zh.incomplete)).toBeTruthy()
    expect(panel.getByText(zh.selectionHint)).toBeTruthy()
    fireEvent.click(button(zh.manuscriptClose))
    fireEvent.click(within(screen.getByLabelText(zh.stageOutputs)).getByRole('button', { name: /故事梗概.*没写完/ }))
    await screen.findByTestId('unfinished-manuscript')
    expect(screen.queryByText(zh.selectionHint)).toBeNull()
    panel = within(screen.getByTestId('manuscript-panel'))
    fireEvent.click(button(zh.copyText))
    await waitFor(() => { expect(copy).toHaveBeenCalledWith('林岚下船。') })
    expect(screen.queryByTestId('writing-card')).toBeNull()
    expect(primary().textContent).toBe(zh.continueWritten)
    expect(panel.getByRole('button', { name: zh.restartWriting })).toBeTruthy()
    fireEvent.click(button(zh.dismissWriting))
    expect(panel.queryByText(zh.incomplete)).toBeNull()
    expect(steps()[0]!.textContent).toContain(zh.unfinishedDraft)
    fireEvent.click(steps()[0]!)
    expect(panel.getByText(zh.incomplete)).toBeTruthy()
    expect(follow.mock.calls.at(-1)![1]).toMatchObject({ unfinishedRunId: runId })

    fireEvent.change(composer(), { target: { value: '节奏快一点' } })
    fireEvent.click(primary())
    await waitFor(() => { expect(steps()[0]!.dataset.status).toBe('writing') })
    expect(estimate.mock.calls.at(-1)![0]).toMatchObject({ ...at.outline, continueFrom: runId, authorRequest: '节奏快一点' })
    expect(composer().value).toBe('')
  })

  it.each(['续写', '重试'])('参考变化后%s重新核对工作稿，保留原运行', async mode => {
    const { mount, adopt, actions, playbooks, documents, work, composer } = setup()
    await adopt(at.outline)
    const first = playbooks.read(work.id, at.outline).checkpoints[0]!
    documents.save(first.documentId, '未采用的梗概', { author: 'person', expectedVersion: 1 })
    const runId = brandString<RunId>(uuidv7())
    actions.readScript = async (id, focus) => {
      const view = playbooks.read(id, focus)
      return view.activeRun ? view : {
        ...view, referencesConfirmed: false,
        ...(mode === '续写' ? { unfinished: { runId, state: 'cancelled' as const, text: '林岚下船。', continuable: true } }
          : { stoppedRun: { runId, state: 'failed' as const } }),
      }
    }
    const estimate = vi.spyOn(actions, 'estimate').mockImplementation(async ({ continueFrom: _continue, retryFrom: _retry, ...step }) => playbooks.estimate(step))
    const place = createPlaceStore()
    place.write({ open: { scriptId: work.id, title: work.title, position: at.cast } })
    mount(place)
    if (mode === '续写') await waitFor(() => { expect(primary().textContent).toBe(zh.continueWritten) })
    else await screen.findByRole('button', { name: zh.retry })
    if (mode === '续写') fireEvent.change(composer(), { target: { value: '快一点' } })
    fireEvent.click(mode === '续写' ? primary() : button(zh.retry))
    const dialog = within(await screen.findByTestId('rerun-step'))
    expect(dialog.queryByLabelText(zh.fromScratch)).toBeNull()
    const referenceKey = playbooks.read(work.id, at.cast).referenceKey
    expect(referenceKey).toBeTruthy()
    expect(estimate).not.toHaveBeenCalled()
    fireEvent.click(dialog.getByRole('button', { name: zh.useAdopted }))
    await waitFor(() => { expect(estimate).toHaveBeenCalledOnce() })
    expect(estimate.mock.calls[0]![0]).toMatchObject({
      referenceKey,
      ...(mode === '续写' ? { continueFrom: runId, authorRequest: '快一点' } : { retryFrom: runId }),
    })
  })

  it('从头写不带续写位置，保留输入框中未发送的要求', async () => {
    const { open, actions, playbooks, composer } = setup()
    const runId = brandString<RunId>(uuidv7())
    actions.readScript = async (id, focus) => {
      const view = playbooks.read(id, focus)
      return view.activeRun ? view : { ...view, unfinished: { runId, state: 'cancelled', text: '旧开头', continuable: true } }
    }
    const run = vi.spyOn(actions, 'run')
    await open()
    await screen.findByTestId('unfinished-manuscript')
    fireEvent.change(composer(), { target: { value: '待补充的要求' } })
    fireEvent.click(button(zh.restartWriting))
    await waitFor(() => { expect(run).toHaveBeenCalledTimes(1) })
    expect(run.mock.calls[0]![0]).not.toHaveProperty('continueFrom')
    expect(run.mock.calls[0]![0]).not.toHaveProperty('retryFrom')
    expect(run.mock.calls[0]![0]).not.toHaveProperty('authorRequest')
    expect(composer().value).toBe('待补充的要求')
  })

  it('接着写未完成的改写时，界面和助手都带上恢复的待审稿 ID', async () => {
    const { open, actions, playbooks, work, execute, settle, follow } = setup()
    const stopped = brandString<RunId>(uuidv7())
    actions.readScript = async (id, focus) => {
      const view = playbooks.read(id, focus)
      return view.activeRun?.state === 'awaiting_checkpoint' ? {
        ...view, unfinished: { runId: stopped, state: 'cancelled', text: '改到一半', continuable: true },
      } : view
    }
    await open()
    fireEvent.click(primary())
    await waitFor(() => { expect(execute).toHaveBeenCalledTimes(1) })
    await settle(work.id)
    const candidate = playbooks.read(work.id).activeRun!.id
    await waitFor(() => { expect(follow.mock.calls.at(-1)![1]).toMatchObject({ candidateRunId: candidate, unfinishedRunId: stopped }) })
    const estimate = vi.spyOn(actions, 'estimate')
    fireEvent.click(within(screen.getByTestId('manuscript-panel')).getByRole('button', { name: zh.continueWritten }))
    await waitFor(() => { expect(estimate).toHaveBeenCalledWith(expect.objectContaining({ continueFrom: stopped, candidate: { runId: candidate } })) })
  })

  it('重写停下后手改正式稿并保存，关闭与找回提示都保留采用入口', async () => {
    const { open, adopt, work, playbooks, actions, follow, execute } = setup()
    await adopt(at.outline)
    const runId = brandString<RunId>(uuidv7())
    actions.readScript = async (id, focus) => {
      const view = playbooks.read(id, focus)
      return view.focus.stepId === at.outline.stepId ? {
        ...view, unfinished: { runId, state: 'cancelled', text: '重写到一半', continuable: true },
      } : view
    }
    await open()
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    expect(primary().textContent).toBe(zh.continueWritten)
    fireEvent.click(button(zh.unfinishedView))
    fireEvent.click(button(zh.unfinishedLeave))
    fireEvent.change(editor(), { target: { value: '手改正式稿' } })
    fireEvent.keyDown(editor(), { key: 's', ctrlKey: true })
    await waitFor(() => { expect(steps()[0]!.dataset.status).toBe('edited') })
    expect(follow.mock.calls.at(-1)![1].unfinishedRunId).toBeUndefined()
    expect(screen.queryByText(zh.restartWriting)).toBeNull()
    expect(screen.queryByText(zh.continueWritten)).toBeNull()
    fireEvent.click(button(zh.dismissWriting))
    expect(primary().textContent).toBe(zh.barAmend)
    fireEvent.click(steps()[0]!)
    expect(primary().textContent).toBe(zh.barAmend)
    fireEvent.click(primary())
    await waitFor(() => { expect(playbooks.read(work.id, at.outline).checkpoints.at(-1)?.version).toBe(2) })
    expect(execute).toHaveBeenCalledOnce()
  })

  it('改写停在半途时先显示正式稿，可切换查看未完成的内容', async () => {
    const { open, actions, playbooks, adopt } = setup()
    await adopt(at.outline)
    actions.readScript = async (id, focus) => ({
      ...playbooks.read(id, focus),
      unfinished: { runId: brandString<RunId>('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b201'), state: 'failed', text: '改到一半', continuable: false },
    })
    await open()
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    expect(screen.queryByRole('button', { name: zh.continueWritten })).toBeNull()
    expect(screen.queryByTestId('writing-card')).toBeNull()
    expect(screen.getByText(zh.writeFailed)).toBeTruthy()
    fireEvent.click(button(zh.unfinishedView))
    expect(screen.getByTestId('unfinished-manuscript').textContent).toBe('改到一半')
    fireEvent.click(button(zh.unfinishedLeave))
    expect(editor().value).toBe('稿件 1')
  })

  it('会话上下文带有正在写的位置，供途中插话', async () => {
    const { follow, playbooks, work } = await writing()
    const { id: runId } = playbooks.read(work.id).activeRun!
    await waitFor(() => { expect(follow.mock.calls.at(-1)![1]).toMatchObject({ writing: { runId, position: at.outline } }) })
  })
})

describe('步骤历史', () => {
  it('尚无采用稿时可打开创作历史，查询失败后可重试', async () => {
    const { open, actions } = setup()
    const read = vi.spyOn(actions, 'readDraft')
    vi.spyOn(actions, 'readHistory').mockRejectedValueOnce(new Error('offline'))
    await open()
    fireEvent.click(button(zh.stepHistory))
    const dialog = within(await screen.findByTestId('writing-checkpoints'))
    fireEvent.click(await dialog.findByRole('button', { name: zh.retry }))
    await dialog.findByText(zh.historyEmpty)
    expect(dialog.queryByRole('button', { name: zh.redoStep })).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it('从没有稿件的步骤查找其他集，复制并下载选中的正文，确认重做才跳转', async () => {
    const { open, actions, work, adopt, playbooks, execute } = setup()
    await adopt(at.outline)
    await adopt(at.cast)
    await adopt(at.episode(1))
    const preview = vi.spyOn(actions, 'previewReopen')
    const copy = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const blob = vi.fn((_file: Blob | MediaSource) => 'blob:history')
    vi.stubGlobal('URL', class extends URL {
      static override createObjectURL = blob
      static override revokeObjectURL = vi.fn()
    })
    onTestFinished(() => {
      click.mockRestore()
      vi.unstubAllGlobals()
      Reflect.deleteProperty(navigator, 'clipboard')
    })
    await open()
    expect(screen.getByTestId('writing-episode').dataset.value).toBe('2')
    fireEvent.click(button(zh.stepHistory))
    const dialog = within(await screen.findByTestId('writing-checkpoints'))
    const input = await dialog.findByRole('searchbox')
    fireEvent.change(input, { target: { value: '第3集' } })
    await dialog.findByText(zh.noMatches)
    expect(dialog.queryByRole('button', { name: zh.continueHere })).toBeNull()
    fireEvent.change(input, { target: { value: '第1集 分集正文' } })
    await dialog.findByText('稿件 3')
    fireEvent.click(dialog.getByRole('button', { name: zh.copyText }))
    await waitFor(() => { expect(copy).toHaveBeenCalledWith('稿件 3') })
    fireEvent.click(button(zh.historyDownload))
    expect(click.mock.instances[0]).toHaveProperty('download', expect.stringMatching(/v1[.]txt$/u))
    const file = blob.mock.calls[0]![0]
    if (!(file instanceof Blob)) throw new Error('未下载稿件')
    const reader = new FileReader()
    reader.readAsText(file)
    await waitFor(() => { expect(reader.result).toBe('稿件 3') })
    const before = playbooks.read(work.id).revision
    fireEvent.click(button(zh.redoStep))
    await dialog.findByText(zh.noAffectedSteps)
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ position: at.episode(1), expectedRevision: before }))
    expect(playbooks.read(work.id).revision).toBe(before)
    fireEvent.click(button(zh.confirmRedo))
    await waitFor(() => { expect(screen.getByTestId('writing-episode').dataset.value).toBe('1') })
    expect(playbooks.read(work.id).revision).toBe(before + 1)
    expect(execute).toHaveBeenCalledTimes(3)
  })

  it('重开作品后当前稿件的未保存修改仍会阻止回退到其他步骤', async () => {
    const { mount, work, playbooks, adopt } = setup()
    await adopt(at.outline)
    await adopt(at.cast)
    const id = playbooks.read(work.id, at.cast).checkpoints[0]!.documentId
    const storage = new Map<string, string>()
    const store = () => createPlaceStore({ getItem: key => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value) } })
    store().write({ open: { scriptId: work.id, title: work.title, position: at.cast }, drafts: { [id]: { base: 1, content: '' } } })
    mount(store())
    await waitFor(() => { expect(editor().value).toBe('') })
    fireEvent.click(button(zh.stepHistory))
    const dialog = within(await screen.findByTestId('writing-checkpoints'))
    fireEvent.click(await dialog.findByRole('button', { name: /故事梗概.*v1/ }))
    await dialog.findByText('稿件 1')
    expect(dialog.getByRole('alert').textContent).toBe(zh.reopenDirty)
    expect(button(zh.continueHere).disabled).toBe(true)
    expect(button(zh.redoStep).disabled).toBe(true)
    expect(store().read().drafts[id]?.content).toBe('')
  })

  it.each([
    [zh.continueHere, zh.confirmContinue],
    [zh.redoStep, zh.confirmRedo],
  ])('跨步骤%s在预览和确认前都保护目标稿件的本机修改', async (start, confirm) => {
    const { mount, work, actions, playbooks, adopt, documents } = setup()
    await adopt(at.outline)
    await adopt(at.cast)
    const before = playbooks.read(work.id, at.outline)
    const id = before.checkpoints[0]!.documentId
    const place = createPlaceStore()
    place.write({ open: { scriptId: work.id, title: work.title, position: at.outline } })
    const reopen = vi.spyOn(actions, 'reopen')
    mount(place)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.change(editor(), { target: { value: '未保存的梗概' } })
    const draft = { base: 1, content: '未保存的梗概' }
    const unchanged = () => {
      expect(reopen).not.toHaveBeenCalled()
      expect(documents.read(id)).toMatchObject({ version: 1, content: '稿件 1' })
      expect(playbooks.read(work.id).revision).toBe(before.revision)
      expect(place.read().drafts[id]).toEqual(draft)
    }
    const selectOutline = async () => {
      fireEvent.click(button(zh.stepHistory))
      const dialog = within(await screen.findByTestId('writing-checkpoints'))
      fireEvent.click(await dialog.findByRole('button', { name: /故事梗概.*v1/ }))
      await dialog.findByText('稿件 1')
      return dialog
    }
    fireEvent.click(steps()[1]!)
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    const preview = vi.spyOn(actions, 'previewReopen')
    const dialog = await selectOutline()
    expect(dialog.getByRole('alert').textContent).toBe(zh.reopenTargetDirty)
    expect(button(zh.copyText).disabled).toBe(false)
    expect(button(zh.historyDownload).disabled).toBe(false)
    expect(button(start).disabled).toBe(true)
    fireEvent.click(button(start))
    expect(preview).not.toHaveBeenCalled()
    unchanged()

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByTestId('writing-checkpoints')).toBeNull() })
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(editor().value).toBe(draft.content) })
    fireEvent.change(editor(), { target: { value: '稿件 1' } })
    fireEvent.click(steps()[1]!)
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    await selectOutline()
    fireEvent.click(button(start))
    const submit = await screen.findByRole('button', { name: confirm })
    place.write({ drafts: { [id]: draft } })
    fireEvent.click(submit)
    await screen.findByText(zh.reopenTargetDirty)
    expect(button(confirm).disabled).toBe(true)
    unchanged()

    place.write({ drafts: {} })
    fireEvent.click(button(zh.backToResult))
    await waitFor(() => { expect(button(start).disabled).toBe(false) })
    fireEvent.click(button(start))
    fireEvent.click(await screen.findByRole('button', { name: confirm }))
    await waitFor(() => { expect(screen.queryByTestId('writing-checkpoints')).toBeNull() })
    expect(reopen).toHaveBeenCalledOnce()
    expect(documents.read(id)).toMatchObject({ version: 2, content: '稿件 1' })
    expect(playbooks.read(work.id).revision).toBe(before.revision + 1)
    expect(place.read().drafts[id]).toBeUndefined()
  })

  it('百集创作历史只渲染一页，翻页和搜索只读取选中的正文', async () => {
    const { open, actions, work, adopt, playbooks } = setup({ episodes: 100 })
    await adopt(at.outline)
    await adopt(at.cast)
    const view = playbooks.read(work.id)
    const read = vi.spyOn(actions, 'readDraft')
    const directory = vi.spyOn(actions, 'readHistory').mockResolvedValue({
      scope: view.scope, revision: view.revision,
      groups: view.episodes.map(({ episode }) => ({
        position: at.episode(episode), documentId: work.source.documentId,
        records: Array.from({ length: 25 }, () => ({ id: brandString<CheckpointId>(uuidv7()), kind: 'adopt' as const, version: 1 })),
      })),
    })
    await open()
    read.mockClear()
    fireEvent.click(button(zh.stepHistory))
    const dialog = within(await screen.findByTestId('writing-checkpoints'))
    await dialog.findByText('雾港')
    expect(dialog.getAllByRole('button', { name: /^v1 ·/ })).toHaveLength(40)
    expect(read).toHaveBeenCalledTimes(1)
    fireEvent.click(button(zh.historyNext))
    await waitFor(() => { expect(read).toHaveBeenCalledTimes(2) })
    fireEvent.change(dialog.getByRole('searchbox'), { target: { value: 'Episode 100' } })
    await waitFor(() => { expect(read).toHaveBeenCalledTimes(3) })
    expect(dialog.getAllByRole('button', { name: /^v1 ·/ })).toHaveLength(25)
    expect(directory).toHaveBeenCalledTimes(1)
  })

  it('完成三步后从第一步旧结果重做，后两步需更新，旧稿可读且能切回继续', async () => {
    const { mount, work, playbooks, adopt, documents, execute } = setup({ episodes: 1 })
    await adopt(at.outline)
    await adopt(at.outline)
    await adopt(at.cast)
    await adopt(at.episode(1))
    const completed = playbooks.read(work.id, at.outline)
    expect(completed.progress).toEqual({ completed: 3, total: 3 })
    const last = playbooks.handoff(work.id, 1)
    const place = createPlaceStore()
    place.write({ open: { scriptId: work.id, title: work.title, position: at.outline } })
    mount(place)
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    fireEvent.click(button(zh.stepHistory))
    const list = within(await screen.findByTestId('writing-checkpoints'))
    fireEvent.click((await list.findAllByRole('button', { name: /^v1 ·/ }))[0]!)
    await screen.findByText('稿件 1')
    fireEvent.click(button(zh.redoStep))
    const dialog = within(await screen.findByTestId('writing-checkpoints'))
    await dialog.findByText(zh.affectedSteps)
    expect(dialog.getByText('人物设定')).toBeTruthy()
    expect(dialog.getByText(/第 1 集 · 分集正文/)).toBeTruthy()
    expect(playbooks.read(work.id).revision).toBe(completed.revision)
    fireEvent.click(button(zh.confirmRedo))
    await waitFor(() => { expect(steps().map(item => item.dataset.status)).toEqual(['redo', 'redo']) })
    expect(stages()[1]!.dataset.stageState).toBe('redo')
    expect(execute).toHaveBeenCalledTimes(4)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.click(steps()[1]!)
    await waitFor(() => { expect(editor().value).toBe('稿件 3') })
    expect(documents.read(last.documentId, { version: last.version }).content).toBe('稿件 4')
    fireEvent.click(button(zh.stepHistory))
    fireEvent.click(await screen.findByRole('button', { name: /^v2 ·/ }))
    await screen.findByText('稿件 2')
    fireEvent.click(button(zh.continueHere))
    fireEvent.click(await screen.findByRole('button', { name: zh.confirmContinue }))
    await waitFor(() => { expect(screen.queryByTestId('writing-checkpoints')).toBeNull() })
    await waitFor(() => { expect(steps()[1]!.getAttribute('aria-current')).toBe('step') })
    expect(steps()[0]!.dataset.status).toBe('done')
    const latest = playbooks.read(work.id, at.outline).checkpoints.at(-1)!
    expect(documents.read(latest.documentId).content).toBe('稿件 2')
  })

  it('改动已采用的上游稿件时指出实际引用者，不触发重写', async () => {
    const { mount, work, adopt, execute } = setup()
    await adopt(at.outline)
    await adopt(at.cast)
    const place = createPlaceStore()
    place.write({ open: { scriptId: work.id, title: work.title, position: at.outline } })
    mount(place)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.change(editor(), { target: { value: '渡船靠岸' } })
    const status = await screen.findByText(zh.downstream)
    expect(status.textContent).toContain('人物设定')
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it.each([true, false])('上游有工作稿时核对版本和附加要求，采用修改为 %s', async adoptChanges => {
    const { mount, work, adopt, playbooks, documents, execute, actions } = setup()
    await adopt(at.outline)
    await adopt(at.cast)
    const prior = playbooks.read(work.id, at.outline).checkpoints[0]!
    documents.save(prior.documentId, '新梗概', { author: 'person', expectedVersion: 1 })
    const place = createPlaceStore()
    place.write({ open: { scriptId: work.id, title: work.title, position: at.cast } })
    const run = vi.spyOn(actions, 'run')
    mount(place)
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    fireEvent.click(button(zh.rerun))
    const preview = within(await screen.findByTestId('rerun-step'))
    expect(preview.getByText('故事梗概').nextElementSibling?.textContent).toBe('v1，另有未采用的 v2')
    fireEvent.change(preview.getByLabelText(zh.rerunRequest), { target: { value: '保留伏笔' } })
    fireEvent.click(preview.getByLabelText(zh.fromScratch))
    fireEvent.click(preview.getByRole('button', { name: adoptChanges ? zh.adoptAndRerun : zh.useAdopted }))
    await waitFor(() => { expect(run).toHaveBeenCalledTimes(1) })
    expect(run.mock.calls[0]![0]).toMatchObject({ authorRequest: '保留伏笔', fromScratch: true })
    await waitFor(() => { expect(execute).toHaveBeenCalledTimes(3) })
    const intent = execute.mock.calls[2]![0].intent
    expect(intent).toMatchObject({ continuity: [{ documentId: prior.documentId, version: adoptChanges ? 2 : 1 }] })
    expect(intent).not.toHaveProperty('step.current')
  })

  it('确认上游重跑稿后只定位到已完成的下一步，保留作者的选择', async () => {
    const { mount, work, adopt, execute, settle } = setup()
    await adopt(at.outline)
    await adopt(at.cast)
    const place = createPlaceStore()
    place.write({ open: { scriptId: work.id, title: work.title, position: at.outline } })
    mount(place)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.click(button(zh.rerun))
    fireEvent.click(within(await screen.findByTestId('rerun-step')).getByRole('button', { name: zh.rerun }))
    await waitFor(() => { expect(steps()[0]!.dataset.status).toBe('writing') })
    await settle(work.id)
    fireEvent.click(await screen.findByRole('button', { name: '确认并继续：人物设定' }))
    await screen.findByRole('button', { name: zh.keepDraft })
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    expect(execute).toHaveBeenCalledTimes(3)
  })

  async function affectedEpisodes() {
    const bench = setup()
    const { playbooks, documents, work, adopt } = bench
    await adopt(at.outline)
    await adopt(at.cast)
    await adopt(at.episode(1))
    await adopt(at.episode(2))
    const first = playbooks.read(work.id, at.episode(1)).checkpoints.at(-1)!
    const text = documents.save(first.documentId, '旧开头\n不变\n旧结尾', { author: 'person', expectedVersion: 1 })
    playbooks.amend({ ...at.episode(1), scriptId: work.id, expectedRevision: playbooks.read(work.id).revision }, text)
    const cast = playbooks.read(work.id, at.cast).checkpoints.at(-1)!
    const updated = documents.save(cast.documentId, '人物有变化', { author: 'person', expectedVersion: 1 })
    playbooks.amend({ ...at.cast, scriptId: work.id, expectedRevision: playbooks.read(work.id).revision }, updated)
    const storage = new Map<string, string>()
    const openStore = () => createPlaceStore({ getItem: key => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value) } })
    const place = openStore()
    place.write({ open: { scriptId: work.id, title: work.title, position: at.episode(2) } })
    return { ...bench, first, place, openStore }
  }

  const updates = () => within(screen.getByTestId('draft-updates'))
  const updateButton = (name: string) => updates().getByRole<HTMLButtonElement>('button', { name })
  const enabledUpdateButton = (name: string) => waitFor(() => {
    const control = updateButton(name)
    expect(control.disabled).toBe(false)
    return control
  })
  const showUpdates = async (count = 2) => {
    fireEvent.click(await screen.findByRole('button', { name: String(count) + ' 份待更新' }))
  }

  it.each([
    ['zh', '2 份待更新', '第 1 集 · 分集正文', '第 2 集 · 分集正文'],
    ['en', '2 to update', 'Ep 1 · 分集正文', 'Ep 2 · 分集正文'],
  ] as const)('待更新按钮带图标，清单按当前集号和步骤名标注稿件（%s）', async (locale, count, first, second) => {
    const { mount, place, actions } = await affectedEpisodes()
    mount(place, actions, locale)
    const trigger = await screen.findByRole('button', { name: count })
    fireEvent.click(trigger)
    expect(updates().getByText(first)).toBeTruthy()
    expect(updates().getByText(second)).toBeTruthy()
    expect(trigger.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
  })

  it('按集选择更新，重开后保留逐处决定，卡片只比较实际采用的版本', async () => {
    const { place, mount, work, first, execute, playbooks, documents, settle, openStore, actions } = await affectedEpisodes()
    const panel = mount(place)
    await showUpdates()
    const boxes = updates().getAllByRole<HTMLInputElement>('checkbox')
    expect(boxes.map(box => box.checked)).toEqual([true, true])
    expect(boxes[0]?.parentElement?.textContent).toMatch(/第 1 集.*v1 → v2/)
    expect(boxes[1]?.parentElement?.textContent).toContain('第 2 集')
    fireEvent.click(boxes[1]!)
    execute.mockImplementationOnce(async request => {
      if (request.chain !== 'screenplay') throw new Error('unused')
      const { source, continuity = [] } = request.intent
      return {
        status: 'succeeded', usage: { currency: 'CNY', amount: 1, metrics: { calls: 1 } }, diagnostics: [],
        candidate: { chain: 'screenplay', content: '新开头\n不变\n新结尾', basisRefs: [...(source ? [source] : []), ...continuity] },
      }
    })
    fireEvent.click(await enabledUpdateButton(zh.updateSelected))
    await waitFor(() => { expect(playbooks.read(work.id).pendingSync).toEqual([playbooks.read(work.id).affectedDrafts![0]!.checkpointId]) })
    await settle(work.id)
    fireEvent.click(await enabledUpdateButton(zh.dropPassage))
    expect(documents.read(first.documentId).version).toBe(2)
    panel.unmount()
    mount(openStore())
    await showUpdates()
    await updates().findByText('第 2 / 2 处')
    fireEvent.click(await enabledUpdateButton(zh.acceptPassage))
    fireEvent.click(await enabledUpdateButton(zh.updateCheck))
    await waitFor(() => { expect(documents.read(first.documentId)).toMatchObject({ version: 3, content: '旧开头\n不变\n新结尾' }) })
    const conversation = render(<QueryClientProvider client={createPlaybooksQueryClient()}>
      <WritingResults value={{ view: playbooks.read(work.id), actions, sessionId: writingSessionId(work.id), place: openStore(),
        t: createTranslator('zh'), documentCopy, open: vi.fn() }}><WritingChanges /></WritingResults>
    </QueryClientProvider>)
    const card = await screen.findByText(/v3 · 已应用/)
    fireEvent.click(card)
    expect(screen.getByTestId('writing-comparison').textContent).toContain('v2 → v3')
    expect(screen.getByTestId('writing-comparison').textContent).not.toContain('新开头')
    expect(screen.getByTestId('writing-comparison').textContent).toContain('新结尾')
    conversation.unmount()
    await showUpdates(1)
    fireEvent.click(await enabledUpdateButton(zh.keepDraft))
    await waitFor(() => { expect(screen.queryByText(/份待更新/)).toBeNull() })
    expect(execute).toHaveBeenCalledTimes(5)
  })

  it.each([
    ['失败', '取消勾选', zh.acceptAll, [2]],
    ['失败', '保留勾选', zh.discardCandidate, [1, 2]],
    ['停止后重开', '取消勾选', zh.discardCandidate, [1, 2]],
  ] as const)('首集%s，%s第二集，行内重试后点「%s」只生成首集', async (reason, selection, decision, affected) => {
    const { place, mount, work, execute, actions, playbooks, settle, openStore } = await affectedEpisodes()
    const run = vi.spyOn(actions, 'run')
    const focusReady = Promise.withResolvers<undefined>()
    if (reason === '失败') {
      execute.mockResolvedValueOnce({ status: 'failed', errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
        usage: { currency: 'CNY', amount: 1, metrics: { calls: 1 } }, diagnostics: [] })
    } else {
      execute.mockImplementationOnce(() => new Promise<ChainCompletion>(() => {}))
      const read = actions.readScript.bind(actions)
      actions.readScript = async (id, position, suggestions) => {
        if (position?.episode === 1) await focusReady.promise
        return read(id, position, suggestions)
      }
    }
    const panel = mount(place)
    await showUpdates()
    const launch = await enabledUpdateButton(zh.updateSelected)
    fireEvent.click(launch)
    fireEvent.click(launch)
    if (reason === '失败') {
      await waitFor(() => { expect(execute).toHaveBeenCalledTimes(5) })
      await settle(work.id, 'failed')
    } else {
      await waitFor(() => { expect(updateButton(zh.writingCancel).disabled).toBe(true) })
      const active = playbooks.read(work.id).activeRun!
      expect(active.position.episode).toBe(1)
      const cancel = vi.spyOn(actions, 'cancel')
      focusReady.resolve(undefined)
      fireEvent.click(await enabledUpdateButton(zh.writingCancel))
      await waitFor(() => { expect(playbooks.read(work.id).activeRun).toBeNull() })
      expect(cancel).toHaveBeenCalledExactlyOnceWith(active.id)
      panel.unmount()
      mount(openStore())
      await showUpdates()
      await updates().findByText(zh.updateStopped)
    }
    const retry = await enabledUpdateButton(zh.retry)
    const pending = playbooks.read(work.id).pendingSync
    expect(pending).toHaveLength(2)
    expect(execute).toHaveBeenCalledTimes(5)
    const boxes = updates().getAllByRole<HTMLInputElement>('checkbox')
    if (selection === '取消勾选') fireEvent.click(boxes[1]!)
    fireEvent.click(retry)
    await waitFor(() => { expect(execute).toHaveBeenCalledTimes(6) })
    await settle(work.id)
    const decide = await enabledUpdateButton(decision)
    expect(boxes.map(box => box.checked)).toEqual([true, false])
    fireEvent.click(decide)
    await waitFor(() => { expect(screen.queryByTestId('draft-updates')).toBeNull() })
    const view = playbooks.read(work.id)
    expect(view.pendingSync).toBeUndefined()
    expect(view.affectedDrafts?.map(item => item.position.episode)).toEqual(affected)
    expect(run.mock.calls.map(([step]) => step.episode)).toEqual([1, 1])
    expect(run.mock.calls.map(([step]) => step.syncDrafts)).toEqual([pending, pending?.slice(0, 1)])
    expect(execute).toHaveBeenCalledTimes(6)
  })

  it('确认后才派发下一集，失败后只重试该集，放弃后仍提示上游变化', async () => {
    const { place, mount, work, first, execute, playbooks, documents, settle } = await affectedEpisodes()
    mount(place)
    await showUpdates()
    fireEvent.click(await enabledUpdateButton(zh.updateSelected))
    await waitFor(() => { expect(playbooks.read(work.id).pendingSync).toHaveLength(2) })
    await settle(work.id)
    const accept = await enabledUpdateButton(zh.acceptAll)
    expect(execute).toHaveBeenCalledTimes(5)
    execute.mockResolvedValueOnce({ status: 'failed', errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
      usage: { currency: 'CNY', amount: 1, metrics: { calls: 1 } }, diagnostics: [] })
    fireEvent.click(accept)
    await waitFor(() => { expect(execute).toHaveBeenCalledTimes(6) })
    await settle(work.id, 'failed')
    expect(documents.read(first.documentId).version).toBe(3)
    fireEvent.click(await enabledUpdateButton(zh.retry))
    await waitFor(() => { expect(execute).toHaveBeenCalledTimes(7) })
    await settle(work.id)
    fireEvent.click(await enabledUpdateButton(zh.discardCandidate))
    await waitFor(() => { expect(playbooks.read(work.id).pendingSync).toBeUndefined() })
    expect(playbooks.read(work.id).affectedDrafts?.map(item => item.position.episode)).toEqual([2])
    expect(documents.read(first.documentId).version).toBe(3)
  })

  it('上游已更新可保持不变，原稿、进度不变且不生成', async () => {
    const { mount, work, adopt, playbooks, documents, execute } = setup()
    await adopt(at.outline)
    await adopt(at.cast)
    const prior = playbooks.read(work.id, at.outline).checkpoints[0]!
    documents.save(prior.documentId, '新梗概', { author: 'person', expectedVersion: 1 })
    playbooks.amend({ ...at.outline, scriptId: work.id, expectedRevision: playbooks.read(work.id).revision },
      { documentId: prior.documentId, version: 2 })
    const place = createPlaceStore()
    place.write({ open: { scriptId: work.id, title: work.title, position: at.cast } })
    mount(place)
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    fireEvent.click(button(zh.keepDraft))
    await waitFor(() => { expect(playbooks.read(work.id, at.cast).changes).toEqual([]) })
    expect(playbooks.read(work.id, at.cast).progress.completed).toBe(2)
    expect(execute).toHaveBeenCalledTimes(2)
    expect(editor().value).toBe('稿件 2')
  })

  it('只按实际引用列出影响，不包含仅按顺序解锁的后续步骤', async () => {
    const planning = STAGED_METHOD.stages[0]!
    const independent = { ...planning.steps[1]!, context: [{ kind: 'source' as const }] }
    const method = { ...STAGED_METHOD, stages: [{ ...planning, steps: [planning.steps[0]!, independent] }, STAGED_METHOD.stages[1]!] }
    const { work, playbooks, adopt } = setup({ episodes: 1, method })
    await adopt(at.outline)
    await adopt(at.cast)
    await adopt(at.episode(1))
    const view = playbooks.read(work.id, at.outline)
    const target = { scriptId: work.id, expectedRevision: view.revision, position: at.outline, checkpointId: view.checkpoints[0]!.id, mode: 'redo' } as const
    const plan = playbooks.previewReopen(target)
    expect(plan.affected).toEqual([])
    expect(playbooks.reopen(target, plan.fingerprint, 'person').progress.completed).toBe(2)
  })

  it('确认期间有人改稿，提示重新预览，保留新内容', async () => {
    const { open, work, playbooks, adopt, documents, actions } = setup()
    const preview = vi.spyOn(actions, 'previewReopen')
    await adopt(at.outline)
    await open()
    fireEvent.click(steps()[0]!)
    fireEvent.click(await screen.findByRole('button', { name: zh.stepHistory }))
    await waitFor(() => { expect(button(zh.redoStep).disabled).toBe(false) })
    fireEvent.click(button(zh.redoStep))
    await screen.findByText(zh.noAffectedSteps)
    const cp = playbooks.read(work.id, at.outline).checkpoints[0]!
    documents.save(cp.documentId, '另一端的新稿', { author: 'person', expectedVersion: 1 })
    fireEvent.click(button(zh.confirmRedo))
    await screen.findByText(zh.reopenChanged)
    expect(button(zh.confirmRedo).disabled).toBe(true)
    expect(documents.read(cp.documentId).content).toBe('另一端的新稿')
    await waitFor(() => { expect(button(zh.refreshImpact).disabled).toBe(false) })
    fireEvent.click(button(zh.refreshImpact))
    expect(preview.mock.calls.filter(([target]) => target.mode === 'redo')).toHaveLength(2)
    await waitFor(() => { expect(button(zh.confirmRedo).disabled).toBe(false) })
    expect(screen.getByText(/另存为 v3/)).toBeTruthy()
  })
})

describe('稿件', () => {
  it('分集正文间接引用梗概，运行期间重试和冲突强存都不能追加梗概版本', async () => {
    const { actions, adopt, documents, playbooks, work, settle } = setup()
    await adopt(at.outline)
    await adopt(at.cast)
    const view = playbooks.read(work.id, at.outline)
    const id = view.checkpoints[0]!.documentId
    const place = createPlaceStore()
    const client = createPlaybooksQueryClient()
    const save = vi.spyOn(actions, 'saveSource').mockRejectedValueOnce(new Error('offline'))
    const { result, rerender } = renderHook((current: typeof view) => useManuscript({
      actions, place, view: current, paused: false, reload: vi.fn(),
    }), { initialProps: view, wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> })
    await waitFor(() => { expect(result.current.text).toBe('稿件 1') })
    act(() => { result.current.edit('修改间接依据') })
    await act(async () => { await result.current.save() })
    expect(result.current.failure).toBeTruthy()
    const step = { ...at.episode(1), scriptId: work.id, expectedRevision: view.revision }
    const run = playbooks.run(step, playbooks.estimate(step).id, brandString<RequestId>(uuidv7()))
    await settle(work.id)
    const active = playbooks.read(work.id, at.outline)
    rerender(active)
    act(() => { result.current.retry() })
    for (const state of ['applying', 'unknown'] as const) {
      rerender({ ...active, activeRun: { ...active.activeRun!, state } })
      await act(async () => { expect(await result.current.save(true)).toBe(false) })
    }
    expect(save).toHaveBeenCalledOnce()
    expect(documents.read(id).version).toBe(1)
    expect(place.read().drafts[id]?.content).toBe('修改间接依据')
    playbooks.decide(step, run.id, 'adopt')
    expect(playbooks.read(work.id, at.episode(1)).checkpoints).toHaveLength(1)
    rerender(playbooks.read(work.id, at.outline))
    await waitFor(() => { expect(documents.read(id)).toMatchObject({ version: 2, content: '修改间接依据' }) }, { timeout: 6000 })
    expect(save).toHaveBeenCalledTimes(2)
  }, 10000)

  it('连续输入合并保存，失败保留正文并可重试', async () => {
    const { actions, adopt, open, documents, playbooks, work } = setup()
    await adopt(at.outline)
    const id = playbooks.read(work.id, at.outline).checkpoints[0]!.documentId
    const saveSource = vi.spyOn(actions, 'saveSource').mockRejectedValueOnce(new Error('offline'))
    await open()
    fireEvent.click(steps()[0]!)
    await screen.findByTestId('editor')
    fireEvent.change(editor(), { target: { value: '第一句' } })
    fireEvent.change(editor(), { target: { value: '第一句。第二句。' } })
    await screen.findByText(zh.draftSaveFailed, {}, { timeout: 6000 })
    expect(editor().value).toBe('第一句。第二句。')
    expect(documents.read(id).version).toBe(1)
    fireEvent.click(within(screen.getByRole('alert')).getByText(zh.retry))
    await screen.findByText(zh.draftSaved)
    expect(documents.read(id)).toMatchObject({ content: '第一句。第二句。', version: 2 })
    expect(saveSource).toHaveBeenCalledTimes(2)
  }, 10000)

  it('自动保存和刷新期间保持正文可编辑，继续输入按新版本保存', async () => {
    const { actions, adopt, open, documents, playbooks, work } = setup()
    await adopt(at.outline)
    const id = playbooks.read(work.id, at.outline).checkpoints[0]!.documentId
    await open()
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    const write = Promise.withResolvers<undefined>()
    const refresh = Promise.withResolvers<undefined>()
    const saveSource = actions.saveSource.bind(actions)
    const readDraft = actions.readDraft.bind(actions)
    const save = vi.spyOn(actions, 'saveSource').mockImplementationOnce(async (...args) => {
      await write.promise
      return saveSource(...args)
    })
    const read = vi.spyOn(actions, 'readDraft').mockImplementation(async (...args) => {
      await refresh.promise
      return readDraft(...args)
    })
    fireEvent.change(editor(), { target: { value: '第一句' } })
    await waitFor(() => { expect(save).toHaveBeenCalledWith(id, '第一句', 1) }, { timeout: 6000 })
    expect(editor()).toMatchObject({ value: '第一句', readOnly: false })
    fireEvent.change(editor(), { target: { value: '第二句' } })
    write.resolve(undefined)
    await waitFor(() => { expect(read).toHaveBeenCalledWith(id) })
    expect(editor()).toMatchObject({ value: '第二句', readOnly: false })
    fireEvent.change(editor(), { target: { value: '第三句' } })
    refresh.resolve(undefined)
    await waitFor(() => { expect(documents.read(id)).toMatchObject({ content: '第三句', version: 3 }) }, { timeout: 6000 })
    expect(save).toHaveBeenLastCalledWith(id, '第三句', 2)
    expect(editor()).toMatchObject({ value: '第三句', readOnly: false })
  }, 16000)

  it('直接修改并保存，采用后才用于后续步骤', async () => {
    const { open, adopt, work, playbooks, documents, actions } = setup()
    await adopt(at.outline)
    await adopt(at.cast)
    await open()
    await screen.findByTestId('writing-episode')
    fireEvent.click(stages()[0]!)
    await waitFor(() => { expect(steps()).toHaveLength(2) })
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.change(editor(), { target: { value: '手改稿' } })
    expect(screen.getByText(zh.draftUnsavedHint)).toBeTruthy()
    const save = vi.spyOn(actions, 'saveSource')
    expect(fireEvent.keyDown(editor(), { key: 's', ctrlKey: true, altKey: true })).toBe(true)
    expect(fireEvent.keyDown(editor(), { key: 's', ctrlKey: true, repeat: true })).toBe(false)
    expect(save).not.toHaveBeenCalled()
    expect(fireEvent.keyDown(editor(), { key: 's', ctrlKey: true })).toBe(false)
    await screen.findByText(zh.pendingDraft.replace('{version}', '2'))
    expect(save).toHaveBeenCalledOnce()
    const [checkpoint] = playbooks.read(work.id, at.outline).checkpoints
    expect(documents.read(checkpoint!.documentId)).toMatchObject({ content: '手改稿', version: 2 })
    await waitFor(() => { expect(steps()[0]!.dataset.status).toBe('edited') })
    fireEvent.click(button(zh.barAmend))
    await screen.findByText('已采用 v2')
    await waitFor(() => { expect(steps().map(item => item.dataset.status)).toEqual(['done', 'redo']) })
    expect(stages()[0]!.dataset.stageState).toBe('redo')
    expect(playbooks.read(work.id, at.outline).checkpoints.map(item => item.version)).toEqual([1, 2])
  })

  it('稿件在别处改过时不覆盖，由作者选择保留哪一份', async () => {
    const { open, adopt, work, playbooks, documents } = setup()
    await adopt(at.outline)
    await open()
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    const id = playbooks.read(work.id, at.outline).checkpoints[0]!.documentId
    fireEvent.change(editor(), { target: { value: '我的修改' } })
    documents.save(id, '助手的修改', { expectedVersion: 1, author: 'agent' })
    expect(fireEvent.keyDown(editor(), { key: 's', metaKey: true })).toBe(false)
    await screen.findByText(zh.draftConflict)
    expect(documents.read(id).content).toBe('助手的修改')
    expect(editor().value).toBe('我的修改')
    await waitFor(() => { expect(button(zh.draftKeepMine).disabled).toBe(false) })
    fireEvent.click(button(zh.draftKeepMine))
    await waitFor(() => { expect(screen.queryByText(zh.draftConflict)).toBeNull() })
    expect(documents.read(id)).toMatchObject({ content: '我的修改', version: 3 })
  })

  it('收起稿件后采用修改遇到冲突，提示仍在并可直接处理', async () => {
    const { open, adopt, work, playbooks, documents } = setup()
    await adopt(at.outline)
    await open()
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    const id = playbooks.read(work.id, at.outline).checkpoints[0]!.documentId
    fireEvent.change(editor(), { target: { value: '我的修改' } })
    documents.save(id, '助手的修改', { expectedVersion: 1, author: 'agent' })
    fireEvent.click(button(zh.manuscriptClose))
    fireEvent.click(button(zh.barAmend))
    expect(within(await screen.findByRole('alert')).getByText(zh.draftConflict)).toBeTruthy()
    expect(screen.queryByTestId('manuscript-panel')).toBeNull()
    expect(playbooks.read(work.id, at.outline).checkpoints).toHaveLength(1)
    await waitFor(() => { expect(button(zh.draftKeepMine).disabled).toBe(false) })
    fireEvent.click(button(zh.draftKeepMine))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
    expect(documents.read(id)).toMatchObject({ content: '我的修改', version: 3 })
    await waitFor(() => { expect(button(zh.barAmend).disabled).toBe(false) })
    fireEvent.click(button(zh.barAmend))
    await waitFor(() => { expect(playbooks.read(work.id, at.outline).checkpoints.map(item => item.version)).toEqual([1, 3]) })
  })

  it('命令和禁发期间不可用选段快捷操作，恢复后仍可发送原稿', async () => {
    const { adopt, actions, open, composer } = setup()
    await adopt(at.outline)
    const send = vi.fn(async () => {})
    let state: 'ready' | 'locked' | 'command' = 'ready'
    const listeners = new Set<() => void>()
    const submission = {
      subscribe(listener: () => void) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      getSnapshot: () => state,
    }
    const messages = passageComposer(send)
    actions.selectionConversation = () => ({ submission, chat: { subscribe: () => () => {}, getSnapshot: () => EMPTY_CHAT_SNAPSHOT }, ...messages })
    await open()
    fireEvent.click(steps()[0]!)
    await screen.findByTestId('editor')
    editor().focus()
    editor().setSelectionRange(0, 2)
    fireEvent.select(editor())
    const input = composer()
    const quick = await screen.findByRole('button', { name: zh.polish })
    input.focus()
    fireEvent.change(input, { target: { value: '改写' } })
    const change = (next: 'ready' | 'locked' | 'command') => {
      state = next
      act(() => { for (const listener of [...listeners]) listener() })
    }
    change('locked')
    expect(quick).toHaveProperty('disabled', true)
    fireEvent.click(quick)
    expect(input.value).toBe('改写')
    change('command')
    expect(quick).toHaveProperty('disabled', true)
    fireEvent.click(quick)
    change('ready')
    expect(send).not.toHaveBeenCalled()
    act(() => { messages.submit(input.value) })
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('要求：改写'))
  })

  it('主输入框只提交选段要求，切窗不丢引用，失败保留草稿，快捷操作不消费草稿', async () => {
    const { adopt, actions, work, documents, playbooks, open, composer } = setup()
    await adopt(at.outline)
    const id = playbooks.read(work.id, at.outline).checkpoints[0]!.documentId
    const send = vi.fn(async (_prompt: string) => {}).mockRejectedValueOnce(new Error('offline'))
    const submission = { subscribe: () => () => {}, getSnapshot: () => 'ready' as const }
    const messages = passageComposer(send)
    actions.selectionConversation = () => ({ submission, chat: { subscribe: () => () => {}, getSnapshot: () => EMPTY_CHAT_SNAPSHOT }, ...messages })
    await open()
    fireEvent.click(steps()[0]!)
    await screen.findByTestId('editor')
    editor().focus()
    editor().setSelectionRange(0, 2)
    fireEvent.select(editor())
    const pane = within(screen.getByTestId('playbooks-conversation-pane'))
    const tools = within(await pane.findByRole('group', { name: zh.selectionTitle }))
    const input = composer()
    input.focus()
    fireEvent.blur(window)
    fireEvent.focus(window)
    fireEvent.change(input, { target: { value: '更简短' } })
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(send).not.toHaveBeenCalled()
    for (const name of [zh.polish, zh.expandPassage, zh.shorten, zh.rephrase]) {
      expect(tools.getByRole('button', { name })).toBeTruthy()
    }
    act(() => { messages.submit(input.value) })
    await screen.findByText(zh.selectionFailed)
    expect(input.value).toBe('更简短')
    fireEvent.click(tools.getByRole('button', { name: zh.shorten }))
    await screen.findByText(zh.waitingSelection)
    act(() => { messages.submit(input.value) })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenNthCalledWith(1, expect.stringContaining('要求：更简短'))
    expect(send).toHaveBeenNthCalledWith(2, expect.stringContaining('要求：精简'))
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(pane.queryByRole('group', { name: zh.selectionTitle })).toBeNull()
    expect(input.value).toBe('更简短')
    for (const [prompt] of send.mock.calls) {
      expect(prompt).toContain('稿件')
      expect(prompt).not.toMatch(/scriptId|documentId|playbook_|[{}]/u)
    }
    expect(documents.history(id)).toHaveLength(1)
  })

  it('连续保存折叠展示，已采用的手改稿独立显示，展开可看每版', async () => {
    const { open, adopt, work, playbooks, documents } = setup()
    await adopt(at.outline)
    const view = playbooks.read(work.id, at.outline)
    const id = view.checkpoints[0]!.documentId
    documents.save(id, '手改稿', { expectedVersion: 1, author: 'person' })
    playbooks.amend({ ...at.outline, scriptId: work.id, expectedRevision: view.revision }, { documentId: id, version: 2 })
    documents.save(id, '第三版', { expectedVersion: 2, author: 'person' })
    documents.save(id, '第四版', { expectedVersion: 3, author: 'person' })
    await open()
    fireEvent.click(steps()[0]!)
    fireEvent.click(await screen.findByRole('tab', { name: zh.tabVersions }))
    const summary = await screen.findByText('连续保存 v3–v4')
    const group = summary.closest('details')!
    expect(group.open).toBe(false)
    expect(button(/v2 · 手动/).closest('details')).toBeNull()
    fireEvent.click(summary)
    expect(group.open).toBe(true)
    fireEvent.click(within(group).getByRole('button', { name: /v3 · 手动/ }))
    await waitFor(() => { expect(screen.getByTestId('diff').textContent).toContain('第三版') })
  })

  it('时间线中预览并只撤销选中的旧改写，保留后补正文及其他改写', async () => {
    const { open, adopt, work, playbooks, documents } = setup()
    await adopt(at.outline)
    const id = playbooks.read(work.id, at.outline).checkpoints[0]!.documentId
    const before = '雨夜\n灯亮了\n尾声'
    const after = '雪夜\n灯亮了\n离别'
    documents.save(id, before, { expectedVersion: 1, author: 'person' })
    documents.save(id, after, { expectedVersion: 2, author: 'agent' })
    await open()
    fireEvent.click(steps()[0]!)
    await screen.findByTestId('editor')
    fireEvent.change(editor(), { target: { value: after + '\n手动补记' } })
    fireEvent.keyDown(editor(), { key: 's', ctrlKey: true })
    await waitFor(() => { expect(documents.read(id).version).toBe(4) })
    fireEvent.click(screen.getByRole('tab', { name: zh.tabVersions }))
    fireEvent.click(await screen.findByRole('button', { name: /v3 · AI/ }))
    fireEvent.click(button(zh.revisionFull))
    await screen.findByText('雪夜 灯亮了 离别')
    fireEvent.click(button(zh.compareDraft))
    expect(screen.getByTestId('diff').textContent).toContain('v4 雪夜')
    fireEvent.click(button(zh.revisionDiff))
    fireEvent.click(screen.getAllByRole('checkbox')[1]!)
    fireEvent.click(button(zh.undoDraft))
    expect(screen.getByTestId('diff').textContent).toContain('v5 雨夜\n灯亮了\n离别\n手动补记')
    expect(documents.history(id)).toHaveLength(4)
    fireEvent.click(button(zh.saveRevision))
    await waitFor(() => { expect(documents.read(id)).toMatchObject({ content: '雨夜\n灯亮了\n离别\n手动补记', version: 5 }) })
    expect(documents.read(id, { version: 3 }).content).toBe(after)
  })

  it('重叠时先决定保留哪一版，确认后才追加', async () => {
    const { open, adopt, work, playbooks, documents } = setup()
    await adopt(at.outline)
    const id = playbooks.read(work.id, at.outline).checkpoints[0]!.documentId
    documents.save(id, '雨夜', { expectedVersion: 1, author: 'agent' })
    documents.save(id, '清晨', { expectedVersion: 2, author: 'person' })
    await open()
    fireEvent.click(steps()[0]!)
    fireEvent.click(await screen.findByRole('tab', { name: zh.tabVersions }))
    fireEvent.click(await screen.findByRole('button', { name: /v2 · AI/ }))
    fireEvent.click(await screen.findByRole('button', { name: zh.undoDraft }))
    expect(button(zh.saveRevision).disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: /使用预览内容/ }))
    expect(documents.history(id)).toHaveLength(3)
    fireEvent.click(button(zh.saveRevision))
    await waitFor(() => { expect(documents.read(id)).toMatchObject({ content: '稿件 1', version: 4 }) })
  })

  it('比较版本并恢复旧版为新的修改', async () => {
    const { open, adopt, work, playbooks, documents } = setup()
    await adopt(at.outline)
    const id = playbooks.read(work.id, at.outline).checkpoints[0]!.documentId
    documents.save(id, '第二版', { expectedVersion: 1, author: 'person' })
    await open()
    fireEvent.click(steps()[0]!)
    fireEvent.click(await screen.findByRole('tab', { name: zh.tabVersions }))
    await waitFor(() => { expect(screen.getByTestId('diff').textContent).toBe('v1 稿件 1 -> v2 第二版') })
    fireEvent.click(button(zh.restoreDraft.replace('{version}', '1')))
    await waitFor(() => { expect(documents.read(id)).toMatchObject({ content: '稿件 1', version: 3 }) })
    expect(playbooks.read(work.id, at.outline).checkpoints).toHaveLength(1)
  })

  it('共用原文按作品或作品会话定位，归属不明、冲突或已删时不跳转', async () => {
    const { actions, playbooks, scope, source, work } = setup()
    const other = playbooks.create(scope, { title: work.title, methodId: work.methodId, source: work.source })
    const documentId = source.id
    const sessionId = writingSessionId(work.id)
    for (const { id } of [work, other]) {
      expect(await findDocumentOwner(actions, { documentId, sessionId: writingSessionId(id) })).toMatchObject({ scriptId: id })
      expect(await findDocumentOwner(actions, { documentId, scriptId: id })).toMatchObject({ scriptId: id })
    }
    expect(await findDocumentOwner(actions, { documentId })).toBeUndefined()
    expect(await findDocumentOwner(actions, { documentId, sessionId, scriptId: other.id })).toBeUndefined()
    playbooks.remove({ scriptId: work.id, expectedRevision: work.revision })
    expect(await findDocumentOwner(actions, { documentId, sessionId })).toBeUndefined()
    expect(await findDocumentOwner(actions, { documentId, sessionId: brandString<SessionId>('writing-') })).toBeUndefined()
    expect(await findDocumentOwner(actions, { documentId, scriptId: work.id })).toBeUndefined()
    expect(await findDocumentOwner(actions, { documentId })).toMatchObject({ scriptId: other.id })
  })

  it('只打开仍属于作品的原文和跨集稿件，删除后保留文档但不跳转', async () => {
    const { actions, adopt, documents, playbooks, source, work } = setup({ method: SAMPLE_METHOD_DEF })
    await adopt(at.episode(1))
    await adopt(at.episode(2))
    const first = playbooks.read(work.id, at.episode(1))
    const documentId = first.checkpoints[0]!.documentId
    expect(await findDocumentOwner(actions, { documentId: source.id })).toMatchObject({ scriptId: work.id })
    expect(await findDocumentOwner(actions, { documentId, version: 1 })).toMatchObject({ scriptId: work.id, position: first.focus })
    expect(await findDocumentOwner(actions, { documentId, scriptId: uuidv7() })).toBeUndefined()
    playbooks.remove({ scriptId: work.id, expectedRevision: first.revision })
    expect(documents.read(documentId).content).toBe('稿件 1')
    expect(await findDocumentOwner(actions, { documentId })).toBeUndefined()
  })

  it('从对话打开稿件后返回原步骤和阅读位置，收起后再次点击同一链接也会展开', async () => {
    const { open, adopt, work, emitNavigate } = setup({ method: SAMPLE_METHOD_DEF })
    await adopt(at.episode(1))
    await adopt(at.episode(2))
    await open()
    await choose('writing-episode', /^第 2 集/)
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    editor().scrollTop = 163
    const target = { scriptId: work.id, position: at.episode(1) }
    act(() => { emitNavigate(target) })
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.click(button(zh.manuscriptBack))
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    expect(editor().scrollTop).toBe(163)
    fireEvent.click(button(zh.manuscriptClose))
    act(() => { emitNavigate(target) })
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
  })

  it('重复打开保存版链接时重新显示全文，重跑中的候选仍留在正文页', async () => {
    const { open, adopt, work, playbooks, documents, emitNavigate, settle } = setup()
    await adopt(at.outline)
    const { documentId } = playbooks.read(work.id, at.outline).checkpoints[0]!
    const link = { scriptId: work.id, position: at.outline, document: { documentId, version: 1 } }
    await open()
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(button(zh.rerun).disabled).toBe(false) })
    fireEvent.click(button(zh.rerun))
    fireEvent.click(within(await screen.findByTestId('rerun-step')).getByRole('button', { name: zh.rerun }))
    await waitFor(() => { expect(playbooks.read(work.id).activeRun).not.toBeNull() })
    await settle(work.id)
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    act(() => { emitNavigate(link) })
    const panel = () => within(screen.getByRole('tabpanel'))
    await panel().findByText('稿件 1')
    expect(editor().readOnly).toBe(true)
    fireEvent.click(screen.getByRole('tab', { name: zh.tabText }))
    expect(editor().value).toBe('稿件 2')
    fireEvent.click(button(zh.discardCandidate))
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    documents.save(documentId, '手改第二版', { expectedVersion: 1, author: 'person' })
    act(() => { emitNavigate(link) })
    fireEvent.click(await screen.findByRole('button', { name: /v2 · 手动/ }))
    await panel().findByText('手改第二版')
    act(() => { emitNavigate(link) })
    await panel().findByText('稿件 1')
    expect(panel().queryByText('手改第二版')).toBeNull()
  })

  it('反复跳转到同一集时，逐次返回各自的正文滚动位置', async () => {
    const { open, adopt, work, emitNavigate } = setup({ method: SAMPLE_METHOD_DEF })
    await adopt(at.episode(1))
    await adopt(at.episode(2))
    await open()
    const jump = (episode: number) => {
      act(() => { emitNavigate({ scriptId: work.id, position: at.episode(episode) }) })
    }
    const read = (episode: number) => waitFor(() => { expect(editor().value).toBe('稿件 ' + String(episode)) })
    await read(1)
    editor().scrollTop = 163
    jump(2)
    await read(2)
    editor().scrollTop = 87
    jump(1)
    await read(1)
    editor().scrollTop = 42
    fireEvent.click(button(zh.manuscriptBack))
    await read(2)
    expect(editor().scrollTop).toBe(87)
    fireEvent.click(button(zh.manuscriptBack))
    await read(1)
    expect(editor().scrollTop).toBe(163)
  })

  it('返回修订页恢复手选的旧版、全文和内层滚动位置', async () => {
    const { open, adopt, work, playbooks, documents, emitNavigate } = setup({ method: SAMPLE_METHOD_DEF })
    await adopt(at.episode(1))
    await adopt(at.episode(2))
    const { documentId } = playbooks.read(work.id, at.episode(1)).checkpoints[0]!
    documents.save(documentId, '新稿', { expectedVersion: 1, author: 'person' })
    await open()
    fireEvent.click(await screen.findByRole('tab', { name: zh.tabVersions }))
    fireEvent.click(await screen.findByRole('button', { name: /^v1 ·/ }))
    const first = await screen.findByText('稿件 1')
    const versions = () => screen.getByRole('navigation', { name: zh.revisionHistory }).nextElementSibling!
    versions().scrollTop = 129
    first.scrollTop = 81
    act(() => { emitNavigate({ scriptId: work.id, position: at.episode(2) }) })
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    fireEvent.click(button(zh.manuscriptBack))
    const restored = await screen.findByText('稿件 1')
    expect(versions().scrollTop).toBe(129)
    expect(restored.scrollTop).toBe(81)
    expect(button(/^v1 ·/).getAttribute('aria-current')).toBe('true')
  })

  it('从普通会话打开原文的历史版本，再查看最新原文', async () => {
    const { mount, source, documents, actions, emitNavigate } = setup()
    documents.save(source.id, '新原文', { expectedVersion: 1, author: 'person' })
    mount()
    const target = await findDocumentOwner(actions, { documentId: source.id, version: 1 })
    if (!target) throw new Error('未找到原文')
    act(() => { emitNavigate(target) })
    const dialog = within(await screen.findByRole('dialog', { name: zh.materials }))
    expect((await dialog.findByDisplayValue<HTMLTextAreaElement>('雾港')).readOnly).toBe(true)
    fireEvent.click(dialog.getByRole('button', { name: 'showLatest' }))
    expect((await dialog.findByDisplayValue<HTMLTextAreaElement>('新原文')).readOnly).toBe(false)
  })

  it('从依据定位到历史稿或最早变化的一集，返回后仍在原来的依据页', async () => {
    const { open, adopt, work, playbooks, documents, openDocuments } = setup({ method: SAMPLE_METHOD_DEF })
    const [first, second] = [at.episode(1), at.episode(2)]
    await adopt(first)
    await adopt(second)
    const id = playbooks.read(work.id, first).checkpoints[0]!.documentId
    documents.save(id, '第一集改稿', { expectedVersion: 1, author: 'person' })
    playbooks.amend({ ...first, scriptId: work.id, expectedRevision: playbooks.read(work.id).revision }, { documentId: id, version: 2 })
    await open()
    await choose('writing-episode', /^第 2 集/)
    fireEvent.click(await screen.findByRole('tab', { name: `${zh.tabBasis} · 1` }))
    fireEvent.click(button(/第 1 集 .* · v1$/))
    expect(openDocuments).toHaveBeenCalledWith(work.id, id, 1)
    await screen.findByRole('button', { name: zh.manuscriptBack })
    await within(screen.getByRole('tabpanel')).findByText('稿件 1')
    fireEvent.click(button(zh.manuscriptBack))
    await screen.findByRole('button', { name: /第 1 集 .* · v1$/ })
    fireEvent.click(button(new RegExp(`^${zh.firstChanged}.*v1 → v2`)))
    await waitFor(() => { expect(screen.getByTestId('writing-episode').dataset.value).toBe('1') })
    await within(screen.getByRole('tabpanel')).findByText('第一集改稿')
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(zh.tabBasis) }))
    fireEvent.click(await screen.findByRole('button', { name: zh.editDraft }))
    expect(editor().value).toBe('第一集改稿')
  })

  it('已删除分集的依据不能跳转，原稿可以重写', async () => {
    const { open, adopt, playbooks, work } = setup({ method: SAMPLE_METHOD_DEF })
    for (const position of [at.episode(1), at.episode(2)]) await adopt(position)
    playbooks.update({ scriptId: work.id, expectedRevision: playbooks.read(work.id).revision }, {
      kind: 'deleteEpisode', episode: 1, confirmed: true,
    })
    await open()
    expect(primary().textContent).toBe('重跑「Script Draft」')
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(zh.tabBasis) }))
    const deleted = await screen.findAllByRole<HTMLButtonElement>('button', { name: new RegExp(zh.basisDeletedEpisode) })
    expect(deleted.every(item => item.disabled)).toBe(true)
  })

  it('删除前面的分集后仍停在原来那一集，填写的要求不丢失', async () => {
    const { open, playbooks, work } = setup({ method: { ...SAMPLE_METHOD_DEF, stages: [{
      ...SAMPLE_METHOD_DEF.stages[0]!, episodic: { ...SAMPLE_METHOD_DEF.stages[0]!.episodic!, continuity: 0 },
      steps: [{ ...SAMPLE_METHOD_DEF.stages[0]!.steps[0]!, context: [{ kind: 'source' }] }],
    }] } })
    await open()
    await choose('writing-episode', /^第 2 集/)
    fireEvent.change(await screen.findByLabelText('会话'), { target: { value: '更紧凑' } })
    fireEvent.click(button(zh.manageEpisodes))
    fireEvent.click(within(await screen.findByTestId('manage-episodes')).getAllByRole('button', { name: zh.deleteWork })[0]!)
    fireEvent.click(within(await screen.findByTestId('confirm-delete')).getByRole('button', { name: zh.deleteWork }))
    await waitFor(() => { expect(playbooks.read(work.id).episodes).toEqual([{ episode: 1, title: '标题 2' }]) })
    await waitFor(() => { expect(screen.getByTestId('writing-episode').dataset.value).toBe('1') })
    expect(screen.getByTestId('writing-episode').textContent).toContain('标题 2')
    await waitFor(() => { expect(screen.getByLabelText<HTMLTextAreaElement>('会话').value).toBe('更紧凑') })
  })

  it.each(['取消勾选', '移除', '手改后换选'] as const)('%s同名资料后按当前选择更新并采用', async change => {
    const { open, adopt, work, playbooks, documents, source } = setup()
    const edit = () => ({ scriptId: work.id, expectedRevision: playbooks.read(work.id).revision })
    const add = (text: string) => playbooks.update(edit(), { kind: 'addMaterial', title: '港口', text }).supplements!.at(-1)!
    const old = add('旧资料')
    playbooks.update(edit(), { kind: 'selectMaterials', position: at.outline, documentIds: [old.documentId] })
    await adopt(at.outline)
    const { documentId } = playbooks.read(work.id, at.outline).checkpoints[0]!
    const expected: BasisRef[] = [{ documentId: source.id, version: 1 }]
    if (change === '移除') playbooks.update(edit(), { kind: 'removeMaterial', documentId: old.documentId })
    else if (change === '取消勾选') {
      playbooks.update(edit(), { kind: 'selectMaterials', position: at.outline, documentIds: [] })
      documents.save(source.id, '新原文', { expectedVersion: 1, author: 'person' })
      expected[0] = { documentId: source.id, version: 2 }
    } else {
      documents.save(documentId, '保留手改', { expectedVersion: 1, author: 'person' })
      const added = add('新资料')
      playbooks.update(edit(), { kind: 'selectMaterials', position: at.outline, documentIds: [added.documentId] })
      expected.push({ documentId: added.documentId, version: 1 })
    }
    const before = documents.read(documentId)
    await open()
    fireEvent.click(steps()[0]!)
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(zh.tabBasis) }))
    fireEvent.click(await screen.findByRole('button', { name: zh.syncDraft }))
    await waitFor(() => { expect(documents.read(documentId)).toMatchObject({
      content: before.content, version: before.version + 1, basisRefs: expected,
    }) })
    await waitFor(() => { expect(button(zh.barAmend).disabled).toBe(false) })
    fireEvent.click(button(zh.barAmend))
    await waitFor(() => { expect(playbooks.read(work.id, at.outline).checkpoints.at(-1)?.version).toBe(before.version + 1) })
  })

  it('更新人物依据并采用时只读梗概已采用版，保留另存的梗概', async () => {
    const { open, adopt, work, playbooks, documents, source, emitNavigate } = setup()
    await adopt(at.outline)
    await adopt(at.cast)
    const outline = playbooks.read(work.id, at.outline).checkpoints[0]!
    const cast = playbooks.read(work.id, at.cast).checkpoints[0]!
    documents.save(outline.documentId, '待采用梗概', { expectedVersion: 1, author: 'person' })
    documents.save(source.id, '新原文', { expectedVersion: 1, author: 'person' })
    await open()
    act(() => { emitNavigate({ scriptId: work.id, position: at.cast }) })
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(zh.tabBasis) }))
    fireEvent.click(await screen.findByRole('button', { name: zh.syncDraft }))
    await waitFor(() => { expect(button(zh.barAmend).disabled).toBe(false) })
    expect(screen.queryByRole('button', { name: zh.syncDraft })).toBeNull()
    fireEvent.click(button(zh.barAmend))
    await waitFor(() => { expect(playbooks.read(work.id, at.cast).checkpoints.at(-1)).toMatchObject({
      version: 2, inputs: [{ documentId: source.id, version: 2 }, { documentId: outline.documentId, version: 1 }],
    }) })
    expect(documents.read(cast.documentId).content).toBe('稿件 2')
    expect(documents.read(outline.documentId).content).toBe('待采用梗概')
  })

  it('新勾选的资料不可用时指明资料，保留手改正文，不追加版本', async () => {
    const { open, adopt, work, playbooks, documents } = setup()
    await adopt(at.outline)
    const edit = () => ({ scriptId: work.id, expectedRevision: playbooks.read(work.id).revision })
    const { documentId } = playbooks.read(work.id, at.outline).checkpoints[0]!
    documents.save(documentId, '手改正文', { expectedVersion: 1, author: 'person' })
    const added = playbooks.update(edit(), { kind: 'addMaterial', title: '航线图', text: '向北' }).supplements![0]!
    playbooks.update(edit(), { kind: 'selectMaterials', position: at.outline, documentIds: [added.documentId] })
    const list = documents.list.bind(documents)
    vi.spyOn(documents, 'list').mockImplementation((scope, filter) => list(scope, filter).filter(item => item.id !== added.documentId))
    await open()
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(editor().value).toBe('手改正文') })
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(zh.tabBasis) }))
    await screen.findByText(zh.syncUnavailable + ' 航线图')
    expect(screen.queryByRole('button', { name: zh.syncDraft })).toBeNull()
    expect(documents.read(documentId)).toMatchObject({ content: '手改正文', version: 2 })
  })

  it('核对期间资料再次变化时先提示，保留正文且不另存', async () => {
    const { open, adopt, work, playbooks, documents, source } = setup()
    await adopt(at.outline)
    const { documentId } = playbooks.read(work.id, at.outline).checkpoints[0]!
    documents.save(source.id, '新原文', { expectedVersion: 1, author: 'person' })
    await open()
    fireEvent.click(steps()[0]!)
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(zh.tabBasis) }))
    const update = await screen.findByRole('button', { name: zh.syncDraft })
    documents.save(source.id, '又一次修改', { expectedVersion: 2, author: 'person' })
    fireEvent.click(update)
    await screen.findByText(zh.errorStaleInput)
    expect(documents.read(documentId)).toMatchObject({ content: '稿件 1', version: 1 })
  })

  it('原文变更后可从已采用稿的依据页更新，保留正文与原来的采用记录', async () => {
    const { open, adopt, work, playbooks, documents, source } = setup()
    await adopt(at.outline)
    const { documentId } = playbooks.read(work.id, at.outline).checkpoints[0]!
    documents.save(source.id, '新版故事', { expectedVersion: 1, author: 'person' })
    await open()
    fireEvent.click(steps()[0]!)
    fireEvent.click(await screen.findByRole('tab', { name: zh.tabBasis + ' · 1' }))
    fireEvent.click(await screen.findByRole('button', { name: zh.syncDraft }))
    await waitFor(() => { expect(documents.read(documentId)).toMatchObject({
      version: 2, content: '稿件 1', basisRefs: [{ documentId: source.id, version: 2 }],
    }) })
    expect(playbooks.read(work.id, at.outline).checkpoints).toHaveLength(1)
    await screen.findByRole('button', { name: zh.barAmend })
  })

  it('恢复的旧稿在面板中更新依据，保留正文并等作者采用', async () => {
    const { open, adopt, work, playbooks, documents, source } = setup()
    await adopt(at.outline)
    documents.save(source.id, '新原文', { expectedVersion: 1, author: 'person' })
    await adopt(at.outline)
    const id = playbooks.read(work.id, at.outline).checkpoints[0]!.documentId
    documents.restoreVersion(id, 1, { expectedVersion: 2, author: 'person' })
    await open()
    fireEvent.click(steps()[0]!)
    fireEvent.click(await screen.findByRole('button', { name: zh.barSync }))
    const original = documents.read(id)
    fireEvent.click(await screen.findByRole('button', { name: zh.syncDraft }))
    await waitFor(() => { expect(documents.read(id)).toMatchObject({
      version: 4, content: original.content, basisRefs: [{ documentId: source.id, version: 2 }],
    }) })
    expect(playbooks.read(work.id, at.outline).checkpoints).toHaveLength(2)
    await waitFor(() => { expect(button(zh.barAmend).disabled).toBe(false) })
    fireEvent.click(button(zh.barAmend))
    await waitFor(() => { expect(playbooks.read(work.id, at.outline).checkpoints.at(-1)?.version).toBe(4) })
  })

  it('同名作品分别记住收起状态，打开其中一本不改变另一本', async () => {
    const place = createPlaceStore()
    const first = setup()
    const second = setup()
    for (const book of [first, second]) {
      await book.adopt(at.outline)
      await book.open(place)
      fireEvent.click(steps()[0]!)
      fireEvent.click(await screen.findByRole('button', { name: zh.manuscriptClose }))
      fireEvent.click(button(zh.detailBackToList))
      cleanup()
    }
    await first.open(place)
    fireEvent.click(steps()[0]!)
    fireEvent.click(within(await screen.findByLabelText(zh.stageOutputs)).getByRole('button'))
    expect(place.read().panel.closed).toEqual({ [second.work.id]: '' })
  })

  it.each([zh.tabVersions, zh.tabBasis])('从%s收起再点击本阶段产出时直接显示当前稿件正文', async tab => {
    const { open, adopt } = setup()
    await adopt(at.outline)
    await open()
    fireEvent.click(steps()[0]!)
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(tab) }))
    fireEvent.click(button(zh.manuscriptClose))
    fireEvent.click(within(screen.getByLabelText(zh.stageOutputs)).getByRole('button', { name: /故事梗概.*v1/ }))
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
  })

  it('收起、放大和调整宽度时会话保持挂载，Esc 退出放大', async () => {
    const { open, adopt } = setup()
    await adopt(at.outline)
    const place = createPlaceStore()
    await open(place)
    fireEvent.click(steps()[0]!)
    const panel = await screen.findByTestId('manuscript-panel')
    const conversation = await screen.findByLabelText<HTMLTextAreaElement>('会话')
    fireEvent.change(conversation, { target: { value: '写到一半' } })
    const separator = screen.getByRole('separator', { name: zh.manuscriptResize })
    fireEvent.keyDown(separator, { key: 'ArrowLeft' })
    expect(separator.getAttribute('aria-valuenow')).toBe('48')
    expect(place.read().panel).toEqual({ width: 48, closed: {} })
    fireEvent.click(button(zh.manuscriptExpand))
    expect(button(zh.manuscriptRestore)).toBeTruthy()
    fireEvent.keyDown(panel, { key: 'Escape' })
    expect(button(zh.manuscriptExpand)).toBeTruthy()
    fireEvent.click(button(zh.manuscriptClose))
    expect(screen.queryByTestId('manuscript-panel')).toBeNull()
    fireEvent.click(within(screen.getByLabelText(zh.stageOutputs)).getByRole('button', { name: /故事梗概.*v1/ }))
    expect(screen.getByTestId('manuscript-panel')).toBeTruthy()
    expect(screen.getByLabelText<HTMLTextAreaElement>('会话')).toBe(conversation)
    expect(conversation.value).toBe('写到一半')
  })
})

describe('位置与资料', () => {
  it('重启后回到原作品、步骤和未保存的修改', async () => {
    const { open, mount, adopt } = setup()
    await adopt(at.outline)
    const storage = new Map<string, string>()
    const store = () => createPlaceStore({ getItem: key => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value) } })
    const panel = await open(store())
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.click(button(zh.fontLarger))
    fireEvent.change(editor(), { target: { value: '没写完' } })
    panel.unmount()

    mount(store())
    await waitFor(() => { expect(editor().value).toBe('没写完') })
    expect(button(zh.fontReset).textContent).toBe('14')
    fireEvent.click(button(zh.fontReset))
    expect(button(zh.fontReset).textContent).toBe('13')
    expect(screen.getByTestId('script-detail-title').textContent).toBe('雾港密信')
    expect(steps()[0]!.getAttribute('aria-current')).toBe('step')
    fireEvent.click(screen.getByTestId('script-detail-back'))
    cleanup()
    mount(store())
    expect(await screen.findByTestId('playbooks-new-script-card')).toBeTruthy()
  })

  it('记住的作品已不存在时回到列表', async () => {
    const { mount, work } = setup()
    const place = createPlaceStore()
    place.write({ open: { scriptId: brandString<ScriptId>(uuidv7()), title: '已删除' } })
    mount(place)
    expect(await screen.findByTestId('playbooks-new-script-card')).toBeTruthy()
    expect(place.read().open).toBeUndefined()
    expect(await screen.findByTestId(`playbook-script-card-${work.id}`)).toBeTruthy()
  })

  async function selectEpisode(name: RegExp) {
    fireEvent.click(button(zh.episodeStructure))
    const dialog = within(await screen.findByRole('dialog', { name: zh.episodeStructure }))
    fireEvent.click(await dialog.findByRole('button', { name }))
    expect(screen.queryByRole('dialog')).toBeNull()
  }

  it('分集结构允许查看缺少前置稿的分集，切换时不启动写作', async () => {
    const { open, actions, work, adopt } = setup({ method: FOLLOWING_METHOD })
    for (const item of work.stages) await adopt(item.resume)
    const run = vi.spyOn(actions, 'run')
    const place = createPlaceStore()
    place.write({ panel: { ...place.read().panel, closed: { [work.id]: '' } } })
    await open(place)
    await selectEpisode(/标题 2 · 细纲 · 未开始/)
    await waitFor(() => { expect(screen.getByTestId('writing-episode').dataset.value).toBe('2') })
    fireEvent.click(button(zh.episodeStructure))
    const rows = within(await screen.findByRole('dialog')).getAllByRole('listitem')
    expect(rows[1]?.getAttribute('aria-current')).toBe('true')
    expect(rows[0]?.hasAttribute('aria-current')).toBe(false)
    expect(place.read().panel.closed[work.id]).toBe('')
    expect(run).not.toHaveBeenCalled()
  })

  it('本阶段产出从第一集打开第二集待确认的候选稿', async () => {
    const { open, adopt, settle, work, execute } = setup({ method: SAMPLE_METHOD_DEF })
    await adopt(at.episode(1))
    await open()
    fireEvent.click(primary())
    await waitFor(() => { expect(execute).toHaveBeenCalledTimes(2) })
    await settle(work.id)
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    await selectEpisode(/标题 1 · Episode Drafting · 已完成/)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.click(button(zh.manuscriptClose))
    const outputs = within(await screen.findByLabelText(zh.stageOutputs))
    fireEvent.click(outputs.getByRole('button', { name: /标题 2.*候选稿/ }))
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
  })

  it.each(['unknown', 'applying'] as const)('第二集重写处于 %s 时可从第一集的本阶段产出打开已有正文', async state => {
    const { mount, adopt, actions, work, playbooks, execute, settle } = setup({ method: SAMPLE_METHOD_DEF })
    await adopt(at.episode(1))
    await adopt(at.episode(2))
    execute.mockResolvedValueOnce({
      status: 'unknown', errorCode: 'HUA_CHAIN_OUTCOME_UNKNOWN',
      diagnostics: [{ code: 'TIMEOUT', message: '超时' }], usage: { currency: 'CNY', amount: 0, metrics: { calls: 1 } },
    })
    const step = { ...at.episode(2), scriptId: work.id, expectedRevision: playbooks.read(work.id).revision }
    playbooks.run(step, playbooks.estimate(step).id, brandString<RequestId>(uuidv7()))
    await settle(work.id, 'unknown')
    if (state === 'applying') {
      actions.readScript = async (id, focus) => {
        const view = playbooks.read(id, focus)
        return { ...view, activeRun: { ...view.activeRun!, state } }
      }
    }
    mount()
    fireEvent.click(await screen.findByTestId(`playbook-script-card-${work.id}`))
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    await selectEpisode(/标题 1 · Episode Drafting · 已完成/)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.click(button(zh.manuscriptClose))
    const outputs = within(await screen.findByLabelText(zh.stageOutputs))
    fireEvent.click(await outputs.findByRole('button', { name: /标题 2.*v1/ }))
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    expect(execute).toHaveBeenCalledTimes(3)
  })

  it.each(['手改', '中断'])('本阶段产出可从第一集打开第二集的%s稿', async kind => {
    const { open, adopt, actions, work, playbooks } = setup({ method: SAMPLE_METHOD_DEF })
    await adopt(at.episode(1))
    if (kind === '手改') {
      await adopt(at.episode(2))
      const saved = playbooks.read(work.id, at.episode(2)).checkpoints.at(-1)!
      await actions.saveSource(saved.documentId, '第二集修改', saved.version)
    } else {
      const runId = brandString<RunId>(uuidv7())
      actions.readScript = async (id, focus) => {
        const view = playbooks.read(id, focus)
        return view.focus.episode === 2
          ? { ...view, unfinished: { runId, state: 'interrupted', text: '第二集开头', continuable: true } }
          : view
      }
    }
    await open()
    await selectEpisode(/标题 1 · Episode Drafting · 已完成/)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.click(button(zh.manuscriptClose))
    const outputs = within(await screen.findByLabelText(zh.stageOutputs))
    const name = kind === '手改' ? /标题 2.*有修改 v2 · 未采用/ : /标题 2.*没写完/
    fireEvent.click(await outputs.findByRole('button', { name }))
    if (kind === '手改') await waitFor(() => { expect(editor().value).toBe('第二集修改') })
    else expect((await screen.findByTestId('unfinished-manuscript')).textContent).toBe('第二集开头')
  })

  it('本阶段产出只列当前步骤同一批的稿件，点击另一集直接打开正文', async () => {
    const { open, adopt } = setup({ method: SAMPLE_METHOD_DEF, episodes: 3 })
    await adopt(at.episode(1))
    await adopt(at.episode(2))
    await adopt(at.episode(3))
    await open()
    await selectEpisode(/标题 1 · Episode Drafting · 已完成/)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.click(button(zh.manuscriptClose))
    const outputs = within(await screen.findByLabelText(zh.stageOutputs))
    const second = await outputs.findByRole('button', { name: /标题 2.*v1/ })
    expect(outputs.getAllByRole('button')).toHaveLength(2)
    expect(outputs.getByRole('button', { current: true }).textContent).toContain('标题 1')
    fireEvent.click(second)
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    expect(screen.queryByLabelText(zh.stageOutputs)).toBeNull()
  })

  it('收起稿件后从分集结构跨集打开已完成的稿件', async () => {
    const { open, adopt } = setup({ method: SAMPLE_METHOD_DEF })
    await adopt(at.episode(1))
    await adopt(at.episode(2))
    await open()
    await selectEpisode(/标题 1 · Episode Drafting · 已完成/)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.click(button(zh.manuscriptClose))
    expect(screen.queryByTestId('editor')).toBeNull()
    await selectEpisode(/标题 2 · Episode Drafting · 已完成/)
    await waitFor(() => { expect(screen.getByTestId('writing-episode').dataset.value).toBe('2') })
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
  })

  function setupThreeStepEpisode() {
    const stage = SAMPLE_METHOD_DEF.stages[0]!
    const last = stage.steps[0]!
    const first = { ...last, id: at.outline.stepId, title: '前一步' }
    const middle = { ...last, id: at.cast.stepId, title: '中间步' }
    return setup({ method: {
      ...SAMPLE_METHOD_DEF,
      stages: [{
        ...stage, episodic: { ...stage.episodic!, resumeStep: first.id },
        steps: [
          first,
          { ...middle, context: [{ kind: 'step', stageId: stage.id, stepId: first.id }] },
          { ...last, context: [{ kind: 'step', stageId: stage.id, stepId: middle.id }] },
        ],
      }],
    } })
  }

  it.each(['done', 'edited', 'redo'] as const)('第 2 集故事资料只读第 1 集最后采用的交付稿（%s）', async state => {
    const { open, work, playbooks, adopt, documents, source } = setup({ method: SAMPLE_METHOD_DEF })
    await adopt(at.episode(1))
    const saved = playbooks.read(work.id, at.episode(1)).checkpoints.at(-1)!
    if (state !== 'done') {
      documents.save(state === 'edited' ? saved.documentId : source.id, '尚未采用', { author: 'person', expectedVersion: 1 })
    }
    expect(playbooks.read(work.id, at.episode(2)).stages[0]!.episodes?.[0]).toBe(state)
    await open()
    if (state !== 'done') await choose('writing-episode', /^第 2 集/)
    await waitFor(() => { expect(screen.getByTestId('writing-episode').dataset.value).toBe('2') })
    fireEvent.click(button(zh.materials))
    const dialog = within(await screen.findByRole('dialog', { name: zh.materials }))
    const list = within(dialog.getByRole('list', { name: zh.materialsAdopted }))
    fireEvent.click(list.getByRole('button', { name: 'Script Draft Episode Drafting · 第 1 集 · v1' }))
    expect(await dialog.findByDisplayValue('稿件 1')).toMatchObject({ readOnly: true })
  })

  it('前集仅中间步骤手改时，不列出尚未采用的交付稿', async () => {
    const { open, work, playbooks, adopt, documents } = setupThreeStepEpisode()
    const first = { ...at.episode(1), stepId: at.outline.stepId }
    const middle = { ...at.episode(1), stepId: at.cast.stepId }
    await adopt(first)
    await adopt(middle)
    const saved = playbooks.read(work.id, middle).checkpoints.at(-1)!
    documents.save(saved.documentId, '中间步骤的新稿', { author: 'person', expectedVersion: 1 })
    expect(playbooks.read(work.id, at.episode(2)).stages[0]!.episodes?.[0]).toBe('edited')
    await open()
    await switchToSecondEpisode()
    fireEvent.click(button(zh.materials))
    const dialog = within(await screen.findByRole('dialog', { name: zh.materials }))
    expect(dialog.getByText(zh.materialsEmpty)).toBeTruthy()
    expect(within(dialog.getByRole('list', { name: zh.materialsAdopted })).queryByRole('button')).toBeNull()
  })

  it('从分集结构点击进行中，直接展开非末步的待确认稿', async () => {
    const { open, playbooks, work, settle } = setupThreeStepEpisode()
    await open()
    fireEvent.click(primary())
    await waitFor(() => { expect(playbooks.read(work.id).activeRun?.position.stepId).toBe(at.outline.stepId) })
    await settle(work.id)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.click(button(zh.manuscriptClose))
    expect(screen.queryByTestId('editor')).toBeNull()
    await selectEpisode(/标题 1 · Episode Drafting · 进行中/)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
  })

  async function discardMiddleDraft() {
    const { open, playbooks, work, settle, actions } = setupThreeStepEpisode()
    await open()
    fireEvent.click(primary())
    await waitFor(() => { expect(playbooks.read(work.id).activeRun).toBeTruthy() })
    await settle(work.id)
    fireEvent.click(await screen.findByRole('button', { name: '确认并继续：中间步' }))
    await waitFor(() => { expect(playbooks.read(work.id).activeRun?.position.stepId).toBe(at.cast.stepId) })
    await settle(work.id)
    await waitFor(() => { expect(editor().value).toBe('稿件 2') })
    fireEvent.click(button(zh.discardCandidate))
    await waitFor(() => { expect(steps().map(item => item.dataset.status)).toEqual(['done', 'ready', 'waiting']) })
    expect(playbooks.read(work.id).activeRun).toBeNull()
    expect(steps()[2]!.disabled).toBe(true)
    return { actions, run: vi.spyOn(actions, 'run') }
  }

  async function switchToSecondEpisode() {
    await selectEpisode(/标题 2 · Episode Drafting · 未开始/)
    await waitFor(() => { expect(steps()[2]!.getAttribute('aria-current')).toBe('step') })
    expect(screen.getByTestId('writing-episode').dataset.value).toBe('2')
  }

  async function expectMiddleStep() {
    await waitFor(() => { expect(steps()[1]!.getAttribute('aria-current')).toBe('step') })
    await waitFor(() => { expect(primary()).toMatchObject({ textContent: '开始写作：中间步', disabled: false }) })
    expect(screen.getByTestId('writing-episode').dataset.value).toBe('1')
  }

  it.each([1, 2])('放弃中间步候选稿后，从第 %i 集点击第 1 集的进行中，直接选中中间步且不启动写作', async episode => {
    const { run } = await discardMiddleDraft()
    if (episode === 2) await switchToSecondEpisode()
    await selectEpisode(/标题 1 · Episode Drafting · 进行中/)
    await expectMiddleStep()
    expect(run).not.toHaveBeenCalled()
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
  })

  it.each(['成功', '重试成功'])('跨集补读期间禁止跳转，补读%s后可直达中间步且不启动写作', async outcome => {
    const { actions, run } = await discardMiddleDraft()
    await switchToSecondEpisode()
    const pending = Promise.withResolvers<undefined>()
    const read = actions.readScript.bind(actions)
    let first = true
    actions.readScript = async (id, focus) => {
      if (focus?.episode === 1 && first) {
        first = false
        await pending.promise
      }
      return read(id, focus)
    }
    fireEvent.click(button(zh.episodeStructure))
    const dialog = within(await screen.findByRole('dialog', { name: zh.episodeStructure }))
    const loading = await dialog.findByRole<HTMLButtonElement>('button', { name: /标题 1 · Episode Drafting · 正在读取/ })
    fireEvent.click(loading)
    expect(loading.disabled).toBe(true)
    expect(screen.getByRole('dialog', { name: zh.episodeStructure })).toBeTruthy()
    expect(screen.getByTestId('writing-episode').dataset.value).toBe('2')
    if (outcome === '重试成功') {
      pending.reject(new Error('offline'))
      fireEvent.click(await dialog.findByRole('button', { name: /标题 1 · Episode Drafting · .*重试/ }))
    } else {
      pending.resolve(undefined)
    }
    fireEvent.click(await dialog.findByRole('button', { name: /标题 1 · Episode Drafting · 进行中/ }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await expectMiddleStep()
    expect(run).not.toHaveBeenCalled()
  })

  it('分集结构按集区分已采纳、待确认和未开始，并沿用自定义阶段名', async () => {
    const { open, adopt, settle, work, playbooks } = setup({ method: SAMPLE_METHOD_DEF, episodes: 3 })
    await adopt(at.episode(1))
    await open()
    fireEvent.click(primary())
    await waitFor(() => { expect(playbooks.read(work.id).activeRun).toBeTruthy() })
    await settle(work.id)
    fireEvent.click(button(zh.episodeStructure))
    const dialog = within(await screen.findByRole('dialog', { name: zh.episodeStructure }))
    expect(await dialog.findByRole('button', { name: /标题 1 · Episode Drafting · 已完成/ })).toBeTruthy()
    expect(await dialog.findByRole('button', { name: /标题 2 · Episode Drafting · 进行中/ })).toBeTruthy()
    expect(await dialog.findByRole('button', { name: /标题 3 · Episode Drafting · 未开始/ })).toBeTruthy()
  })

  it('分集结构和人物分别打开，切换阶段仍可看写作记录', async () => {
    const { open, adopt, work, playbooks } = setup()
    await adopt(at.outline)
    await adopt(at.cast)
    await open()
    fireEvent.click(button(zh.episodeStructure))
    const episodes = within(await screen.findByRole('dialog', { name: zh.episodeStructure }))
    expect(episodes.getByText(/标题 2/)).toBeTruthy()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    fireEvent.click(button(/^人物$/))
    expect(await screen.findByTestId('writing-characters')).toBeTruthy()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    fireEvent.click(stages()[0]!)
    await waitFor(() => { expect(steps()).toHaveLength(2) })
    fireEvent.click(steps()[0]!)
    await screen.findByTestId('editor')
    fireEvent.click(screen.getByRole('tab', { name: zh.tabVersions }))
    const record = playbooks.read(work.id, at.outline).checkpoints[0]!
    expect(record.kind).toBe('adopt')
    if (record.kind !== 'adopt' || !record.runId) throw new Error('Missing run')
    expect(await screen.findByText('稿件 1')).toBeTruthy()
    expect(editor().readOnly).toBe(true)
    expect(screen.queryByText(record.runId)).toBeNull()
    expect(screen.queryByText('运行编号')).toBeNull()
  })

  it('首次读稿失败后后台重试不锁定故事资料', async () => {
    const { open, actions, adopt } = setup()
    await adopt(at.outline)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const read = vi.spyOn(actions, 'readDraft').mockRejectedValueOnce(new Error('offline'))
    await open()
    fireEvent.click(steps()[0]!)
    await screen.findByText(zh.draftError)
    fireEvent.click(button(zh.materials))
    fireEvent.click(button(zh.materialsNew))
    const body = await screen.findByPlaceholderText<HTMLTextAreaElement>(zh.supplementPlaceholder)
    body.focus()
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof actions.readDraft>>>()
    read.mockClear().mockReturnValueOnce(pending.promise)
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(read).toHaveBeenCalled()
    expect(body.disabled).toBe(false)
    expect(document.activeElement).toBe(body)
    pending.resolve(actions.readDraft(read.mock.calls[0]![0]))
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
  })

  it.each([false, true])('稿件轮询期间故事资料保持焦点，读取完成后显示助手保存的新稿（前次失败 %s）', async failed => {
    const { open, actions, adopt, playbooks, work } = setup()
    await adopt(at.outline)
    const id = playbooks.read(work.id, at.outline).checkpoints[0]!.documentId
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await open()
    fireEvent.click(steps()[0]!)
    await waitFor(() => { expect(editor().value).toBe('稿件 1') })
    fireEvent.click(button(zh.materials))
    fireEvent.click(button(zh.materialsNew))
    const body = await screen.findByPlaceholderText<HTMLTextAreaElement>(zh.supplementPlaceholder)
    body.focus()
    fireEvent.change(body, { target: { value: '雾港' } })
    await actions.saveSource(id, '助手新稿', 1)
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof actions.readDraft>>>()
    const read = vi.spyOn(actions, 'readDraft')
    if (failed) {
      read.mockRejectedValueOnce(new Error('offline'))
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
      await screen.findByText(zh.draftError)
      read.mockClear()
    }
    read.mockReturnValueOnce(pending.promise)
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(read).toHaveBeenCalledWith(id)
    expect(body.disabled).toBe(false)
    expect(document.activeElement).toBe(body)
    fireEvent.change(body, { target: { value: '雾港密信' } })
    pending.resolve(actions.readDraft(id))
    await waitFor(() => { expect(editor().value).toBe('助手新稿') })
    expect(body).toMatchObject({ value: '雾港密信', disabled: false })
    expect(document.activeElement).toBe(body)
    fireEvent.keyDown(body, { key: 'Escape' })
    fireEvent.change(editor(), { target: { value: '本机修改' } })
    read.mockClear()
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(read).not.toHaveBeenCalled()
    expect(editor().value).toBe('本机修改')
  })

  it('空作品可以新增人物、查找设定、勾选参考、合并和删除', async () => {
    const { open, playbooks, work } = setup()
    await open()
    fireEvent.click(button(zh.characterStage))
    const dialog = within(await screen.findByTestId('writing-characters'))
    const click = (name: string) => { fireEvent.click(dialog.getByRole('button', { name })) }
    const fill = (name: string, value: string) => { fireEvent.change(dialog.getByRole('textbox', { name }), { target: { value } }) }
    const people = () => playbooks.read(work.id, at.outline).characters
    click(zh.castAdd)
    fill(zh.castName, '   ')
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: zh.saveTitle }).disabled).toBe(true)
    fill(zh.castName, ' 林澈 ')
    fill(zh.castGoal, '寻找妹妹')
    click(zh.saveTitle)
    await dialog.findByRole('button', { name: '林澈' })
    expect(people()?.[0]?.edited).toEqual(['goal'])
    expect(dialog.getByRole('heading', { level: 2 }).textContent).toBe('人物')
    const referenceBox = (name: string) => dialog.getByRole<HTMLInputElement>('checkbox', { name: '参考' + name })
    expect(referenceBox('林澈').checked).toBe(true)
    fireEvent.click(referenceBox('林澈'))
    await waitFor(() => { expect(referenceBox('林澈').checked).toBe(false) })
    click(zh.castAdd)
    fill(zh.castName, '林澈')
    click(zh.saveTitle)
    expect(await dialog.findByText(zh.castDuplicate)).toBeTruthy()
    fill(zh.castName, '守夜人')
    fill(zh.castAddress, '哥哥')
    click(zh.saveTitle)
    await dialog.findByRole('button', { name: '守夜人' })
    expect(referenceBox('守夜人').checked).toBe(false)
    fireEvent.click(referenceBox('林澈'))
    await waitFor(() => { expect(referenceBox('林澈').checked).toBe(true) })
    fill(zh.castSearch, '寻找')
    expect(dialog.queryByRole('button', { name: '守夜人' })).toBeNull()
    click(zh.castMerge)
    click(zh.castKeepName + ' ' + zh.castChoose)
    fireEvent.click(await screen.findByRole('menuitem', { name: '守夜人' }))
    click(zh.castMerge)
    await waitFor(() => { expect(people()).toHaveLength(1) })
    expect(people()).toMatchObject([{ name: '守夜人', goal: '寻找妹妹', address: '哥哥', selected: true }])
    click(zh.methodDelete)
    click(zh.methodDelete)
    await dialog.findByText(zh.castEmpty)
    expect(people()).toEqual([])
  })

  it('助手同步不覆盖正在编辑的字段，取消后显示新设定', async () => {
    const { open, playbooks, work, announceChange } = setup()
    const added = playbooks.update({ scriptId: work.id, expectedRevision: work.revision }, { kind: 'addCharacter', profile: { name: '林澈' } })
    await open()
    fireEvent.click(button('人物 1'))
    const dialog = within(await screen.findByTestId('writing-characters'))
    fireEvent.click(dialog.getByRole('button', { name: zh.editCopy }))
    const goal = dialog.getByRole<HTMLTextAreaElement>('textbox', { name: zh.castGoal })
    fireEvent.change(goal, { target: { value: '寻找妹妹' } })
    const next = playbooks.update({ scriptId: work.id, expectedRevision: added.revision },
      { kind: 'editCharacter', id: added.characters![0]!.id, patch: { goal: '等船' } })
    await announceChange({ ...next, scriptId: work.id })
    await dialog.findByText(zh.castChanged)
    expect(goal.value).toBe('寻找妹妹')
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: zh.saveTitle }).disabled).toBe(true)
    fireEvent.click(dialog.getByRole('button', { name: zh.cancel }))
    expect(dialog.getByText('等船')).toBeTruthy()
  })

  it.each(['pending', 'failed', 'unknown'] as const)('人物整理 %s 只允许重试已失败的稿件', async state => {
    const { open, actions, work, playbooks, adopt } = setup()
    await adopt(at.outline)
    const { id: checkpointId, documentId, version } = playbooks.read(work.id, at.outline).checkpoints[0]!
    vi.spyOn(actions, 'readScript').mockImplementation(async (id, position) => ({
      ...playbooks.read(id, position), characterSync: [{ documentId, version, checkpointId, state }],
    }))
    const update = vi.spyOn(actions, 'updateScript').mockResolvedValue(work)
    await open()
    fireEvent.click(button(/^人物$/))
    const dialog = within(await screen.findByTestId('writing-characters'))
    await dialog.findByText(/故事梗概 · v1/)
    expect(dialog.getByRole('status').textContent).toContain(state === 'pending' ? zh.castPending : state === 'failed' ? zh.castFailed : zh.castUnknown)
    if (state === 'failed') {
      fireEvent.click(dialog.getByRole('button', { name: /重试.*故事梗概 · v1/ }))
      expect(update).toHaveBeenCalledWith({ scriptId: work.id, expectedRevision: playbooks.read(work.id).revision }, { kind: 'retryCharacters', checkpointId })
    } else {
      expect(dialog.queryByRole('button', { name: /^重试/ })).toBeNull()
    }
  })

  it('同版分集整理失败时按集号重试，目录修订过期时不派发，未知结果不提供重试', async () => {
    const { open, actions, work, playbooks, adopt } = setup()
    for (const position of [at.outline, at.cast, at.episode(1), at.episode(2)]) await adopt(position)
    const jobs = [at.episode(2), at.episode(1), at.cast].map(position => {
      const { id: checkpointId, documentId, version } = playbooks.read(work.id, position).checkpoints[0]!
      return { checkpointId, documentId, version, ...(position.episode === null
        ? { state: 'unknown', reason: 'outcome_unknown' } as const
        : { state: 'failed', reason: 'model_unavailable' } as const) }
    })
    vi.spyOn(actions, 'readScript').mockImplementation(async (id, position) => ({
      ...playbooks.read(id, position), characterSync: jobs,
    }))
    const history = playbooks.history(work.id)
    vi.spyOn(actions, 'readHistory').mockResolvedValueOnce({ ...history, revision: history.revision - 1 })
    const update = vi.spyOn(actions, 'updateScript').mockResolvedValue(playbooks.read(work.id))
    await open()
    fireEvent.click(button(/^人物$/))
    const dialog = within(await screen.findByTestId('writing-characters'))
    await dialog.findByText(zh.castDraftUnavailable)
    expect(dialog.queryByRole('button', { name: /^重试/ })).toBeNull()
    fireEvent.click(dialog.getByRole('button', { name: zh.detailReload }))
    await dialog.findByText(/第 2 集 · 标题 2.*分集正文 · v1/)
    const rows = dialog.getAllByRole('status')
    expect(rows.map(row => row.textContent)).toEqual([
      expect.stringMatching(/第 2 集.*分集正文 · v1.*请先选择可用的对话模型/),
      expect.stringMatching(/第 1 集.*分集正文 · v1.*请先选择可用的对话模型/),
      expect.stringContaining('人物设定 · v1' + zh.castUnknown),
    ])
    expect(dialog.getAllByRole('button', { name: /^重试/ })).toHaveLength(2)
    fireEvent.click(dialog.getByRole('button', { name: /重试.*第 1 集.*分集正文 · v1/ }))
    expect(update.mock.calls).toEqual([[{ scriptId: work.id, expectedRevision: history.revision },
      { kind: 'retryCharacters', checkpointId: jobs[1]!.checkpointId }]])
  })

  it('故事资料中的备注跟进助手更新，预览和下一次保存使用新修订', async () => {
    const { actions, open, work, playbooks, announceChange } = setup()
    const update = vi.spyOn(actions, 'updateScript')
    await open()
    fireEvent.click(button(zh.materials))
    const dialog = await screen.findByRole('dialog', { name: zh.materials })
    fireEvent.click(within(dialog).getByRole('button', { name: zh.creativeNotes }))
    const input = within(dialog).getByRole<HTMLTextAreaElement>('textbox')
    const next = playbooks.update({ scriptId: work.id, expectedRevision: work.revision },
      { kind: 'setCreativeNotes', text: '助手新增要求' })
    await announceChange({ ...next, scriptId: work.id })
    await waitFor(() => { expect(input.value).toBe('助手新增要求') })
    fireEvent.click(within(dialog).getByRole('button', { name: zh.stepPreview }))
    expect(dialog.querySelector('details[open] pre')?.textContent).toContain('助手新增要求')
    fireEvent.click(within(dialog).getByRole('button', { name: zh.creativeNotes, pressed: true }))
    const edited = within(dialog).getByRole('textbox')
    fireEvent.change(edited, { target: { value: '助手新增要求，避免旁白' } })
    fireEvent.keyDown(edited, { key: 's', ctrlKey: true })
    await within(dialog).findByText(zh.draftSaved)
    fireEvent.keyDown(edited, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(update.mock.calls[0]?.[0].expectedRevision).toBe(next.revision)
  })

  it.each([true, false])('助手与本地同时修改备注，保留输入直到明确选择是否采用最新版（%s）', async accept => {
    const { actions, open, work, playbooks, announceChange } = setup()
    const update = vi.spyOn(actions, 'updateScript')
    await open()
    fireEvent.click(button(zh.materials))
    const dialog = await screen.findByRole('dialog', { name: zh.materials })
    fireEvent.click(within(dialog).getByRole('button', { name: zh.creativeNotes }))
    const input = within(dialog).getByRole<HTMLTextAreaElement>('textbox')
    fireEvent.change(input, { target: { value: '避免旁白' } })
    const next = playbooks.update({ scriptId: work.id, expectedRevision: work.revision },
      { kind: 'setCreativeNotes', text: '节奏紧凑' })
    await announceChange({ ...next, scriptId: work.id })
    await within(dialog).findByDisplayValue('节奏紧凑')
    expect(input.value).toBe('避免旁白')
    expect(update).not.toHaveBeenCalled()
    if (!accept) {
      fireEvent.change(input, { target: { value: '' } })
      expect(input.value).toBe('')
      fireEvent.change(input, { target: { value: '节奏紧凑，避免旁白' } })
    }
    fireEvent.click(button(accept ? zh.draftUseLatest : zh.notesReplace))
    await within(dialog).findByText(zh.draftSaved)
    expect(update).toHaveBeenCalledTimes(accept ? 0 : 1)
    expect(playbooks.read(work.id).creativeNotes).toBe(accept ? '节奏紧凑' : '节奏紧凑，避免旁白')
  })

  it('手动保存备注，失败保留输入并允许重试，清空不改变已采用稿', async () => {
    const { actions, open, work, playbooks, adopt } = setup()
    await adopt(at.outline)
    const before = playbooks.read(work.id, at.outline).checkpoints
    vi.spyOn(actions, 'updateScript').mockRejectedValueOnce(new Error('offline'))
    await open()
    fireEvent.click(button(zh.materials))
    const dialog = await screen.findByRole('dialog', { name: zh.materials })
    fireEvent.click(within(dialog).getByRole('button', { name: zh.creativeNotes }))
    const input = within(dialog).getByRole<HTMLTextAreaElement>('textbox')
    fireEvent.change(input, { target: { value: '不用旁白' } })
    fireEvent.keyDown(input, { key: 's', ctrlKey: true })
    await within(dialog).findByRole('alert')
    expect(input.value).toBe('不用旁白')
    fireEvent.click(within(dialog).getByRole('button', { name: zh.retry }))
    await waitFor(() => { expect(playbooks.read(work.id).creativeNotes).toBe('不用旁白') })
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.keyDown(input, { key: 's', ctrlKey: true })
    await within(dialog).findByText(zh.draftSaved)
    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(playbooks.read(work.id).creativeNotes).toBeUndefined()
    expect(playbooks.read(work.id, at.outline).checkpoints).toEqual(before)
  })

  it('故事资料读取当前原文，在同一窗口保存、查看写作方法并切回', async () => {
    const { open, source, documents, openDocuments } = setup()
    documents.save(source.id, '新版雾港', { expectedVersion: 1, author: 'agent' })
    await open()
    expect(screen.queryByRole('button', { name: zh.creativeNotes })).toBeNull()
    fireEvent.click(button(zh.materials))
    const dialog = within(await screen.findByRole('dialog', { name: zh.materials }))
    const input = await dialog.findByDisplayValue('新版雾港')
    fireEvent.change(input, { target: { value: '雾港来信' } })
    fireEvent.click(dialog.getByRole('button', { name: zh.saveTitle }))
    await dialog.findByText('v3')
    expect(documents.read(source.id).content).toBe('雾港来信')
    fireEvent.click(dialog.getByRole('button', { name: STAGED_METHOD.name }))
    expect(dialog.getByText(zh.kitFullPreview)).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: zh.sourceText }))
    const reopened = await dialog.findByDisplayValue('雾港来信')
    expect(openDocuments).not.toHaveBeenCalled()
    fireEvent.keyDown(reopened, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: zh.materials })).toBeNull() })
  })

  it('原文并发保存不覆盖，关闭前确认，继续编辑保留输入', async () => {
    const { open, source, documents } = setup()
    await open()
    fireEvent.click(button(zh.materials))
    const dialog = within(await screen.findByRole('dialog', { name: zh.materials }))
    const input = await dialog.findByDisplayValue('雾港')
    fireEvent.change(input, { target: { value: '我写的开头' } })
    documents.save(source.id, '另一版开头', { expectedVersion: 1, author: 'agent' })
    fireEvent.keyDown(input, { key: 's', ctrlKey: true })
    await dialog.findByText(zh.materialsConflict)
    expect(documents.read(source.id).content).toBe('另一版开头')
    fireEvent.keyDown(input, { key: 'Escape' })
    fireEvent.click(await dialog.findByRole('button', { name: zh.kitDiscardKeep }))
    expect(dialog.getByDisplayValue('我写的开头')).toBe(input)
    fireEvent.click(dialog.getByRole('button', { name: zh.kitCancel }))
    await dialog.findByDisplayValue('另一版开头')
  })

  it('关闭时等待确认期间暂停备注自动保存，放弃不写入', async () => {
    const { open, actions } = setup()
    const update = vi.spyOn(actions, 'updateScript')
    await open()
    fireEvent.click(button(zh.materials))
    const dialog = within(await screen.findByRole('dialog', { name: zh.materials }))
    fireEvent.click(dialog.getByRole('button', { name: zh.creativeNotes }))
    const input = dialog.getByRole('textbox')
    vi.useFakeTimers()
    fireEvent.change(input, { target: { value: '暂不使用' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    fireEvent.click(dialog.getByRole('button', { name: zh.kitDiscardConfirm }))
    expect(update).not.toHaveBeenCalled()
  })

  it('同名资料按文档区分，助手改名后不覆盖，保留本地输入', async () => {
    const { open, work, playbooks, announceChange } = setup()
    const add = (text: string) => playbooks.update({ scriptId: work.id, expectedRevision: playbooks.read(work.id).revision },
      { kind: 'addMaterial', title: '航线', text })
    add('北')
    const initial = add('南')
    await open()
    fireEvent.click(button(zh.materials))
    const dialog = within(await screen.findByRole('dialog', { name: zh.materials }))
    fireEvent.click(dialog.getAllByRole('button', { name: '航线' })[1]!)
    await dialog.findByDisplayValue('南')
    fireEvent.change(dialog.getByRole('textbox', { name: zh.supplementTitle }), { target: { value: '南行' } })
    const next = playbooks.update({ scriptId: work.id, expectedRevision: initial.revision },
      { kind: 'renameMaterial', documentId: initial.supplements![1]!.documentId, title: '南下' })
    await announceChange({ ...next, scriptId: work.id })
    await dialog.findByRole('button', { name: '南下' })
    fireEvent.click(dialog.getByRole('button', { name: zh.saveTitle }))
    await dialog.findByText(zh.errorRevisionConflict)
    expect(dialog.getByDisplayValue('南行')).toBeTruthy()
    expect(playbooks.read(work.id).supplements?.map(item => item.title)).toEqual(['航线', '南下'])
  })
})

describe('交给画布', () => {
  function renderHandoff(dialog: React.ReactElement) {
    const client = createPlaybooksQueryClient()
    return render(dialog, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> })
  }

  it.each(['zh', 'en'] as const)('撤销结果未知时标明工作区路径和待核对的库名（%s）', async locale => {
    const { playbooks, actions, adopt, work } = setup({ episodes: 1 })
    for (const position of [at.outline, at.cast, at.episode(1)]) await adopt(position)
    const t = createTranslator(locale)
    const start = vi.spyOn(actions, 'startProduction')
      .mockRejectedValueOnce(new UnconfirmedReferences(['渡口', '灯塔'], new Error('offline')))
    const ready = vi.fn()
    renderHandoff(<HandoffDialog view={playbooks.read(work.id, at.episode(1))} actions={actions} t={t}
      onClose={vi.fn()} onReady={ready} destinations={destinations} place={createPlaceStore()} />)
    const toggle = screen.getByRole('switch', { name: t('handoffBooks') })
    fireEvent.click(toggle)
    fireEvent.click(screen.getByText(t('handoffPrepare')))
    expect((await screen.findByText(/渡口.*灯塔/u)).textContent).toContain('/a')
    expect(ready).not.toHaveBeenCalled()
    fireEvent.click(toggle)
    fireEvent.click(screen.getByText(t('handoffPrepare')))
    await waitFor(() => { expect(ready).toHaveBeenCalledOnce() })
    expect(start.mock.calls[1]?.[5]).toBeUndefined()
  })

  it('逐集勾选交付稿，跳过未定稿的集，不带入其他文字步骤', async () => {
    const { playbooks, actions, adopt, work } = setup({ episodes: 3 })
    for (const position of [at.outline, at.cast, at.episode(1), at.episode(2)]) await adopt(position)
    const view = playbooks.read(work.id, at.episode(1))
    const start = vi.spyOn(actions, 'startProduction')
    const handoff = vi.spyOn(actions, 'handoff')
    renderHandoff(<HandoffDialog view={view} actions={actions} t={createTranslator('zh')} onClose={vi.fn()} onReady={vi.fn()}
      destinations={destinations} place={createPlaceStore()} />)
    const boxes = screen.getAllByRole<HTMLInputElement>('checkbox')
    expect(boxes.map(box => box.checked)).toEqual([true, false, false])
    expect(boxes[2]?.disabled).toBe(true)
    expect(screen.getByText(zh.handoffMissing)).toBeTruthy()
    fireEvent.click(boxes[1]!)
    fireEvent.click(screen.getByRole('switch', { name: zh.handoffBooks }))
    fireEvent.click(screen.getByText(zh.handoffPrepare))
    await waitFor(() => { expect(start).toHaveBeenCalledTimes(1) })
    expect(start.mock.calls[0]?.[5]).toBe(work.id)
    expect(handoff.mock.calls).toEqual([[work.id, 1], [work.id, 2]])
    expect(start.mock.calls[0]![1]).toBe('制作《雾港密信》第 1–2 集')
    const text = start.mock.calls[0]![2]
    for (const episode of [1, 2]) expect(text).toContain(playbooks.handoff(work.id, episode).documentId)
    expect(text).not.toContain('第 3 集')
    expect(text).not.toContain(playbooks.read(work.id, at.outline).checkpoints[0]!.documentId)
  })

  it('不分集的定稿只用作品名命名制作会话', async () => {
    const { playbooks, actions, adopt, work } = setup({ method: {
      ...STAGED_METHOD, stages: STAGED_METHOD.stages.slice(0, 1),
      delivery: { stageId: at.cast.stageId, stepId: at.cast.stepId },
    } })
    await adopt(at.outline)
    await adopt(at.cast)
    const start = vi.spyOn(actions, 'startProduction')
    renderHandoff(<HandoffDialog view={playbooks.read(work.id, at.cast)} actions={actions} t={createTranslator('zh')}
      onClose={vi.fn()} onReady={vi.fn()} destinations={destinations} place={createPlaceStore()} />)
    fireEvent.click(screen.getByText(zh.handoffPrepare))
    await waitFor(() => { expect(start.mock.calls[0]?.[1]).toBe('制作《雾港密信》') })
    expect(start.mock.calls[0]?.[5]).toBeUndefined()
  })

  it('跳选时标题不包含未选集数', async () => {
    const { playbooks, actions, adopt, work } = setup({ episodes: 3 })
    for (const position of [at.outline, at.cast, at.episode(1), at.episode(2), at.episode(3)]) await adopt(position)
    const view = playbooks.read(work.id, at.episode(1))
    const start = vi.spyOn(actions, 'startProduction')
    renderHandoff(<HandoffDialog view={view} actions={actions} t={createTranslator('en')} onClose={vi.fn()} onReady={vi.fn()}
      destinations={destinations} place={createPlaceStore()} />)
    fireEvent.click(screen.getAllByRole('checkbox')[2]!)
    fireEvent.click(screen.getByText('Add to conversation'))
    await waitFor(() => { expect(start.mock.calls[0]?.[1]).toBe('Produce “雾港密信” · Episodes 1, 3') })
  })

  it('把已采用的成稿写入会话输入框，不自动发送', async () => {
    const { open, adopt, actions, work, composer } = setup({ episodes: 1 })
    for (const position of [at.outline, at.cast, at.episode(1)]) await adopt(position)
    const place = createPlaceStore()
    place.write({ handoffs: { [work.id]: second } })
    const start = vi.spyOn(actions, 'startProduction')
    await open(place)
    fireEvent.change(composer(), { target: { value: '保留要求' } })
    fireEvent.click(primary())
    expect(screen.getByTestId('handoff-workspace').title).toBe('/b')
    fireEvent.click(await screen.findByText(zh.handoffPrepare))
    await waitFor(() => { expect(start).toHaveBeenCalledTimes(1) })
    expect(start).toHaveBeenCalledWith(second, '制作《雾港密信》第 1 集', expect.stringMatching(new RegExp(`雾港密信[^]*split_text_to_canvases[^]*第 1 集.*v1[^]*${work.id}`)),
      expect.objectContaining({ title: '请制作《雾港密信》', body: '第 1 集（v1）' }), expect.any(AbortSignal))
    expect(composer().value).toBe('保留要求')
  })

  it('从全剧步骤打开交接窗口，分集作品只允许选择有效定稿', async () => {
    const { work, playbooks, actions, adopt } = setup()
    for (const position of [at.outline, at.cast, at.episode(1)]) await adopt(position)
    const view = playbooks.read(work.id, at.outline)
    const handoff = vi.spyOn(actions, 'handoff')
    renderHandoff(<HandoffDialog view={view} actions={actions} t={createTranslator('zh')} onClose={vi.fn()} onReady={vi.fn()}
      destinations={destinations} place={createPlaceStore()} />)
    const boxes = screen.getAllByRole<HTMLInputElement>('checkbox')
    expect(boxes.map(box => [box.disabled, box.checked])).toEqual([[false, false], [true, false]])
    expect(button(zh.handoffPrepare).disabled).toBe(true)
    fireEvent.click(boxes[0]!)
    fireEvent.click(button(zh.handoffPrepare))
    await waitFor(() => { expect(handoff.mock.calls).toEqual([[work.id, 1]]) })
  })

  it('交接时人物整理结算保留所选集，跨集只附一份最新人物副本', async () => {
    const { open, adopt, actions, playbooks, work, announceChange } = setup()
    for (const position of [at.outline, at.cast, at.episode(1), at.episode(2)]) await adopt(position)
    const start = vi.spyOn(actions, 'startProduction')
    await open()
    fireEvent.click(await screen.findByRole('button', { name: zh.barHandoff }))
    const dialog = within(await screen.findByTestId('handoff-dialog'))
    for (const box of dialog.getAllByRole<HTMLInputElement>('checkbox')) {
      if (!box.checked) fireEvent.click(box)
    }
    const next = playbooks.update({ scriptId: work.id, expectedRevision: playbooks.read(work.id).revision },
      { kind: 'addCharacter', profile: { name: '林澈', goal: '等妹妹回家' } })
    await announceChange({ ...next, scriptId: work.id })
    await dialog.findByText('附带 1 份人物文字设定')
    fireEvent.click(dialog.getByText(zh.handoffPrepare))
    await waitFor(() => { expect(start).toHaveBeenCalledOnce() })
    const message = start.mock.calls[0]![2]
    expect(message).toContain('第 1 集')
    expect(message).toContain('第 2 集')
    expect(message.match(/等妹妹回家/gu)).toHaveLength(1)
    expect(message).not.toContain(next.characters![0]!.id)
  })

  it('定稿版本变化时停止整次交接，不把缺集的要求带到新会话', async () => {
    const { open, adopt, actions, playbooks, work } = setup({ episodes: 1 })
    for (const position of [at.outline, at.cast, at.episode(1)]) await adopt(position)
    vi.spyOn(actions, 'handoff').mockResolvedValue({ ...playbooks.handoff(work.id, 1), version: 2 })
    const start = vi.spyOn(actions, 'startProduction')
    await open()
    fireEvent.click(primary())
    fireEvent.click(await screen.findByText(zh.handoffPrepare))
    expect(await screen.findByText(zh.handoffFailed)).toBeTruthy()
    expect(start).not.toHaveBeenCalled()
  })

  it.each(['单稿', '分集'])('%s全部定稿失效后仍可从交接窗口打开旧画布，不能发起新交接', async kind => {
    const series = kind === '分集'
    const { open, adopt, actions, playbooks, work, documents, source } = setup({ method: series ? STAGED_METHOD : {
      ...STAGED_METHOD, stages: STAGED_METHOD.stages.slice(0, 1),
      delivery: { stageId: at.cast.stageId, stepId: at.cast.stepId },
    } })
    await adopt(at.outline)
    await adopt(at.cast)
    if (series) {
      await adopt(at.episode(1))
      await adopt(at.episode(2))
    }
    const canvases = (series ? [1, 2] : [null]).map(episode => ({
      id: newCanvasId(), title: '旧画布', draft: { ...playbooks.handoff(work.id, episode), scriptId: work.id },
    }))
    documents.save(source.id, '新版原文', { author: 'person', expectedVersion: 1 })
    const view = playbooks.read(work.id)
    expect(view.finalDrafts).toEqual([])
    expect(view.actions).not.toContain('handoff')
    const list = vi.spyOn(actions, 'listCanvases').mockResolvedValue(canvases)
    const navigate = vi.spyOn(actions, 'openCanvas')
    const handoff = vi.spyOn(actions, 'handoff')
    const start = vi.spyOn(actions, 'startProduction')
    await open()
    expect(list).not.toHaveBeenCalled()
    const show = button(zh.barHandoff)
    expect(show).not.toBe(primary())
    fireEvent.click(show)
    const dialog = within(await screen.findByTestId('handoff-dialog'))
    await dialog.findByText(zh.productionCanvases)
    expect(list).toHaveBeenCalledOnce()
    expect(dialog.getAllByText(/旧稿 · v1/)).toHaveLength(canvases.length)
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: zh.handoffPrepare }).disabled).toBe(true)
    fireEvent.submit(screen.getByTestId('handoff-dialog'))
    expect(handoff).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    for (const link of dialog.getAllByRole('button', { name: zh.backToCanvas })) fireEvent.click(link)
    expect(navigate.mock.calls).toEqual(canvases.map(canvas => [canvas.id]))
  })

  it('只在交接窗口按作品列出画布，旧稿与最新定稿可分别打开', async () => {
    const { open, adopt, actions, playbooks, work } = setup({ episodes: 1 })
    for (const position of [at.outline, at.cast, at.episode(1)]) await adopt(position)
    const draft = { ...playbooks.handoff(work.id, 1), scriptId: work.id }
    const old = newCanvasId()
    const latest = newCanvasId()
    const list = vi.spyOn(actions, 'listCanvases').mockResolvedValue([
      { id: old, title: '雨声', workspaceTitle: '雾港', draft: { ...draft, version: 2 } },
      { id: latest, title: '雨声', workspaceTitle: '晴川', draft },
      { id: newCanvasId(), title: '别的作品', draft: { ...draft, scriptId: brandString<ScriptId>(uuidv7()) } },
    ])
    const navigate = vi.spyOn(actions, 'openCanvas')
    await open()
    expect(list).not.toHaveBeenCalled()
    fireEvent.click(primary())
    await screen.findByText(zh.productionCanvases)
    expect(screen.getByText(/雾港 · 旧稿 · v2/)).toBeTruthy()
    expect(screen.getByText(/晴川 · 当前定稿 · v1/)).toBeTruthy()
    expect(screen.queryByText('别的作品')).toBeNull()
    const buttons = screen.getAllByRole('button', { name: zh.backToCanvas })
    fireEvent.click(buttons[0]!)
    fireEvent.click(buttons[1]!)
    expect(navigate.mock.calls).toEqual([[old], [latest]])
  })

  it('工作区失效后默认当前工作区，没有可用目录时不能交接', async () => {
    const { playbooks, actions, adopt, work } = setup({ episodes: 1 })
    for (const position of [at.outline, at.cast, at.episode(1)]) await adopt(position)
    const place = createPlaceStore()
    place.write({ handoffs: { [work.id]: 'removed' } })
    const props = { actions, place, view: playbooks.read(work.id, at.episode(1)), t: createTranslator('zh'), onClose: vi.fn(), onReady: vi.fn() }
    const modal = renderHandoff(<HandoffDialog {...props} destinations={{ items: [] }} />)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: zh.handoffPrepare }).disabled).toBe(true)
    modal.rerender(<HandoffDialog {...props} destinations={{ ...destinations, current: second }} />)
    expect(screen.getByTestId('handoff-workspace').title).toBe('/b')
    fireEvent.click(screen.getByText(zh.handoffPrepare))
    await waitFor(() => { expect(place.read().handoffs?.[work.id]).toBe(second) })
  })

  it('成稿不是最新时提示原因', async () => {
    const { open, adopt, actions } = setup({ episodes: 1 })
    for (const position of [at.outline, at.cast, at.episode(1)]) await adopt(position)
    vi.spyOn(actions, 'handoff').mockRejectedValue(new Error('offline'))
    await open()
    fireEvent.click(primary())
    fireEvent.click(await screen.findByText(zh.handoffPrepare))
    expect(await screen.findByText(zh.handoffFailed)).toBeTruthy()
  })
})

it('添加并勾选作品资料，写作读取它，更新后标出依据变化且不重写', async () => {
  const { open, work, playbooks, execute, documents, adopt, openDocuments } = setup()
  await open()
  fireEvent.click(button(zh.materials))
  const dialog = within(await screen.findByRole('dialog', { name: zh.materials }))
  fireEvent.click(dialog.getByRole('button', { name: zh.materialsNew }))
  const title = () => dialog.getByRole('textbox', { name: zh.supplementTitle })
  const body = () => dialog.getByRole('textbox', { name: zh.supplementBody })
  fireEvent.change(title(), { target: { value: '渡口' } })
  fireEvent.change(body(), { target: { value: '一盏蓝灯' } })
  fireEvent.click(dialog.getByRole('button', { name: zh.supplementAdd }))
  const checkbox = await dialog.findByRole<HTMLInputElement>('checkbox', { name: '渡口' })
  expect(checkbox.checked).toBe(false)
  fireEvent.click(checkbox)
  await waitFor(() => { expect(checkbox.checked).toBe(true) })
  fireEvent.keyDown(checkbox, { key: 'Escape' })
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  const { documentId } = playbooks.read(work.id).supplements![0]!
  await adopt(at.outline)
  expect(execute.mock.calls[0]?.[0].intent).toMatchObject({ continuity: [{ documentId, version: 1 }] })
  cleanup()
  await open(createPlaceStore())
  fireEvent.click(steps()[0]!)
  await waitFor(() => { expect(editor().value).toBe('稿件 1') })
  fireEvent.click(button(zh.materials))
  const reopened = within(await screen.findByRole('dialog', { name: zh.materials }))
  fireEvent.click(reopened.getByRole('button', { name: '渡口' }))
  const field = await reopened.findByDisplayValue('一盏蓝灯')
  fireEvent.change(field, { target: { value: '两盏红灯' } })
  fireEvent.click(reopened.getByRole('button', { name: zh.saveTitle }))
  await reopened.findByText('v2')
  fireEvent.keyDown(document.activeElement ?? field, { key: 'Escape' })
  fireEvent.click(await screen.findByRole('tab', { name: `${zh.tabBasis} · 1` }))
  fireEvent.click(button(/渡口 · v1 → v2/))
  expect(openDocuments).toHaveBeenCalledWith(work.id, documentId, 2)
  const linked = within(await screen.findByRole('dialog', { name: zh.materials }))
  await linked.findByDisplayValue('两盏红灯')
  expect(documents.read(documentId).content).toBe('两盏红灯')
  expect(execute).toHaveBeenCalledTimes(1)
})

it('无法读取的附件提示错误，保留填写的资料名称', async () => {
  const { open } = setup()
  await open()
  fireEvent.click(button(zh.materials))
  const dialog = within(await screen.findByRole('dialog', { name: zh.materials }))
  fireEvent.click(dialog.getByRole('button', { name: zh.materialsNew }))
  fireEvent.change(dialog.getByRole('textbox', { name: zh.supplementTitle }), { target: { value: '海图' } })
  fireEvent.change(dialog.getByLabelText(zh.supplementFile), { target: { files: [new File(['abc'], '海图.pdf')] } })
  expect((await dialog.findByRole('alert')).textContent).toBe(zh.errorAttachment)
  expect(dialog.getByDisplayValue('海图')).toBeTruthy()
})

describe('分集自动连写界面', () => {
  it.each(['分栏', '放大', '窄窗'].flatMap(layout => [false, true].map(rejected => ({ layout, rejected }))))(
    '重开作品时会话未恢复仍能在 $layout 停止连写（恢复失败 $rejected）',
    async ({ layout, rejected }) => {
      const resize = observeWorkspaceWidth()
      const { open, mount, work, playbooks, execute, actions } = setup({ method: SAMPLE_METHOD_DEF, episodes: 3 })
      const gate = Promise.withResolvers<undefined>()
      const write = execute.getMockImplementation()!
      execute.mockImplementationOnce(write).mockImplementationOnce(async request => {
        await gate.promise
        return write(request)
      })
      const place = createPlaceStore()
      const panel = await open(place)
      const quote = await actions.estimateAutoWrite({
        scriptId: work.id, expectedRevision: work.revision, stageId: work.focus.stageId, toEpisode: 3,
      })
      await actions.startAutoWrite(quote.request, quote.id, brandString<RequestId>(uuidv7()))
      await waitFor(() => { expect(playbooks.read(work.id).activeRun?.position.episode).toBe(2) })
      const before = playbooks.handoff(work.id, 1)
      expect(before).toBeDefined()
      const auto = playbooks.read(work.id).autoWrite!
      panel.unmount()
      const ready = Promise.withResolvers<undefined>()
      vi.spyOn(actions, 'retainSession').mockImplementation(id => createFakeSessionRef(id, ready.promise).ref)
      const stop = vi.spyOn(actions, 'stopAutoWrite')
      mount(place)
      const pane = await screen.findByTestId('playbooks-conversation-pane')
      await within(pane).findByText(zh.conversationRestoring)
      if (rejected) {
        ready.reject(new Error('offline'))
        await within(pane).findByText(zh.conversationError)
      }
      await screen.findByTestId('manuscript-panel')
      if (layout === '放大') fireEvent.click(button(zh.manuscriptExpand))
      if (layout === '窄窗') resize(600)
      const container = layout === '分栏' ? pane : screen.getByRole('toolbar', { name: zh.barLabel })
      const control = await within(container).findByRole('button', { name: zh.autoWriteStop })
      expect(screen.getAllByRole('button', { name: zh.autoWriteStop })).toHaveLength(1)
      expect(control).toMatchObject({ disabled: false })
      fireEvent.click(control)
      expect(control).toMatchObject({ disabled: true })
      fireEvent.click(control)
      await waitFor(() => { expect(playbooks.read(work.id).autoWrite).toBeUndefined() })
      gate.resolve(undefined)
      await execute.mock.results[1]!.value
      await waitFor(() => { expect(screen.queryByRole('button', { name: zh.autoWriteStop })).toBeNull() })
      expect(stop).toHaveBeenCalledExactlyOnceWith(work.id, auto.id)
      expect(playbooks.handoff(work.id, 1)).toEqual(before)
      expect(execute).toHaveBeenCalledTimes(2)
    },
  )

  it('集范围选择器展示范围与预计费用，启动后跨集推进并支持中途停止保留已采用各集', async () => {
    const { open, work, playbooks, execute, actions, announceWriting } = setup({ method: SAMPLE_METHOD_DEF, episodes: 4 })
    const slow = Promise.withResolvers<undefined>()
    vi.spyOn(actions, 'estimateAutoWrite').mockImplementationOnce(async request => {
      await slow.promise
      return playbooks.estimateAutoWrite(request)
    })
    const gateEp3 = Promise.withResolvers<undefined>()
    let call = 0
    execute.mockImplementation(async request => {
      if (request.chain !== 'screenplay') throw new Error('unused')
      const { source, continuity = [] } = request.intent
      call += 1
      if (call === 3) await gateEp3.promise
      return {
        status: 'succeeded',
        usage: { currency: 'CNY', amount: 1, metrics: { calls: 1 } },
        diagnostics: [],
        candidate: {
          chain: 'screenplay',
          content: `连写第 ${String(call)} 集正文`,
          basisRefs: [...(source ? [source] : []), ...continuity],
        },
      }
    })

    await open()
    fireEvent.click(screen.getByTestId('writing-episode'))
    const popover = within(await screen.findByTestId('episode-scope-popover'))
    expect(popover.getByTestId('auto-write-range').textContent).toBe('第 1–2 集')
    const start = popover.getByTestId<HTMLButtonElement>('auto-write-start')
    expect(start.disabled).toBe(true)
    fireEvent.click(start)
    expect(execute).not.toHaveBeenCalled()
    slow.resolve(undefined)
    await waitFor(() => {
      expect(popover.getByTestId('auto-write-estimate').textContent).toContain('2 集 · 2 步 · 预计不超过 ¥2.00')
    })

    fireEvent.click(popover.getByTestId('auto-write-increase'))
    expect(start.disabled).toBe(true)
    expect(popover.getByTestId('auto-write-range').textContent).toBe('第 1–3 集')
    await waitFor(() => {
      expect(popover.getByTestId('auto-write-estimate').textContent).toContain('3 集 · 3 步 · 预计不超过 ¥3.00')
    })

    fireEvent.click(popover.getByTestId('auto-write-start'))
    await waitFor(() => {
      expect(playbooks.read(work.id).autoWrite).toMatchObject({
        state: 'running',
        fromEpisode: 1,
        toEpisode: 3,
      })
      expect(playbooks.read(work.id).activeRun?.position.episode).toBe(3)
    })
    await announceWriting(work.id, { text: '正在写第三集', elapsedMs: 42_000 })
    const row = within(await screen.findByTestId('auto-write-notice'))
    await row.findByText(zh.phaseWriting)
    expect(row.getByText(/已用 4\d 秒/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: zh.writingCancel })).toBeNull()
    expect(screen.getAllByRole('button', { name: zh.autoWriteStop })).toHaveLength(1)
    fireEvent.click(row.getByRole('button', { name: zh.writingProcess }))
    expect(screen.getByTestId('writing-process').textContent).toContain('正在连写第 1–3 集')
    fireEvent.click(button(zh.manuscriptExpand))
    expect(within(screen.getByRole('toolbar', { name: zh.barLabel })).getByText(zh.phaseWriting)).toBeTruthy()
    fireEvent.click(button(zh.autoWriteStop))
    gateEp3.resolve(undefined)
    await waitFor(() => {
      expect(playbooks.read(work.id).autoWrite).toBeUndefined()
    })
    expect(playbooks.handoff(work.id, 1)).toBeDefined()
    expect(playbooks.handoff(work.id, 2)).toBeDefined()
  })

  it.each([
    ['QUOTA', 'failed', zh.writeQuota, '半集正文'],
    ['TIMEOUT', 'unknown', zh.writeTimeout, ''],
    ['STREAM_CLOSED', 'unknown', zh.writeOffline, '半集正文'],
  ] as const)('连写因 %s 暂停，当前步骤只解释一次，关闭后可找回', async (code, state, message, text) => {
    const { open, execute, actions, playbooks } = setup({ method: SAMPLE_METHOD_DEF })
    execute.mockResolvedValueOnce({
      status: state, errorCode: state === 'failed' ? 'HUA_CHAIN_MODEL_UNAVAILABLE' : 'HUA_CHAIN_OUTCOME_UNKNOWN',
      diagnostics: [{ code, message: '原始诊断' }], usage: { currency: 'CNY', amount: 0, metrics: { calls: 1 } },
    })
    actions.readScript = async (id, focus) => {
      const view = playbooks.read(id, focus)
      const stopped = view.stoppedRun
      return text && stopped ? { ...view, unfinished: { ...stopped, text, continuable: state === 'failed' } } : view
    }
    await open()
    fireEvent.click(screen.getByTestId('writing-episode'))
    await waitFor(() => { expect(screen.getByTestId<HTMLButtonElement>('auto-write-start').disabled).toBe(false) })
    fireEvent.click(screen.getByTestId('auto-write-start'))
    await screen.findByTestId('auto-write-end')
    expect(screen.getAllByText(message)).toHaveLength(1)
    expect(primary().textContent).toBe(state === 'failed' ? zh.continueWritten : zh.writingReconcile)
    if (text) expect(screen.getByTestId('unfinished-manuscript').textContent).toBe(text)
    fireEvent.click(button(zh.dismissWriting))
    expect(screen.queryByText(message)).toBeNull()
    fireEvent.click(steps()[0]!)
    expect(screen.getAllByText(message)).toHaveLength(1)
    expect(execute).toHaveBeenCalledOnce()
  })

  it('连写暂停时其他集能找回自己的未完成稿，缺前置稿时保留补写入口', async () => {
    const { open, execute, actions, playbooks, follow } = setup({ method: SAMPLE_METHOD_DEF })
    const runId = brandString<RunId>(uuidv7())
    execute.mockResolvedValueOnce({
      status: 'failed', errorCode: 'HUA_CHAIN_MODEL_UNAVAILABLE', diagnostics: [{ code: 'QUOTA', message: '' }],
      usage: { currency: 'CNY', amount: 0, metrics: { calls: 1 } },
    })
    actions.readScript = async (id, focus) => {
      const view = playbooks.read(id, focus)
      return view.focus.episode === 2 ? {
        ...view, stoppedRun: { runId, state: 'interrupted', reason: 'writeInterrupted' },
        unfinished: { runId, state: 'interrupted', text: '第二集草稿', continuable: true },
      } : view
    }
    await open()
    fireEvent.click(screen.getByTestId('writing-episode'))
    await waitFor(() => { expect(screen.getByTestId<HTMLButtonElement>('auto-write-start').disabled).toBe(false) })
    fireEvent.click(screen.getByTestId('auto-write-start'))
    await screen.findByTestId('auto-write-end')
    await choose('writing-episode', /^第 2 集/)
    await screen.findByText(zh.writeInterrupted)
    expect(screen.getByTestId('auto-write-notice').textContent).toContain(zh.writeQuota)
    expect(primary().textContent).toContain('先完成')
    expect(screen.queryByText(zh.restartWriting)).toBeNull()
    expect(follow.mock.calls.at(-1)![1].unfinishedRunId).toBeUndefined()
    fireEvent.click(button(zh.dismissWriting))
    fireEvent.click(steps()[0]!)
    await screen.findByText(zh.writeInterrupted)
    expect(screen.getByTestId('unfinished-manuscript').textContent).toBe('第二集草稿')
    expect(execute).toHaveBeenCalledOnce()
  })

  it('连写遇到候选诊断或缺失前置阶段时停在对应集，确认或失败后可继续与重试', async () => {
    const { open, work, playbooks, execute, settle, price } = setup({ method: SAMPLE_METHOD_DEF, episodes: 3 })
    let call = 0
    execute.mockImplementation(async request => {
      if (request.chain !== 'screenplay') throw new Error('unused')
      const { source, continuity = [] } = request.intent
      call += 1
      if (call === 2) {
        return {
          status: 'succeeded',
          usage: { currency: 'CNY', amount: 1, metrics: { calls: 1 } },
          diagnostics: [{ code: 'NEEDS_REVIEW', message: '第 2 集需作者确认节奏' }],
          candidate: {
            chain: 'screenplay',
            content: '第 2 集待审稿',
            basisRefs: [...(source ? [source] : []), ...continuity],
          },
        }
      }
      if (call === 3) {
        return {
          status: 'failed',
          errorCode: 'HUA_CHAIN_MODEL_UNAVAILABLE',
          usage: { currency: 'CNY', amount: 0, metrics: { calls: 1 } },
          diagnostics: [],
        }
      }
      return {
        status: 'succeeded',
        usage: { currency: 'CNY', amount: 1, metrics: { calls: 1 } },
        diagnostics: [],
        candidate: {
          chain: 'screenplay',
          content: `连写稿 ${String(call)}`,
          basisRefs: [...(source ? [source] : []), ...continuity],
        },
      }
    })

    await open()
    fireEvent.click(screen.getByTestId('writing-episode'))
    fireEvent.click((await screen.findByTestId('auto-write-increase')))
    await waitFor(() => { expect(screen.getByTestId<HTMLButtonElement>('auto-write-start').disabled).toBe(false) })
    fireEvent.click(screen.getByTestId('auto-write-start'))

    await waitFor(() => {
      expect(playbooks.read(work.id).autoWrite).toMatchObject({
        state: 'paused',
        pauseReason: 'checkpoint',
      })
    })
    await settle(work.id, 'awaiting_checkpoint')
    await waitFor(() => {
      expect(screen.getByTestId('auto-write-notice').textContent).toContain('第 2 集已停下')
      expect(screen.getByTestId<HTMLButtonElement>('auto-write-resume').disabled).toBe(true)
    })

    price.amount = 1.75
    // 放弃待审稿释放运行后，继续连写将重跑第 2 集并在第 3 次调用失败时停下提供重试。
    fireEvent.click(button(zh.discardCandidate))
    await waitFor(() => {
      expect(screen.getByTestId<HTMLButtonElement>('auto-write-resume').disabled).toBe(false)
      expect(screen.getByTestId('auto-write-remaining').textContent).toContain('第 2–3 集 · 2 集 · 2 步 · 预计不超过 ¥3.50')
    })
    fireEvent.click(screen.getByTestId('auto-write-resume'))
    await waitFor(() => {
      expect(playbooks.read(work.id).autoWrite).toMatchObject({
        state: 'paused',
        pauseReason: 'failed',
      })
    })
    await waitFor(() => {
      expect(screen.getByTestId('auto-write-resume').textContent).toBe(zh.retry)
      expect(screen.getByTestId<HTMLButtonElement>('auto-write-resume').disabled).toBe(false)
    })
    fireEvent.click(screen.getByTestId('auto-write-resume'))
    await waitFor(() => {
      expect(playbooks.read(work.id).autoWrite).toBeUndefined()
    })
    expect(playbooks.handoff(work.id, 1)).toBeDefined()
    expect(playbooks.handoff(work.id, 2)).toBeDefined()
    expect(playbooks.handoff(work.id, 3)).toBeDefined()
  })
})
