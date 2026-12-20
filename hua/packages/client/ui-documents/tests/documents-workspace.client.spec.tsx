// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { useSyncExternalStore } from 'react'
import { LayoutController, type MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  createFakeDocuments,
  type CreateDocumentInput,
  type DocumentId,
  type DocumentKind,
  type DocumentScope,
  type SaveDocumentOptions,
} from '@hua/documents'
import { newCanvasId } from '@hua/ids'
import * as uiDocuments from '../src/client/index.ts'
import {
  createDocumentsQueryClient,
  DOCUMENTS_PANEL_ID,
  DocumentsWorkspace,
  en,
  zh,
  type DocumentCanvasSummary,
  type DocumentsActions,
} from '../src/client/index.ts'

afterEach(cleanup)

// Mock Plate editor content surface in jsdom where contentEditable selection APIs are limited,
// while still exercising DocumentPlateEditor's real markdown state flow via controlled textarea.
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

function createFakeActions(canvases: readonly DocumentCanvasSummary[]) {
  const store = createFakeDocuments()
  const saveDocument = vi.fn(async (id: DocumentId, content: string, options: SaveDocumentOptions) =>
    store.save(id, content, options))
  const actions: DocumentsActions = {
    listCanvases: vi.fn(async () => canvases),
    listDocuments: vi.fn(async (scope: DocumentScope, filter?: { readonly kind?: DocumentKind }) => store.list(scope, filter)),
    readDocument: vi.fn(async (id: DocumentId) => store.read(id)),
    createDocument: vi.fn(async (scope: DocumentScope, input: CreateDocumentInput) => store.create(scope, input)),
    saveDocument,
    history: vi.fn(async (id: DocumentId) => store.history(id)),
    staleness: vi.fn(async (id: DocumentId) => store.staleness(id)),
  }
  return { store, actions, saveDocument }
}

