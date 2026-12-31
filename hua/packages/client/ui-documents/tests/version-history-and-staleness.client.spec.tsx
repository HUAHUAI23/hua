// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  createFakeDocuments,
  type CreateDocumentInput,
  type DocumentId,
  type DocumentKind,
  type DocumentScope,
  type DocumentWriteOptions,
  type ReadDocumentOptions,
  type SaveDocumentOptions,
} from '@hua/documents'
import { newCanvasId } from '@hua/ids'
import * as uiDocuments from '../src/client/index.ts'
import {
  buildAgentSyncPrompt,
  buildVersionDiff,
  contextWindowItems,
  createDocumentsQueryClient,
  DocumentEditor,
  en,
  formatVersionTimestamp,
  pickDefaultComparePair,
  resolveBasisRefsForSync,
  VersionDiffView,
  zh,
  type DocumentAgentSyncRequest,
  type DocumentsActions,
} from '../src/client/index.ts'

afterEach(cleanup)

vi.mock('../src/client/editor/DocumentPlateEditor.tsx', () => ({
  DocumentPlateEditor: ({
    ariaLabel,
    content,
    format,
    labels,
    onChange,
    placeholder,
  }: {
    ariaLabel: string
    content: string
    format: 'protocol' | 'free'
    labels: { formatting: string }
    onChange?: (next: string) => void
    placeholder?: string
  }) => (
    <div data-testid="document-plate-editor" data-format={format}>
      <div role="toolbar" aria-label={labels.formatting} />
      <textarea
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={content}
        onChange={event => { onChange?.(event.target.value) }}
      />
    </div>
  ),
}))

function createTranslator(language: 'en' | 'zh' = 'en') {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaDocuments', { en, zh }), 'test: documents dictionaries')
  locale.setLocale(language)
  return locale.bind('huaDocuments')
}

function createFakeActions(
  requestAgentSync?: (request: DocumentAgentSyncRequest) => Promise<{ readonly handled: boolean; readonly message?: string }>,
) {
  const store = createFakeDocuments()
  const restoreVersion = vi.fn(async (id: DocumentId, version: number, options: DocumentWriteOptions) =>
    store.restoreVersion(id, version, options))
  const saveDocument = vi.fn(async (id: DocumentId, content: string, options: SaveDocumentOptions) =>
    store.save(id, content, options))
  const actions: DocumentsActions = {
    listDocuments: vi.fn(async (scope: DocumentScope, filter?: { readonly kind?: DocumentKind }) => store.list(scope, filter)),
    readDocument: vi.fn(async (id: DocumentId, options?: ReadDocumentOptions) => store.read(id, options)),
    saveDocument,
    history: vi.fn(async (id: DocumentId) => store.history(id)),
    restoreVersion,
    staleness: vi.fn(async (id: DocumentId) => store.staleness(id)),
    ...(requestAgentSync ? { requestAgentSync } : {}),
  }
  return { store, actions, restoreVersion, saveDocument }
}

