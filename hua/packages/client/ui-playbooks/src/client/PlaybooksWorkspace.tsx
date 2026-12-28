/** Main Playbooks panel combining work list, method library, creation wizard, and the opened work with its retained conversation. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { QueryClientProvider, useQuery, type QueryClient } from '@tanstack/react-query'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { PropsRenderSlots, SessionProviderComponent } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DocumentScope } from '@hua/documents/types'
import type { CanvasListValue } from '@hua/canvas-yjs/types'
import type { MethodId, MethodSummary, Position, ScriptId, ScriptSummary, ScriptView } from '@hua/playbooks/types'
import { Menu, IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { CreateScriptModal, emptyScriptDraft, type ScriptDraft } from './CreateScriptModal.tsx'
import {
  filterScripts,
  isSamePlaybookScope,
  mapPlaybookErrorKey,
  resolveCanvasPlaybookScope,
} from './domain.ts'
import type { TranslateFn as DocumentCopy } from '@hua/ui-documents/client'
import { Select } from '@hua/ui-kit/client'
import type { ConversationDock } from './conversationDock.tsx'
import { formatMessage, type TranslateFn } from './locales.ts'
import { EpisodeLibrary } from './EpisodeLibrary.tsx'
import { MethodLibraryView } from './MethodLibraryView.tsx'
import { PlaybookBookCover } from './PlaybookBookCover.tsx'
import { createPlaceStore, type PlaceStore } from './place.ts'
import { ScriptCard } from './ScriptCard.tsx'
import {
  playbooksKeys,
  type PlaybookCanvasSummary,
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
  /** 文档编辑器与版本差异使用的词典。 */
  readonly documentCopy: DocumentCopy
  /** 本机记住的位置，省略时只在组件存续期间有效。 */
  readonly place?: PlaceStore
  readonly dock?: ConversationDock
  readonly SessionProvider?: SessionProviderComponent
  readonly renderSlot?: PropsRenderSlots<'hua.playbooks.conversation'>['renderSlot']
}

