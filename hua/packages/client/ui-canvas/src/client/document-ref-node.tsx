import { memo, useCallback, useEffect, useState } from 'react'
import { Position } from '@xyflow/react'
import type { DocumentId, DocumentKind } from '@hua/documents/types'
import type { CanvasId } from '@hua/ids'
import type { CanvasNodeUiProps, HandleSpec, NodeUiDefinition } from './node-registry.ts'
import { nodeSizes } from './node-size.ts'
import css from './surface.module.css'

/** Live summary of a document referenced by a canvas `document_ref` node. */
export interface DocumentRefSummary {
  readonly documentId: DocumentId
  readonly title: string
  readonly kind: DocumentKind
  readonly currentVersion: number
  readonly content: string
  readonly stale: boolean
  readonly staleCount: number
}

/** Result of loading a referenced document's summary and staleness metadata. */
export type DocumentRefLoadResult =
  | { readonly status: 'ready'; readonly summary: DocumentRefSummary }
  | { readonly status: 'deleted' }
  | { readonly status: 'error'; readonly message?: string }

/** Bridge connecting canvas `document_ref` cards to `@hua/documents` and `@hua/ui-documents`. */
export interface CanvasDocumentBridge {
  readonly readSummary: (documentId: DocumentId) => Promise<DocumentRefLoadResult>
  readonly openDocument?: (target: { readonly documentId: DocumentId; readonly canvasId?: CanvasId }) => Promise<boolean> | boolean
  readonly subscribeUpdated?: (listener: (documentId?: DocumentId) => void) => () => void
}

type CardLoadState =
  | { readonly status: 'loading' }
  | DocumentRefLoadResult

const SUMMARY_MAX_LENGTH = 140

const DOCUMENT_REF_HANDLES: HandleSpec[] = [
  { id: 'output', type: 'source', position: Position.Right, labelKey: 'handleOutput' },
]

/**
 * Strip markdown syntax and collapse whitespace into a concise preview for `document_ref` cards.
 * Ported from `reference/mina/apps/web/src/features/workflow-canvas/components/nodes/DocumentRefNode.tsx`.
 * @param content - Raw document markdown or script text.
 * @param maxLength - Maximum length before truncating with an ellipsis.
 * @returns Plain-text summary string, or empty string when no visible text exists.
 */
