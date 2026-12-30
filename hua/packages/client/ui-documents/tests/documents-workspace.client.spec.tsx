// @vitest-environment jsdom
import type { PlateEditor } from 'platejs/react'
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
import { newCanvasId, newProjectId } from '@hua/ids'
import { WRITING_SCOPE } from '@hua/documents/types'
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

vi.mock('platejs/react', async importOriginal => {
  const actual = await importOriginal<typeof import('platejs/react')>()
  return { ...actual, usePlateEditor: vi.fn(actual.usePlateEditor) }
})

// Contents each mocked editor instance mounted with, and a switch that makes its render throw.
const editorProbe = vi.hoisted(() => ({ mounted: [] as string[], crash: false }))

// Mock Plate editor content surface in jsdom where contentEditable selection APIs are limited,
// while still exercising DocumentPlateEditor's real markdown state flow via controlled textarea.
vi.mock('../src/client/editor/DocumentPlateEditor.tsx', async () => {
  const { useState } = await import('react')
  return { DocumentPlateEditor: ({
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
  }) => {
    useState(() => editorProbe.mounted.push(content))
    if (editorProbe.crash) throw new Error('editor render failed')
    return (
      <div data-testid="document-plate-editor" data-format={format}>
        <div role="toolbar" aria-label={labels.formatting} />
        <textarea
          aria-label={ariaLabel}
          placeholder={placeholder}
          value={content}
          onChange={event => { onChange?.(event.target.value) }}
        />
      </div>
    )
  } }
})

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

