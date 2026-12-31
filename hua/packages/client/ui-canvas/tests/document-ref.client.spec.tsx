// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CanvasNode } from '@hua/contracts'
import { DocumentError, newDocumentId, type DocumentId } from '@hua/documents'
import { newCanvasId, newNodeId } from '@hua/ids'
import {
  DocumentRefNodeCard,
  defaultMediaUrlFor,
  documentRefNodeDefinition,
  isDocumentNotFoundError,
  summarizeDocumentContent,
  type CanvasDocumentBridge,
  type CanvasTranslate,
  type DocumentRefLoadResult,
} from '../src/client/index.ts'

afterEach(cleanup)

const EN_DICT = {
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
  docRefUnavailable: 'This content is unavailable.',
  docRefDeletedTitle: 'Document unavailable',
  docRefDeletedHint: 'This document was deleted or moved and can no longer be opened.',
  docRefError: 'Could not load document summary.',
} as const

const t = ((key: string) => EN_DICT[key as keyof typeof EN_DICT] ?? key) as unknown as CanvasTranslate

function makeDocumentRefNode(documentId: DocumentId, title = 'Pilot Script'): CanvasNode {
  return {
    id: newNodeId(),
    createdBy: 'person',
    data: {
      nodeType: 'document_ref',
      title,
      documentId,
    },
    frame: {
      position: { x: 40, y: 60 },
    },
  }
}

describe('document_ref pure helpers', () => {
  it('strips markdown formatting and truncates long document summaries', () => {
    expect(summarizeDocumentContent('# Scene 1\n\n> **Rain** falls on `neon` streets.')).toBe('Scene 1 Rain falls on neon streets.')
    expect(summarizeDocumentContent('   \n#   \n  ')).toBe('')
    const long = 'A'.repeat(160)
    const truncated = summarizeDocumentContent(long, 40)
    expect(truncated.length).toBe(40)
    expect(truncated.endsWith('…')).toBe(true)
  })

  it('classifies HUA_DOC_NOT_FOUND errors reliably', () => {
    expect(isDocumentNotFoundError(new DocumentError('HUA_DOC_NOT_FOUND'))).toBe(true)
    expect(isDocumentNotFoundError({ code: 'HUA_DOC_NOT_FOUND' })).toBe(true)
    expect(isDocumentNotFoundError(new Error('Remote failed: HUA_DOC_NOT_FOUND'))).toBe(true)
    expect(isDocumentNotFoundError(new DocumentError('HUA_DOC_STORAGE_FAILED'))).toBe(false)
    expect(isDocumentNotFoundError(new Error('Network timeout'))).toBe(false)
  })

  it('declares documentRefNodeDefinition with right-side output handle', () => {
    const node = makeDocumentRefNode(newDocumentId())
    expect(documentRefNodeDefinition.type).toBe('document_ref')
    expect(documentRefNodeDefinition.defaultSize).toEqual({ w: 420, h: 180 })
    expect(documentRefNodeDefinition.handles(node)).toEqual([
      { id: 'output', type: 'source', position: 'right', labelKey: 'handleOutput' },
    ])
  })
})

