// @vitest-environment jsdom
import type { PlateEditor } from 'platejs/react'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  createFakeDocuments,
  type DocumentId,
  type DocumentKind,
  type DocumentScope,
  type SaveDocumentOptions,
} from '@hua/documents'
import { newCanvasId } from '@hua/ids'
import { WRITING_SCOPE } from '@hua/documents/types'
import {
  createDocumentsQueryClient,
  DocumentEditor,
  en,
  zh,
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
    readOnly,
  }: {
    ariaLabel: string
    content: string
    format: 'protocol' | 'free'
    labels: { formatting: string }
    onChange?: (next: string) => void
    placeholder?: string
    readOnly?: boolean
  }) => {
    useState(() => editorProbe.mounted.push(content))
    if (editorProbe.crash) throw new Error('editor render failed')
    return (
      <div data-testid="document-plate-editor" data-format={format}>
        <div role="toolbar" aria-label={labels.formatting} />
        <textarea
          aria-label={ariaLabel}
          readOnly={readOnly}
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

function createFakeActions() {
  const store = createFakeDocuments()
  const saveDocument = vi.fn(async (id: DocumentId, content: string, options: SaveDocumentOptions) =>
    store.save(id, content, options))
  const actions: DocumentsActions = {
    listDocuments: vi.fn(async (scope: DocumentScope, filter?: { readonly kind?: DocumentKind }) => store.list(scope, filter)),
    readDocument: vi.fn(async (id: DocumentId) => store.read(id)),
    saveDocument,
    history: vi.fn(async (id: DocumentId) => store.history(id)),
    staleness: vi.fn(async (id: DocumentId) => store.staleness(id)),
  }
  return { store, actions, saveDocument }
}

describe('Document editor', () => {
  function renderDocument() {
    const { store, actions, saveDocument } = createFakeActions()
    const doc = store.create(WRITING_SCOPE, { kind: 'text', title: 'First', content: 'first body', author: 'person' })
    const close = vi.fn()
    render(<DocumentEditor documentId={doc.id} onClose={close} actions={actions} queryClient={createDocumentsQueryClient()} t={createTranslator()} />)
    return { saveDocument, close }
  }

  it('opens a recorded version read-only and switches to the current editable draft', async () => {
    const { store, actions } = createFakeActions()
    const doc = store.create(WRITING_SCOPE, { kind: 'text', title: 'Notes', content: 'recorded', author: 'person' })
    store.save(doc.id, 'current', { expectedVersion: 1, author: 'person' })
    render(<DocumentEditor documentId={doc.id} previous={store.read(doc.id, { version: 1 })} onClose={vi.fn()}
      actions={actions} queryClient={createDocumentsQueryClient()} t={createTranslator()} />)
    expect((await screen.findByDisplayValue<HTMLTextAreaElement>('recorded')).readOnly).toBe(true)
    expect(screen.getByTestId('document-version-badge').textContent).toBe('v1')
    fireEvent.click(screen.getByRole('button', { name: en.showLatest }))
    expect((await screen.findByDisplayValue<HTMLTextAreaElement>('current')).readOnly).toBe(false)
    expect(screen.getByTestId('document-version-badge').textContent).toBe('v2')
  })

  it('keeps a dirty draft until discard is confirmed', async () => {
    const { close, saveDocument } = renderDocument()
    const editor = await screen.findByDisplayValue('first body')
    fireEvent.change(editor, { target: { value: 'my draft' } })
    const dismiss = screen.getByRole('button', { name: en.kitClose })
    fireEvent.click(dismiss)
    expect(close).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(en.kitDiscardKeep))
    expect(screen.getByDisplayValue('my draft')).toBeTruthy()
    fireEvent.click(dismiss)
    fireEvent.click(screen.getByText(en.kitDiscardConfirm))
    expect(close).toHaveBeenCalledOnce()
    expect(saveDocument).not.toHaveBeenCalled()
  })

  it('prevents page saving and writes only the changed document once per key press', async () => {
    const { saveDocument: save } = renderDocument()
    const editor = await screen.findByDisplayValue('first body')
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

  it('shows an editor-pane error with retry when the editor render throws, keeping the dialog', async () => {
    const consoleError = captureConsoleErrors()
    editorProbe.crash = true
    renderDocument()

    const failure = await screen.findByTestId('documents-render-error-editor')
    expect(failure.textContent).toContain(en.errorRender)
    expect(screen.getByTestId('document-editor-dialog')).toBeTruthy()
    expect(consoleError).toHaveBeenCalledWith(
      'hua-ui-documents: editor render failed', expect.any(Error), expect.any(String),
    )

    editorProbe.crash = false
    fireEvent.click(within(failure).getByRole('button', { name: en.retry }))
    expect(await screen.findByDisplayValue('first body')).toBeTruthy()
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
      const { store, actions, saveDocument } = createFakeActions()
      const doc = store.create({ kind: 'canvas', id: canvas.id }, { kind: 'storyboard', title: 'Opening', content: '@scene_1', author: 'person' })
      render(<DocumentEditor documentId={doc.id} onClose={vi.fn()} actions={{ ...actions, listPromptAssets: async () => [
        { name: short, refKey: 'scene_1', type: 'scene' },
        { name: long, refKey: 'scene_2', type: 'scene' },
      ] }} queryClient={createDocumentsQueryClient()} t={createTranslator('en')} />)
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
    const { store, actions, saveDocument } = createFakeActions()
    const doc = store.create({ kind: 'canvas', id: canvas.id }, { kind: 'storyboard', title: 'Opening', content: '@scene_1口岸', author: 'person' })
    render(<DocumentEditor documentId={doc.id} onClose={vi.fn()} actions={{ ...actions, listPromptAssets: async () => [
      { name: '旧港', refKey: 'scene_1', type: 'scene' },
      { name: '旧港口', refKey: 'scene_2', type: 'scene' },
    ] }} queryClient={createDocumentsQueryClient()} t={t} />)
    const editor = await screen.findByDisplayValue('@「旧港」口岸')
    fireEvent.change(editor, { target: { value: '@「旧港」口岸。' } })
    fireEvent.click(screen.getByRole('button', { name: en.saveButton }))
    await waitFor(() => { expect(saveDocument).toHaveBeenCalledWith(expect.anything(), '@scene_1口岸。', expect.anything()) })
  })

  it('opens conflict comparison dialog on HUA_DOC_VERSION_CONFLICT and supports refresh and save-as-new-version', async () => {
    const t = createTranslator('en')
    const canvas = { id: newCanvasId(), title: 'Conflict Canvas' }
    const scope: DocumentScope = { kind: 'canvas', id: canvas.id }
    const { store, actions } = createFakeActions()

    const doc = store.create(scope, {
      kind: 'script',
      title: 'Episode 2',
      content: 'Line 1\nOriginal line 2',
      author: 'person',
    })

    render(<DocumentEditor documentId={doc.id} onClose={vi.fn()} actions={actions} queryClient={createDocumentsQueryClient()} t={t} />)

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
    const { store, actions } = createFakeActions()

    const upstream = store.create(scope, { kind: 'script', title: '总剧本', content: 'v1', author: 'person' })
    const doc = store.create(scope, {
      kind: 'storyboard',
      title: '分镜稿',
      content: '镜头一',
      author: 'person',
      basisRefs: [{ documentId: upstream.id, version: 1 }],
    })
    store.save(upstream.id, 'v2', { expectedVersion: 1, author: 'agent' })

    render(<DocumentEditor documentId={doc.id} onClose={vi.fn()} actions={actions} queryClient={createDocumentsQueryClient()} t={t} />)

    await waitFor(() => {
      expect(screen.getByTestId('document-staleness-banner')).toBeTruthy()
    })
  })
})
