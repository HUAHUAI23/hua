/** Main Playbooks workbench panel combining script library, method library, creation wizard, script detail shell, and retained right-hand conversation. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { PropsRenderSlots, SessionProviderComponent } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DocumentScope } from '@hua/documents/types'
import type { CanvasId } from '@hua/ids'
import type { MethodId, MethodSummary, Position, ScriptId, ScriptSummary, ScriptView } from '@hua/playbooks/types'
import { CreateScriptModal } from './CreateScriptModal.tsx'
import {
  computeBookCompletedStages,
  filterScripts,
  isSamePlaybookScope,
  mapPlaybookErrorKey,
  resolveCanvasPlaybookScope,
} from './domain.ts'
import { formatMessage, type TranslateFn } from './locales.ts'
import { MethodLibraryView } from './MethodLibraryView.tsx'
import { PlaybookBookCover } from './PlaybookBookCover.tsx'
import {
  playbooksKeys,
  useCanvasScopesQuery,
  useScriptsPagesQuery,
  type PlaybooksActions,
  type PlaybookNavigateTarget,
} from './queries.ts'
import { ScriptDetailShell } from './ScriptDetailShell.tsx'
import styles from './playbooks.module.css'

/** View mode inside the Playbooks main panel. */
export type PlaybooksPanelView = 'scripts' | 'methods' | 'script'

/** Props injected into `PlaybooksWorkspace` by the Cordis slot or test harness. */
export interface PlaybooksWorkspaceProps {
  readonly actions: PlaybooksActions
  readonly queryClient: QueryClient
  readonly t: TranslateFn
  readonly SessionProvider?: SessionProviderComponent
  readonly renderSlot?: PropsRenderSlots<'hua.playbooks.conversation'>['renderSlot']
}

