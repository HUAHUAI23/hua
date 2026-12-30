/** Main Documents workspace panel combining document list, Plate editor shell, and conflict resolution. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button, Dialog, isSaveShortcut } from '@hua/ui-kit/client'
import { assetNames } from '@hua/story-assets/types'
import { useQuery, QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { WRITING_SCOPE } from '@hua/documents/types'
import type { DocumentAuthor, DocumentContent, DocumentId, DocumentKind, DocumentScope } from '@hua/documents/types'
import { buildDocumentConflict, type DocumentConflictState } from './conflict.ts'
import { ConflictDialog, type TranslateFn } from './ConflictDialog.tsx'
import { CreateDocumentModal, type CreateDocumentFormValues } from './CreateDocumentModal.tsx'
import styles from './documents.module.css'
import { DocumentPlateEditor, type DocumentEditorLabels } from './editor/DocumentPlateEditor.tsx'
import type { DocumentsLocaleKey } from './locales.ts'
import {
  documentsKeys,
  isDocumentVersionConflict,
  mapDocumentErrorKey,
  resolveCanvasDocumentScope,
  useCanvasScopesQuery,
  useCreateDocumentMutation,
  useDocumentContentQuery,
  useDocumentsListQuery,
  useDocumentStalenessQuery,
  useRestoreDocumentVersionMutation,
  useSaveDocumentMutation,
  type DocumentsActions,
} from './queries.ts'
import { RenderErrorBoundary } from './RenderErrorBoundary.tsx'
import { StalenessBanner } from './StalenessBanner.tsx'
import { buildAgentSyncPrompt, resolveBasisRefsForSync } from './version-diff.ts'
import { VersionHistoryDrawer } from './VersionHistoryDrawer.tsx'

/** Props injected into `DocumentsWorkspace` by the Cordis slot or test harness. */
export interface DocumentsWorkspaceProps {
  readonly actions: DocumentsActions
  readonly queryClient: QueryClient
  readonly t: TranslateFn
}

type KindFilter = 'all' | DocumentKind

function kindLocaleKey(kind: DocumentKind): DocumentsLocaleKey {
  if (kind === 'script') return 'kindScript'
  if (kind === 'storyboard') return 'kindStoryboard'
  return 'kindText'
}

function authorLocaleKey(author: DocumentAuthor): DocumentsLocaleKey {
  if (author === 'agent') return 'authorAgent'
  if (author === 'system') return 'authorSystem'
  return 'authorPerson'
}

