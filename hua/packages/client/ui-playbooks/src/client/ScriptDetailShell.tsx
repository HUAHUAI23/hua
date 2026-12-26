/** Opened script workbench shell preserving title/skeleton on load and synchronizing its focused view. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { CandidateDiff } from './CandidateDiff.tsx'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DocumentScope } from '@hua/documents/types'
import { PlaybookScriptSync } from '@hua/playbooks/sync'
import type { MethodId, Position, ScriptId, ScriptView } from '@hua/playbooks/types'
import type { CanvasId } from '@hua/ids'
import { EpisodeActions } from './WorkActions.tsx'
import { WritingReview } from './WritingReview.tsx'
import { ComposeEditor } from './ComposeEditor.tsx'
import { isSamePlaybookScope, mapPlaybookErrorKey } from './domain.ts'
import { EpisodeStageButtons } from './EpisodeStage.tsx'
import { BasisPath } from './BasisPath.tsx'
import { Manuscript, useManuscript } from './Manuscript.tsx'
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
  readonly sessionId?: SessionId | undefined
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
  sessionId,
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
  const [drawer, setDrawer] = useState<'steps' | 'basis' | null>(null)
  const [episode, setEpisode] = useState(initialView?.focus.episode ?? 1)
  const current = useRef<HTMLButtonElement>(null)
  const summary = useRef<HTMLHeadingElement>(null)
  const moving = useRef(false)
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
      setFocus(previous => previous ?? view.focus)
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

  useEffect(() => {
    if (drawer === 'steps') {
      current.current?.focus({ preventScroll: true })
      current.current?.scrollIntoView({ block: 'nearest', inline: 'center' })
    }
  }, [drawer])

  useEffect(() => {
    if (activeFocus?.episode) setEpisode(activeFocus.episode)
    if (!view) return
    if (moving.current) {
      moving.current = false
      summary.current?.focus()
    }
  }, [view, activeFocus?.episode])

  const navigate = useCallback((position: Position | null) => {
    if (!view) return
    if (!position) return actions.openDocuments?.(scope, view.source.documentId)
    setDrawer(null)
    if (sameFocus(view.focus, position)) return summary.current?.focus()
    moving.current = true
    setFocus(position)
  }, [actions, scope, view])

  const focusedStage = useMemo(
    () => view?.method.stages.find(stage => stage.id === activeFocus?.stageId),
    [activeFocus?.stageId, view?.method.stages],
  )
  const focusedStep = useMemo(
    () => focusedStage?.steps.find(step => step.id === activeFocus?.stepId),
    [activeFocus?.stepId, focusedStage?.steps],
  )

  const status = view?.changes.length ? 'outdated'
    : view?.activeRun?.state === 'awaiting_checkpoint' && sameFocus(view.activeRun.position, activeFocus) ? 'reviewing'
    : view?.waiting.length ? 'waiting' : view?.checkpoints.length ? 'complete' : undefined

  const handleReload = useCallback(() => {
    syncErrorRef.current = undefined
    setSyncError(undefined)
    void sync.refresh().catch(setSyncError)
  }, [sync])

  const handleEpisodesUpdated = useCallback((next: ScriptView, removed?: number) => {
    const active = view?.focus.episode
    setEpisode(current => Math.min(current, next.episodes.length))
    if (view && active && removed && removed <= active && active > 1) setFocus({ ...view.focus, episode: active - 1 })
    else handleReload()
  }, [view, handleReload])

  useEffect(() => actions.onDocumentUpdate?.(handleReload), [actions, handleReload])

  const episodeKey = view?.focus.episode ? view.episodeKeys[view.focus.episode - 1] : undefined
  const saved = view?.checkpoints.at(-1)
  const hasError = focusPending && syncError !== undefined
  const draft = useManuscript(actions, view)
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
        {!focusPending && view.method.stages.some(stage => stage.episodic) ? (
          <div className={styles.detailHeaderControls}>
            <label className={styles.scopeLabel}>
              <span>{t('detailEpisodeLabel')}</span>
              <select
                aria-label={t('detailEpisodeLabel')}
                className={styles.scopeSelect}
                onChange={event => { if (focusedStep?.scope === 'episode') navigate({ ...view.focus, episode: Number(event.target.value) }) }}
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
            <EpisodeActions actions={actions} script={view} t={t} onUpdated={handleEpisodesUpdated} />
            {canvasId && view.focus.episode !== null && episodeKey !== undefined && (
              <EpisodeStageButtons
                open={actions.openEpisodeStage}
                t={t}
                target={{
                  canvasId, scope, scriptId, scriptTitle: view.title, episodeKey,
                  position: { ...view.focus, episode: view.focus.episode },
                }}
              />
            )}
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
          <div className={styles.drawerControls}>
            {(['steps', 'basis'] as const).map(side => (
              <button key={side} className={styles.secondaryButton} type="button" aria-expanded={drawer === side}
                onClick={() => { setDrawer(drawer === side ? null : side) }}>
                {t(side === 'steps' ? 'detailStagesHeading' : 'detailBasisHeading')}
                {side === 'basis' && view.changes.length > 0 ? ` · ${view.changes.length}` : ''}
              </button>
            ))}
          </div>
          <nav data-open={drawer === 'steps'} aria-label={t('detailStagesHeading')} className={styles.detailColumn}>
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
                          : (activeFocus?.episode ?? episode)
                        return (
                          <li key={step.id}>
                            <button
                              ref={isFocused ? current : undefined}
                              aria-current={isFocused ? 'step' : undefined}
                              className={isFocused ? `${styles.detailStepButton} ${styles.detailStepButtonActive}` : styles.detailStepButton}
                              onClick={() => {
                                navigate({ stageId: stage.id, stepId: step.id, episode: nextEpisode })
                              }}
                              type="button"
                            >
                              {step.title}{isFocused && status ? ` · ${t(status)}` : ''}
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
            <h4 className={styles.detailFocusSummary} ref={summary} tabIndex={-1}>
              {formatMessage(t('detailFocusPosition'), { stage: focusedStage?.title ?? view.focus.stageId, step: focusedStep?.title ?? view.focus.stepId })} · {view.focus.episode === null ? t('detailSeriesEpisode') : formatMessage(t('episodeNumberLabel'), { episode: view.focus.episode })}
              {status && <span className={styles.countChip}>{t(status)}</span>}
            </h4>
            <WritingReview key={JSON.stringify(view.focus)} view={view} actions={actions} sessionId={sessionId}
              disabled={focusPending || activeError !== undefined} navigate={navigate} reload={handleReload} t={t} />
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
            {sessionId && view.activeRun?.state === 'awaiting_checkpoint' && sameFocus(view.activeRun.position, view.focus)
              && view.activeRun.chainRunId && !focusPending && !activeError && <CandidateDiff
                key={view.activeRun.id} session={sessionId} id={view.activeRun.chainRunId} saved={saved} actions={actions} t={t} />}
            {activeError !== undefined && <div role="alert">
              {t(mapPlaybookErrorKey(activeError))}
              <button className={styles.secondaryButton} type="button" onClick={handleReload}>{t('detailReload')}</button>
            </div>}
            {saved ? (
              <Manuscript draft={draft} key={saved.id} saved={saved} actions={actions} view={view} scope={scope}
                reload={handleReload} disabled={activeError !== undefined} t={t} />
            ) : <p className={styles.stateDesc}>{t('detailNoCheckpoints')}</p>}
          </section>

          <aside data-open={drawer === 'basis'} aria-label={t('detailBasisHeading')} className={styles.detailColumn}>
            <h3 className={styles.detailColumnTitle}>{t('detailBasisHeading')}</h3>
            <BasisPath pending={draft.data} view={view} navigate={navigate} t={t} />
          </aside>
        </div>
      )}
    </div>
  )
}
