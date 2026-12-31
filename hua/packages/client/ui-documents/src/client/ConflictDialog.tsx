/** Optimistic concurrency conflict comparison modal for `@hua/ui-documents`. */
import { Button, CloseButton } from '@hua/ui-kit/client'
import { useMemo } from 'react'
import type { DocumentAuthor } from '@hua/documents/types'
import { computeLineDiff, type DocumentConflictState } from './conflict.ts'
import styles from './documents.module.css'
import type { DocumentsLocaleKey } from './locales.ts'

/** Translator function signature bound to the `huaDocuments` locale namespace. */
export type TranslateFn = (key: DocumentsLocaleKey, params?: Readonly<Record<string, string | number>>) => string

/** Props for `ConflictDialog`. */
export interface ConflictDialogProps {
  readonly conflict: DocumentConflictState
  readonly isResolving: boolean
  readonly errorMessage?: string | undefined
  readonly t: TranslateFn
  readonly onRefreshLatest: () => void
  readonly onSaveAsNewVersion: () => void
  readonly onKeepEditing: () => void
}

function authorLabelKey(author: DocumentAuthor): DocumentsLocaleKey {
  if (author === 'agent') return 'authorAgent'
  if (author === 'system') return 'authorSystem'
  return 'authorPerson'
}

/**
 * Modal comparing a draft or selected historical version against the newer remote document version after `HUA_DOC_VERSION_CONFLICT`.
 * Allows refreshing to the latest version, saving local edits as a new version (`remoteVersion + 1`), or returning to edit.
 * @param props - Conflict details, translator, and resolution handlers.
 * @returns Rendered modal dialog.
 */
export function ConflictDialog({
  conflict,
  isResolving,
  errorMessage,
  t,
  onRefreshLatest,
  onSaveAsNewVersion,
  onKeepEditing,
}: ConflictDialogProps) {
  const authorName = t(authorLabelKey(conflict.remoteAuthor))
  const diffLines = useMemo(
    () => computeLineDiff(conflict.remoteContent, conflict.localContent),
    [conflict.localContent, conflict.remoteContent],
  )
  const hasDifferences = diffLines.some(line => line.kind !== 'same')

  return (
    <div className={styles.modalBackdrop} role="presentation">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="hua-doc-conflict-title"
        aria-describedby="hua-doc-conflict-desc"
        className={styles.conflictDialog}
        data-testid="document-conflict-dialog"
      >
        <div className={styles.modalHeader}>
          <CloseButton label={t('kitClose')} disabled={isResolving} onClick={onKeepEditing} />
          <h3 id="hua-doc-conflict-title" className={styles.modalTitle}>
            {t('conflictTitle')}
          </h3>
          <p id="hua-doc-conflict-desc" className={styles.modalDescription}>
            {t(conflict.restoreVersion === undefined ? 'conflictDescription' : 'conflictRestoreDescription', {
              expectedVersion: conflict.expectedVersion,
              remoteVersion: conflict.remoteVersion,
              author: authorName,
            })}
          </p>
        </div>

        <div className={styles.modalBody}>
          {errorMessage ? (
            <p role="alert" className={styles.formError}>
              {errorMessage}
            </p>
          ) : null}

          <div className={styles.conflictColumns}>
            <section className={styles.conflictPane}>
              <h4 className={styles.conflictPaneTitle}>
                {conflict.restoreVersion === undefined
                  ? t('conflictLocalHeading', { expectedVersion: conflict.expectedVersion })
                  : t('conflictRestoreHeading', { version: conflict.restoreVersion })}
              </h4>
              <pre className={styles.conflictPre} data-testid="conflict-local-content">
                {conflict.localContent}
              </pre>
            </section>

            <section className={styles.conflictPane}>
              <h4 className={styles.conflictPaneTitle}>
                {t('conflictRemoteHeading', {
                  remoteVersion: conflict.remoteVersion,
                  author: authorName,
                })}
              </h4>
              <pre className={styles.conflictPre} data-testid="conflict-remote-content">
                {conflict.remoteContent}
              </pre>
            </section>
          </div>

          <section className={styles.diffBlock}>
            <h4 className={styles.conflictPaneTitle}>{t('conflictDiffHeading')}</h4>
            {!hasDifferences ? (
              <p className={styles.statusText}>{t('conflictNoLineDiff')}</p>
            ) : (
              <div className={styles.diffList} data-testid="conflict-diff-list">
                {diffLines.map((line, index) => {
                  const prefix = line.kind === 'remote' ? '- ' : line.kind === 'local' ? '+ ' : '  '
                  const lineClass = line.kind === 'remote'
                    ? styles.diffLineRemote
                    : line.kind === 'local'
                      ? styles.diffLineLocal
                      : styles.diffLineSame
                  return (
                    <div key={`${line.kind}-${index}`} className={lineClass} data-diff-kind={line.kind}>
                      {`${prefix}${line.text}`}
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </div>

        <div className={styles.modalFooter}>
          <Button
            disabled={isResolving}
            onClick={onKeepEditing}
          >
            {t(conflict.restoreVersion === undefined ? 'conflictKeepEditingAction' : 'kitCancel')}
          </Button>
          <Button
            disabled={isResolving}
            onClick={onRefreshLatest}
          >
            {t('conflictRefreshAction')}
          </Button>
          <Button variant="primary"
            disabled={isResolving}
            onClick={onSaveAsNewVersion}
          >
            {isResolving
              ? t('conflictSavingAction')
              : t('conflictSaveAsNewAction', { nextVersion: conflict.remoteVersion + 1 })}
          </Button>
        </div>
      </div>
    </div>
  )
}
