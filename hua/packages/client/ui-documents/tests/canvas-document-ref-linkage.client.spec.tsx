// @vitest-environment jsdom
import { useState } from 'react'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@hua/documents/remote'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { CanvasNode } from '@hua/contracts'
import {
  createFakeDocuments,
  DocumentError,
  newDocumentId,
  type CreateDocumentInput,
  type DocumentId,
  type DocumentKind,
  type DocumentScope,
  type DocumentWriteOptions,
  type SaveDocumentOptions,
} from '@hua/documents'
import { newCanvasId, newNodeId } from '@hua/ids'
import {
  DocumentRefNodeCard,
  defaultMediaUrlFor,
  isDocumentNotFoundError,
  type CanvasDocumentBridge,
  type CanvasTranslate,
} from '@hua/ui-canvas/client'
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

const CANVAS_EN: Record<string, string> = {
  agentBadge: 'Agent',
  retrySync: 'Retry',
  docRefLabel: 'Document',
  docKindScript: 'Script',
  docKindStoryboard: 'Storyboard',
  docKindText: 'Text',
  docRefStale: 'Upstream updated',
  docRefOpen: 'Open document',
  docRefLoading: 'Loading document summary…',
  docRefEmptySummary: 'Empty document',
  docRefDeletedTitle: 'Document unavailable',
  docRefDeletedHint: 'This document was deleted or moved and can no longer be opened.',
  docRefError: 'Could not load document summary.',
}

const canvasT = ((key: string) => CANVAS_EN[key] ?? key) as unknown as CanvasTranslate

function createDocTranslator(language: 'en' | 'zh' = 'en') {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaDocuments', { en, zh }), 'test: documents dictionaries')
  locale.setLocale(language)
  return locale.bind('huaDocuments')
}

function makeDocumentRefNode(documentId: DocumentId, title: string): CanvasNode {
  return {
    id: newNodeId(),
    createdBy: 'person',
    data: {
      nodeType: 'document_ref',
      title,
      documentId,
    },
    frame: { position: { x: 0, y: 0 } },
  }
}

