/** Method library browser showing published method summaries and snapshot details. */
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import type { DocumentScope } from '@hua/documents/types'
import type { MethodId, MethodSnapshot, MethodSummary } from '@hua/playbooks/types'
import { filterMethods, mapPlaybookErrorKey } from './domain.ts'
import { formatMessage, type TranslateFn } from './locales.ts'
import {
  useMethodSnapshotQuery,
  useMethodsPagesQuery,
  type PlaybooksActions,
} from './queries.ts'
import { MethodEditor } from './MethodEditor.tsx'
import styles from './playbooks.module.css'

/** Props for `MethodLibraryView`. */
export interface MethodLibraryViewProps {
  readonly actions: PlaybooksActions
  readonly scope: DocumentScope
  readonly scopeError: ReactNode
  readonly searchQuery: string
  readonly initialMethodId?: MethodId | undefined
  readonly onUseMethod: (method: MethodSummary) => void
  readonly t: TranslateFn
}

/**
 * Displays published writing methods in the active scope with snapshot inspection.
 * @param props - Library state and callbacks.
 * @returns Method library section.
 */
export function MethodLibraryView({
  actions,
  scope,
  scopeError,
  searchQuery,
  initialMethodId,
  onUseMethod,
  t,
}: MethodLibraryViewProps) {
  const [selectedId, setSelectedId] = useState<MethodId | undefined>(initialMethodId)
  const [editing, setEditing] = useState<MethodSnapshot | 'new'>()
  const closeEditor = useCallback(() => { setEditing(undefined) }, [])
  const selectPublished = useCallback((result: MethodSnapshot) => {
    setSelectedId(result.id)
    setEditing(undefined)
  }, [])
  const create = <button type="button" className={styles.secondaryButton} onClick={() => { setEditing('new') }}>{t('newMethod')}</button>
  const methodsQuery = useMethodsPagesQuery(actions, scope, true)

  useEffect(() => {
    if (initialMethodId) setSelectedId(initialMethodId)
  }, [initialMethodId])

  const allMethods = useMemo(
    () => methodsQuery.data?.pages.flatMap(page => page.items) ?? [],
    [methodsQuery.data],
  )
  const visibleMethods = useMemo(
    () => filterMethods(allMethods, searchQuery),
    [allMethods, searchQuery],
  )

  useEffect(() => {
    if (methodsQuery.isLoading || methodsQuery.isPending) return
    if (selectedId && allMethods.some(item => item.id === selectedId)) return
    const first = visibleMethods[0]
    setSelectedId(first?.id)
  }, [allMethods, methodsQuery.isLoading, methodsQuery.isPending, selectedId, visibleMethods])

  const detailQuery = useMethodSnapshotQuery(actions, selectedId)

  if (methodsQuery.isLoading) {
    return (
      <div className={styles.stateBox} data-testid="methods-loading" role="status">
        {t('methodsLoading')}
      </div>
    )
  }

  const methodsError = methodsQuery.isError ? (
    <div className={styles.stateBox} data-testid="methods-error" role="alert">
      <p className={styles.stateTitle}>{t('methodsError')}</p>
      <p className={styles.stateDesc}>{t(mapPlaybookErrorKey(methodsQuery.error))}</p>
      <button
        className={styles.secondaryButton}
        onClick={() => { void methodsQuery.refetch() }}
        type="button"
      >
        {t('retry')}
      </button>
    </div>
  ) : null
  const refreshError = scopeError ?? methodsError
  if (refreshError && !editing) return refreshError

  const editor = editing && <MethodEditor
    actions={actions}
    scope={scope}
    snapshot={editing === 'new' ? undefined : editing}
    t={t}
    onClose={closeEditor}
    onPublished={selectPublished}
    refreshError={refreshError}
  />

  if (allMethods.length === 0) {
    return (
      <div className={styles.stateBox} data-testid="methods-empty">
        {editor}
        <p className={styles.stateTitle}>{t('methodsEmptyTitle')}</p>
        <p className={styles.stateDesc}>{t('methodsEmptyDescription')}</p>
        {create}
      </div>
    )
  }

  return (
    <div className={styles.methodLibraryLayout} data-testid="method-library-view">
      {editor}
      <div className={styles.methodListPane}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>{t('methodsSectionTitle')}</h2>
          {create}
          <span className={styles.countChip}>{visibleMethods.length}</span>
        </div>
        {visibleMethods.length === 0 ? (
          <p className={styles.stateDesc} role="status">{t('methodPickerNoMatches')}</p>
        ) : (
          <ul className={styles.methodList}>
            {visibleMethods.map(method => {
              const active = method.id === selectedId
              return (
                <li key={method.id}>
                  <button
                    aria-current={active ? 'true' : undefined}
                    className={active ? `${styles.methodListItem} ${styles.methodListItemActive}` : styles.methodListItem}
                    onClick={() => { setSelectedId(method.id) }}
                    type="button"
                  >
                    <span className={styles.methodItemTitle}>{method.name}</span>
                    <span className={styles.methodItemMeta}>
                      {formatMessage(t('methodStageCount'), { count: method.stageCount })}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        {methodsQuery.hasNextPage ? (
          <button
            className={styles.secondaryButton}
            disabled={methodsQuery.isFetchingNextPage}
            onClick={() => { void methodsQuery.fetchNextPage() }}
            type="button"
          >
            {methodsQuery.isFetchingNextPage ? t('loadingMore') : t('loadMore')}
          </button>
        ) : null}
      </div>

      <section aria-label={t('methodDetailTitle')} className={styles.methodDetailPane}>
        {!selectedId ? (
          <p className={styles.stateDesc}>{t('methodDetailPlaceholder')}</p>
        ) : detailQuery.isLoading ? (
          <p className={styles.stateDesc} role="status">{t('methodDetailLoading')}</p>
        ) : detailQuery.isError ? (
          <div role="alert">
            <p className={styles.stateTitle}>{t('methodDetailError')}</p>
            <p className={styles.stateDesc}>{t(mapPlaybookErrorKey(detailQuery.error))}</p>
            <button
              className={styles.secondaryButton}
              onClick={() => { void detailQuery.refetch() }}
              type="button"
            >
              {t('retry')}
            </button>
          </div>
        ) : detailQuery.data ? (
          <div className={styles.methodSnapshotCard} data-testid="method-snapshot-detail">
            <header className={styles.methodSnapshotHeader}>
              <div>
                <h3 className={styles.methodSnapshotTitle}>{detailQuery.data.name}</h3>
                <p className={styles.methodSnapshotMeta}>
                  {t('methodLanguage')}: {detailQuery.data.language} · {t('methodDelivery')}: {detailQuery.data.delivery.stageId} / {detailQuery.data.delivery.stepId}
                </p>
              </div>
              <button type="button" className={styles.secondaryButton} onClick={() => { setEditing(detailQuery.data) }}>{t('editCopy')}</button>
              <button
                className={styles.primaryButton}
                data-testid="method-use-to-create"
                onClick={() => {
                  const snapshot = detailQuery.data
                  onUseMethod({
                    id: snapshot.id,
                    scope: snapshot.scope,
                    name: snapshot.name,
                    stageCount: snapshot.stageCount,
                    updatedAt: snapshot.updatedAt,
                  })
                }}
                type="button"
              >
                {t('useMethodToCreate')}
              </button>
            </header>
            <ol className={styles.stageOutlineList}>
              {detailQuery.data.stages.map(stage => (
                <li key={stage.id} className={styles.stageOutlineItem}>
                  <div className={styles.stageOutlineHead}>
                    <strong>{stage.title}</strong>
                    <span className={styles.stageBadge}>
                      {stage.episodic
                        ? formatMessage(t('methodEpisodic'), {
                          batchSize: stage.episodic.batchSize,
                          continuity: stage.episodic.continuity,
                        })
                        : t('methodSeriesStage')}
                    </span>
                  </div>
                  <p className={styles.stageOutlineSteps}>
                    {formatMessage(t('methodStepsCount'), { count: stage.steps.length })} · {stage.steps.map(step => step.title).join(' → ')}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        ) : null}
      </section>
    </div>
  )
}
