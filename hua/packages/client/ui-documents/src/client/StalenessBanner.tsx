/** Upstream basis staleness banner and upstream-changes diff inspection dialog. */
import { useCallback, useEffect, useState } from 'react'
import type { BasisStaleness, DocumentId } from '@hua/documents/types'
import type { TranslateFn } from './ConflictDialog.tsx'
import styles from './documents.module.css'
import { mapDocumentErrorKey, useDocumentVersionQuery, type DocumentsActions } from './queries.ts'
import { VersionDiffView } from './VersionDiffView.tsx'

/** Props for `StalenessBanner`. */
export interface StalenessBannerProps {
  readonly documentId: DocumentId
  readonly documentTitle: string
  readonly staleness: BasisStaleness
  readonly upstreamTitles: Readonly<Record<string, string>>
  readonly actions: DocumentsActions
  readonly isSyncing: boolean
  readonly isAskingAgent: boolean
  readonly feedbackMessage?: string | undefined
  readonly errorMessage?: string | undefined
  readonly t: TranslateFn
  readonly onSyncBasis: () => void
  readonly onAskAgent: () => void
}

/**
 * Top-of-editor banner surfaced when `documents.staleness(id)` reports updated upstream basis documents.
 * Lets the author inspect upstream version diffs, sync basis references, or request an Agent update.
 * @param props - Staleness payload, upstream titles, remote actions, and sync/Agent callbacks.
 * @returns Rendered staleness banner and optional upstream changes dialog, or `null` when fresh.
 */