describe('Canvas document_ref <-> @hua/ui-documents linkage', () => {
  it('opens the referenced document in @hua/ui-documents on click and updates node summary after editor save', async () => {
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

    const upstream = store.create(scope, {
      kind: 'script',
      title: 'Master Script',
      content: 'Scene 1: Dawn',
      author: 'person',
    })
    const storyboard = store.create(scope, {
      kind: 'storyboard',
      title: 'Opening Storyboard',
      content: '## Shot 1\nWide shot over the harbor.',
      author: 'person',
      basisRefs: [{ documentId: upstream.id, version: 1 }],
    })
    // Advance upstream so storyboard is stale
    store.save(upstream.id, 'Scene 1: Stormy dawn', { expectedVersion: 1, author: 'agent' })

    const deletedIds = new Set<DocumentId>()
    let selectedPanel: MainPanelId | null = null
    ctx.provide('layout', {
      selectPanel(id: MainPanelId | null) { selectedPanel = id },
    } as never)

    vi.spyOn(runtime.remote, '$mount').mockResolvedValue(async () => {})
    const remoteDocuments = {
      list: vi.fn(async (s: DocumentScope, filter?: { readonly kind?: DocumentKind }) => ({
        ok: true as const,
        value: store.list(s, filter).filter(doc => !deletedIds.has(doc.id)),
      })),
      read: vi.fn(async (id: DocumentId) => {
        if (deletedIds.has(id)) {
          return { ok: false as const, error: { code: 'HUA_DOC_NOT_FOUND', message: 'HUA_DOC_NOT_FOUND' } }
        }
        try {
          return { ok: true as const, value: store.read(id) }
        } catch (error) {
          return { ok: false as const, error: { code: 'HUA_DOC_NOT_FOUND', message: String(error) } }
        }
      }),
      create: vi.fn(async (s: DocumentScope, input: CreateDocumentInput) => ({
        ok: true as const,
        value: store.create(s, input),
      })),
      save: vi.fn(async (id: DocumentId, content: string, options: SaveDocumentOptions) => ({
        ok: true as const,
        value: store.save(id, content, options),
      })),
      history: vi.fn(async (id: DocumentId) => ({
        ok: true as const,
        value: store.history(id),
      })),
      restoreVersion: vi.fn(async (id: DocumentId, version: number, options: DocumentWriteOptions) => ({
        ok: true as const,
        value: store.restoreVersion(id, version, options),
      })),
      staleness: vi.fn(async (id: DocumentId) => {
        if (deletedIds.has(id)) {
          return { ok: false as const, error: { code: 'HUA_DOC_NOT_FOUND', message: 'HUA_DOC_NOT_FOUND' } }
        }
        return { ok: true as const, value: store.staleness(id) }
      }),
    }
    runtime.remote.provideNamespaces({
      storyAssets: { list: async () => ({ ok: true, value: [] }) },
      documents: remoteDocuments,
      canvas: {
        list: vi.fn(async () => ({
          ok: true as const,
          value: {
            items: [{ id: canvasId, title: 'Episode Canvas', createdAt: 1, updatedAt: 1 }],
            views: [],
          },
        })),
      },
    })

    // Build the same CanvasDocumentBridge wiring that @hua/ui-canvas uses over ctx
    const updateListeners = new Set<(documentId?: DocumentId) => void>()
    ctx.on('hua/documents/client-updated', ({ documentId }) => {
      for (const listener of updateListeners) listener(documentId)
    })

    const bridge: CanvasDocumentBridge = {
      readSummary: async documentId => {
        const readRes = await remoteDocuments.read(documentId)
        if (!readRes.ok) {
          if (isDocumentNotFoundError(readRes.error)) return { status: 'deleted' }
          return { status: 'error', message: readRes.error.message }
        }
        const staleRes = await remoteDocuments.staleness(documentId)
        return {
          status: 'ready',
          summary: {
            documentId: readRes.value.documentId,
            title: readRes.value.document.title,
            kind: readRes.value.document.kind,
            currentVersion: readRes.value.document.currentVersion,
            content: readRes.value.content,
            stale: staleRes.ok ? staleRes.value.stale : false,
            staleCount: staleRes.ok ? staleRes.value.changes.length : 0,
          },
        }
      },
      openDocument: ({ documentId, canvasId: targetCanvasId }) => {
        ctx.emit('hua/documents/navigate', {
          documentId,
          ...(targetCanvasId ? { scope: { kind: 'canvas', id: targetCanvasId } } : {}),
        })
        return true
      },
      subscribeUpdated: listener => {
        updateListeners.add(listener)
        return () => { updateListeners.delete(listener) }
      },
    }

    const docRefNode = makeDocumentRefNode(storyboard.id, 'Opening Storyboard')

    function CombinedHost({ renderSlot }: PropsRenderSlots<'main'>) {
      return (
        <div>
          <section data-testid="canvas-host">
            <DocumentRefNodeCard
              id={docRefNode.id}
              node={docRefNode}
              selected={false}
              urlFor={defaultMediaUrlFor}
              t={canvasT}
              documents={bridge}
              canvasId={canvasId}
            />
          </section>
          <section data-testid="documents-host">
            {renderSlot('main', {}, { entryKey: DOCUMENTS_PANEL_ID })}
          </section>
        </div>
      )
    }

    await runtime.root.declare({
      main: { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
    }, CombinedHost)

    await runtime.mount(uiDocuments)
    runtime.renderRoot()

    // 1. Canvas document_ref card displays title, kind, version, staleness badge, and summary
    await waitFor(() => {
      expect(screen.getByTestId('doc-ref-title').textContent).toBe('Opening Storyboard')
      expect(screen.getByTestId('doc-ref-version').textContent).toBe('v1')
      expect(screen.getByTestId('doc-ref-kind').textContent).toBe('Storyboard')
      expect(screen.getByTestId('doc-ref-stale-badge').textContent).toBe('Upstream updated (1)')
      expect(screen.getByTestId('doc-ref-summary').textContent).toBe('Shot 1 Wide shot over the harbor.')
    })

    // 2. Clicking "Open document" switches panel to hua-documents and opens Opening Storyboard in the editor
    fireEvent.click(screen.getByTestId('doc-ref-open-button'))
    expect(selectedPanel).toBe(DOCUMENTS_PANEL_ID)

    await waitFor(() => {
      const editor = screen.getByLabelText<HTMLTextAreaElement>(en.editorAriaLabel)
      expect(editor.value).toBe('## Shot 1\nWide shot over the harbor.')
      expect(screen.getByTestId('document-version-badge').textContent).toBe('v1')
    })

    // 3. Edit and save in @hua/ui-documents -> canvas document_ref card updates version & summary live
    fireEvent.change(screen.getByLabelText(en.editorAriaLabel), {
      target: { value: '## Shot 1\nClose-up on rain-soaked lantern.' },
    })
    fireEvent.click(screen.getByRole('button', { name: en.saveButton }))

    await waitFor(() => {
      expect(screen.getByTestId('document-version-badge').textContent).toBe('v2')
      expect(screen.getByTestId('doc-ref-version').textContent).toBe('v2')
      expect(screen.getByTestId('doc-ref-summary').textContent).toBe('Shot 1 Close up on rain soaked lantern.')
    })

    // 4. Document deleted behind the scenes -> canvas card transitions gracefully to deleted notice
    deletedIds.add(storyboard.id)
    await act(async () => {
      ctx.emit('hua/documents/client-updated', { documentId: storyboard.id, version: 2 })
    })

    await waitFor(() => {
      expect(screen.getByTestId('doc-ref-deleted')).toBeTruthy()
      expect(screen.getByTestId<HTMLButtonElement>('doc-ref-open-button').disabled).toBe(true)
    })
  })

  it('queues navigation before DocumentsWorkspace mounts and shows graceful error when navigated document was deleted', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const { ctx } = runtime

    const locale = new LocaleRuntime(ctx)
    locale.setLocale('zh')
    ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)

    const canvasId = newCanvasId()
    const missingDocId = newDocumentId()
    const scope: DocumentScope = { kind: 'canvas', id: canvasId }
    const store = createFakeDocuments()
    store.create(scope, { kind: 'text', title: '现有笔记', content: '内容', author: 'person' })

    let selectedPanel: MainPanelId | null = null
    ctx.provide('layout', {
      selectPanel(id: MainPanelId | null) { selectedPanel = id },
    } as never)

    vi.spyOn(runtime.remote, '$mount').mockResolvedValue(async () => {})
    runtime.remote.provideNamespaces({
      storyAssets: { list: async () => ({ ok: true, value: [] }) },
      documents: {
        list: vi.fn(async (s: DocumentScope, filter?: { readonly kind?: DocumentKind }) => ({
          ok: true as const,
          value: store.list(s, filter),
        })),
        read: vi.fn(async (id: DocumentId) => {
          if (id === missingDocId) {
            return { ok: false as const, error: { code: 'HUA_DOC_NOT_FOUND', message: 'HUA_DOC_NOT_FOUND' } }
          }
          return { ok: true as const, value: store.read(id) }
        }),
        create: vi.fn(async (s: DocumentScope, input: CreateDocumentInput) => ({
          ok: true as const,
          value: store.create(s, input),
        })),
        save: vi.fn(async (id: DocumentId, content: string, options: SaveDocumentOptions) => ({
          ok: true as const,
          value: store.save(id, content, options),
        })),
        staleness: vi.fn(async () => ({
          ok: false as const,
          error: { code: 'HUA_DOC_NOT_FOUND', message: 'HUA_DOC_NOT_FOUND' },
        })),
      },
      canvas: {
        list: vi.fn(async () => ({
          ok: true as const,
          value: {
            items: [{ id: canvasId, title: '画布一', createdAt: 1, updatedAt: 1 }],
            views: [],
          },
        })),
      },
    })

    let openDeferredPanel: (() => void) | undefined

    function DeferredMainHost({ renderSlot }: PropsRenderSlots<'main'>) {
      const [mounted, setMounted] = useState(false)
      openDeferredPanel = () => { setMounted(true) }
      return (
        <div>
          {mounted ? renderSlot('main', {}, { entryKey: DOCUMENTS_PANEL_ID }) : null}
        </div>
      )
    }

    await runtime.root.declare({
      main: { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
    }, DeferredMainHost)

    await runtime.mount(uiDocuments)
    runtime.renderRoot()

    // Emit navigation BEFORE DocumentsWorkspace is mounted
    ctx.emit('hua/documents/navigate', { documentId: missingDocId, scope })
    expect(selectedPanel).toBe(DOCUMENTS_PANEL_ID)

    // Mount DocumentsWorkspace now; queued navigation should keep missingDocId selected and display HUA_DOC_NOT_FOUND
    act(() => { openDeferredPanel?.() })

    await waitFor(() => {
      expect(screen.getByTestId('documents-editor-error')).toBeTruthy()
      expect(screen.getByText(zh.errorNotFound)).toBeTruthy()
    })
  })
})