function DocumentsWorkspaceInner({ actions, queryClient, t }: DocumentsWorkspaceProps) {
  const canvasesQuery = useCanvasScopesQuery(actions)
  const [selectedScope, setSelectedScope] = useState<DocumentScope | undefined>()
  const [kindFilter, setKindFilter] = useState<KindFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedDocumentId, setSelectedDocumentId] = useState<DocumentId | undefined>()
  const navigatedDocIdRef = useRef<DocumentId | undefined>(undefined)
  const [createOpen, setCreateOpen] = useState(false)
  const [createError, setCreateError] = useState<string | undefined>()

  // Editor draft state tracked against the loaded version for optimistic concurrency.
  const [draftDocId, setDraftDocId] = useState<DocumentId | undefined>()
  const [baseVersion, setBaseVersion] = useState<number>(0)
  const [baseContent, setBaseContent] = useState<string>('')
  const [draftContent, setDraftContent] = useState<string>('')
  const [saveError, setSaveError] = useState<string | undefined>()
  const [conflict, setConflict] = useState<DocumentConflictState | undefined>()
  const [conflictError, setConflictError] = useState<string | undefined>()
  const [resolvingConflict, setResolvingConflict] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [restoreError, setRestoreError] = useState<string | undefined>()
  const [restoreNotice, setRestoreNotice] = useState<string | undefined>()
  const [stalenessFeedback, setStalenessFeedback] = useState<string | undefined>()
  const [stalenessError, setStalenessError] = useState<string | undefined>()
  const [askingAgent, setAskingAgent] = useState(false)

  const scopes = useMemo(() => {
    const options = new Map<string, { scope: DocumentScope; label: string }>()
    const directory = canvasesQuery.data
    for (const item of directory?.workspaces ?? []) {
      options.set('project:' + item.projectId, { scope: { kind: 'project', id: item.projectId }, label: item.title === 'default-workspace' ? t('defaultWorkspace') : item.title })
    }
    for (const canvas of directory?.items ?? []) {
      const scope = resolveCanvasDocumentScope(canvas)
      if (scope.kind === 'project') {
        const key = `project:${scope.id}`
        if (!options.has(key)) options.set(key, { scope, label: `${t('scopeProject')} · ${canvas.title}` })
      }
      if (directory?.workspaces && canvas.projectId) continue
      options.set(`canvas:${canvas.id}`, { scope: { kind: 'canvas', id: canvas.id }, label: canvas.title })
    }
    return options
  }, [canvasesQuery.data, t])
  const selectedCanvas = selectedScope?.kind === 'canvas' && canvasesQuery.data?.workspaces
    ? canvasesQuery.data.items.find(item => item.id === selectedScope.id) : undefined
  const current = canvasesQuery.data?.currentProjectId
  const scopeKey = selectedCanvas?.projectId ? 'project:' + selectedCanvas.projectId
    : selectedScope ? `${selectedScope.kind}:${selectedScope.id}` : current ? 'project:' + current : scopes.keys().next().value
  const writing = selectedScope?.kind === 'project' && selectedScope.id === WRITING_SCOPE.id
  const activeScope = writing ? WRITING_SCOPE : scopeKey ? scopes.get(scopeKey)?.scope : undefined

  const listQuery = useDocumentsListQuery(
    actions,
    activeScope,
    kindFilter === 'all' ? undefined : kindFilter,
  )

  const filteredDocuments = useMemo(() => {
    const items = listQuery.data ?? []
    const needle = searchQuery.trim().toLowerCase()
    if (!needle) return items
    return items.filter(item => item.title.toLowerCase().includes(needle))
  }, [listQuery.data, searchQuery])

  // Subscribe to cross-panel document navigation requests (e.g. from canvas document_ref cards).
  useEffect(() => {
    if (!actions.onNavigate) return
    return actions.onNavigate(target => {
      if (target.scope) setSelectedScope(target.scope)
      setKindFilter('all')
      setSearchQuery('')
      navigatedDocIdRef.current = target.documentId
      setSelectedDocumentId(target.documentId)
      if (!target.documentId) return
      void queryClient.invalidateQueries({ queryKey: documentsKeys.content(target.documentId) })
      void queryClient.invalidateQueries({ queryKey: documentsKeys.staleness(target.documentId) })
    })
  }, [actions, queryClient])

  // Clear selection if active document no longer exists in the active scope,
  // unless it was explicitly navigated to (so deleted documents still surface a clear error state).
  useEffect(() => {
    if (!selectedDocumentId) return
    const items = listQuery.data
    if (!items) return
    if (items.some(item => item.id === selectedDocumentId)) {
      if (navigatedDocIdRef.current === selectedDocumentId) {
        navigatedDocIdRef.current = undefined
      }
      return
    }
    if (navigatedDocIdRef.current === selectedDocumentId) return
    if (items.length > 0) {
      setSelectedDocumentId(undefined)
    }
  }, [listQuery.data, selectedDocumentId])

  const contentQuery = useDocumentContentQuery(actions, selectedDocumentId)
  const stalenessQuery = useDocumentStalenessQuery(actions, selectedDocumentId)
  const createMutation = useCreateDocumentMutation(actions)
  const saveMutation = useSaveDocumentMutation(actions)
  const restoreMutation = useRestoreDocumentVersionMutation(actions)

  const upstreamTitles = useMemo<Readonly<Record<string, string>>>(() => {
    const map: Record<string, string> = {}
    for (const item of listQuery.data ?? []) {
      map[item.id] = item.title
    }
    return map
  }, [listQuery.data])

  const loadedDoc = contentQuery.data
  const storyboard = loadedDoc?.document.kind === 'storyboard'
  const promptAssets = useQuery({
    queryKey: [...documentsKeys.all, 'prompt-assets', activeScope],
    enabled: Boolean(storyboard && activeScope && actions.listPromptAssets),
    queryFn: () => activeScope && actions.listPromptAssets ? actions.listPromptAssets(activeScope) : [],
  })
  const names = useMemo(() => assetNames(storyboard ? promptAssets.data ?? [] : []), [storyboard, promptAssets.data])
  // Feeding a quoted prefix back to Plate would replace the editor during typing.
  const [edit, setEdit] = useState<{ id: typeof draftDocId, names: typeof names, stored: string, shown: string }>()
  const local = edit && edit.id === draftDocId && edit.names === names && edit.stored === draftContent
  if (edit && !local) setEdit(undefined)
  const shownContent = local ? edit.shown : names.display(draftContent)
  const { choices } = names.encode(shownContent)
  const blocked = storyboard && Boolean(actions.listPromptAssets) && (promptAssets.isPending || promptAssets.isError || choices.length > 0)

  // Sync loaded document into draft state when switching documents or loading initial content.
  useEffect(() => {
    if (!loadedDoc) return
    if (draftDocId !== loadedDoc.documentId) {
      setDraftDocId(loadedDoc.documentId)
      setBaseVersion(loadedDoc.version)
      setBaseContent(loadedDoc.content)
      setDraftContent(loadedDoc.content)
      setSaveError(undefined)
      setConflict(undefined)
      setConflictError(undefined)
      setRestoreError(undefined)
      setRestoreNotice(undefined)
      setStalenessFeedback(undefined)
      setStalenessError(undefined)
      return
    }
    // If clean (no unsaved local edits) and remote version advanced, adopt the newer version.
    if (draftContent === baseContent && loadedDoc.version !== baseVersion) {
      setBaseVersion(loadedDoc.version)
      setBaseContent(loadedDoc.content)
      setDraftContent(loadedDoc.content)
    }
  }, [baseContent, baseVersion, draftContent, draftDocId, loadedDoc])

  const isDirty = Boolean(loadedDoc && draftDocId === loadedDoc.documentId && draftContent !== baseContent)

  const [leave, setLeave] = useState<() => void>()
  const cancelLeave = useCallback(() => { setLeave(undefined) }, [])
  useLayoutEffect(() => {
    if (!isDirty) return
    return actions.deferLeave?.(resume => { setLeave(() => resume) })
  }, [actions, isDirty])

  const editorLabels = useMemo<DocumentEditorLabels>(() => ({
    formatting: t('toolbarFormatting'),
    readOnly: t('toolbarReadOnly'),
    bold: t('toolbarBold'),
    italic: t('toolbarItalic'),
    code: t('toolbarCode'),
    subheading: t('toolbarSubheading'),
    bulletList: t('toolbarBulletList'),
    orderedList: t('toolbarOrderedList'),
    quote: t('toolbarQuote'),
    insert: t('slashInsert'),
    recordCharacter: t('slashRecordChar'),
    recordSequence: t('slashRecordSeq'),
    recordEpisode: t('slashRecordEp'),
    recordKindLabels: {
      char: t('recordKindChar'),
      ep: t('recordKindEp'),
      seq: t('recordKindSeq'),
      state: t('recordKindState'),
      thread: t('recordKindThread'),
    },
  }), [t])

  const openConflictFromLatest = useCallback(async (
    docId: DocumentId,
    expectedVersion: number,
    localDraft: string,
  ) => {
    try {
      const latest = await actions.readDocument(docId)
      setConflict(buildDocumentConflict(expectedVersion, localDraft, latest))
      setConflictError(undefined)
    } catch (readError) {
      setSaveError(t(mapDocumentErrorKey(readError)))
    }
  }, [actions, t])

  const handleSave = useCallback(async () => {
    if (blocked || !loadedDoc || saveMutation.isPending) return
    setSaveError(undefined)
    try {
      const saved = await saveMutation.mutateAsync({
        id: loadedDoc.documentId,
        content: draftContent,
        options: { expectedVersion: baseVersion, author: 'person' },
      })
      setBaseVersion(saved.version)
      setBaseContent(saved.content)
      setDraftContent(saved.content)
      setConflict(undefined)
      return true
    } catch (error) {
      if (isDocumentVersionConflict(error)) {
        await openConflictFromLatest(loadedDoc.documentId, baseVersion, draftContent)
        return
      }
      setSaveError(t(mapDocumentErrorKey(error)))
    }
  }, [baseVersion, blocked, draftContent, loadedDoc, openConflictFromLatest, saveMutation, t])

  useEffect(() => {
    if (!loadedDoc || conflict || leave) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isSaveShortcut(event)) {
        event.preventDefault()
        if (!event.repeat && isDirty) void handleSave()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => { window.removeEventListener('keydown', handleKeyDown) }
  }, [conflict, handleSave, isDirty, leave, loadedDoc])

  const handleRefreshLatest = useCallback(() => {
    if (!conflict) return
    const refreshed: DocumentContent | undefined = loadedDoc
      ? {
          ...loadedDoc,
          version: conflict.remoteVersion,
          author: conflict.remoteAuthor,
          content: conflict.remoteContent,
          document: {
            ...loadedDoc.document,
            currentVersion: conflict.remoteVersion,
            updatedAt: conflict.remoteUpdatedAt,
          },
        }
      : undefined
    setBaseVersion(conflict.remoteVersion)
    setBaseContent(conflict.remoteContent)
    setDraftContent(conflict.remoteContent)
    setConflict(undefined)
    setConflictError(undefined)
    setSaveError(undefined)
    if (refreshed) {
      queryClient.setQueryData(documentsKeys.content(conflict.documentId), refreshed)
    }
    void queryClient.invalidateQueries({ queryKey: documentsKeys.content(conflict.documentId) })
    void queryClient.invalidateQueries({ queryKey: documentsKeys.lists() })
  }, [conflict, loadedDoc, queryClient])

  const handleSaveAsNewVersion = useCallback(async () => {
    if (!conflict || resolvingConflict) return
    setResolvingConflict(true)
    setConflictError(undefined)
    try {
      const saved = await saveMutation.mutateAsync({
        id: conflict.documentId,
        content: conflict.localContent,
        options: { expectedVersion: conflict.remoteVersion, author: 'person' },
      })
      setBaseVersion(saved.version)
      setBaseContent(saved.content)
      setDraftContent(saved.content)
      setConflict(undefined)
      setSaveError(undefined)
    } catch (error) {
      if (isDocumentVersionConflict(error)) {
        await openConflictFromLatest(conflict.documentId, conflict.remoteVersion, conflict.localContent)
      } else {
        setConflictError(t(mapDocumentErrorKey(error)))
      }
    } finally {
      setResolvingConflict(false)
    }
  }, [conflict, openConflictFromLatest, resolvingConflict, saveMutation, t])

  const handleCreateSubmit = useCallback(async (values: CreateDocumentFormValues) => {
    if (!activeScope) return
    setCreateError(undefined)
    try {
      const created = await createMutation.mutateAsync({
        scope: activeScope,
        input: {
          kind: values.kind,
          title: values.title,
          content: values.content,
          author: 'person',
        },
      })
      setCreateOpen(false)
      setSelectedDocumentId(created.id)
      if (kindFilter !== 'all' && kindFilter !== created.kind) {
        setKindFilter('all')
      }
    } catch (error) {
      setCreateError(t(mapDocumentErrorKey(error)))
    }
  }, [activeScope, createMutation, kindFilter, t])

  const handleManualRefresh = useCallback(() => {
    if (!selectedDocumentId) return
    void queryClient.invalidateQueries({ queryKey: documentsKeys.content(selectedDocumentId) })
    void queryClient.invalidateQueries({ queryKey: documentsKeys.history(selectedDocumentId) })
    void queryClient.invalidateQueries({ queryKey: documentsKeys.staleness(selectedDocumentId) })
    void queryClient.invalidateQueries({ queryKey: documentsKeys.lists() })
  }, [queryClient, selectedDocumentId])

  const handleRestoreVersion = useCallback(async (version: number) => {
    if (!loadedDoc || restoreMutation.isPending) return
    setRestoreError(undefined)
    setRestoreNotice(undefined)
    try {
      const restored = await restoreMutation.mutateAsync({
        id: loadedDoc.documentId,
        version,
        options: { expectedVersion: baseVersion, author: 'person' },
      })
      setBaseVersion(restored.version)
      setBaseContent(restored.content)
      setDraftContent(restored.content)
      setConflict(undefined)
      setSaveError(undefined)
      setRestoreNotice(t('historyRestoredNotice', { fromVersion: version, newVersion: restored.version }))
    } catch (error) {
      if (isDocumentVersionConflict(error)) {
        await openConflictFromLatest(loadedDoc.documentId, baseVersion, draftContent)
        return
      }
      setRestoreError(t(mapDocumentErrorKey(error)))
    }
  }, [baseVersion, draftContent, loadedDoc, openConflictFromLatest, restoreMutation, t])

  const handleRestoreVersionSync = useCallback((version: number) => {
    void handleRestoreVersion(version)
  }, [handleRestoreVersion])

  const handleSyncBasis = useCallback(async () => {
    if (!loadedDoc || !stalenessQuery.data?.stale || saveMutation.isPending) return
    setStalenessError(undefined)
    setStalenessFeedback(undefined)
    const nextBasisRefs = resolveBasisRefsForSync(loadedDoc.basisRefs, stalenessQuery.data.changes)
    try {
      const saved = await saveMutation.mutateAsync({
        id: loadedDoc.documentId,
        content: draftContent,
        options: {
          expectedVersion: baseVersion,
          author: 'person',
          basisRefs: nextBasisRefs,
        },
      })
      setBaseVersion(saved.version)
      setBaseContent(saved.content)
      setDraftContent(saved.content)
      setStalenessFeedback(t('stalenessSyncedNotice'))
    } catch (error) {
      if (isDocumentVersionConflict(error)) {
        await openConflictFromLatest(loadedDoc.documentId, baseVersion, draftContent)
        return
      }
      setStalenessError(t(mapDocumentErrorKey(error)))
    }
  }, [baseVersion, draftContent, loadedDoc, openConflictFromLatest, saveMutation, stalenessQuery.data, t])

  const handleSyncBasisSync = useCallback(() => {
    void handleSyncBasis()
  }, [handleSyncBasis])

  const handleAskAgentSync = useCallback(async () => {
    if (!loadedDoc || !stalenessQuery.data?.stale || askingAgent) return
    setAskingAgent(true)
    setStalenessError(undefined)
    setStalenessFeedback(undefined)
    const prompt = buildAgentSyncPrompt(
      loadedDoc.document.title,
      loadedDoc.documentId,
      stalenessQuery.data.changes,
      upstreamTitles,
    )
    try {
      if (actions.requestAgentSync) {
        const result = await actions.requestAgentSync({
          documentId: loadedDoc.documentId,
          documentTitle: loadedDoc.document.title,
          changes: stalenessQuery.data.changes,
          prompt,
        })
        if (result.handled) {
          setStalenessFeedback(result.message ?? t('stalenessAgentRequested'))
          return
        }
      }
      try {
        await navigator.clipboard.writeText(prompt)
      } catch (clipboardError) {
        // Clipboard access may be unavailable in headless or non-secure contexts.
        void clipboardError
      }
      setStalenessFeedback(t('stalenessAgentPromptCopied'))
    } catch (error) {
      setStalenessError(t(mapDocumentErrorKey(error)))
    } finally {
      setAskingAgent(false)
    }
  }, [actions, askingAgent, loadedDoc, stalenessQuery.data, t, upstreamTitles])

  const handleAskAgentSyncSync = useCallback(() => {
    void handleAskAgentSync()
  }, [handleAskAgentSync])

  const handleCloseHistory = useCallback(() => {
    setHistoryOpen(false)
  }, [])

  const handleEditorChange = useCallback((next: string) => {
    const stored = names.encode(next).text
    setEdit({ id: draftDocId, names, stored, shown: next })
    setDraftContent(stored)
    setSaveError(undefined)
  }, [draftDocId, names])

  const handleCloseCreateModal = useCallback(() => {
    setCreateOpen(false)
  }, [])

  const handleCreateSubmitSync = useCallback((values: CreateDocumentFormValues) => {
    void handleCreateSubmit(values)
  }, [handleCreateSubmit])

  const handleSaveAsNewVersionSync = useCallback(() => {
    void handleSaveAsNewVersion()
  }, [handleSaveAsNewVersion])

  const handleKeepEditing = useCallback(() => {
    setConflict(undefined)
    setConflictError(undefined)
  }, [])

  const totalCount = listQuery.data?.length ?? 0
  const emptyDescription = writing ? 'writingEmpty' : 'emptyListDescription'

  const discardLeave = useCallback(() => {
    setLeave(undefined)
    leave?.()
  }, [leave])
  const saveLeave = useCallback(() => {
    void handleSave().then(saved => {
      setLeave(undefined)
      if (saved) leave?.()
    })
  }, [handleSave, leave])

  return (
    <div className={styles.workspace} data-testid="documents-workspace">
      <header className={styles.header} data-window-drag>
        <div className={styles.titleBlock}>
          <div className={styles.titleRow}>
            <h2 className={styles.title}>{t('boardTitle')}</h2>
            <span className={styles.countChip}>{t('countSummary', { count: totalCount })}</span>
          </div>
          <p className={styles.subtitle}>{t(writing ? 'writingSubtitle' : 'boardSubtitle')}</p>
        </div>

        <div className={styles.headerActions}>
          {(!writing || scopes.size > 0) && <label className={styles.scopeLabel}>
            <span>{t('scopeLabel')}</span>
            <select
              className={styles.scopeSelect}
              aria-label={t('scopeLabel')}
              disabled={scopes.size === 0 || saveMutation.isPending}
              value={activeScope && !writing ? scopeKey : ''}
              onChange={event => {
                const target = scopes.get(event.target.value)
                if (target) {
                  const switchScope = () => {
                    setSelectedScope(target.scope)
                    setSelectedDocumentId(undefined)
                    setKindFilter('all')
                    setSearchQuery('')
                  }
                  if (isDirty) setLeave(() => switchScope)
                  else switchScope()
                }
              }}
            >
              {writing && <option value="" disabled>{t('browseWorkspace')}</option>}
              {!activeScope && <option value="" disabled>{t(scopes.size ? 'scopeUnavailable' : 'scopeEmpty')}</option>}
              {Array.from(scopes, ([key, option]) => (
                <option key={key} value={key}>{option.label}</option>
              ))}
            </select>
          </label>}

          <button
            type="button"
            className={styles.primaryButton}
            disabled={!activeScope}
            onClick={() => {
              setCreateError(undefined)
              setCreateOpen(true)
            }}
          >
            {t('newDocument')}
          </button>
        </div>
      </header>

      {canvasesQuery.isPending ? (
        <div className={styles.stateBox} role="status" data-testid="documents-loading-scopes">
          <p className={styles.stateTitle}>{t('loadingList')}</p>
        </div>
      ) : canvasesQuery.isError ? (
        <div className={styles.stateBox} role="alert" data-testid="documents-error-scopes">
          <p className={styles.stateTitle}>{t(mapDocumentErrorKey(canvasesQuery.error))}</p>
          <button type="button" className={styles.secondaryButton} onClick={() => { void canvasesQuery.refetch() }}>
            {t('retry')}
          </button>
        </div>
      ) : !activeScope ? (
        <div className={styles.stateBox} data-testid="documents-no-scope">
          <p className={styles.stateTitle}>{t(scopes.size ? 'scopeUnavailable' : 'noScopeTitle')}</p>
          <p className={styles.stateDescription}>{t(scopes.size ? 'chooseScope' : 'noScopeDescription')}</p>
        </div>
      ) : (
        <div className={styles.body}>
          <aside className={styles.sidebar}>
            <div className={styles.filterTabs} role="tablist" aria-label={t('createKindLabel')}>
              {(['all', 'script', 'storyboard', 'text'] as const).map(tab => {
                if (writing && tab === 'storyboard') return null
                const labelKey: DocumentsLocaleKey = tab === 'all' ? 'filterAll' : kindLocaleKey(tab)
                const active = kindFilter === tab
                return (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`${styles.filterTab ?? ''} ${active ? (styles.filterTabActive ?? '') : ''}`.trim()}
                    onClick={() => { setKindFilter(tab) }}
                  >
                    {t(labelKey)}
                  </button>
                )
              })}
            </div>

            <div className={styles.searchBox}>
              <input
                type="search"
                className={styles.searchInput}
                value={searchQuery}
                placeholder={t('searchPlaceholder')}
                aria-label={t('searchPlaceholder')}
                onChange={event => { setSearchQuery(event.target.value) }}
              />
            </div>

            <div className={styles.listContainer} data-testid="documents-list">
              {listQuery.isPending ? (
                <div className={styles.stateBox} role="status" data-testid="documents-list-loading">
                  <p className={styles.stateDescription}>{t('loadingList')}</p>
                </div>
              ) : listQuery.isError ? (
                <div className={styles.stateBox} role="alert" data-testid="documents-list-error">
                  <p className={styles.stateTitle}>{t(mapDocumentErrorKey(listQuery.error))}</p>
                  <button type="button" className={styles.secondaryButton} onClick={() => { void listQuery.refetch() }}>
                    {t('retry')}
                  </button>
                </div>
              ) : filteredDocuments.length === 0 ? (
                <div className={styles.stateBox} data-testid="documents-list-empty">
                  <p className={styles.stateTitle}>
                    {totalCount === 0 ? t('emptyListTitle') : t('emptyFilteredTitle')}
                  </p>
                  <p className={styles.stateDescription}>
                    {t(totalCount === 0 ? emptyDescription : 'emptyFilteredDescription')}
                  </p>
                </div>
              ) : (
                filteredDocuments.map(doc => {
                  const selected = doc.id === selectedDocumentId
                  return (
                    <button
                      key={doc.id}
                      type="button"
                      className={`${styles.docItem ?? ''} ${selected ? (styles.docItemSelected ?? '') : ''}`.trim()}
                      aria-current={selected ? 'true' : undefined}
                      onClick={() => { setSelectedDocumentId(doc.id) }}
                    >
                      <span className={styles.docItemTitle}>{doc.title}</span>
                      <span className={styles.docItemMeta}>
                        <span className={styles.kindBadge}>{t(kindLocaleKey(doc.kind))}</span>
                        <span>{t('versionBadge', { version: doc.currentVersion })}</span>
                      </span>
                    </button>
                  )
                })
              )}
            </div>
          </aside>

          <main className={styles.editorPane}>
            <RenderErrorBoundary area="editor" resetKey={selectedDocumentId} message={t('errorRender')} retryLabel={t('retry')}>
              {!selectedDocumentId ? (
                <div className={styles.stateBox} data-testid="documents-empty-selection">
                  <p className={styles.stateTitle}>{t('emptySelectionTitle')}</p>
                  <p className={styles.stateDescription}>{t('emptySelectionDescription')}</p>
                </div>
              ) : contentQuery.isPending || (!contentQuery.isError && loadedDoc && draftDocId !== loadedDoc.documentId) ? (
                // The draft lags the loaded document by one render; the editor must not mount with another draft.
                <div className={styles.stateBox} role="status" data-testid="documents-editor-loading">
                  <p className={styles.stateTitle}>{t('loadingDocument')}</p>
                </div>
              ) : contentQuery.isError || !loadedDoc ? (
                <div className={styles.stateBox} role="alert" data-testid="documents-editor-error">
                  <p className={styles.stateTitle}>{t(mapDocumentErrorKey(contentQuery.error))}</p>
                  <button type="button" className={styles.secondaryButton} onClick={() => { void contentQuery.refetch() }}>
                    {t('retry')}
                  </button>
                </div>
              ) : (
                <>
                  <div>
                    <div className={styles.editorHeader}>
                      <div className={styles.editorTitleGroup}>
                        <h3 className={styles.editorTitle}>{loadedDoc.document.title}</h3>
                        <span className={styles.kindBadge}>{t(kindLocaleKey(loadedDoc.document.kind))}</span>
                        <span className={styles.countChip} data-testid="document-version-badge">
                          {t('versionBadge', { version: baseVersion })}
                        </span>
                        <span className={styles.statusText}>{t(authorLocaleKey(loadedDoc.author))}</span>
                      </div>

                      <div className={styles.editorControls}>
                        <span className={isDirty ? styles.statusDirty : styles.statusText} data-testid="document-save-status">
                          {saveMutation.isPending
                            ? t('savingStatus')
                            : isDirty
                              ? t('unsavedChanges')
                              : t('savedStatus')}
                        </span>
                        {actions.history ? (
                          <button
                            type="button"
                            className={styles.secondaryButton}
                            aria-expanded={historyOpen}
                            data-testid="document-history-button"
                            onClick={() => {
                              setRestoreError(undefined)
                              setRestoreNotice(undefined)
                              setHistoryOpen(prev => !prev)
                            }}
                          >
                            {t('historyButton')}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          disabled={contentQuery.isFetching || saveMutation.isPending}
                          onClick={handleManualRefresh}
                        >
                          {t('refresh')}
                        </button>
                        <button
                          type="button"
                          className={styles.primaryButton}
                          disabled={blocked || !isDirty || saveMutation.isPending}
                          onClick={() => { void handleSave() }}
                        >
                          {t('saveButton')}
                        </button>
                      </div>
                    </div>

                    {stalenessQuery.data?.stale ? (
                      <StalenessBanner
                        key={loadedDoc.documentId}
                        documentTitle={loadedDoc.document.title}
                        staleness={stalenessQuery.data}
                        upstreamTitles={upstreamTitles}
                        actions={actions}
                        isSyncing={saveMutation.isPending}
                        isAskingAgent={askingAgent}
                        feedbackMessage={stalenessFeedback}
                        errorMessage={stalenessError}
                        t={t}
                        onSyncBasis={handleSyncBasisSync}
                        onAskAgent={handleAskAgentSyncSync}
                      />
                    ) : null}

                    {stalenessFeedback && !stalenessQuery.data?.stale ? (
                      <div className={styles.bannerInfo} role="status" data-testid="staleness-synced-notice">
                        <span>{stalenessFeedback}</span>
                      </div>
                    ) : null}

                    {saveError ? (
                      <div className={styles.bannerError} role="alert" data-testid="document-save-error">
                        <span>{saveError}</span>
                      </div>
                    ) : null}
                  </div>

                  <div className={historyOpen ? styles.editorWithDrawer : styles.editorOnly}>
                    {storyboard && promptAssets.isError && <p role="alert">{t('assetLoadError')}</p>}
                    {choices.length > 0 && <p role="alert">{t('ambiguousAsset')} {choices.join(' / ')}</p>}
                    <DocumentPlateEditor
                      key={loadedDoc.documentId}
                      ariaLabel={t('editorAriaLabel')}
                      content={shownContent}
                      format={loadedDoc.document.kind === 'text' ? 'free' : 'protocol'}
                      labels={editorLabels}
                      placeholder={t('editorPlaceholder')}
                      onChange={handleEditorChange}
                    />

                    {historyOpen ? (
                      <VersionHistoryDrawer
                        documentId={loadedDoc.documentId}
                        documentTitle={loadedDoc.document.title}
                        currentVersion={baseVersion}
                        actions={actions}
                        isRestoring={restoreMutation.isPending}
                        restoreError={restoreError}
                        restoreNotice={restoreNotice}
                        t={t}
                        onRestore={handleRestoreVersionSync}
                        onClose={handleCloseHistory}
                      />
                    ) : null}
                  </div>
                </>
              )}
            </RenderErrorBoundary>
          </main>
        </div>
      )}

      {leave && (
        <Dialog t={t} title={t('unsavedChanges')} onClose={cancelLeave} busy={saveMutation.isPending} footer={<>
          <Button disabled={saveMutation.isPending} onClick={cancelLeave}>{t('cancel')}</Button>
          <Button disabled={saveMutation.isPending} onClick={discardLeave}>{t('discardLeave')}</Button>
          <Button variant="primary" disabled={saveMutation.isPending} onClick={saveLeave}>{t('saveLeave')}</Button>
        </>} />
      )}

      {createOpen ? (
        <CreateDocumentModal
          allowStoryboard={!writing}
          defaultKind={kindFilter === 'all' ? 'script' : kindFilter}
          isSubmitting={createMutation.isPending}
          errorMessage={createError}
          t={t}
          onCancel={handleCloseCreateModal}
          onSubmit={handleCreateSubmitSync}
        />
      ) : null}

      {conflict ? (
        <ConflictDialog
          conflict={conflict}
          isResolving={resolvingConflict}
          errorMessage={conflictError}
          t={t}
          onRefreshLatest={handleRefreshLatest}
          onSaveAsNewVersion={handleSaveAsNewVersionSync}
          onKeepEditing={handleKeepEditing}
        />
      ) : null}
    </div>
  )
}

/**
 * Documents workspace wrapped in its TanStack `QueryClientProvider`.
 * @param props - Remote actions, query client, and bound translator.
 * @returns Rendered Documents panel.
 */
export function DocumentsWorkspace(props: DocumentsWorkspaceProps) {
  const { queryClient } = props
  // Cached data that broke the render would break it again, so retry reloads it.
  const handleRetry = useCallback(() => {
    void queryClient.resetQueries({ queryKey: documentsKeys.all })
  }, [queryClient])

  return (
    <QueryClientProvider client={props.queryClient}>
      <RenderErrorBoundary
        area="workspace"
        message={props.t('errorRender')}
        retryLabel={props.t('retry')}
        onRetry={handleRetry}
      >
        <DocumentsWorkspaceInner {...props} />
      </RenderErrorBoundary>
    </QueryClientProvider>
  )
}