describe('DocumentsWorkspace list, editing, and conflict flows', () => {
  it('renders empty, loading, and error states cleanly with retry support', async () => {
    const t = createTranslator('en')
    let resolveCanvases: ((value: readonly DocumentCanvasSummary[]) => void) | undefined
    const pendingActions: DocumentsActions = {
      listCanvases: () => new Promise(resolve => { resolveCanvases = resolve }),
      listDocuments: vi.fn(async () => []),
      readDocument: vi.fn(async () => { throw new Error('HUA_DOC_NOT_FOUND') }),
      createDocument: vi.fn(async () => { throw new Error('HUA_DOC_STORAGE_FAILED') }),
      saveDocument: vi.fn(async () => { throw new Error('HUA_DOC_STORAGE_FAILED') }),
    }

    render(<DocumentsWorkspace actions={pendingActions} queryClient={createDocumentsQueryClient()} t={t} />)
    expect(screen.getByTestId('documents-loading-scopes')).toBeTruthy()

    await act(async () => { resolveCanvases?.([]) })
    await waitFor(() => {
      expect(screen.getByTestId('documents-no-scope')).toBeTruthy()
    })
    cleanup()

    // Error state on document list + retry recovery
    const canvas = { id: newCanvasId(), title: 'Canvas One' }
    let failList = true
    const errorActions: DocumentsActions = {
      listCanvases: vi.fn(async () => [canvas]),
      listDocuments: vi.fn(async () => {
        if (failList) throw new Error('HUA_DOC_STORAGE_FAILED')
        return []
      }),
      readDocument: vi.fn(async () => { throw new Error('HUA_DOC_NOT_FOUND') }),
      createDocument: vi.fn(async () => { throw new Error('HUA_DOC_STORAGE_FAILED') }),
      saveDocument: vi.fn(async () => { throw new Error('HUA_DOC_STORAGE_FAILED') }),
    }

    render(<DocumentsWorkspace actions={errorActions} queryClient={createDocumentsQueryClient()} t={t} />)
    await waitFor(() => {
      expect(screen.getByTestId('documents-list-error')).toBeTruthy()
    })
    expect(screen.getByText(en.errorStorage)).toBeTruthy()

    failList = false
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await waitFor(() => {
      expect(screen.getByTestId('documents-list-empty')).toBeTruthy()
      expect(screen.getByTestId('documents-empty-selection')).toBeTruthy()
    })
  })

  it('lists script, storyboard, and text documents, filters by kind, creates, edits, and saves with expectedVersion', async () => {
    const t = createTranslator('en')
    const canvas = { id: newCanvasId(), title: 'Main Episode' }
    const scope: DocumentScope = { kind: 'canvas', id: canvas.id }
    const { store, actions, saveDocument } = createFakeActions([canvas])

    const scriptDoc = store.create(scope, { kind: 'script', title: 'Pilot Script', content: 'Scene 1: Rain', author: 'person' })
    store.create(scope, { kind: 'storyboard', title: 'Opening Shots', content: 'Shot 1: Wide', author: 'person' })
    store.create(scope, { kind: 'text', title: 'Production Notes', content: 'Keep pacing tight', author: 'person' })

    render(<DocumentsWorkspace actions={actions} queryClient={createDocumentsQueryClient()} t={t} />)

    await waitFor(() => {
      expect(screen.getByText('Pilot Script')).toBeTruthy()
      expect(screen.getByText('Opening Shots')).toBeTruthy()
      expect(screen.getByText('Production Notes')).toBeTruthy()
    })

    // Filter by storyboard
    fireEvent.click(screen.getByRole('tab', { name: en.kindStoryboard }))
    await waitFor(() => {
      expect(screen.getByText('Opening Shots')).toBeTruthy()
      expect(screen.queryByText('Pilot Script')).toBeNull()
    })

    // Switch back to All and open Pilot Script
    fireEvent.click(screen.getByRole('tab', { name: en.filterAll }))
    await waitFor(() => {
      expect(screen.getByText('Pilot Script')).toBeTruthy()
    })
    fireEvent.click(screen.getByText('Pilot Script'))

    await waitFor(() => {
      const editor = screen.getByLabelText<HTMLTextAreaElement>(en.editorAriaLabel)
      expect(editor.value).toBe('Scene 1: Rain')
    })
    expect(screen.getByTestId('document-plate-editor').getAttribute('data-format')).toBe('protocol')
    expect(screen.getByTestId('document-version-badge').textContent).toBe('v1')

    // Edit content and save
    fireEvent.change(screen.getByLabelText(en.editorAriaLabel), { target: { value: 'Scene 1: Heavy rain' } })
    expect(screen.getByTestId('document-save-status').textContent).toBe(en.unsavedChanges)

    fireEvent.click(screen.getByRole('button', { name: en.saveButton }))
    await waitFor(() => {
      expect(screen.getByTestId('document-version-badge').textContent).toBe('v2')
      expect(screen.getByTestId('document-save-status').textContent).toBe(en.savedStatus)
    })
    expect(saveDocument).toHaveBeenCalledWith(
      scriptDoc.id,
      'Scene 1: Heavy rain',
      { expectedVersion: 1, author: 'person' },
    )

    // Create a new text document via modal (including empty-title validation)
    fireEvent.click(screen.getByRole('button', { name: en.newDocument }))
    const modal = screen.getByTestId('create-document-modal')
    fireEvent.click(within(modal).getByRole('button', { name: en.createSubmit }))
    expect(within(modal).getByText(en.createTitleRequired)).toBeTruthy()

    fireEvent.change(within(modal).getByLabelText(en.createTitleLabel), { target: { value: 'Director Memo' } })
    fireEvent.change(within(modal).getByLabelText(en.createKindLabel), { target: { value: 'text' } })
    fireEvent.change(within(modal).getByLabelText(en.createContentLabel), { target: { value: 'Color grade warm' } })
    fireEvent.click(within(modal).getByRole('button', { name: en.createSubmit }))

    await waitFor(() => {
      const editor = screen.getByLabelText<HTMLTextAreaElement>(en.editorAriaLabel)
      expect(editor.value).toBe('Color grade warm')
    })
    expect(screen.getByTestId('document-plate-editor').getAttribute('data-format')).toBe('free')
  })

  it('opens conflict comparison dialog on HUA_DOC_VERSION_CONFLICT and supports refresh and save-as-new-version', async () => {
    const t = createTranslator('en')
    const canvas = { id: newCanvasId(), title: 'Conflict Canvas' }
    const scope: DocumentScope = { kind: 'canvas', id: canvas.id }
    const { store, actions } = createFakeActions([canvas])

    const doc = store.create(scope, {
      kind: 'script',
      title: 'Episode 2',
      content: 'Line 1\nOriginal line 2',
      author: 'person',
    })

    render(<DocumentsWorkspace actions={actions} queryClient={createDocumentsQueryClient()} t={t} />)
    await waitFor(() => { expect(screen.getByText('Episode 2')).toBeTruthy() })
    fireEvent.click(screen.getByText('Episode 2'))

    await waitFor(() => {
      expect(screen.getByLabelText<HTMLTextAreaElement>(en.editorAriaLabel).value).toBe('Line 1\nOriginal line 2')
    })

    // User edits v1 locally
    fireEvent.change(screen.getByLabelText(en.editorAriaLabel), {
      target: { value: 'Line 1\nPerson draft line 2' },
    })

    // Meanwhile, Agent commits v2 behind the scenes
    store.save(doc.id, 'Line 1\nAgent updated line 2', { expectedVersion: 1, author: 'agent' })

    // User attempts to save with expectedVersion: 1 -> HUA_DOC_VERSION_CONFLICT
    fireEvent.click(screen.getByRole('button', { name: en.saveButton }))

    const dialog = await screen.findByTestId('document-conflict-dialog')
    expect(within(dialog).getByTestId('conflict-local-content').textContent).toBe('Line 1\nPerson draft line 2')
    expect(within(dialog).getByTestId('conflict-remote-content').textContent).toBe('Line 1\nAgent updated line 2')
    expect(within(dialog).getByTestId('conflict-diff-list').textContent).toContain('- Agent updated line 2')
    expect(within(dialog).getByTestId('conflict-diff-list').textContent).toContain('+ Person draft line 2')

    // Agent's v2 was NOT silently overwritten
    expect(store.read(doc.id).version).toBe(2)
    expect(store.read(doc.id).content).toBe('Line 1\nAgent updated line 2')

    // Action 1: Save as new version (v3), preserving Agent's v2 in history
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save as new version (v3)' }))
    await waitFor(() => {
      expect(screen.queryByTestId('document-conflict-dialog')).toBeNull()
      expect(screen.getByTestId('document-version-badge').textContent).toBe('v3')
    })
    expect(store.read(doc.id).version).toBe(3)
    expect(store.read(doc.id).content).toBe('Line 1\nPerson draft line 2')
    expect(store.read(doc.id, { version: 2 }).content).toBe('Line 1\nAgent updated line 2')

    // Trigger a second conflict (Agent writes v4 while user edits v3), then click Refresh latest
    fireEvent.change(screen.getByLabelText(en.editorAriaLabel), {
      target: { value: 'Line 1\nPerson stale edit' },
    })
    store.save(doc.id, 'Line 1\nAgent v4 latest', { expectedVersion: 3, author: 'agent' })
    fireEvent.click(screen.getByRole('button', { name: en.saveButton }))

    const dialog2 = await screen.findByTestId('document-conflict-dialog')
    fireEvent.click(within(dialog2).getByRole('button', { name: en.conflictRefreshAction }))

    await waitFor(() => {
      expect(screen.queryByTestId('document-conflict-dialog')).toBeNull()
      expect(screen.getByTestId('document-version-badge').textContent).toBe('v4')
      expect(screen.getByLabelText<HTMLTextAreaElement>(en.editorAriaLabel).value).toBe('Line 1\nAgent v4 latest')
    })
  })

  it('shows staleness warning banner when upstream basis document changed', async () => {
    const t = createTranslator('zh')
    const canvas = { id: newCanvasId(), title: '画布一' }
    const scope: DocumentScope = { kind: 'canvas', id: canvas.id }
    const { store, actions } = createFakeActions([canvas])

    const upstream = store.create(scope, { kind: 'script', title: '总剧本', content: 'v1', author: 'person' })
    store.create(scope, {
      kind: 'storyboard',
      title: '分镜稿',
      content: '镜头一',
      author: 'person',
      basisRefs: [{ documentId: upstream.id, version: 1 }],
    })
    store.save(upstream.id, 'v2', { expectedVersion: 1, author: 'agent' })

    render(<DocumentsWorkspace actions={actions} queryClient={createDocumentsQueryClient()} t={t} />)
    await waitFor(() => { expect(screen.getByText('分镜稿')).toBeTruthy() })
    fireEvent.click(screen.getByText('分镜稿'))

    await waitFor(() => {
      expect(screen.getByTestId('document-staleness-banner')).toBeTruthy()
    })
  })
})