export function summarizeDocumentContent(content: string, maxLength = SUMMARY_MAX_LENGTH): string {
  const normalized = content
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[#*_`>-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized) return ''
  if (normalized.length <= maxLength) return normalized
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`
}

/**
 * Check whether an error indicates the referenced document was deleted or does not exist.
 * @param error - Unknown error value thrown by a document query.
 * @returns True when the error carries `HUA_DOC_NOT_FOUND`.
 */
export function isDocumentNotFoundError(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'HUA_DOC_NOT_FOUND') {
    return true
  }
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return message.includes('HUA_DOC_NOT_FOUND')
}

function docKindLocaleKey(kind: DocumentKind): 'docKindScript' | 'docKindStoryboard' | 'docKindText' {
  if (kind === 'script') return 'docKindScript'
  if (kind === 'storyboard') return 'docKindStoryboard'
  return 'docKindText'
}

/** Built-in memoized card for `document_ref` canvas nodes. */
export const DocumentRefNodeCard = memo(function DocumentRefNodeCard({
  node,
  selected,
  t,
  hasAttributionBadge,
  documents,
  canvasId,
}: CanvasNodeUiProps) {
  const data = node.data.nodeType === 'document_ref' ? node.data : null
  const documentId = data?.documentId
  const [unavailable, setUnavailable] = useState<DocumentId>()
  const [refreshTick, setRefreshTick] = useState(0)
  const [state, setState] = useState<CardLoadState>(() => (
    documents ? { status: 'loading' } : { status: 'error' }
  ))

  const triggerRefresh = useCallback(() => {
    setRefreshTick(tick => tick + 1)
  }, [])

  useEffect(() => {
    if (!documents?.subscribeUpdated || !documentId) return
    return documents.subscribeUpdated(updatedId => {
      if (!updatedId || updatedId === documentId) {
        triggerRefresh()
      }
    })
  }, [documentId, documents, triggerRefresh])

  useEffect(() => {
    if (!documentId) return
    if (!documents) {
      setState({ status: 'error' })
      return
    }
    let cancelled = false
    setState(prev => (prev.status === 'ready' && prev.summary.documentId === documentId ? prev : { status: 'loading' }))
    void documents.readSummary(documentId)
      .then(result => {
        if (!cancelled) setState(result)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        if (isDocumentNotFoundError(error)) {
          setState({ status: 'deleted' })
          return
        }
        setState({
          status: 'error',
          ...(error instanceof Error ? { message: error.message } : {}),
        })
      })
    return () => {
      cancelled = true
    }
  }, [documentId, documents, refreshTick])

  if (!data || !documentId) return null

  const isAgent = node.createdBy === 'agent'
  const displayTitle = state.status === 'ready' ? state.summary.title : data.title
  const summaryText = state.status === 'ready' ? summarizeDocumentContent(state.summary.content) : ''
  const isStale = state.status === 'ready' && state.summary.stale
  const staleCount = state.status === 'ready' ? state.summary.staleCount : 0
  const canOpen = Boolean(documents?.openDocument) && state.status !== 'deleted'

  const handleOpen = () => {
    if (!documents?.openDocument || state.status === 'deleted') return
    void Promise.resolve(documents.openDocument({
      documentId,
      ...(canvasId ? { canvasId } : {}),
    })).then(ok => { setUnavailable(ok ? undefined : documentId) }, () => { setUnavailable(documentId) })
  }

  return (
    <article
      className={`${css.card} ${css.docRefCard}`}
      data-node-type="document_ref"
      data-document-id={documentId}
      data-selected={selected ? 'true' : 'false'}
      data-agent={isAgent ? 'true' : 'false'}
      data-doc-status={state.status}
      data-doc-stale={isStale ? 'true' : 'false'}
    >
      <header className={css.docRefHeader}>
        <span className={css.docRefIcon} aria-hidden="true">
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M4 2.5h5.2L12.5 5.8V13.5H4z" strokeLinejoin="round" />
            <path d="M9 2.5v3.5h3.5" strokeLinejoin="round" />
            <path d="M6 8.5h4.5M6 11h3" strokeLinecap="round" />
          </svg>
        </span>
        <strong className={css.docRefTitle} data-testid="doc-ref-title" title={displayTitle}>
          {displayTitle}
        </strong>
        {state.status === 'ready' ? (
          <span className={css.docRefVersion} data-testid="doc-ref-version">
            {`v${state.summary.currentVersion}`}
          </span>
        ) : null}
        {isAgent && !hasAttributionBadge ? (
          <span className={css.staticAgentBadge}>{t('agentBadge')}</span>
        ) : null}
      </header>

      <div className={css.docRefBadges}>
        <span className={css.docRefKindBadge} data-testid="doc-ref-kind">
          {state.status === 'ready' ? t(docKindLocaleKey(state.summary.kind)) : t('docRefLabel')}
        </span>
        {isStale ? (
          <span className={css.docRefStaleBadge} role="status" data-testid="doc-ref-stale-badge">
            {staleCount > 0 ? `${t('docRefStale')} (${staleCount})` : t('docRefStale')}
          </span>
        ) : null}
      </div>

      <div className={css.docRefBody}>
        {state.status === 'loading' ? (
          <p className={css.docRefStatus} role="status" data-testid="doc-ref-loading">
            {t('docRefLoading')}
          </p>
        ) : state.status === 'deleted' ? (
          <div className={css.docRefDeleted} role="status" data-testid="doc-ref-deleted">
            <strong>{t('docRefDeletedTitle')}</strong>
            <p>{t('docRefDeletedHint')}</p>
          </div>
        ) : state.status === 'error' ? (
          <div className={css.docRefError} role="alert" data-testid="doc-ref-error">
            <p>{t('docRefError')}</p>
            {documents ? (
              <button
                type="button"
                className={`${css.docRefActionButton} nodrag nopan`}
                data-testid="doc-ref-retry-button"
                onClick={triggerRefresh}
              >
                {t('retrySync')}
              </button>
            ) : null}
          </div>
        ) : (
          <p className={css.docRefSummary} data-testid="doc-ref-summary">
            {summaryText || t('docRefEmptySummary')}
          </p>
        )}
      </div>

      <footer className={css.docRefFooter}>
        {unavailable === documentId && <span role="alert">{t('docRefUnavailable')}</span>}
        <button
          type="button"
          className={`${css.docRefOpenButton} nodrag nopan`}
          data-testid="doc-ref-open-button"
          disabled={!canOpen}
          onClick={handleOpen}
        >
          {t('docRefOpen')}
        </button>
      </footer>
    </article>
  )
})

/** Built-in NodeUiDefinition for `document_ref` canvas nodes. */
export const documentRefNodeDefinition: NodeUiDefinition = {
  type: 'document_ref',
  render: DocumentRefNodeCard,
  defaultSize: nodeSizes.document_ref,
  handles: () => DOCUMENT_REF_HANDLES,
}