function PlaybooksWorkspaceInner({
  actions,
  queryClient,
  t,
  documentCopy,
  place: givenPlace,
  dock,
  SessionProvider,
  renderSlot,
}: PlaybooksWorkspaceProps) {
  const [all, setAll] = useState(false)
  const canvasesQuery = useQuery({
    queryKey: [...playbooksKeys.canvases(), 'directory'],
    queryFn: async (): Promise<Pick<CanvasListValue, 'currentProjectId' | 'workspaces'> & { items: readonly PlaybookCanvasSummary[] }> =>
      actions.directory ? actions.directory() : { items: await actions.listCanvases() },
  })
  const [place] = useState(() => givenPlace ?? createPlaceStore())
  // 上次离开时作品仍打开着，直接回到原位置。
  const [restored, setRestored] = useState(() => place.read().open)
  const [workspace, setWorkspace] = useState<Pick<PlaybookNavigateTarget, 'canvasId' | 'scope'>>(
    restored?.projectId ? { scope: { kind: 'project', id: restored.projectId } } : restored?.canvasId ? { canvasId: restored.canvasId } : {},
  )
  const [view, setView] = useState<PlaybooksPanelView>(restored ? 'script' : 'scripts')
  const [archived, setArchived] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [openedScript, setOpenedScript] = useState<{
    id: ScriptId
    title?: string
    snapshot?: ScriptView
    position?: Position
  } | undefined>(restored && {
    id: restored.scriptId, title: restored.title, ...(restored.position && { position: restored.position }),
  })
  const [focusedMethodId, setFocusedMethodId] = useState<MethodId | undefined>()

  const [createOpen, setCreateOpen] = useState(false)
  // 草稿随作用域保存，关闭弹窗或创建失败后内容仍在。
  const [drafts, setDrafts] = useState<Readonly<Record<string, ScriptDraft>>>({})
  const [canvasMenuOpen, setCanvasMenuOpen] = useState(false)

  const [boundSession, setBoundSession] = useState<{
    owner: string
    reference: SessionReference
  } | null>(null)
  const [sessionRestoring, setSessionRestoring] = useState(false)
  const [sessionError, setSessionError] = useState(false)
  const retainRef = useRef<SessionReference | null>(null)

  const canvases = canvasesQuery.data?.items ?? []
  const projects = canvasesQuery.data?.workspaces
  const selectedProject = workspace.scope?.kind === 'project' ? workspace.scope.id
    : workspace.canvasId ? canvases.find(item => item.id === workspace.canvasId)?.projectId
    : canvasesQuery.data?.currentProjectId
  const projectId = projects?.find(item => item.projectId === selectedProject)?.projectId
  const workspaceTitle = (id: string) => {
    const title = projects?.find(item => item.projectId === id)?.title
    return title === 'default-workspace' ? t('defaultWorkspace') : title
  }
  const matching = canvases.filter(canvas =>
    (!projects || canvas.projectId === projectId)
    && (!workspace.canvasId || canvas.id === workspace.canvasId)
    && (!workspace.scope || isSamePlaybookScope(resolveCanvasPlaybookScope(canvas.id, canvas.projectId), workspace.scope)),
  )
  // 没有指定画布时使用画布面板最近显示的那张。
  const current = actions.currentCanvas?.()
  const activeCanvas = matching.find(canvas => canvas.id === current) ?? matching[0]
  const activeScope = useMemo<DocumentScope | undefined>(
    () => projectId ? { kind: 'project', id: projectId }
      : activeCanvas && resolveCanvasPlaybookScope(activeCanvas.id, activeCanvas.projectId),
    [activeCanvas?.id, activeCanvas?.projectId, projectId],
  )

  const sessionCanvas = view === 'script' && !projectId ? activeCanvas : undefined
  const writingProject = view === 'script' ? projectId : undefined
  const owner = writingProject ?? sessionCanvas?.id
  const activeSession = boundSession && boundSession.owner === owner ? boundSession.reference : null
  const scopeKey = activeScope ? `${activeScope.kind}:${activeScope.id}` : ''
  const draft = drafts[scopeKey] ?? emptyScriptDraft()
  const changeDraft = useCallback((update: (draft: ScriptDraft) => ScriptDraft) => {
    setDrafts(all => ({ ...all, [scopeKey]: update(all[scopeKey] ?? emptyScriptDraft()) }))
  }, [scopeKey])
  useEffect(() => {
    if (view === 'script' && !projectId && activeCanvas && activeScope && !workspace.canvasId) {
      setWorkspace({ canvasId: activeCanvas.id, scope: activeScope })
    }
  }, [activeCanvas, activeScope, view, workspace.canvasId, projectId])
  // 记住的画布已删除时回到列表，不停在错误页。
  useEffect(() => {
    if (!restored || !canvasesQuery.data) return
    if (restored.projectId && restored.projectId === canvasesQuery.data.currentProjectId) return
    if (!restored.projectId && canvasesQuery.data.items.some(canvas => canvas.id === restored.canvasId)) return
    setRestored(undefined)
    place.write({ open: undefined })
    setWorkspace({})
    setOpenedScript(undefined)
    setView('scripts')
  }, [canvasesQuery.data, place, restored])
  const openScript = view === 'script' ? openedScript?.id : undefined
  useEffect(() => {
    if (!openScript) place.write({ open: undefined })
  }, [openScript, place])
  const canvasId = activeCanvas?.id
  const rememberPlace = useCallback((title: string, position: Position) => {
    if (openScript && (projectId || canvasId)) place.write({ open: {
      ...(projectId ? { projectId } : canvasId && { canvasId }), scriptId: openScript, title, position,
    } })
  }, [canvasId, projectId, openScript, place])
  const scriptsQuery = useScriptsPagesQuery(actions, activeScope, all && view === 'scripts' ? projects?.map(item => item.projectId) : undefined)
  const allScripts = useMemo(
    () => scriptsQuery.data?.pages.flatMap(page => page.items) ?? [],
    [scriptsQuery.data],
  )
  const visibleScripts = useMemo(
    () => filterScripts(allScripts.filter(item => item.archived === archived), searchQuery),
    [allScripts, archived, searchQuery],
  )
  const searching = searchQuery.trim().length > 0

  // 作品会话按工作区保留，兼容尚未迁移的独立画布。
  useEffect(() => {
    let disposed = false
    const releaseCurrent = () => {
      retainRef.current?.release()
      retainRef.current = null
      setBoundSession(null)
    }

    if (!owner || !actions.retainSession) {
      releaseCurrent()
      setSessionRestoring(false)
      setSessionError(false)
      return releaseCurrent
    }

    const bindSession = async () => {
      setSessionError(false)
      let targetSessionId = sessionCanvas?.sessionId
      if (writingProject && actions.ensureWritingSession) {
        setSessionRestoring(true)
        targetSessionId = (await actions.ensureWritingSession(writingProject)).sessionId
        if (disposed) return
      }
      if (!targetSessionId && sessionCanvas && actions.ensureMainSession) {
        setSessionRestoring(true)
        const ensured = await actions.ensureMainSession(sessionCanvas.id)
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
          setBoundSession({ owner, reference })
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
  }, [actions, owner, writingProject, sessionCanvas?.id, sessionCanvas?.sessionId])

  // Subscribe to cross-panel navigation requests.
  useEffect(() => {
    if (!actions.onNavigate) return
    return actions.onNavigate(target => {
      setRestored(undefined)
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
    changeDraft(current => ({
      ...current,
      title: current.title || initialTitle,
      method: initialMethod ?? current.method,
      requestId: initialMethod && initialMethod.id !== current.method?.id ? undefined : current.requestId,
    }))
    setCreateOpen(true)
  }, [changeDraft])

  const openScriptSummary = useCallback((script: ScriptSummary) => {
    setRestored(undefined)
    setWorkspace({ ...(!projects && activeCanvas && { canvasId: activeCanvas.id }), scope: script.scope })
    setOpenedScript({ id: script.id, title: script.title })
    setView('script')
  }, [activeCanvas, projects])

  const handleScriptCreated = useCallback((created: ScriptView) => {
    setCreateOpen(false)
    setArchived(false)
    changeDraft(() => emptyScriptDraft())
    setWorkspace({ ...(!projects && activeCanvas && { canvasId: activeCanvas.id }), scope: created.scope })
    setOpenedScript({ id: created.id, title: created.title, snapshot: created })
    setView('script')
  }, [activeCanvas, projects, changeDraft])

  const closeCanvasMenu = useCallback(() => { setCanvasMenuOpen(false) }, [])

  const changeWorkspaceFilter = useCallback((value: 'current' | 'all') => {
    setAll(value === 'all')
    setWorkspace({})
  }, [])

  const selectCanvas = useCallback((id: string) => {
    setCanvasMenuOpen(false)
    const next = canvasesQuery.data?.items.find(canvas => canvas.id === id)
    if (!next) return
    setWorkspace({ canvasId: next.id })
    setOpenedScript(undefined)
    setFocusedMethodId(undefined)
    setView('scripts')
  }, [canvasesQuery.data])

  const handleBackToList = useCallback(() => {
    if (projects) setWorkspace({})
    setRestored(undefined)
    setView('scripts')
  }, [projects])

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

  const conversation = sessionRestoring ? (
    <p className={styles.conversationEmpty} role="status">{t('conversationRestoring')}</p>
  ) : sessionError ? (
    <p className={styles.conversationEmpty} role="alert">{t('conversationError')}</p>
  ) : activeSession && SessionProvider && renderSlot ? (
    <SessionProvider session={activeSession}>
      {renderSlot('hua.playbooks.conversation', {})}
    </SessionProvider>
  ) : null
  // 打开的作品自带顶栏。
  const working = view === 'script' && activeScope !== undefined && openedScript !== undefined && !canvasesQuery.isError

  return (
    <main className={styles.shell} data-testid="playbooks-workspace" data-view={working ? 'work' : 'library'}>
      <div className={styles.mainColumn}>
        {working ? null : <header className={styles.header}>
          <div className={styles.titleRow}>
            <h1 className={styles.title}>{t('workbenchTitle')}</h1>
            {projects && view === 'scripts' ? (
              <div>
                <Select aria-label={t('workspaceFilter')} value={all ? 'all' : 'current'}
                  onChange={changeWorkspaceFilter}
                  options={[
                    { value: 'current', label: t('currentWorkspace') },
                    { value: 'all', label: t('allWorkspaces') },
                  ]} />
              </div>
            ) : !projects && canvases.length > (activeScope ? 1 : 0) && (view !== 'script' || !activeScope) ? (
              <Menu
                anchor={(
                  <button
                    aria-expanded={canvasMenuOpen}
                    aria-haspopup="menu"
                    className={styles.canvasMenuButton}
                    data-testid="playbooks-canvas-menu"
                    onClick={() => { setCanvasMenuOpen(open => !open) }}
                    title={t('canvasMenu')}
                    type="button"
                  >
                    <span className={styles.canvasMenuText}>{t('canvasMenu')}{activeCanvas ? ` · ${activeCanvas.title}` : ''}</span>
                    <IconChevronDownOutlineRegular aria-hidden="true" size={14} />
                  </button>
                )}
                autoFocus
                items={canvases.map(canvas => ({ id: canvas.id, label: canvas.title }))}
                maxVisibleRows={8}
                onClose={closeCanvasMenu}
                onSelect={selectCanvas}
                open={canvasMenuOpen}
                portal
                {...(activeCanvas && { selectedId: activeCanvas.id })}
              />
            ) : null}
            {activeScope ? (
              <div aria-label={t('workbenchTitle')} className={styles.segmented} role="group">
                <button
                  aria-pressed={view !== 'methods'}
                  className={view !== 'methods' ? `${styles.segmentButton} ${styles.segmentButtonActive}` : styles.segmentButton}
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

          {activeScope && view !== 'script' ? (
            <div className={styles.headerActions}>
              {actions.openDocuments ? (
                <button className={styles.secondaryButton} data-testid="writing-documents"
                  onClick={() => { actions.openDocuments?.(activeScope) }} type="button">{documentCopy('panel')}</button>
              ) : null}
              {view === 'scripts' && canvasId ? (
                <EpisodeLibrary actions={actions} canvasId={canvasId} key={canvasId} scope={activeScope} t={t} />
              ) : null}
              <input
                aria-label={view === 'methods' ? t('searchMethodsLabel') : t('searchScriptsLabel')}
                className={styles.searchInput}
                data-testid="playbooks-search-input"
                onChange={event => { setSearchQuery(event.target.value) }}
                placeholder={view === 'methods' ? t('searchMethodsPlaceholder') : t('searchScriptsPlaceholder')}
                type="search"
                value={searchQuery}
              />
              {view === 'scripts' ? (
                <button
                  className={styles.primaryButton}
                  data-testid="playbooks-new-script-button"
                  onClick={() => { openCreateModal(searchQuery.trim()) }}
                  type="button"
                >
                  + {t('newScript')}
                </button>
              ) : null}
            </div>
          ) : null}
        </header>}

        <div className={styles.body}>
          {canvasesQuery.isLoading ? (
            <div className={styles.stateBox} data-testid="playbooks-loading-scopes" role="status">
              {t('loadingScopes')}
            </div>
          ) : scopeError && (!activeScope || view !== 'methods') ? (
            scopeError
          ) : !activeScope && !(all && projects && view === 'scripts') ? (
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
          ) : view === 'script' && openedScript && activeScope ? (
            <ScriptDetailShell
              key={JSON.stringify([activeScope.kind, activeScope.id, activeCanvas?.id, openedScript.id])}
              sessionId={activeSession?.sessionId}
              sessionNotice={t(sessionError ? 'conversationError' : 'conversationRestoring')}
              actions={actions}
              place={place}
              conversation={conversation}
              dock={dock}
              documentCopy={documentCopy}
              onMissing={restored ? handleBackToList : undefined}
              onPlace={rememberPlace}
              initialFocus={openedScript.position}
              initialTitle={openedScript.title}
              initialView={openedScript.snapshot}
              onBackToList={handleBackToList}
              onOpenMethodLibrary={handleOpenMethodLibrary}
              scope={activeScope}
              scriptId={openedScript.id}
              t={t}
            />
          ) : view === 'methods' && activeScope ? (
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
            <section aria-label={t('workbenchTitle')} className={styles.scriptsSection} data-testid="playbooks-scripts-section">
              <div className={styles.segmented} role="group" aria-label={t('tabScripts')}>
                {[false, true].map(value => (
                  <button key={String(value)} type="button" aria-pressed={archived === value}
                    className={archived === value ? `${styles.segmentButton} ${styles.segmentButtonActive}` : styles.segmentButton}
                    onClick={() => { setArchived(value) }}>{t(value ? 'archivedWorks' : 'activeWorks')}</button>
                ))}
              </div>
              {archived && !searching && !visibleScripts.length && !scriptsQuery.hasNextPage ? (
                <p className={styles.stateBox}>{t('archivedEmpty')}</p>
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
                    <ScriptCard workspaceTitle={all ? workspaceTitle(script.scope.id) : undefined} actions={actions} key={script.id} onOpen={openScriptSummary} script={script} t={t} />
                  ))}

                  {!archived && activeScope && <button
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
                  </button>}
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

      {createOpen && activeScope ? (
        <CreateScriptModal
          actions={actions}
          draft={draft}
          key={scopeKey}
          onClose={handleCloseCreate}
          onDraftChange={changeDraft}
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
