/** Version history drawer displaying document revisions, two-version diff, and one-click restore. */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { DocumentAuthor, DocumentId } from '@hua/documents/types'
import type { TranslateFn } from './ConflictDialog.tsx'
import styles from './documents.module.css'
import type { DocumentsLocaleKey } from './locales.ts'
import {
  mapDocumentErrorKey,
  useDocumentHistoryQuery,
  useDocumentVersionQuery,
  type DocumentsActions,
} from './queries.ts'
import { formatVersionTimestamp, pickDefaultComparePair } from './version-diff.ts'
import { VersionDiffView } from './VersionDiffView.tsx'

/** Props for `VersionHistoryDrawer`. */
export interface VersionHistoryDrawerProps {
  readonly documentId: DocumentId
  readonly documentTitle: string
  readonly currentVersion: number
  readonly actions: DocumentsActions
  readonly isRestoring: boolean
  readonly restoreError?: string | undefined
  readonly restoreNotice?: string | undefined
  readonly t: TranslateFn
  readonly onRestore: (version: number) => void
  readonly onClose: () => void
}

function authorLocaleKey(author: DocumentAuthor): DocumentsLocaleKey {
  if (author === 'agent') return 'authorAgent'
  if (author === 'system') return 'authorSystem'
  return 'authorPerson'
}

/**
 * Side drawer listing immutable document versions with author and timestamp metadata,
 * allowing comparison between any two versions and one-click restoration of a historical version.
 * @param props - Active document identity, remote actions, restore state, and callbacks.
 * @returns Rendered version history drawer.
 */