describe('version-diff pure helpers', () => {
  it('computes unified rows, aligned split rows, segments, and stats', () => {
    const before = 'Scene 1\nOld line\nKeep line'
    const after = 'Scene 1\nNew line\nAdded line\nKeep line'
    const model = buildVersionDiff(before, after)

    expect(model.stats).toEqual({
      added: 2,
      removed: 1,
      unchanged: 2,
      hasChanges: true,
    })
    expect(model.unifiedRows.map(row => `${row.kind}:${row.text}`)).toEqual([
      'same:Scene 1',
      'removed:Old line',
      'added:New line',
      'added:Added line',
      'same:Keep line',
    ])
    expect(model.splitRows).toEqual([
      { kind: 'same', before: { number: 1, text: 'Scene 1' }, after: { number: 1, text: 'Scene 1' } },
      { kind: 'changed', before: { number: 2, text: 'Old line' }, after: { number: 2, text: 'New line' } },
      { kind: 'added', after: { number: 3, text: 'Added line' } },
      { kind: 'same', before: { number: 3, text: 'Keep line' }, after: { number: 4, text: 'Keep line' } },
    ])
    expect(model.segments.map(seg => seg.type)).toEqual(['context', 'change', 'context'])
  })

  it('collapses and expands leading, between, and trailing context windows', () => {
    expect(contextWindowItems({ position: 'leading', totalLines: 10, margin: 3 })).toEqual([
      { type: 'gap', start: 0, end: 7, count: 7 },
      { type: 'lines', start: 7, end: 10 },
    ])
    expect(contextWindowItems({ position: 'between', totalLines: 12, margin: 2 })).toEqual([
      { type: 'lines', start: 0, end: 2 },
      { type: 'gap', start: 2, end: 10, count: 8 },
      { type: 'lines', start: 10, end: 12 },
    ])
    expect(contextWindowItems({ position: 'trailing', totalLines: 8, margin: 3 })).toEqual([
      { type: 'lines', start: 0, end: 3 },
      { type: 'gap', start: 3, end: 8, count: 5 },
    ])
    expect(contextWindowItems({ position: 'between', totalLines: 12, margin: 2, expandedLines: 20 })).toEqual([
      { type: 'lines', start: 0, end: 12 },
    ])
  })

  it('picks default comparison pair, formats timestamps, resolves sync basis refs, and builds agent prompt', () => {
    const store = createFakeDocuments()
    const scope: DocumentScope = { kind: 'canvas', id: newCanvasId() }
    const docA = store.create(scope, { kind: 'script', title: 'Script A', content: 'v1', author: 'person' })
    const docB = store.create(scope, { kind: 'script', title: 'Script B', content: 'v1', author: 'person' })
    store.save(docA.id, 'v2', { expectedVersion: 1, author: 'agent' })

    const history = store.history(docA.id)
    expect(pickDefaultComparePair(history, 2)).toEqual({ baseVersion: 1, targetVersion: 2 })
    expect(pickDefaultComparePair([], 1)).toEqual({ baseVersion: 1, targetVersion: 1 })

    expect(formatVersionTimestamp(Date.UTC(2026, 0, 15, 8, 5))).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(formatVersionTimestamp(Number.NaN)).toBe('')

    const synced = resolveBasisRefsForSync(
      [
        { documentId: docA.id, version: 1 },
        { documentId: docB.id, version: 1 },
      ],
      [
        { documentId: docA.id, version: 1, currentVersion: 2 },
        { documentId: docB.id, version: 1, currentVersion: null },
      ],
    )
    expect(synced).toEqual([{ documentId: docA.id, version: 2 }])

    const prompt = buildAgentSyncPrompt(
      'Storyboard 1',
      docB.id,
      [{ documentId: docA.id, version: 1, currentVersion: 2 }],
      { [docA.id]: 'Script A' },
    )
    expect(prompt).toContain('Storyboard 1')
    expect(prompt).toContain('Script A (v1 -> v2)')
  })
})

describe('VersionDiffView rendering and context expansion', () => {
  it('switches between unified and split views and expands collapsed unchanged lines', () => {
    const t = createTranslator('en')
    const unchanged = Array.from({ length: 10 }, (_, idx) => `Unchanged line ${idx + 1}`).join('\n')
    const before = `${unchanged}\nOld ending`
    const after = `${unchanged}\nNew ending`

    render(
      <VersionDiffView
        baseVersion={1}
        targetVersion={2}
        beforeContent={before}
        afterContent={after}
        contextMargin={2}
        t={t}
      />,
    )

    expect(screen.getByTestId('version-diff-stats').textContent).toContain('+1')
    expect(screen.getByTestId('version-diff-stats').textContent).toContain('-1')
    expect(screen.getByTestId('version-diff-content').getAttribute('data-layout')).toBe('unified')
    expect(screen.queryByText('Unchanged line 1')).toBeNull()

    // Expand collapsed leading context
    fireEvent.click(screen.getByTestId('diff-expand-context-1'))
    expect(screen.getByText('Unchanged line 1')).toBeTruthy()

    // Toggle to split layout
    fireEvent.click(screen.getByRole('button', { name: en.diffLayoutSplit }))
    expect(screen.getByTestId('version-diff-content').getAttribute('data-layout')).toBe('split')
    expect(screen.getByText('Base (v1)')).toBeTruthy()
    expect(screen.getByText('Target (v2)')).toBeTruthy()
  })
})

it('uses 助手 for the Chinese document author, update action and both handoff messages', () => {
  expect(zh).toMatchObject({
    authorAgent: '助手',
    stalenessAskAgentAction: '让助手更新',
    stalenessAgentRequested: '已向助手发送同步更新请求。',
    stalenessAgentPromptCopied: '已复制更新提示词，可粘贴到对话中让助手更新文档。',
  })
})