describe('DocumentsWorkspace render safety', () => {
  async function renderWithTwoDocuments(t = createTranslator('en')) {
    const canvas = { id: newCanvasId(), title: 'Canvas' }
    const scope: DocumentScope = { kind: 'canvas', id: canvas.id }
    const { store, actions, saveDocument } = createFakeActions([canvas])
    store.create(scope, { kind: 'text', title: 'First', content: 'first body', author: 'person' })
    store.create(scope, { kind: 'text', title: 'Second', content: 'second body', author: 'person' })
    editorProbe.mounted.length = 0
    render(<DocumentsWorkspace actions={actions} queryClient={createDocumentsQueryClient()} t={t} />)
    return saveDocument
  }

  async function open(title: string) {
    const list = await screen.findByTestId('documents-list')
    fireEvent.click(await within(list).findByRole('button', { name: new RegExp(title) }))
  }

  it('prevents page saving and writes only the changed document once per key press', async () => {
    const save = await renderWithTwoDocuments()
    await open('First')
    const editor = await screen.findByLabelText(en.editorAriaLabel)
    const shortcut = { key: 's', metaKey: true }
    expect(fireEvent.keyDown(editor, shortcut)).toBe(false)
    fireEvent.change(editor, { target: { value: 'updated' } })
    expect(fireEvent.keyDown(editor, { ...shortcut, altKey: true })).toBe(true)
    expect(fireEvent.keyDown(editor, { ...shortcut, repeat: true })).toBe(false)
    expect(fireEvent.keyDown(editor, shortcut)).toBe(false)
    await waitFor(() => { expect(screen.getByTestId('document-version-badge').textContent).toBe('v2') })
    expect(save).toHaveBeenCalledOnce()
    expect(save).toHaveBeenCalledWith(expect.anything(), 'updated', { expectedVersion: 1, author: 'person' })
  })

  /** Silence and capture the diagnostics React and the boundary print for an intended crash. */
  function captureConsoleErrors() {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => {
      editorProbe.crash = false
      spy.mockRestore()
    })
    return spy
  }

  it('从文字创作切到工作区前确认未保存的修改，工作区选项只列出真实工作区', async () => {
    const projectId = newProjectId()
    const { store, actions } = createFakeActions([])
    const original = store.create(WRITING_SCOPE, { kind: 'text', title: 'Original', content: 'draft', author: 'person' })
    store.create({ kind: 'project', id: projectId }, { kind: 'storyboard', title: 'Shots', content: 'scene', author: 'person' })
    render(<DocumentsWorkspace actions={{ ...actions,
      directory: async () => ({ items: [], views: [], workspaces: [{ projectId, title: 'Film', registered: true }] }),
      onNavigate(listener) {
        listener({ scope: WRITING_SCOPE })
        return () => {}
      },
    }} queryClient={createDocumentsQueryClient()} t={createTranslator('en')} />)
    await open('Original')
    const picker = screen.getByLabelText<HTMLSelectElement>(en.scopeLabel)
    expect([...picker.options].filter(option => !option.disabled).map(option => option.label)).toEqual(['Film'])
    expect(screen.queryByRole('tab', { name: en.kindStoryboard })).toBeNull()
    fireEvent.change(await screen.findByDisplayValue('draft'), { target: { value: 'revised' } })
    const switchToFilm = () => fireEvent.change(picker, { target: { value: 'project:' + projectId } })
    switchToFilm()
    fireEvent.click(within(await screen.findByRole('dialog')).getByText(en.cancel))
    expect(screen.getByDisplayValue('revised')).toBeTruthy()
    switchToFilm()
    fireEvent.click(within(await screen.findByRole('dialog')).getByText(en.saveLeave))
    await open('Shots')
    expect(await screen.findByDisplayValue('scene')).toBeTruthy()
    expect(store.read(original.id).content).toBe('revised')
  })

  it('opens the writing canvas list even when another canvas is first', async () => {
    const canvas = { id: newCanvasId(), title: 'Writing' }
    const scope: DocumentScope = { kind: 'canvas', id: canvas.id }
    const { store, actions } = createFakeActions([{ id: newCanvasId(), title: 'Other' }, canvas])
    const doc = store.create(scope, { kind: 'text', title: 'Existing', content: 'original', author: 'person' })
    render(<DocumentsWorkspace actions={{ ...actions, onNavigate(listener) {
      listener({ scope })
      return () => {}
    } }} queryClient={createDocumentsQueryClient()} t={createTranslator('en')} />)
    await open('Existing')
    await screen.findByDisplayValue('original')
    expect(store.read(doc.id).content).toBe('original')
  })

  it('opens and creates project documents while keeping canvas documents separate', async () => {
    const other = { id: newCanvasId(), title: 'Other' }
    const canvas = { id: newCanvasId(), projectId: newProjectId(), title: 'Writing' }
    const scope = { kind: 'project', id: canvas.projectId } as const
    const { store, actions } = createFakeActions([other, canvas, { ...canvas, id: newCanvasId(), title: 'Sibling' }])
    store.create(scope, { kind: 'text', title: 'Existing', content: 'project body', author: 'person' })
    store.create({ kind: 'canvas', id: canvas.id }, {
      kind: 'text', title: 'Legacy', content: 'canvas body', author: 'person',
    })
    render(<DocumentsWorkspace actions={{ ...actions, onNavigate(listener) {
      listener({ scope })
      return () => {}
    } }} queryClient={createDocumentsQueryClient()} t={createTranslator('en')} />)
    await open('Existing')
    await screen.findByDisplayValue('project body')
    const picker = screen.getByLabelText<HTMLSelectElement>(en.scopeLabel)
    expect(picker.value).toBe(`project:${scope.id}`)
    expect(picker.options).toHaveLength(4)
    fireEvent.click(screen.getByRole('button', { name: en.newDocument }))
    const modal = within(screen.getByTestId('create-document-modal'))
    fireEvent.change(modal.getByLabelText(en.createTitleLabel), { target: { value: 'New draft' } })
    fireEvent.change(modal.getByLabelText(en.createContentLabel), { target: { value: 'draft body' } })
    fireEvent.click(modal.getByRole('button', { name: en.createSubmit }))
    await screen.findByDisplayValue('draft body')
    expect(store.list(scope).map(doc => doc.title).sort()).toEqual(['Existing', 'New draft'])
    expect(store.list({ kind: 'canvas', id: other.id })).toEqual([])
    fireEvent.change(picker, { target: { value: `canvas:${canvas.id}` } })
    await open('Legacy')
    await screen.findByDisplayValue('canvas body')
    fireEvent.change(picker, { target: { value: `project:${scope.id}` } })
    await open('Existing')
    await screen.findByDisplayValue('project body')
  })

  it('mounts each editor with its own document content, never an empty or previous draft', async () => {
    await renderWithTwoDocuments()
    await open('First')
    await screen.findByDisplayValue('first body')
    await open('Second')
    await screen.findByDisplayValue('second body')
    expect(editorProbe.mounted).toEqual(['first body', 'second body'])
  })

  it('shows an editor-pane error with retry when the editor render throws, keeping the list', async () => {
    const consoleError = captureConsoleErrors()
    await renderWithTwoDocuments()
    editorProbe.crash = true
    await open('First')

    const failure = await screen.findByTestId('documents-render-error-editor')
    expect(failure.textContent).toContain(en.errorRender)
    expect(screen.getByTestId('documents-list')).toBeTruthy()
    expect(consoleError).toHaveBeenCalledWith(
      'hua-ui-documents: editor render failed', expect.any(Error), expect.any(String),
    )

    editorProbe.crash = false
    fireEvent.click(within(failure).getByRole('button', { name: en.retry }))
    expect(await screen.findByDisplayValue('first body')).toBeTruthy()
  })

  it('clears the editor-pane error when another document is selected', async () => {
    captureConsoleErrors()
    await renderWithTwoDocuments()
    editorProbe.crash = true
    await open('First')
    await screen.findByTestId('documents-render-error-editor')

    editorProbe.crash = false
    await open('Second')
    expect(await screen.findByDisplayValue('second body')).toBeTruthy()
    expect(screen.queryByTestId('documents-render-error-editor')).toBeNull()
  })

  it('shows a panel error with retry instead of a blank panel when the workspace render throws', async () => {
    captureConsoleErrors()
    const translate = createTranslator('en')
    let crash = true
    await renderWithTwoDocuments((key, params) => {
      if (crash && key === 'boardTitle') throw new Error('workspace render failed')
      return translate(key, params)
    })

    const failure = screen.getByTestId('documents-render-error-workspace')
    crash = false
    fireEvent.click(within(failure).getByRole('button', { name: en.retry }))
    expect(await screen.findByTestId('documents-workspace')).toBeTruthy()
    await open('First')
    expect(await screen.findByDisplayValue('first body')).toBeTruthy()
  })
})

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

  it.each([['旧港', '旧港口'], ['场景1', '场景10'], ['Bob', 'Bobby']])(
    'keeps Plate mounted while typing past @%s to bind @%s',
    async (short, long) => {
      const real = await vi.importActual<typeof import('../src/client/editor/DocumentPlateEditor.tsx')>(
        '../src/client/editor/DocumentPlateEditor.tsx',
      )
      const component = await import('../src/client/editor/DocumentPlateEditor.tsx')
      const renderEditor = vi.spyOn(component, 'DocumentPlateEditor').mockImplementation(real.DocumentPlateEditor)
      const plate = vi.mocked((await import('platejs/react')).usePlateEditor)
      onTestFinished(() => {
        plate.mockClear()
        renderEditor.mockRestore()
      })
      const canvas = { id: newCanvasId(), title: 'Studio' }
      const { store, actions, saveDocument } = createFakeActions([canvas])
      store.create({ kind: 'canvas', id: canvas.id }, { kind: 'storyboard', title: 'Opening', content: '@scene_1', author: 'person' })
      render(<DocumentsWorkspace actions={{ ...actions, listPromptAssets: async () => [
        { name: short, refKey: 'scene_1', type: 'scene' },
        { name: long, refKey: 'scene_2', type: 'scene' },
      ] }} queryClient={createDocumentsQueryClient()} t={createTranslator('en')} />)
      fireEvent.click(await screen.findByText('Opening'))
      await screen.findByText('@「' + short + '」')
      const shell = screen.getByTestId('document-plate-editor')
      const result = plate.mock.results.at(-1)
      if (result?.type !== 'return' || !result.value) throw new Error('Plate editor missing')
      const editor: PlateEditor = result.value
      let typed = ''
      for (const char of '@' + long) {
        await act(async () => {
          if (!typed) editor.tf.select([])
          editor.tf.insertText(char)
        })
        typed += char
        expect(screen.getByTestId('document-plate-editor')).toBe(shell)
        expect(plate.mock.results.at(-1)?.value).toBe(editor)
        expect(screen.getByText(typed)).toBeTruthy()
      }
      fireEvent.click(screen.getByRole('button', { name: en.saveButton }))
      await waitFor(() => { expect(saveDocument).toHaveBeenCalledWith(expect.anything(), '@scene_2', expect.anything()) })
    },
  )

  it('shows named storyboard references and saves stable keys', async () => {
    const t = createTranslator('en')
    const canvas = { id: newCanvasId(), title: 'Studio' }
    const { store, actions, saveDocument } = createFakeActions([canvas])
    store.create({ kind: 'canvas', id: canvas.id }, { kind: 'storyboard', title: 'Opening', content: '@scene_1口岸', author: 'person' })
    render(<DocumentsWorkspace actions={{ ...actions, listPromptAssets: async () => [
      { name: '旧港', refKey: 'scene_1', type: 'scene' },
      { name: '旧港口', refKey: 'scene_2', type: 'scene' },
    ] }} queryClient={createDocumentsQueryClient()} t={t} />)
    fireEvent.click(await screen.findByText('Opening'))
    const editor = await screen.findByDisplayValue('@「旧港」口岸')
    fireEvent.change(editor, { target: { value: '@「旧港」口岸。' } })
    fireEvent.click(screen.getByRole('button', { name: en.saveButton }))
    await waitFor(() => { expect(saveDocument).toHaveBeenCalledWith(expect.anything(), '@scene_1口岸。', expect.anything()) })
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
    expect(document.activeElement).toBe(within(modal).getByLabelText(en.createTitleLabel))

    fireEvent.change(within(modal).getByLabelText(en.createTitleLabel), { target: { value: 'Director Memo' } })
    fireEvent.click(within(modal).getByLabelText(en.createKindLabel, { exact: false }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.kindText }))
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
    const doc = store.create(scope, { kind: 'storyboard', title: 'Plugin Board', content: '@scene_1', author: 'person' })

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
      storyAssets: { list: async () => ({ ok: true, value: [{ name: '旧港口', refKey: 'scene_1', type: 'scene' }] }) },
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
    fireEvent.change(await view.findByDisplayValue('@旧港口'), { target: { value: 'Keep this @旧港口' } })
    act(() => { ctx.layout.selectPanel(playbooks) })
    fireEvent.click(view.getByText(en.cancel))
    expect(view.getByDisplayValue('Keep this @旧港口')).toBeTruthy()
    act(() => { ctx.layout.selectPanel(playbooks) })
    fireEvent.click(view.getByText(en.saveLeave))
    fireEvent.click(await view.findByText('Edit in Documents'))
    expect(store.read(doc.id).content).toBe('Keep this @scene_1')
    fireEvent.change(await view.findByDisplayValue('Keep this @旧港口'), { target: { value: 'Discard this' } })
    act(() => { ctx.layout.selectPanel(playbooks) })
    fireEvent.click(view.getByText(en.discardLeave))
    expect(view.getByText('Edit in Documents')).toBeTruthy()
    expect(store.read(doc.id).version).toBe(2)
  })
})