describe('DocumentRefNodeCard', () => {
  it('renders loading then live document metadata, staleness badge, and opens target document on click', async () => {
    const docId = newDocumentId()
    const canvasId = newCanvasId()
    const node = makeDocumentRefNode(docId, 'Stale Snapshot Title')

    let resolveSummary: ((result: DocumentRefLoadResult) => void) | undefined
    const openDocument = vi.fn(() => true)
    const documents: CanvasDocumentBridge = {
      readSummary: vi.fn(() => new Promise<DocumentRefLoadResult>(resolve => { resolveSummary = resolve })),
      openDocument,
    }

    render(
      <DocumentRefNodeCard
        id={node.id}
        node={node}
        selected={true}
        urlFor={defaultMediaUrlFor}
        t={t}
        documents={documents}
        canvasId={canvasId}
      />,
    )

    expect(screen.getByTestId('doc-ref-loading').textContent).toBe(EN_DICT.docRefLoading)

    await act(async () => {
      resolveSummary?.({
        status: 'ready',
        summary: {
          documentId: docId,
          title: 'Episode 1 Storyboard',
          kind: 'storyboard',
          currentVersion: 4,
          content: '## Shot 1\nWide establishing shot in the rain.',
          stale: true,
          staleCount: 2,
        },
      })
    })

    await waitFor(() => {
      expect(screen.getByTestId('doc-ref-title').textContent).toBe('Episode 1 Storyboard')
    })
    expect(screen.getByTestId('doc-ref-kind').textContent).toBe('Storyboard')
    expect(screen.getByTestId('doc-ref-version').textContent).toBe('v4')
    expect(screen.getByTestId('doc-ref-stale-badge').textContent).toBe('Upstream updated (2)')
    expect(screen.getByTestId('doc-ref-summary').textContent).toBe('Shot 1 Wide establishing shot in the rain.')

    const openBtn = screen.getByTestId('doc-ref-open-button')
    expect((openBtn as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(openBtn)
    expect(openDocument).toHaveBeenCalledWith({ documentId: docId, canvasId })
    openDocument.mockReturnValueOnce(false)
    fireEvent.click(openBtn)
    expect((await screen.findByRole('alert')).textContent).toBe(EN_DICT.docRefUnavailable)
    fireEvent.click(openBtn)
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  })

  it('refreshes summary when subscribeUpdated fires for this document and ignores unrelated documents', async () => {
    const docId = newDocumentId()
    const otherDocId = newDocumentId()
    const node = makeDocumentRefNode(docId, 'Pilot Script')

    let version = 1
    let content = 'Initial draft text'
    const listeners = new Set<(id?: DocumentId) => void>()

    const readSummary = vi.fn(async (): Promise<DocumentRefLoadResult> => ({
      status: 'ready',
      summary: {
        documentId: docId,
        title: 'Pilot Script',
        kind: 'script',
        currentVersion: version,
        content,
        stale: false,
        staleCount: 0,
      },
    }))

    const documents: CanvasDocumentBridge = {
      readSummary,
      openDocument: vi.fn(() => true),
      subscribeUpdated: listener => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    }

    render(
      <DocumentRefNodeCard
        id={node.id}
        node={node}
        selected={false}
        urlFor={defaultMediaUrlFor}
        t={t}
        documents={documents}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('doc-ref-version').textContent).toBe('v1')
      expect(screen.getByTestId('doc-ref-summary').textContent).toBe('Initial draft text')
    })
    expect(readSummary).toHaveBeenCalledTimes(1)

    // Unrelated document update should not trigger re-fetch
    await act(async () => {
      for (const listener of listeners) listener(otherDocId)
    })
    expect(readSummary).toHaveBeenCalledTimes(1)

    // Matching document update refreshes version and summary
    version = 2
    content = 'Updated scene with storm thunder'
    await act(async () => {
      for (const listener of listeners) listener(docId)
    })

    await waitFor(() => {
      expect(screen.getByTestId('doc-ref-version').textContent).toBe('v2')
      expect(screen.getByTestId('doc-ref-summary').textContent).toBe('Updated scene with storm thunder')
    })
    expect(readSummary).toHaveBeenCalledTimes(2)
  })

  it('shows graceful deleted notice and disables open button when document was removed', async () => {
    const docId = newDocumentId()
    const node = makeDocumentRefNode(docId, 'Deleted Script')
    const openDocument = vi.fn(() => true)
    const documents: CanvasDocumentBridge = {
      readSummary: vi.fn(async () => { throw new DocumentError('HUA_DOC_NOT_FOUND') }),
      openDocument,
    }

    render(
      <DocumentRefNodeCard
        id={node.id}
        node={node}
        selected={false}
        urlFor={defaultMediaUrlFor}
        t={t}
        documents={documents}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('doc-ref-deleted')).toBeTruthy()
    })
    expect(screen.getByText(EN_DICT.docRefDeletedTitle)).toBeTruthy()
    expect(screen.getByText(EN_DICT.docRefDeletedHint)).toBeTruthy()

    const openBtn = screen.getByTestId('doc-ref-open-button') as HTMLButtonElement
    expect(openBtn.disabled).toBe(true)
    fireEvent.click(openBtn)
    expect(openDocument).not.toHaveBeenCalled()
  })

  it('shows error alert with retry recovery when loading document summary fails', async () => {
    const docId = newDocumentId()
    const node = makeDocumentRefNode(docId, 'Flaky Doc')
    let shouldFail = true
    const documents: CanvasDocumentBridge = {
      readSummary: vi.fn(async (): Promise<DocumentRefLoadResult> => {
        if (shouldFail) throw new Error('Temporary IPC failure')
        return {
          status: 'ready',
          summary: {
            documentId: docId,
            title: 'Recovered Notes',
            kind: 'text',
            currentVersion: 3,
            content: 'Recovered content body',
            stale: false,
            staleCount: 0,
          },
        }
      }),
      openDocument: vi.fn(() => true),
    }

    render(
      <DocumentRefNodeCard
        id={node.id}
        node={node}
        selected={false}
        urlFor={defaultMediaUrlFor}
        t={t}
        documents={documents}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('doc-ref-error')).toBeTruthy()
    })
    expect(screen.getByText(EN_DICT.docRefError)).toBeTruthy()

    shouldFail = false
    fireEvent.click(screen.getByTestId('doc-ref-retry-button'))

    await waitFor(() => {
      expect(screen.getByTestId('doc-ref-title').textContent).toBe('Recovered Notes')
      expect(screen.getByTestId('doc-ref-version').textContent).toBe('v3')
      expect(screen.getByTestId('doc-ref-summary').textContent).toBe('Recovered content body')
    })
  })
})