export function StalenessBanner({
  documentId,
  documentTitle,
  staleness,
  upstreamTitles,
  actions,
  isSyncing,
  isAskingAgent,
  feedbackMessage,
  errorMessage,
  t,
  onSyncBasis,
  onAskAgent,
}: StalenessBannerProps) {
  const [dialogOpen, setDialogOpen] = useState(false)
  const [selectedIndex, setSelectedIndex] = useState(0)

  // Close dialog and reset index when switching documents.
  useEffect(() => {
    setDialogOpen(false)
    setSelectedIndex(0)
  }, [documentId])

  const changes = staleness.changes
  const activeChange = changes[selectedIndex] ?? changes[0]
  const canDiffActive = Boolean(dialogOpen && activeChange && activeChange.currentVersion !== null)

  const basisVersionQuery = useDocumentVersionQuery(
    actions,
    activeChange?.documentId,
    activeChange?.version,
    canDiffActive,
  )
  const latestVersionQuery = useDocumentVersionQuery(
    actions,
    activeChange?.documentId,
    activeChange?.currentVersion ?? undefined,
    canDiffActive,
  )

  const handleRetryDiff = useCallback(() => {
    void basisVersionQuery.refetch()
    void latestVersionQuery.refetch()
  }, [basisVersionQuery, latestVersionQuery])

  if (!staleness.stale || changes.length === 0) return null

  const labelFor = (change: BasisStaleness['changes'][number]): string => {
    const title = upstreamTitles[change.documentId]
      ?? (change.documentId === activeChange?.documentId ? latestVersionQuery.data?.document.title : undefined)
      ?? change.documentId
    if (change.currentVersion === null) {
      return t('stalenessChangeRemoved', { title, from: change.version })
    }
    return t('stalenessChangeItem', { title, from: change.version, to: change.currentVersion })
  }

  const diffLoading = basisVersionQuery.isPending || latestVersionQuery.isPending
  const diffError = basisVersionQuery.isError
    ? t(mapDocumentErrorKey(basisVersionQuery.error))
    : latestVersionQuery.isError
      ? t(mapDocumentErrorKey(latestVersionQuery.error))
      : undefined

  return (
    <>
      <div className={styles.bannerWarning} role="status" data-testid="document-staleness-banner">
        <div className={styles.stalenessInfo}>
          <span className={styles.stalenessMessage}>
            {t('stalenessWarning', { count: changes.length })}
          </span>
          <div className={styles.stalenessChips}>
            {changes.map(change => (
              <span key={`${change.documentId}-${change.version}`} className={styles.kindBadge}>
                {labelFor(change)}
              </span>
            ))}
          </div>
          {feedbackMessage ? (
            <span className={styles.statusDirty} data-testid="staleness-feedback">
              {feedbackMessage}
            </span>
          ) : null}
          {errorMessage ? (
            <span className={styles.formError} role="alert" data-testid="staleness-error">
              {errorMessage}
            </span>
          ) : null}
        </div>

        <div className={styles.stalenessActions}>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={() => {
              setSelectedIndex(0)
              setDialogOpen(true)
            }}
          >
            {t('stalenessViewChanges')}
          </button>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={isSyncing}
            onClick={onSyncBasis}
          >
            {isSyncing ? t('stalenessSyncingAction') : t('stalenessSyncAction')}
          </button>
          <button
            type="button"
            className={styles.primaryButton}
            disabled={isAskingAgent}
            onClick={onAskAgent}
          >
            {isAskingAgent ? t('stalenessAskingAgentAction') : t('stalenessAskAgentAction')}
          </button>
        </div>
      </div>

      {dialogOpen && activeChange ? (
        <div className={styles.modalBackdrop} role="presentation">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="hua-doc-staleness-title"
            aria-describedby="hua-doc-staleness-desc"
            className={styles.conflictDialog}
            data-testid="upstream-changes-dialog"
          >
            <div className={styles.modalHeader}>
              <h3 id="hua-doc-staleness-title" className={styles.modalTitle}>
                {t('stalenessDialogTitle')}
              </h3>
              <p id="hua-doc-staleness-desc" className={styles.modalDescription}>
                {`${documentTitle} · ${t('stalenessDialogDescription')}`}
              </p>
            </div>

            <div className={styles.modalBody}>
              {changes.length > 1 ? (
                <label className={styles.scopeLabel}>
                  <span>{t('stalenessUpstreamSelector')}</span>
                  <select
                    className={styles.scopeSelect}
                    aria-label={t('stalenessUpstreamSelector')}
                    value={String(selectedIndex)}
                    onChange={event => {
                      const next = Number(event.target.value)
                      if (Number.isSafeInteger(next) && next >= 0 && next < changes.length) {
                        setSelectedIndex(next)
                      }
                    }}
                  >
                    {changes.map((change, index) => (
                      <option key={`${change.documentId}-${change.version}`} value={String(index)}>
                        {labelFor(change)}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <div className={styles.stalenessChips}>
                  <span className={styles.kindBadge}>{labelFor(activeChange)}</span>
                </div>
              )}

              {activeChange.currentVersion === null ? (
                <div className={styles.stateBox} data-testid="upstream-unavailable">
                  <p className={styles.stateDescription}>{t('stalenessUpstreamUnavailable')}</p>
                </div>
              ) : (
                <VersionDiffView
                  baseVersion={activeChange.version}
                  targetVersion={activeChange.currentVersion}
                  beforeContent={basisVersionQuery.data?.content}
                  afterContent={latestVersionQuery.data?.content}
                  isLoading={diffLoading}
                  errorMessage={diffError}
                  t={t}
                  onRetry={handleRetryDiff}
                />
              )}
            </div>

            <div className={styles.modalFooter}>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => { setDialogOpen(false) }}
              >
                {t('historyClose')}
              </button>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={isSyncing}
                onClick={() => {
                  onSyncBasis()
                  setDialogOpen(false)
                }}
              >
                {isSyncing ? t('stalenessSyncingAction') : t('stalenessSyncAction')}
              </button>
              <button
                type="button"
                className={styles.primaryButton}
                disabled={isAskingAgent}
                onClick={() => {
                  onAskAgent()
                  setDialogOpen(false)
                }}
              >
                {isAskingAgent ? t('stalenessAskingAgentAction') : t('stalenessAskAgentAction')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
