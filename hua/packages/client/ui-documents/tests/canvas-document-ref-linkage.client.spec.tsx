// @vitest-environment jsdom
import type {} from '@hua/documents/remote'
import { WRITING_SCOPE } from '@hua/documents/types'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { CanvasNode } from '@hua/contracts'
import {
  createFakeDocuments,
  newDocumentId,
  type CreateDocumentInput,
  type DocumentId,
  type DocumentKind,
  type DocumentScope,
  type DocumentWriteOptions,
  type SaveDocumentOptions,
} from '@hua/documents'
import { newCanvasId, newNodeId, newProjectId } from '@hua/ids'
import {
  DocumentRefNodeCard,
  defaultMediaUrlFor,
  isDocumentNotFoundError,
  type CanvasDocumentBridge,
  type CanvasTranslate,
} from '@hua/ui-canvas/client'
import * as uiDocuments from '../src/client/index.ts'
import {
  en,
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
    const otherCanvasId = newCanvasId()
    const available = [canvasId, otherCanvasId]
    const projectId = newProjectId()
    const scope: DocumentScope = { kind: 'project', id: projectId }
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
    const navigate = vi.fn()
    ctx.on('hua/canvas/navigate', navigate)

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
            items: available.map(id => ({ id, projectId, sessionId: SessionId(`canvas-${id}`), title: 'Episode Canvas', createdAt: 1, updatedAt: 1 })),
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
      openDocument: async target => await ctx.bail('hua/documents/navigate', target) ?? false,
      subscribeUpdated: listener => {
        updateListeners.add(listener)
        return () => { updateListeners.delete(listener) }
      },
    }

    const docRefNode = makeDocumentRefNode(storyboard.id, 'Opening Storyboard')

    function CombinedHost({ renderSlot }: PropsRenderSlots<'shell.overlay'>) {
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
            {renderSlot('shell.overlay', {})}
          </section>
        </div>
      )
    }

    await runtime.root.declare({
      'shell.overlay': { kind: 'list', scope: 'root' },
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

    const source = store.create(WRITING_SCOPE, { kind: 'text', title: 'Source', content: 'Story', author: 'person' })
    const link = { documentId: source.id, version: 1 }
    expect(await ctx.bail('hua/documents/navigate', link)).toBe(false)
    const locate = vi.fn(async () => true)
    ctx.on('hua/documents/locate-writing', locate)
    await act(async () => { expect(await ctx.bail('hua/documents/navigate', link)).toBe(true) })
    expect(locate).toHaveBeenCalledWith({ documentId: source.id })
    expect(screen.queryByTestId('document-editor-dialog')).toBeNull()

    expect(await ctx.bail('hua/documents/navigate', { documentId: newDocumentId() })).toBe(false)
    expect(await ctx.bail('hua/documents/navigate', { documentId: storyboard.id })).toBe(false)
    expect(await ctx.bail('hua/documents/navigate', { documentId: storyboard.id, canvasId: newCanvasId() })).toBe(false)
    const invalidVersionTarget: uiDocuments.DocumentNavigateTarget = { documentId: storyboard.id, canvasId, version: 0 }
    expect(await ctx.bail('hua/documents/navigate', invalidVersionTarget)).toBe(false)
    available.pop()
    const deleted: uiDocuments.DocumentNavigateTarget = { documentId: storyboard.id, sessionId: SessionId(`canvas-${otherCanvasId}`) }
    expect(await ctx.bail('hua/documents/navigate', deleted)).toBe(false)
    expect(await ctx.bail('hua/documents/navigate', { ...deleted, canvasId: otherCanvasId })).toBe(false)
    available.push(otherCanvasId)
    expect(navigate).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByTestId('doc-ref-open-button'))
    await waitFor(() => { expect(navigate).toHaveBeenCalledWith({ canvasId }) })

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

})