export function VersionHistoryDrawer({
  documentId,
  documentTitle,
  currentVersion,
  actions,
  isRestoring,
  restoreError,
  restoreNotice,
  t,
  onRestore,
  onClose,
}: VersionHistoryDrawerProps) {
  const historyQuery = useDocumentHistoryQuery(actions, documentId, true)
  const history = useMemo(() => historyQuery.data ?? [], [historyQuery.data])

  const defaultPair = useMemo(
    () => pickDefaultComparePair(history, currentVersion),
    [currentVersion, history],
  )

  const [baseVersion, setBaseVersion] = useState<number>(defaultPair.baseVersion)
  const [targetVersion, setTargetVersion] = useState<number>(defaultPair.targetVersion)

  // Reset selected comparison pair when switching documents or when versions outside current history are selected.
  useEffect(() => {
    if (history.length === 0) return
    const validVersions = new Set(history.map(item => item.version))
    if (!validVersions.has(baseVersion) || !validVersions.has(targetVersion)) {
      setBaseVersion(defaultPair.baseVersion)
      setTargetVersion(defaultPair.targetVersion)
    }
  }, [baseVersion, defaultPair.baseVersion, defaultPair.targetVersion, history, targetVersion])

  useEffect(() => {
    setBaseVersion(defaultPair.baseVersion)
    setTargetVersion(defaultPair.targetVersion)
  }, [documentId, defaultPair.baseVersion, defaultPair.targetVersion])

  const baseQuery = useDocumentVersionQuery(actions, documentId, baseVersion, history.length > 0)
  const targetQuery = useDocumentVersionQuery(
    actions,
    documentId,
    targetVersion,
    history.length > 0 && targetVersion !== baseVersion,
  )

  const beforeContent = baseQuery.data?.content
  const afterContent = targetVersion === baseVersion
    ? baseQuery.data?.content
    : targetQuery.data?.content
  const diffLoading = baseQuery.isPending || (targetVersion !== baseVersion && targetQuery.isPending)
  const diffError = baseQuery.isError
    ? t(mapDocumentErrorKey(baseQuery.error))
    : targetVersion !== baseVersion && targetQuery.isError
      ? t(mapDocumentErrorKey(targetQuery.error))
      : undefined

  const hasRestore = typeof actions.restoreVersion === 'function'
  const canRestoreBase = hasRestore && baseVersion !== currentVersion

  const handleRetryDiff = useCallback(() => {
    void baseQuery.refetch()
    if (targetVersion !== baseVersion) void targetQuery.refetch()
  }, [baseQuery, baseVersion, targetQuery, targetVersion])

  return (
    <aside
      className={styles.historyDrawer}
      aria-label={t('historyDrawerTitle')}
      data-testid="document-history-drawer"
    >
      <div className={styles.historyHeader}>
        <div className={styles.historyTitleGroup}>
          <h3 className={styles.historyTitle}>{t('historyDrawerTitle')}</h3>
          <span className={styles.statusText}>{documentTitle}</span>
        </div>
        <button
          type="button"
          className={styles.secondaryButton}
          onClick={onClose}
        >
          {t('historyClose')}
        </button>
      </div>

      {restoreNotice ? (
        <div className={styles.bannerInfo} role="status" data-testid="history-restore-notice">
          <span>{restoreNotice}</span>
        </div>
      ) : null}

      {restoreError ? (
        <div className={styles.bannerError} role="alert" data-testid="history-restore-error">
          <span>{restoreError}</span>
        </div>
      ) : null}

      {historyQuery.isPending ? (
        <div className={styles.stateBox} role="status" data-testid="history-loading">
          <p className={styles.stateDescription}>{t('historyLoading')}</p>
        </div>
      ) : historyQuery.isError ? (
        <div className={styles.stateBox} role="alert" data-testid="history-error">
          <p className={styles.stateTitle}>{t(mapDocumentErrorKey(historyQuery.error))}</p>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={() => { void historyQuery.refetch() }}
          >
            {t('retry')}
          </button>
        </div>
      ) : history.length === 0 ? (
        <div className={styles.stateBox} data-testid="history-empty">
          <p className={styles.stateDescription}>{t('historyEmpty')}</p>
        </div>
      ) : (
        <div className={styles.historyBody}>
          <div className={styles.historyList} role="list" data-testid="history-version-list">
            {history.map(item => {
              const isCurrent = item.version === currentVersion
              const isSelected = item.version === baseVersion
              const timestamp = formatVersionTimestamp(item.createdAt)
              return (
                <div
                  key={item.id}
                  role="listitem"
                  className={`${styles.historyItem ?? ''} ${isSelected ? (styles.historyItemSelected ?? '') : ''}`.trim()}
                  data-testid={`history-item-v${item.version}`}
                >
                  <button
                    type="button"
                    className={styles.historyItemMain}
                    aria-pressed={isSelected}
                    onClick={() => {
                      if (isCurrent) {
                        setBaseVersion(defaultPair.baseVersion)
                        setTargetVersion(currentVersion)
                      } else {
                        setBaseVersion(item.version)
                        setTargetVersion(currentVersion)
                      }
                    }}
                  >
                    <span className={styles.historyItemTop}>
                      <span className={styles.countChip}>{t('versionBadge', { version: item.version })}</span>
                      {isCurrent ? (
                        <span className={styles.kindBadge}>{t('historyCurrentBadge')}</span>
                      ) : null}
                      <span className={styles.historyAuthor} data-author={item.author}>
                        {t(authorLocaleKey(item.author))}
                      </span>
                    </span>
                    <span className={styles.historyTimestamp}>{timestamp}</span>
                  </button>

                  {!isCurrent && hasRestore ? (
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      disabled={isRestoring}
                      data-testid={`restore-version-v${item.version}`}
                      onClick={() => { onRestore(item.version) }}
                    >
                      {isRestoring
                        ? t('historyRestoringAction')
                        : t('historyRestoreAction', { version: item.version })}
                    </button>
                  ) : null}
                </div>
              )
            })}
          </div>

          <div className={styles.historyCompareControls}>
            <label className={styles.scopeLabel}>
              <span>{t('historyCompareBaseLabel')}</span>
              <select
                className={styles.scopeSelect}
                aria-label={t('historyCompareBaseLabel')}
                value={String(baseVersion)}
                onChange={event => {
                  const next = Number(event.target.value)
                  if (Number.isSafeInteger(next)) setBaseVersion(next)
                }}
              >
                {history.map(item => (
                  <option key={item.id} value={String(item.version)}>
                    {t('versionBadge', { version: item.version })}
                  </option>
                ))}
              </select>
            </label>

            <label className={styles.scopeLabel}>
              <span>{t('historyCompareTargetLabel')}</span>
              <select
                className={styles.scopeSelect}
                aria-label={t('historyCompareTargetLabel')}
                value={String(targetVersion)}
                onChange={event => {
                  const next = Number(event.target.value)
                  if (Number.isSafeInteger(next)) setTargetVersion(next)
                }}
              >
                {history.map(item => (
                  <option key={item.id} value={String(item.version)}>
                    {t('versionBadge', { version: item.version })}
                  </option>
                ))}
              </select>
            </label>

            {canRestoreBase ? (
              <button
                type="button"
                className={styles.primaryButton}
                disabled={isRestoring}
                data-testid="history-restore-selected"
                onClick={() => { onRestore(baseVersion) }}
              >
                {isRestoring
                  ? t('historyRestoringAction')
                  : t('historyRestoreAction', { version: baseVersion })}
              </button>
            ) : null}
          </div>

          <VersionDiffView
            baseVersion={baseVersion}
            targetVersion={targetVersion}
            beforeContent={beforeContent}
            afterContent={afterContent}
            isLoading={diffLoading}
            errorMessage={diffError}
            t={t}
            onRetry={handleRetryDiff}
          />
        </div>
      )}
    </aside>
  )
}
