/** Upstream basis staleness banner and upstream-changes diff inspection dialog. */
import { useCallback, useEffect, useState } from 'react'
import type { BasisStaleness, DocumentId } from '@hua/documents/types'
import { Button, Dialog, Field, Select } from '@hua/ui-kit/client'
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

  const closeDialog = useCallback((): void => { setDialogOpen(false) }, [])
  const selectChange = useCallback((value: string): void => { setSelectedIndex(Number(value)) }, [])
  const syncAndClose = useCallback((): void => {
    onSyncBasis()
    setDialogOpen(false)
  }, [onSyncBasis])
  const askAndClose = useCallback((): void => {
    onAskAgent()
    setDialogOpen(false)
  }, [onAskAgent])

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
        <Dialog
          description={t('stalenessDialogDescription', { title: documentTitle })}
          footer={(
            <>
              <Button busy={isSyncing} onClick={syncAndClose}>{t('stalenessSyncAction')}</Button>
              <Button busy={isAskingAgent} onClick={askAndClose} variant="primary">{t('stalenessAskAgentAction')}</Button>
            </>
          )}
          onClose={closeDialog}
          size="lg"
          t={t}
          testId="upstream-changes-dialog"
          title={t('stalenessDialogTitle')}
        >
          {changes.length > 1 ? (
            <Field label={t('stalenessUpstreamSelector')}>
              <Select
                onChange={selectChange}
                options={changes.map((change, index) => ({ value: String(index), label: labelFor(change) }))}
                value={String(changes.indexOf(activeChange))}
              />
            </Field>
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
        </Dialog>
      ) : null}
    </>
  )
}