describe('VersionHistoryDrawer and restore flows in DocumentEditor', () => {
  it('lists versions with author and timestamp, compares selected versions, and restores a historical version', async () => {
    const t = createTranslator('en')
    const canvas = { id: newCanvasId(), title: 'History Canvas' }
    const scope: DocumentScope = { kind: 'canvas', id: canvas.id }
    const { store, actions, restoreVersion } = createFakeActions()

    const doc = store.create(scope, {
      kind: 'script',
      title: 'Episode 1',
      content: 'Scene 1\nOriginal draft',
      author: 'person',
    })
    store.save(doc.id, 'Scene 1\nAgent rewrite', { expectedVersion: 1, author: 'agent' })
    store.save(doc.id, 'Scene 1\nFinal polish', { expectedVersion: 2, author: 'person' })

    render(<DocumentEditor documentId={doc.id} onClose={vi.fn()} actions={actions} queryClient={createDocumentsQueryClient()} t={t} />)

    await waitFor(() => {
      expect(screen.getByTestId('document-version-badge').textContent).toBe('v3')
    })

    // Open version history drawer
    fireEvent.click(screen.getByTestId('document-history-button'))
    const drawer = await screen.findByTestId('document-history-drawer')

    await waitFor(() => {
      expect(within(drawer).getByTestId('history-item-v3')).toBeTruthy()
      expect(within(drawer).getByTestId('history-item-v2')).toBeTruthy()
      expect(within(drawer).getByTestId('history-item-v1')).toBeTruthy()
    })

    // Verify author labels and Current badge
    expect(within(within(drawer).getByTestId('history-item-v3')).getByText(en.historyCurrentBadge)).toBeTruthy()
    expect(within(within(drawer).getByTestId('history-item-v2')).getByText(en.authorAgent)).toBeTruthy()
    expect(within(within(drawer).getByTestId('history-item-v1')).getByText(en.authorPerson)).toBeTruthy()

    // Default compares v2 -> v3
    await waitFor(() => {
      const diffContent = within(drawer).getByTestId('version-diff-content')
      expect(diffContent.textContent).toContain('Agent rewrite')
      expect(diffContent.textContent).toContain('Final polish')
    })

    // Switch base version to v1 via dropdown
    fireEvent.change(within(drawer).getByLabelText(en.historyCompareBaseLabel), { target: { value: '1' } })
    await waitFor(() => {
      const diffContent = within(drawer).getByTestId('version-diff-content')
      expect(diffContent.textContent).toContain('Original draft')
      expect(diffContent.textContent).toContain('Final polish')
    })

    // One-click restore v1 -> appends v4 with v1 content
    fireEvent.click(within(drawer).getByTestId('restore-version-v1'))
    await waitFor(() => {
      expect(screen.getByTestId('document-version-badge').textContent).toBe('v4')
      expect(screen.getByLabelText<HTMLTextAreaElement>(en.editorAriaLabel).value).toBe('Scene 1\nOriginal draft')
      expect(within(drawer).getByTestId('history-restore-notice').textContent).toContain('Restored v1 as v4.')
    })
    expect(restoreVersion).toHaveBeenCalledWith(doc.id, 1, { expectedVersion: 3, author: 'person' })
    expect(store.history(doc.id)).toHaveLength(4)
  })

  it.each([
    { preview: false, refresh: false },
    { preview: true, refresh: false },
    { preview: false, refresh: true },
    { preview: true, refresh: true },
    { preview: true, refresh: false, concurrent: true },
  ])('resolves a restore conflict from the selected version (preview=$preview, refresh=$refresh, concurrent=$concurrent)', async ({ preview, refresh, concurrent }) => {
    const t = createTranslator('en')
    const scope: DocumentScope = { kind: 'canvas', id: newCanvasId() }
    const { store, actions, restoreVersion, saveDocument } = createFakeActions()
    const upstream = store.create(scope, { kind: 'text', title: 'Source', content: 'source', author: 'person' })
    const basisRefs = [{ documentId: upstream.id, version: 1 }]
    const doc = store.create(scope, { kind: 'text', title: 'Notes', content: 'v1 text', author: 'person', basisRefs })
    store.save(doc.id, 'v2 text', { expectedVersion: 1, author: 'person', basisRefs: [] })
    const previous = preview ? store.read(doc.id, { version: 1 }) : undefined

    render(<DocumentEditor documentId={doc.id} previous={previous} onClose={vi.fn()} actions={actions} queryClient={createDocumentsQueryClient()} t={t} />)
    await waitFor(() => { expect(screen.getByLabelText<HTMLTextAreaElement>(en.editorAriaLabel).value).toBe(preview ? 'v1 text' : 'v2 text') })
    fireEvent.click(screen.getByTestId('document-history-button'))
    const restore = await screen.findByTestId(preview ? 'history-restore-selected' : 'restore-version-v1')
    store.save(doc.id, 'v3 concurrent agent edit', { expectedVersion: 2, author: 'agent' })
    fireEvent.click(restore)
    const dialog = await screen.findByTestId('document-conflict-dialog')
    expect(within(dialog).getByText('Version to restore (v1)')).toBeTruthy()
    expect(within(dialog).getByTestId('conflict-local-content').textContent).toBe('v1 text')
    expect(within(dialog).getByTestId('conflict-remote-content').textContent).toBe('v3 concurrent agent edit')
    expect(restoreVersion).toHaveBeenCalledWith(doc.id, 1, { expectedVersion: 2, author: 'person' })

    if (concurrent) store.save(doc.id, 'v4 agent edit', { expectedVersion: 3, author: 'agent' })
    if (refresh) {
      fireEvent.click(within(dialog).getByRole('button', { name: en.conflictRefreshAction }))
    } else {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Save as new version (v4)' }))
    }
    if (concurrent) {
      const retry = await within(dialog).findByRole('button', { name: 'Save as new version (v5)' })
      expect(within(dialog).getByTestId('conflict-local-content').textContent).toBe('v1 text')
      expect(within(dialog).getByTestId('conflict-remote-content').textContent).toBe('v4 agent edit')
      fireEvent.click(retry)
    }
    await waitFor(() => { expect(screen.queryByTestId('document-conflict-dialog')).toBeNull() })
    const latest = concurrent ? 4 : 3
    const version = refresh ? latest : latest + 1
    const content = refresh ? 'v3 concurrent agent edit' : 'v1 text'
    expect(store.read(doc.id)).toMatchObject({ version, content, basisRefs: refresh ? [] : basisRefs })
    expect(saveDocument).not.toHaveBeenCalled()
    if (!refresh) expect(restoreVersion).toHaveBeenLastCalledWith(doc.id, 1, { expectedVersion: latest, author: 'person' })
    expect(screen.getByTestId('document-version-badge').textContent).toBe('v' + String(version))
    expect(screen.getByLabelText<HTMLTextAreaElement>(en.editorAriaLabel).value).toBe(content)
    const row = await screen.findByTestId(`history-item-v${version}`)
    expect(within(row).getByText(en.historyCurrentBadge)).toBeTruthy()
  })
})