describe('DocumentsWorkspace empty, loading, and error state acceptance', () => {
  it('covers editor loading, editor error + retry, filtered empty, and zh/en copy', async () => {
    const t = createDocTranslator('zh')
    const canvas: DocumentCanvasSummary = { id: newCanvasId(), title: '主画布' }
    const scope: DocumentScope = { kind: 'canvas', id: canvas.id }
    const store = createFakeDocuments()
    const doc = store.create(scope, { kind: 'script', title: '第一集剧本', content: '场次一', author: 'person' })

    let resolveRead: (() => void) | undefined
    let failRead = true
    const actions: DocumentsActions = {
      listCanvases: vi.fn(async () => [canvas]),
      listDocuments: vi.fn(async (s: DocumentScope, filter?: { readonly kind?: DocumentKind }) => store.list(s, filter)),
      readDocument: vi.fn(async (id: DocumentId) => {
        if (resolveRead === undefined && failRead) {
          await new Promise<void>(resolve => { resolveRead = resolve })
        }
        if (failRead) throw new DocumentError('HUA_DOC_STORAGE_FAILED')
        return store.read(id)
      }),
      createDocument: vi.fn(async (s: DocumentScope, input: CreateDocumentInput) => store.create(s, input)),
      saveDocument: vi.fn(async (id: DocumentId, content: string, options: SaveDocumentOptions) => store.save(id, content, options)),
      staleness: vi.fn(async (id: DocumentId) => store.staleness(id)),
    }

    render(<DocumentsWorkspace actions={actions} queryClient={createDocumentsQueryClient()} t={t} />)

    await waitFor(() => {
      expect(screen.getByText('第一集剧本')).toBeTruthy()
      expect(screen.getByTestId('documents-empty-selection')).toBeTruthy()
    })

    // Filtered empty state
    fireEvent.change(screen.getByPlaceholderText(zh.searchPlaceholder), { target: { value: '不存在的关键词' } })
    await waitFor(() => {
      expect(screen.getByTestId('documents-list-empty')).toBeTruthy()
      expect(screen.getByText(zh.emptyFilteredTitle)).toBeTruthy()
    })
    fireEvent.change(screen.getByPlaceholderText(zh.searchPlaceholder), { target: { value: '' } })

    // Editor loading state
    fireEvent.click(screen.getByText('第一集剧本'))
    await waitFor(() => {
      expect(screen.getByTestId('documents-editor-loading')).toBeTruthy()
      expect(screen.getByText(zh.loadingDocument)).toBeTruthy()
    })

    // Editor error state + retry recovery
    await act(async () => { resolveRead?.() })
    await waitFor(() => {
      expect(screen.getByTestId('documents-editor-error')).toBeTruthy()
      expect(screen.getByText(zh.errorStorage)).toBeTruthy()
    })

    failRead = false
    fireEvent.click(screen.getByRole('button', { name: zh.retry }))
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLTextAreaElement>(zh.editorAriaLabel).value).toBe('场次一')
      expect(screen.getByTestId('document-version-badge').textContent).toBe('v1')
    })
    expect(doc.id).toBeTruthy()
  })
})
