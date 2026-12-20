/** Opened script workbench shell preserving title/skeleton on load and synchronizing its focused view. */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DocumentScope } from '@hua/documents/types'
import { PlaybookScriptSync } from '@hua/playbooks/sync'
import type { MethodId, Position, ScriptId, ScriptView } from '@hua/playbooks/types'
import type { CanvasId } from '@hua/ids'
import { ComposeEditor } from './ComposeEditor.tsx'
import { isSamePlaybookScope, mapPlaybookErrorKey } from './domain.ts'
import { formatMessage, type TranslateFn } from './locales.ts'
import type { PlaybooksActions } from './queries.ts'
import styles from './playbooks.module.css'

function sameFocus(left: Position | undefined, right: Position | undefined): boolean {
  return left?.stageId === right?.stageId
    && left?.stepId === right?.stepId
    && left?.episode === right?.episode
}

/** Props for `ScriptDetailShell`. */
export interface ScriptDetailShellProps {
  readonly canvasId?: CanvasId | undefined
  readonly actions: PlaybooksActions
  readonly scope: DocumentScope
  readonly scriptId: ScriptId
  readonly initialFocus?: Position | undefined
  readonly initialTitle?: string | undefined
  readonly initialView?: ScriptView | undefined
  readonly onBackToList: () => void
  readonly onOpenMethodLibrary: (methodId?: MethodId) => void
  readonly t: TranslateFn
}

/**
 * Displays an opened script in the 3-column workbench layout shell (`PLY.md` §7),
 * keeping one live subscription while selecting and refreshing focused views.
 * @param props - Script identity, initial snapshot, and navigation callbacks.
 * @returns Script detail shell element.
 */