describe('StalenessBanner upstream inspection, sync, and Agent handoff', () => {
  it('shows upstream diff, asks Agent to update, and syncs basis refs to clear staleness', async () => {
    const t = createTranslator('zh')
    const canvas = { id: newCanvasId(), title: '创作画布' }
    const scope: DocumentScope = { kind: 'canvas', id: canvas.id }
    const requestAgentSync = vi.fn(async (_req: DocumentAgentSyncRequest) => ({ handled: true }))
    const { store, actions } = createFakeActions(requestAgentSync)

    const upstream = store.create(scope, {
      kind: 'script',
      title: '总剧本',
      content: '第一场：雨夜\n主角出场',
      author: 'person',
    })
    const doc = store.create(scope, {
      kind: 'storyboard',
      title: '第一集分镜',
      content: '镜头一：雨夜全景',
      author: 'person',
      basisRefs: [{ documentId: upstream.id, version: 1 }],
    })
    store.save(upstream.id, '第一场：暴风雨夜\n主角与反派登场', { expectedVersion: 1, author: 'agent' })

    render(<DocumentEditor documentId={doc.id} onClose={vi.fn()} actions={actions} queryClient={createDocumentsQueryClient()} t={t} />)

    const banner = await screen.findByTestId('document-staleness-banner')
    expect(banner.textContent).toContain('总剧本（v1 → v2）')

    // 1. View upstream changes diff dialog
    fireEvent.click(within(banner).getByRole('button', { name: zh.stalenessViewChanges }))
    const dialog = await screen.findByTestId('upstream-changes-dialog')
    await waitFor(() => {
      const diffContent = within(dialog).getByTestId('version-diff-content')
      expect(diffContent.textContent).toContain('第一场：雨夜')
      expect(diffContent.textContent).toContain('第一场：暴风雨夜')
    })
    fireEvent.click(within(dialog).getByRole('button', { name: zh.historyClose }))
    expect(screen.queryByTestId('upstream-changes-dialog')).toBeNull()

    // 2. Ask Agent to update
    fireEvent.click(within(banner).getByRole('button', { name: zh.stalenessAskAgentAction }))
    await waitFor(() => {
      expect(screen.getByTestId('staleness-feedback').textContent).toBe(zh.stalenessAgentRequested)
    })
    expect(requestAgentSync).toHaveBeenCalledTimes(1)
    expect(requestAgentSync.mock.calls[0]?.[0]).toMatchObject({
      documentId: doc.id,
      documentTitle: '第一集分镜',
    })

    // 3. Sync basis -> saves with updated basisRefs and clears staleness banner
    fireEvent.click(within(banner).getByRole('button', { name: zh.stalenessSyncAction }))
    await waitFor(() => {
      expect(screen.queryByTestId('document-staleness-banner')).toBeNull()
      expect(screen.getByTestId('staleness-synced-notice').textContent).toBe(zh.stalenessSyncedNotice)
    })
    expect(store.staleness(doc.id).stale).toBe(false)
    expect(store.read(doc.id).basisRefs).toEqual([{ documentId: upstream.id, version: 2 }])
  })

  it('wires restoreVersion and hua/documents/request-agent-sync bail event in Cordis plugin', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const { ctx } = runtime

    const locale = new LocaleRuntime(ctx)
    locale.setLocale('en')
    ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)

    const canvasId = newCanvasId()
    const scope: DocumentScope = { kind: 'canvas', id: canvasId }
    const store = createFakeDocuments()
    const upstream = store.create(scope, { kind: 'script', title: 'Master Script', content: 'v1', author: 'person' })
    const doc = store.create(scope, {
      kind: 'storyboard',
      title: 'Dependent Board',
      content: 'Shot 1',
      author: 'person',
      basisRefs: [{ documentId: upstream.id, version: 1 }],
    })
    store.save(upstream.id, 'v2', { expectedVersion: 1, author: 'agent' })

    const agentSyncListener = vi.fn(async () => ({ handled: true, message: 'Queued in chat' }))
    ctx.on('hua/documents/request-agent-sync', agentSyncListener)

    ctx.provide('layout', { selectPanel(_id: MainPanelId | null) {} } as never)
    vi.spyOn(runtime.remote, '$mount').mockResolvedValue(async () => {})
    runtime.remote.provideNamespaces({
      storyAssets: { list: async () => ({ ok: true, value: [] }) },
      documents: {
        list: vi.fn(async (s: DocumentScope, filter?: { readonly kind?: DocumentKind }) =>
          ({ ok: true as const, value: store.list(s, filter) })),
        read: vi.fn(async (id: DocumentId, options?: ReadDocumentOptions) =>
          ({ ok: true as const, value: store.read(id, options) })),
        create: vi.fn(async (s: DocumentScope, input: CreateDocumentInput) =>
          ({ ok: true as const, value: store.create(s, input) })),
        save: vi.fn(async (id: DocumentId, content: string, options: SaveDocumentOptions) =>
          ({ ok: true as const, value: store.save(id, content, options) })),
        history: vi.fn(async (id: DocumentId) =>
          ({ ok: true as const, value: store.history(id) })),
        restoreVersion: vi.fn(async (id: DocumentId, version: number, options: DocumentWriteOptions) =>
          ({ ok: true as const, value: store.restoreVersion(id, version, options) })),
        staleness: vi.fn(async (id: DocumentId) =>
          ({ ok: true as const, value: store.staleness(id) })),
      },
      canvas: {
        list: vi.fn(async () => ({
          ok: true as const,
          value: {
            items: [{ id: canvasId, title: 'Plugin Canvas', createdAt: 1, updatedAt: 1 }],
            views: [],
          },
        })),
      },
    })

    function MainHost({ renderSlot }: PropsRenderSlots<'shell.overlay'>) {
      return <div data-testid="main-host">{renderSlot('shell.overlay', {})}</div>
    }

    await runtime.root.declare({
      'shell.overlay': { kind: 'list', scope: 'root' },
    }, MainHost)

    await runtime.mount(uiDocuments)
    const view = runtime.renderRoot()
    await act(async () => { expect(await ctx.bail('hua/documents/navigate', { documentId: doc.id })).toBe(true) })

    const banner = await view.findByTestId('document-staleness-banner')
    fireEvent.click(within(banner).getByRole('button', { name: en.stalenessAskAgentAction }))

    await waitFor(() => {
      expect(view.getByTestId('staleness-feedback').textContent).toBe('Queued in chat')
    })
    expect(agentSyncListener).toHaveBeenCalledTimes(1)
  })
})