describe('@hua/ui-documents Cordis plugin registration', () => {
  it('protects edits when switching the registered Documents panel back to Playbooks', async () => {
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
    const doc = store.create(scope, { kind: 'script', title: 'Plugin Script', content: 'Hello Plate', author: 'person' })

    let selectedPanel: MainPanelId | null = null
    const playbooks = 'hua-playbooks' as MainPanelId
    const listeners = new Set<() => void>()
    const subscribe = (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }
    const layout = new LayoutController({
      selectPanel(id) {
        selectedPanel = id
        listeners.forEach(listener => { listener() })
      },
      retainMainPanels: vi.fn(), setSidebar: vi.fn(), toggleSidebar: vi.fn(), collapseSidebar: vi.fn(),
      restoreSidebar: vi.fn(), setViewportWidth: vi.fn(), setRightbar: vi.fn(), openRightbar: vi.fn(), closeRightbar: vi.fn(),
    }, id => id === DOCUMENTS_PANEL_ID || id === playbooks, {
      getSnapshot: () => ({ activePanelId: selectedPanel }), subscribe,
    })
    ctx.provide('layout', layout)

    const mountRemote = vi.spyOn(runtime.remote, '$mount').mockResolvedValue(async () => {})
    runtime.remote.provideNamespaces({
      documents: {
        list: vi.fn(async (s: DocumentScope, filter?: { readonly kind?: DocumentKind }) =>
          ({ ok: true as const, value: store.list(s, filter) })),
        read: vi.fn(async (id: DocumentId) =>
          ({ ok: true as const, value: store.read(id) })),
        create: vi.fn(async (s: DocumentScope, input: CreateDocumentInput) =>
          ({ ok: true as const, value: store.create(s, input) })),
        save: vi.fn(async (id: DocumentId, content: string, options: SaveDocumentOptions) =>
          ({ ok: true as const, value: store.save(id, content, options) })),
        history: vi.fn(async (id: DocumentId) =>
          ({ ok: true as const, value: store.history(id) })),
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

    function MainHost({ renderSlot }: PropsRenderSlots<'main'>) {
      const active = useSyncExternalStore(subscribe, () => selectedPanel)
      if (active === playbooks) return <button onClick={() => { ctx.emit('hua/documents/navigate', { scope, documentId: doc.id }) }}>Edit in Documents</button>
      return <div data-testid="main-host">{renderSlot('main', {}, { entryKey: DOCUMENTS_PANEL_ID })}</div>
    }

    await runtime.root.declare({
      main: { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
    }, MainHost)

    await runtime.mount(uiDocuments)
    expect(mountRemote).toHaveBeenCalledTimes(1)

    const prototype = HTMLDialogElement.prototype
    const original = Object.getOwnPropertyDescriptor(prototype, 'showModal')
    Object.defineProperty(prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true } })
    onTestFinished(() => {
      if (original) Object.defineProperty(prototype, 'showModal', original)
      else Reflect.deleteProperty(prototype, 'showModal')
    })

    ctx.layout.selectPanel(playbooks)
    const view = runtime.renderRoot()
    fireEvent.click(view.getByText('Edit in Documents'))
    expect(selectedPanel).toBe(DOCUMENTS_PANEL_ID)
    fireEvent.change(await view.findByDisplayValue('Hello Plate'), { target: { value: 'Keep this' } })
    act(() => { ctx.layout.selectPanel(playbooks) })
    fireEvent.click(view.getByText(en.cancel))
    expect(view.getByDisplayValue('Keep this')).toBeTruthy()
    act(() => { ctx.layout.selectPanel(playbooks) })
    fireEvent.click(view.getByText(en.saveLeave))
    fireEvent.click(await view.findByText('Edit in Documents'))
    expect(store.read(doc.id).content).toBe('Keep this')
    fireEvent.change(await view.findByDisplayValue('Keep this'), { target: { value: 'Discard this' } })
    act(() => { ctx.layout.selectPanel(playbooks) })
    fireEvent.click(view.getByText(en.discardLeave))
    expect(view.getByText('Edit in Documents')).toBeTruthy()
    expect(store.read(doc.id).version).toBe(2)
  })
})