function PlaybooksWorkspaceInner({
  actions,
  queryClient,
  t,
  SessionProvider,
  renderSlot,
}: PlaybooksWorkspaceProps) {
  const canvasesQuery = useCanvasScopesQuery(actions)
  const [workspace, setWorkspace] = useState<Pick<PlaybookNavigateTarget, 'canvasId' | 'scope'>>({})
  const [view, setView] = useState<PlaybooksPanelView>('scripts')
  const [searchQuery, setSearchQuery] = useState('')
  const [openedScript, setOpenedScript] = useState<{
    id: ScriptId
    title?: string
    snapshot?: ScriptView
    position?: Position
  }>()
  const [focusedMethodId, setFocusedMethodId] = useState<MethodId | undefined>()

  const [createOpen, setCreateOpen] = useState(false)
  const [createInitialTitle, setCreateInitialTitle] = useState('')
  const [createInitialMethod, setCreateInitialMethod] = useState<MethodSummary | undefined>()

  // Right-hand conversation column state (retained across list / methods / script views).
  const [conversationCollapsed, setConversationCollapsed] = useState(false)
  const [boundSession, setBoundSession] = useState<{
    canvasId: CanvasId
    reference: SessionReference
  } | null>(null)
  const [sessionRestoring, setSessionRestoring] = useState(false)
  const [sessionError, setSessionError] = useState(false)
  const retainRef = useRef<SessionReference | null>(null)

  const canvases = canvasesQuery.data ?? []
  const activeCanvas = canvases.find(canvas =>
    (!workspace.canvasId || canvas.id === workspace.canvasId)
    && (!workspace.scope || isSamePlaybookScope(resolveCanvasPlaybookScope(canvas.id, canvas.projectId), workspace.scope)),
  )
  const activeScope = useMemo<DocumentScope | undefined>(
    () => activeCanvas && resolveCanvasPlaybookScope(activeCanvas.id, activeCanvas.projectId),
    [activeCanvas?.id, activeCanvas?.projectId],
  )

  const activeSession = boundSession && boundSession.canvasId === activeCanvas?.id ? boundSession.reference : null
  useEffect(() => {
    if (view === 'script' && activeCanvas && activeScope && !workspace.canvasId) {
      setWorkspace({ canvasId: activeCanvas.id, scope: activeScope })
    }
  }, [activeCanvas, activeScope, view, workspace.canvasId])
  const scriptsQuery = useScriptsPagesQuery(actions, activeScope)
  const allScripts = useMemo(
    () => scriptsQuery.data?.pages.flatMap(page => page.items) ?? [],
    [scriptsQuery.data],
  )
  const visibleScripts = useMemo(
    () => filterScripts(allScripts, searchQuery),
    [allScripts, searchQuery],
  )
  const searching = searchQuery.trim().length > 0

  // Retain the active canvas's main conversation session when available.
  useEffect(() => {
    let disposed = false
    const releaseCurrent = () => {
      retainRef.current?.release()
      retainRef.current = null
      setBoundSession(null)
    }

    if (!activeCanvas || !actions.retainSession) {
      releaseCurrent()
      setSessionRestoring(false)
      setSessionError(false)
      return releaseCurrent
    }

    const bindSession = async () => {
      setSessionError(false)
      let targetSessionId = activeCanvas.sessionId
      if (!targetSessionId && actions.ensureMainSession) {
        setSessionRestoring(true)
        const ensured = await actions.ensureMainSession(activeCanvas.id)
        if (disposed) return
        targetSessionId = ensured.sessionId
      }
      if (!targetSessionId) {
        releaseCurrent()
        setSessionRestoring(false)
        return
      }
      setSessionRestoring(true)
      const reference = actions.retainSession?.(targetSessionId)
      if (!reference) {
        setSessionRestoring(false)
        return
      }
      const previous = retainRef.current
      retainRef.current = reference
      try {
        await reference.ready
        if (disposed) {
          reference.release()
          return
        }
        if (retainRef.current === reference) {
          setBoundSession({ canvasId: activeCanvas.id, reference })
          if (previous && previous !== reference) previous.release()
        }
      } catch {
        reference.release()
        if (!disposed && retainRef.current === reference) {
          retainRef.current = null
          setBoundSession(null)
          setSessionError(true)
        }
      } finally {
        if (!disposed) setSessionRestoring(false)
      }
    }

    void bindSession().catch(() => {
      if (!disposed) {
        setSessionRestoring(false)
        setSessionError(true)
      }
    })

    return () => {
      disposed = true
      retainRef.current?.release()
      retainRef.current = null
    }
  }, [actions, activeCanvas?.id, activeCanvas?.sessionId])

  // Subscribe to cross-panel navigation requests.
  useEffect(() => {
    if (!actions.onNavigate) return
    return actions.onNavigate(target => {
      if (target.canvasId || target.scope) {
        setWorkspace(target)
        void queryClient.invalidateQueries({ queryKey: playbooksKeys.canvases() })
      }
      setSearchQuery('')
      setCreateOpen(false)
      setFocusedMethodId(target.methodId)
      if (target.scriptId) {
        // Reopening the same card restores its position after a manual episode change.
        setOpenedScript({ id: target.scriptId, ...(target.position && { position: { ...target.position } }) })
        setView('script')
        return
      }
      if (target.view === 'methods' || target.methodId) {
        setView('methods')
        return
      }
      setView('scripts')
    })
  }, [actions, queryClient])

  // Refresh lists on connection reset.
  useEffect(() => {
    if (!actions.onReset) return
    return actions.onReset(() => {
      void queryClient.invalidateQueries({ queryKey: playbooksKeys.all })
    })
  }, [actions, queryClient])

  const openCreateModal = useCallback((initialTitle = '', initialMethod?: MethodSummary) => {
    setCreateInitialTitle(initialTitle)
    setCreateInitialMethod(initialMethod)
    setCreateOpen(true)
  }, [])

  const openScriptSummary = useCallback((script: ScriptSummary) => {
    if (!activeCanvas) return
    setWorkspace({ canvasId: activeCanvas.id, scope: script.scope })
    setOpenedScript({ id: script.id, title: script.title })
    setView('script')
  }, [activeCanvas])

  const handleScriptCreated = useCallback((created: ScriptView) => {
    setCreateOpen(false)
    setCreateInitialTitle('')
    setCreateInitialMethod(undefined)
    if (activeCanvas) setWorkspace({ canvasId: activeCanvas.id, scope: created.scope })
    setOpenedScript({ id: created.id, title: created.title, snapshot: created })
    setView('script')
  }, [activeCanvas])

  const handleBackToList = useCallback(() => {
    setView('scripts')
  }, [])

  const handleOpenMethodLibrary = useCallback((methodId?: MethodId) => {
    setFocusedMethodId(methodId)
    setView('methods')
  }, [])

  const handleUseMethod = useCallback((method: MethodSummary) => {
    openCreateModal('', method)
  }, [openCreateModal])

  const handleCloseCreate = useCallback(() => {
    setCreateOpen(false)
  }, [])

  const emptyConversation = useCallback(
    () => <div className={styles.conversationEmpty}>{t('conversationEmpty')}</div>,
    [t],
  )

  const scopeError = canvasesQuery.isError ? (
    <div className={styles.stateBox} data-testid="playbooks-scope-error" role="alert">
      <p className={styles.stateTitle}>{t('scopeError')}</p>
      <button
        className={styles.secondaryButton}
        onClick={() => { void canvasesQuery.refetch() }}
        type="button"
      >
        {t('retry')}
      </button>
    </div>
  ) : null

  return (
    <main
      className={styles.shell}
      data-conversation-collapsed={conversationCollapsed ? 'true' : 'false'}
      data-testid="playbooks-workspace"
    >
      <div className={styles.mainColumn}>
        <header className={styles.header}>
          <div className={styles.titleBlock}>
            <div className={styles.titleRow}>
              <h1 className={styles.title}>{t('workbenchTitle')}</h1>
              {activeScope ? (
                <div aria-label={t('workbenchTitle')} className={styles.segmented} role="group">
                  <button
                    aria-pressed={view === 'scripts' || view === 'script'}
                    className={view === 'scripts' || view === 'script' ? `${styles.segmentButton} ${styles.segmentButtonActive}` : styles.segmentButton}
                    data-testid="playbooks-tab-scripts"
                    onClick={() => { setView('scripts') }}
                    type="button"
                  >
                    {t('tabScripts')}
                  </button>
                  <button
                    aria-pressed={view === 'methods'}
                    className={view === 'methods' ? `${styles.segmentButton} ${styles.segmentButtonActive}` : styles.segmentButton}
                    data-testid="playbooks-tab-methods"
                    onClick={() => { setView('methods') }}
                    type="button"
                  >
                    {t('tabMethods')}
                  </button>
                </div>
              ) : null}
            </div>
            <p className={styles.subtitle}>{t('workbenchSubtitle')}</p>
          </div>

          <div className={styles.headerActions}>
            {canvases.length > 0 ? (
              <label className={styles.scopeLabel}>
                <span>{t('scopeLabel')}</span>
                <select
                  aria-label={t('scopeLabel')}
                  className={styles.scopeSelect}
                  data-testid="playbooks-scope-select"
                  onChange={event => {
                    const next = canvases.find(canvas => canvas.id === event.target.value)
                    if (next) {
                      setWorkspace({ canvasId: next.id })
                      setOpenedScript(undefined)
                      setFocusedMethodId(undefined)
                      setView('scripts')
                    }
                  }}
                  value={activeCanvas?.id ?? ''}
                >
                  {!activeCanvas && <option disabled value="">{t('noScopeTitle')}</option>}
                  {canvases.map(canvas => (
                    <option key={canvas.id} value={canvas.id}>{canvas.title}</option>
                  ))}
                </select>
              </label>
            ) : null}

            {activeScope && view !== 'script' ? (
              <input
                aria-label={view === 'methods' ? t('searchMethodsLabel') : t('searchScriptsLabel')}
                className={styles.searchInput}
                data-testid="playbooks-search-input"
                onChange={event => { setSearchQuery(event.target.value) }}
                placeholder={view === 'methods' ? t('searchMethodsPlaceholder') : t('searchScriptsPlaceholder')}
                type="search"
                value={searchQuery}
              />
            ) : null}

            <button
              className={styles.secondaryButton}
              data-testid="playbooks-back-to-canvas"
              onClick={() => { actions.openCanvas(activeCanvas?.id) }}
              type="button"
            >
              {t('backToCanvas')}
            </button>

            <button
              aria-expanded={!conversationCollapsed}
              className={styles.secondaryButton}
              data-testid="playbooks-toggle-conversation"
              onClick={() => { setConversationCollapsed(prev => !prev) }}
              type="button"
            >
              {conversationCollapsed ? t('conversationExpand') : t('conversationCollapse')}
            </button>

            {activeScope ? (
              <button
                className={styles.primaryButton}
                data-testid="playbooks-new-script-button"
                onClick={() => { openCreateModal(view === 'scripts' ? searchQuery.trim() : '') }}
                type="button"
              >
                + {t('newScript')}
              </button>
            ) : null}
          </div>
        </header>

        <div className={styles.body}>
          {canvasesQuery.isLoading ? (
            <div className={styles.stateBox} data-testid="playbooks-loading-scopes" role="status">
              {t('loadingScopes')}
            </div>
          ) : scopeError && (!activeScope || view !== 'methods') ? (
            scopeError
          ) : !activeScope ? (
            <div className={styles.stateBox} data-testid="playbooks-no-scope">
              <p className={styles.stateTitle}>{workspace.canvasId || workspace.scope ? t('canvasUnavailable') : t('noScopeTitle')}</p>
              <p className={styles.stateDesc}>{t('noScopeDescription')}</p>
              <button
                className={styles.primaryButton}
                onClick={() => { actions.openCanvas() }}
                type="button"
              >
                {t('backToCanvas')}
              </button>
            </div>
          ) : view === 'script' && openedScript ? (
            <ScriptDetailShell
              key={JSON.stringify([activeScope.kind, activeScope.id, activeCanvas?.id, openedScript.id])}
              canvasId={activeCanvas?.id}
              sessionId={activeSession?.sessionId}
              actions={actions}
              initialFocus={openedScript.position}
              initialTitle={openedScript.title}
              initialView={openedScript.snapshot}
              onBackToList={handleBackToList}
              onOpenMethodLibrary={handleOpenMethodLibrary}
              scope={activeScope}
              scriptId={openedScript.id}
              t={t}
            />
          ) : view === 'methods' ? (
            <MethodLibraryView
              scopeError={scopeError}
              key={activeCanvas?.id}
              actions={actions}
              onSelectMethod={setFocusedMethodId}
              onUseMethod={handleUseMethod}
              scope={activeScope}
              searchQuery={searchQuery}
              selectedMethodId={focusedMethodId}
              t={t}
            />
          ) : scriptsQuery.isLoading ? (
            <div className={styles.stateBox} data-testid="playbooks-scripts-loading" role="status">
              {t('scriptsLoading')}
            </div>
          ) : scriptsQuery.isError ? (
            <div className={styles.stateBox} data-testid="playbooks-scripts-error" role="alert">
              <p className={styles.stateTitle}>{t('scriptsError')}</p>
              <p className={styles.stateDesc}>{t(mapPlaybookErrorKey(scriptsQuery.error))}</p>
              <button
                className={styles.secondaryButton}
                onClick={() => { void scriptsQuery.refetch() }}
                type="button"
              >
                {t('retry')}
              </button>
            </div>
          ) : (
            <section className={styles.scriptsSection} data-testid="playbooks-scripts-section">
              <div className={styles.sectionHeader}>
                <h2 className={styles.sectionTitle}>
                  {searching ? t('searchResultsTitle') : t('scriptsSectionTitle')}
                </h2>
                <span className={styles.countChip}>{visibleScripts.length}</span>
              </div>

              {allScripts.length === 0 ? (
                <div className={styles.emptyGuideBox} data-testid="playbooks-scripts-empty">
                  <p className={styles.stateTitle}>{t('scriptsEmptyTitle')}</p>
                  <p className={styles.stateDesc}>{t('scriptsEmptyDescription')}</p>
                  <div className={styles.emptyActions}>
                    <button
                      className={styles.primaryButton}
                      onClick={() => { openCreateModal() }}
                      type="button"
                    >
                      + {t('newScript')}
                    </button>
                    <button
                      className={styles.secondaryButton}
                      onClick={() => { setView('methods') }}
                      type="button"
                    >
                      {t('tabMethods')}
                    </button>
                  </div>
                </div>
              ) : searching && visibleScripts.length === 0 ? (
                <div className={styles.stateBox} data-testid="playbooks-search-empty">
                  <p className={styles.stateTitle}>{t('searchEmptyTitle')}</p>
                  <p className={styles.stateDesc}>
                    {formatMessage(t('searchEmptyDescription'), { query: searchQuery.trim() })}
                  </p>
                  <div className={styles.emptyActions}>
                    <button
                      className={styles.secondaryButton}
                      onClick={() => { setSearchQuery('') }}
                      type="button"
                    >
                      {t('clearSearch')}
                    </button>
                    <button
                      className={styles.primaryButton}
                      onClick={() => { openCreateModal(searchQuery.trim()) }}
                      type="button"
                    >
                      {formatMessage(t('createNamedScript'), { name: searchQuery.trim() })}
                    </button>
                  </div>
                </div>
              ) : (
                <div className={styles.scriptGrid} data-testid="playbooks-script-grid">
                  {visibleScripts.map(script => (
                    <article key={script.id} className={styles.scriptCard}>
                      <button
                        aria-label={formatMessage(t('openScriptLabel'), { title: script.title })}
                        className={styles.scriptCardButton}
                        data-testid={`playbook-script-card-${script.id}`}
                        onClick={() => { openScriptSummary(script) }}
                        type="button"
                      >
                        <PlaybookBookCover
                          completedStages={computeBookCompletedStages(script.progress)}
                          t={t}
                        />
                        <div className={styles.scriptCardBody}>
                          <h3 className={styles.scriptCardTitle}>{script.title}</h3>
                          <div className={styles.scriptCardMeta}>
                            <span>
                              {formatMessage(t('scriptProgress'), {
                                completed: script.progress.completed,
                                total: script.progress.total,
                              })}
                            </span>
                            <span>
                              {formatMessage(t('scriptRevision'), { revision: script.revision })}
                            </span>
                          </div>
                        </div>
                      </button>
                    </article>
                  ))}

                  <button
                    className={styles.newScriptCard}
                    data-testid="playbooks-new-script-card"
                    onClick={() => { openCreateModal(searchQuery.trim()) }}
                    type="button"
                  >
                    <PlaybookBookCover draft t={t} />
                    <span className={styles.newScriptCardBody}>
                      <span className={styles.scriptCardTitle}>
                        {searching
                          ? formatMessage(t('createNamedScript'), { name: searchQuery.trim() })
                          : t('newScript')}
                      </span>
                      <span className={styles.newScriptCardHint}>{t('newCardHint')}</span>
                    </span>
                  </button>
                </div>
              )}

              {scriptsQuery.hasNextPage ? (
                <div className={styles.loadMoreRow}>
                  <button
                    className={styles.secondaryButton}
                    disabled={scriptsQuery.isFetchingNextPage}
                    onClick={() => { void scriptsQuery.fetchNextPage() }}
                    type="button"
                  >
                    {scriptsQuery.isFetchingNextPage ? t('loadingMore') : t('loadMore')}
                  </button>
                </div>
              ) : null}
            </section>
          )}
        </div>
      </div>

      {!conversationCollapsed ? (
        <aside
          aria-label={t('conversationHeading')}
          className={styles.conversationPane}
          data-testid="playbooks-conversation-pane"
        >
          <header className={styles.conversationHeader}>
            <span className={styles.conversationTitle}>{t('conversationHeading')}</span>
            {activeCanvas ? <span className={styles.countChip}>{activeCanvas.title}</span> : null}
          </header>
          <div className={styles.conversationBody}>
            {!activeCanvas ? (
              <p className={styles.conversationEmpty}>{t('conversationNoCanvas')}</p>
            ) : sessionRestoring ? (
              <p className={styles.conversationEmpty} role="status">{t('conversationRestoring')}</p>
            ) : sessionError ? (
              <p className={styles.conversationEmpty} role="alert">{t('conversationError')}</p>
            ) : SessionProvider && renderSlot ? (
              <SessionProvider empty={emptyConversation} session={activeSession ?? undefined}>
                {renderSlot('hua.playbooks.conversation', {})}
              </SessionProvider>
            ) : (
              <div className={styles.conversationEmpty} data-session-id={activeSession?.sessionId ?? ''}>
                {t('conversationEmpty')}
              </div>
            )}
          </div>
        </aside>
      ) : null}

      {createOpen && activeScope ? (
        <CreateScriptModal
          actions={actions}
          initialMethod={createInitialMethod}
          initialTitle={createInitialTitle}
          onClose={handleCloseCreate}
          onCreated={handleScriptCreated}
          scope={activeScope}
          t={t}
        />
      ) : null}
    </main>
  )
}

/**
 * Root Playbooks workspace component mounted into the Cordis `main` slot.
 * @param props - Injected actions, query client, translator, and optional slot runtime props.
 * @returns Playbooks workspace panel.
 */
export function PlaybooksWorkspace(props: PlaybooksWorkspaceProps) {
  return (
    <QueryClientProvider client={props.queryClient}>
      <PlaybooksWorkspaceInner {...props} />
    </QueryClientProvider>
  )
}