export function ScriptDetailShell({
  actions,
  canvasId,
  scope,
  scriptId,
  initialFocus,
  initialTitle,
  initialView,
  onBackToList,
  onOpenMethodLibrary,
  t,
}: ScriptDetailShellProps) {
  const [focus, setFocus] = useState<Position | undefined>(initialFocus ?? initialView?.focus)
  const [syncedView, setSyncedView] = useState<ScriptView | undefined>(initialView)
  const [syncError, setSyncError] = useState<unknown>(undefined)
  const syncErrorRef = useRef<unknown>(undefined)
  const lastFocus = useRef(focus)

  const sync = useMemo(() => new PlaybookScriptSync({
    transport: {
      read: (id, position) => actions.readScript(id, position),
      watch: (request, signal) => actions.watchScript
        ? actions.watchScript(request, signal)
        : (async function* () {})(),
    },
    scope,
    scriptId,
    ...(focus ? { focus } : {}),
    onView: view => {
      setSyncedView(view)
      syncErrorRef.current = undefined
      setSyncError(undefined)
    },
    onError: error => {
      syncErrorRef.current = error
      setSyncError(error)
    },
  }), [actions, scope, scriptId])

  useEffect(() => {
    setSyncedView(initialView?.id === scriptId ? initialView : undefined)
    syncErrorRef.current = undefined
    setSyncError(undefined)
  }, [initialView, scriptId])

  useEffect(() => {
    setFocus(initialFocus ?? (initialView?.id === scriptId ? initialView.focus : undefined))
  }, [initialFocus, initialView, scriptId])

  useEffect(() => {
    lastFocus.current = focus
    let disposed = false
    void sync.start().catch((error: unknown) => {
      if (!disposed && syncErrorRef.current === undefined) {
        syncErrorRef.current = error
        setSyncError(error)
      }
    })
    return () => {
      disposed = true
      sync.dispose()
    }
  }, [sync])

  useEffect(() => {
    if (sameFocus(lastFocus.current, focus)) return
    lastFocus.current = focus
    syncErrorRef.current = undefined
    setSyncError(undefined)
    void sync.select(focus ? { focus } : {}).catch(setSyncError)
  }, [focus, sync])

  const view = syncedView?.id === scriptId ? syncedView : initialView?.id === scriptId ? initialView : undefined
  const focusPending = !view || (focus !== undefined && !sameFocus(view.focus, focus))
  const displayTitle = view?.title ?? initialTitle ?? ''
  const activeFocus = view?.focus ?? focus

  const focusedStage = useMemo(
    () => view?.method.stages.find(stage => stage.id === activeFocus?.stageId),
    [activeFocus?.stageId, view?.method.stages],
  )
  const focusedStep = useMemo(
    () => focusedStage?.steps.find(step => step.id === activeFocus?.stepId),
    [activeFocus?.stepId, focusedStage?.steps],
  )

  const handleEpisodeChange = (raw: string) => {
    if (!view || !activeFocus || focusedStep?.scope !== 'episode') return
    const episode = raw === 'series' ? null : Number.parseInt(raw, 10)
    if (episode === null || Number.isNaN(episode)) return
    setFocus({
      stageId: activeFocus.stageId,
      stepId: activeFocus.stepId,
      episode: Number.isNaN(episode) ? null : episode,
    })
  }

  const handleReload = () => {
    syncErrorRef.current = undefined
    setSyncError(undefined)
    void sync.refresh().catch(setSyncError)
  }

  const hasError = focusPending && syncError !== undefined
  const activeError = syncError

  if (view && !isSamePlaybookScope(view.scope, scope)) {
    return <p className={styles.stateBox} role="alert">{t('canvasUnavailable')}</p>
  }

  return (
    <div className={styles.detailShell} data-testid="playbook-script-detail">
      <header className={styles.detailHeader}>
        <div className={styles.detailBreadcrumb}>
          <button
            className={styles.secondaryButton}
            data-testid="script-detail-back"
            onClick={onBackToList}
            type="button"
          >
            ← {t('detailBackToList')}
          </button>
          <h2 className={styles.detailTitle} data-testid="script-detail-title">{displayTitle}</h2>
          {!focusPending ? (
            <>
              <button
                className={styles.methodChipButton}
                onClick={() => { onOpenMethodLibrary(view.method.id) }}
                type="button"
              >
                {formatMessage(t('detailMethodLabel'), { name: view.method.name })}
              </button>
              <span className={styles.countChip}>
                {formatMessage(t('scriptRevision'), { revision: view.revision })}
              </span>
            </>
          ) : null}
        </div>
        {!focusPending ? (
          <div className={styles.detailHeaderControls}>
            <label className={styles.scopeLabel}>
              <span>{t('detailEpisodeLabel')}</span>
              <select
                aria-label={t('detailEpisodeLabel')}
                className={styles.scopeSelect}
                onChange={event => { handleEpisodeChange(event.target.value) }}
                value={activeFocus?.episode === null || activeFocus?.episode === undefined ? 'series' : String(activeFocus.episode)}
              >
                {focusedStep?.scope === 'series' ? (
                  <option value="series">{t('detailSeriesEpisode')}</option>
                ) : view.episodes.map(ep => (
                  <option key={ep.episode} value={String(ep.episode)}>
                    {formatMessage(t('episodeNumberLabel'), { episode: ep.episode })} · {ep.title}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : null}
      </header>

      {hasError ? (
        <div className={styles.stateBox} data-testid="script-detail-error" role="alert">
          <p className={styles.stateTitle}>{t('detailError')}</p>
          <p className={styles.stateDesc}>{t(mapPlaybookErrorKey(activeError))}</p>
          <button className={styles.secondaryButton} onClick={handleReload} type="button">
            {t('detailReload')}
          </button>
        </div>
      ) : focusPending ? (
        <div className={styles.detailSkeletonGrid} data-testid="script-detail-loading" role="status">
          <div className={styles.skeletonColumn}>{t('detailLoading')}</div>
          <div className={styles.skeletonColumn} />
          <div className={styles.skeletonColumn} />
        </div>
      ) : null}

      {/* Keep the script's editor mounted while the next focus loads or retries. */}
      {view && (
        <div hidden={focusPending} className={focusPending ? undefined : styles.detailThreeColumn}>
          <nav aria-label={t('detailStagesHeading')} className={styles.detailColumn}>
            <h3 className={styles.detailColumnTitle}>{t('detailStagesHeading')}</h3>
            <ul className={styles.detailStageList}>
              {view.method.stages.map(stage => {
                const progress = view.stages.find(item => item.stageId === stage.id)
                return (
                  <li key={stage.id} className={styles.detailStageItem}>
                    <div className={styles.detailStageRow}>
                      <strong>{stage.title}</strong>
                      {progress ? (
                        <span className={styles.countChip}>
                          {progress.completed}/{progress.total}
                        </span>
                      ) : null}
                    </div>
                    <ul className={styles.detailStepList}>
                      {stage.steps.map(step => {
                        const isFocused = activeFocus?.stageId === stage.id && activeFocus.stepId === step.id
                        const nextEpisode = step.scope === 'series'
                          ? null
                          : (activeFocus?.episode ?? view.episodes[0]?.episode ?? 1)
                        return (
                          <li key={step.id}>
                            <button
                              aria-current={isFocused ? 'step' : undefined}
                              className={isFocused ? `${styles.detailStepButton} ${styles.detailStepButtonActive}` : styles.detailStepButton}
                              onClick={() => {
                                setFocus({ stageId: stage.id, stepId: step.id, episode: nextEpisode })
                              }}
                              type="button"
                            >
                              {step.title}
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  </li>
                )
              })}
            </ul>
          </nav>

          <section aria-label={t('detailWorkspaceHeading')} className={styles.detailColumn}>
            <h3 className={styles.detailColumnTitle}>{t('detailWorkspaceHeading')}</h3>
            <p className={styles.detailFocusSummary}>
              {formatMessage(t('detailFocusPosition'), {
                stage: focusedStage?.title ?? view.focus.stageId,
                step: focusedStep?.title ?? view.focus.stepId,
              })}
            </p>
            {view.activeRun ? (
              <p className={styles.detailStatusBanner} role="status">
                {formatMessage(t('detailActiveRun'), { state: view.activeRun.state })}
              </p>
            ) : null}
            <p className={styles.stateDesc}>
              {view.checkpoints.length > 0
                ? formatMessage(t('detailCheckpointsCount'), { count: view.checkpoints.length })
                : t('detailNoCheckpoints')}
            </p>
            {actions.compose && (
              <details>
                <summary className={styles.detailStepButton}>{t('composeTitle')}</summary>
                {scope.kind === 'project' && canvasId ? (
                  <ComposeEditor
                    key={`${scope.id}:${canvasId}:${scriptId}`}
                    actions={actions.compose}
                    scope={{ projectId: scope.id, canvasId }}
                    t={t}
                  />
                ) : <p className={styles.stateDesc}>{t('composeProject')}</p>}
              </details>
            )}
          </section>

          <aside aria-label={t('detailBasisHeading')} className={styles.detailColumn}>
            <h3 className={styles.detailColumnTitle}>{t('detailBasisHeading')}</h3>
            <p className={styles.detailBasisItem}>
              {formatMessage(t('detailSourceRef'), { version: view.source.version })}
            </p>
            {view.changes.length > 0 ? (
              <p className={styles.warningBanner} role="status">
                {formatMessage(t('detailStaleWarning'), { count: view.changes.length })}
              </p>
            ) : null}
            {view.waiting.length > 0 ? (
              <p className={styles.detailBasisItem}>
                {formatMessage(t('detailWaitingWarning'), { count: view.waiting.length })}
              </p>
            ) : null}
          </aside>
        </div>
      )}
    </div>
  )
}
