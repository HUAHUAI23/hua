/** Main Playbooks panel combining work list, method library, creation wizard, and the opened work with its retained conversation. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { PropsRenderSlots, SessionProviderComponent } from '@deepseek-ai/dsh-client-ui-slots/client'
import { WRITING_SCOPE } from '@hua/documents/types'
import type { CanvasId } from '@hua/ids'
import type { MethodId, MethodSummary, Position, ScriptId, ScriptSummary, ScriptView } from '@hua/playbooks/types'
import {
  IconArchiveOutlineRegular,
  IconListPenOutlineRegular, IconSearchOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { CreateScriptModal, emptyScriptDraft, type ScriptDraft } from './CreateScriptModal.tsx'
import {
  filterScripts,
  mapPlaybookErrorKey,
} from './domain.ts'
import type { TranslateFn as DocumentCopy } from '@hua/ui-documents/client'
import { Button, EmptyState, ProjectCard, ProjectGrid } from '@hua/ui-kit/client'
import type { ConversationDock } from './conversationDock.tsx'
import { formatMessage, type TranslateFn } from './locales.ts'
import { MethodLibraryView } from './MethodLibraryView.tsx'
import { PlaybookBookCover } from './PlaybookBookCover.tsx'
import { createPlaceStore, type PlaceStore } from './place.ts'
import { ScriptCard } from './ScriptCard.tsx'
import {
  playbooksKeys,
  useScriptsPagesQuery,
  type PlaybooksActions,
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
  readonly destinations?: import('./HandoffDialog.tsx').Destinations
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
  destinations,
  SessionProvider,
  renderSlot,
}: PlaybooksWorkspaceProps) {
  const activeScope = WRITING_SCOPE
  const [place] = useState(() => givenPlace ?? createPlaceStore())
  // 上次离开时作品仍打开着，直接回到原位置。
  const [restored, setRestored] = useState(() => place.read().open)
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
  const [draft, changeDraft] = useState<ScriptDraft>(emptyScriptDraft)

  const [boundSession, setBoundSession] = useState<{
    owner: string
    reference: SessionReference
  } | null>(null)
  const [sessionRestoring, setSessionRestoring] = useState(false)
  const [sessionError, setSessionError] = useState(false)
  const retainRef = useRef<SessionReference | null>(null)

  const owner = view === 'script' ? openedScript?.id : undefined
  const activeSession = boundSession?.owner === owner ? boundSession?.reference : undefined
  const selection = activeSession?.binding.session.projections.faceOf('huaCanvas')
  const subscribe = useCallback((listener: () => void) => selection?.subscribe(listener) ?? (() => {}), [selection])
  const selectedCanvas = useSyncExternalStore(subscribe, () => selection?.getSnapshot() as CanvasId | null | undefined)
  useEffect(() => {
    if (!owner) place.write({ open: undefined })
  }, [owner, place])
  const rememberPlace = useCallback((title: string, position: Position) => {
    if (owner) place.write({ open: { scriptId: owner, title, position } })
  }, [owner, place])
  const scriptsQuery = useScriptsPagesQuery(actions, activeScope)
  const allScripts = useMemo(
    () => scriptsQuery.data?.pages.flatMap(page => page.items) ?? [],
    [scriptsQuery.data],
  )
  const visibleScripts = useMemo(
    () => filterScripts(allScripts.filter(item => item.archived === archived), searchQuery),
    [allScripts, archived, searchQuery],
  )
  const searching = searchQuery.trim().length > 0

  // 切换作品立即撤下上一条会话，异步打开完成后再挂载对应输入框。
  useEffect(() => {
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

    const opening = new AbortController()
    const cancelled = () => opening.signal.aborted
    const bindSession = async () => {
      setSessionError(false)
      if (!actions.ensureWritingSession) return
      setSessionRestoring(true)
      const { sessionId: targetSessionId } = await actions.ensureWritingSession(owner, opening.signal)
      if (cancelled()) return
      const reference = actions.retainSession?.(targetSessionId)
      if (!reference) {
        setSessionRestoring(false)
        return
      }
      retainRef.current = reference
      try {
        await reference.ready
        if (retainRef.current === reference) setBoundSession({ owner, reference })
      } catch {
        if (retainRef.current === reference) {
          reference.release()
          retainRef.current = null
          setBoundSession(null)
          setSessionError(true)
        }
      } finally {
        if (!cancelled()) setSessionRestoring(false)
      }
    }

    void bindSession().catch(() => {
      if (!cancelled()) {
        setSessionRestoring(false)
        setSessionError(true)
      }
    })

    return () => {
      opening.abort()
      retainRef.current?.release()
      retainRef.current = null
    }
  }, [actions, owner])

  // Subscribe to cross-panel navigation requests.
  useEffect(() => {
    if (!actions.onNavigate) return
    return actions.onNavigate(target => {
      setRestored(undefined)
      void queryClient.invalidateQueries({ queryKey: playbooksKeys.all })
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

  const createFromSearch = useCallback(() => { openCreateModal(searchQuery.trim()) }, [openCreateModal, searchQuery])

  const clearSearch = useCallback(() => { setSearchQuery('') }, [])
  const openScriptSummary = useCallback((script: ScriptSummary) => {
    setRestored(undefined)
    setOpenedScript({ id: script.id, title: script.title })
    setView('script')
  }, [])

  const handleScriptCreated = useCallback((created: ScriptView) => {
    setCreateOpen(false)
    setArchived(false)
    changeDraft(() => emptyScriptDraft())
    setRestored(undefined)
    setOpenedScript({ id: created.id, title: created.title, snapshot: created })
    setView('script')
  }, [])

  const handleBackToList = useCallback(() => {
    setRestored(undefined)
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
  const working = view === 'script' && openedScript !== undefined

  return (
    <main className={styles.shell} data-testid="playbooks-workspace" data-view={working ? 'work' : 'library'}>
      <div className={styles.mainColumn}>
        {working ? null : <header className={styles.header} data-window-drag>
          <div className={styles.titleRow}>
            <h1 className={styles.title}>{t('workbenchTitle')}</h1>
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
          </div>

          {view !== 'script' ? (
            <div className={styles.headerActions}>
              {actions.openDocuments ? (
                <button className={styles.secondaryButton} data-testid="writing-documents"
                  onClick={() => { actions.openDocuments?.(activeScope) }} type="button">{documentCopy('panel')}</button>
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
                  onClick={createFromSearch}
                  type="button"
                >
                  + {t('newScript')}
                </button>
              ) : null}
            </div>
          ) : null}
        </header>}

        <div className={styles.body}>
          {view === 'script' && openedScript ? (
            <ScriptDetailShell
              key={openedScript.id}
              destinations={destinations}
              sessionId={activeSession?.sessionId}
              selectedCanvas={selectedCanvas ?? undefined}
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
          ) : view === 'methods' ? (
            <MethodLibraryView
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
                <EmptyState icon={<IconArchiveOutlineRegular />} title={t('archivedEmpty')} description={t('archivedEmptyHint')} testId="playbooks-archived-empty" />
              ) : searching && visibleScripts.length === 0 ? (
                <EmptyState icon={<IconSearchOutlineRegular />} title={t('searchEmptyTitle')}
                  description={formatMessage(t('searchEmptyDescription'), { query: searchQuery.trim() })}
                  action={<Button onClick={clearSearch}>{t('clearSearch')}</Button>}
                  testId="playbooks-search-empty" />
              ) : !archived && !visibleScripts.length && !scriptsQuery.hasNextPage ? (
                <EmptyState icon={<IconListPenOutlineRegular />} title={t('activeEmpty')}
                  description={t('activeEmptyHint')}
                  action={<Button variant="primary" onClick={createFromSearch}>{t('newScript')}</Button>}
                  testId="playbooks-scripts-empty" />
              ) : (
                <ProjectGrid count={visibleScripts.length} testId="playbooks-script-grid" t={t}>
                  {!archived && <ProjectCard
                    name={searching ? formatMessage(t('createNamedScript'), { name: searchQuery.trim() }) : t('newScript')}
                    data-testid="playbooks-new-script-card"
                    onClick={createFromSearch}
                    cover={<PlaybookBookCover draft t={t} />}
                    meta={t('newCardHint')} />}
                  {visibleScripts.map(script => (
                    <ScriptCard actions={actions} key={script.id} onOpen={openScriptSummary} script={script} t={t} />
                  ))}
                </ProjectGrid>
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

      {createOpen ? (
        <CreateScriptModal
          actions={actions}
          draft={draft}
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
