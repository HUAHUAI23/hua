/** Versioned editor shared by works and canvases. */
import { useCallback, useEffect, useMemo, useSyncExternalStore, useState } from 'react'
import { Dialog, isSaveShortcut } from '@hua/ui-kit/client'
import { assetNames } from '@hua/story-assets/types'
import { useQuery, QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import type { DocumentAuthor, DocumentContent, DocumentId, DocumentKind } from '@hua/documents/types'
import { buildDocumentConflict, type DocumentConflictState } from './conflict.ts'
import { ConflictDialog, type TranslateFn } from './ConflictDialog.tsx'
import styles from './documents.module.css'
import { DocumentPlateEditor, type DocumentEditorLabels } from './editor/DocumentPlateEditor.tsx'
import type { DocumentsLocaleKey } from './locales.ts'
import {
  documentsKeys,
  isDocumentVersionConflict,
  mapDocumentErrorKey,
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

/** Props injected into `DocumentEditor` by the Cordis slot or test harness. */
export interface DocumentEditorProps {
  readonly documentId: DocumentId
  readonly previous?: DocumentContent | undefined
  readonly onClose: () => void
  readonly actions: DocumentsActions
  readonly queryClient: QueryClient
  readonly t: TranslateFn
}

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

function Editor({ actions, queryClient, t, documentId: selectedDocumentId, previous, onClose }: DocumentEditorProps) {
  const [preview, setPreview] = useState(previous)
  const [draftDocId, setDraftDocId] = useState<DocumentId | undefined>()
  const [baseVersion, setBaseVersion] = useState<number>(0)
  const [baseContent, setBaseContent] = useState<string>('')
  const [draftContent, setDraftContent] = useState<string>('')
  const [saveError, setSaveError] = useState<string | undefined>()
  const [conflict, setConflict] = useState<DocumentConflictState & { latest: DocumentContent }>()
  const [conflictError, setConflictError] = useState<string | undefined>()
  const [resolvingConflict, setResolvingConflict] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [restoreError, setRestoreError] = useState<string | undefined>()
  const [restoreNotice, setRestoreNotice] = useState<string | undefined>()
  const [stalenessFeedback, setStalenessFeedback] = useState<string | undefined>()
  const [stalenessError, setStalenessError] = useState<string | undefined>()
  const [askingAgent, setAskingAgent] = useState(false)

  const contentQuery = useDocumentContentQuery(actions, selectedDocumentId)
  const stalenessQuery = useDocumentStalenessQuery(actions, selectedDocumentId)
  const saveMutation = useSaveDocumentMutation(actions)
  const restoreMutation = useRestoreDocumentVersionMutation(actions)

  const activeScope = contentQuery.data?.document.scope
  const listQuery = useDocumentsListQuery(actions, activeScope)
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
  const shownContent = preview ? names.display(preview.content) : local ? edit.shown : names.display(draftContent)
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
    if (draftContent === baseContent && loadedDoc.version > baseVersion) {
      setBaseVersion(loadedDoc.version)
      setBaseContent(loadedDoc.content)
      setDraftContent(loadedDoc.content)
    }
  }, [baseContent, baseVersion, draftContent, draftDocId, loadedDoc])

  const isDirty = Boolean(loadedDoc && draftDocId === loadedDoc.documentId && draftContent !== baseContent)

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
    local: string | { restoreVersion: number },
  ) => {
    try {
      const source = typeof local === 'string' ? local : (await actions.readDocument(docId, { version: local.restoreVersion })).content
      const latest = await actions.readDocument(docId)
      setConflict({
        ...buildDocumentConflict(expectedVersion, source, latest),
        ...(typeof local !== 'string' && local),
        latest,
      })
      setConflictError(undefined)
    } catch (readError) {
      const message = t(mapDocumentErrorKey(readError))
      setConflictError(message)
      setSaveError(message)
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
    if (!loadedDoc || conflict || preview) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isSaveShortcut(event)) {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat && isDirty) void handleSave()
      }
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => { window.removeEventListener('keydown', handleKeyDown, true) }
  }, [conflict, handleSave, isDirty, loadedDoc, preview])

  const handleManualRefresh = useCallback(() => {
    if (!selectedDocumentId) return
    void queryClient.invalidateQueries({ queryKey: documentsKeys.content(selectedDocumentId) })
    void queryClient.invalidateQueries({ queryKey: documentsKeys.history(selectedDocumentId) })
    void queryClient.invalidateQueries({ queryKey: documentsKeys.staleness(selectedDocumentId) })
    void queryClient.invalidateQueries({ queryKey: documentsKeys.lists() })
  }, [queryClient, selectedDocumentId])

  const handleRefreshLatest = useCallback(() => {
    if (!conflict) return
    setPreview(undefined)
    setBaseVersion(conflict.remoteVersion)
    setBaseContent(conflict.remoteContent)
    setDraftContent(conflict.remoteContent)
    setConflict(undefined)
    setConflictError(undefined)
    setSaveError(undefined)
    queryClient.setQueryData(documentsKeys.content(conflict.documentId), conflict.latest)
    handleManualRefresh()
  }, [conflict, handleManualRefresh, queryClient])

  const handleRestoreVersion = useCallback(async (version: number, expectedVersion: number) => {
    if (!loadedDoc || isDirty || restoreMutation.isPending) return
    setRestoreError(undefined)
    setRestoreNotice(undefined)
    try {
      const restored = await restoreMutation.mutateAsync({
        id: loadedDoc.documentId,
        version,
        options: { expectedVersion, author: 'person' },
      })
      setPreview(undefined)
      setBaseVersion(restored.version)
      setBaseContent(restored.content)
      setDraftContent(restored.content)
      setConflict(undefined)
      setSaveError(undefined)
      setRestoreNotice(t('historyRestoredNotice', { fromVersion: version, newVersion: restored.version }))
    } catch (error) {
      if (isDocumentVersionConflict(error)) {
        await openConflictFromLatest(loadedDoc.documentId, expectedVersion, { restoreVersion: version })
        return
      }
      const message = t(mapDocumentErrorKey(error))
      if (conflict) setConflictError(message)
      else setRestoreError(message)
    }
  }, [conflict, isDirty, loadedDoc, openConflictFromLatest, restoreMutation, t])

  const handleSaveAsNewVersion = useCallback(async () => {
    if (!conflict || resolvingConflict) return
    setResolvingConflict(true)
    setConflictError(undefined)
    try {
      if (conflict.restoreVersion !== undefined) {
        await handleRestoreVersion(conflict.restoreVersion, conflict.remoteVersion)
        return
      }
      const saved = await saveMutation.mutateAsync({
        id: conflict.documentId,
        content: conflict.localContent,
        options: { expectedVersion: conflict.remoteVersion, author: 'person' },
      })
      setBaseVersion(saved.version)
      setBaseContent(saved.content)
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
  }, [conflict, handleRestoreVersion, openConflictFromLatest, resolvingConflict, saveMutation, t])

  const handleRestoreVersionSync = useCallback((version: number) => {
    void handleRestoreVersion(version, baseVersion)
  }, [baseVersion, handleRestoreVersion])

  const handleSyncBasis = useCallback(async () => {
    if (blocked || !loadedDoc || !stalenessQuery.data?.stale || saveMutation.isPending) return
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
      setStalenessFeedback(t('stalenessSyncedNotice'))
    } catch (error) {
      if (isDocumentVersionConflict(error)) {
        await openConflictFromLatest(loadedDoc.documentId, baseVersion, draftContent)
        return
      }
      setStalenessError(t(mapDocumentErrorKey(error)))
    }
  }, [baseVersion, blocked, draftContent, loadedDoc, openConflictFromLatest, saveMutation, stalenessQuery.data, t])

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

  const handleSaveAsNewVersionSync = useCallback(() => {
    void handleSaveAsNewVersion()
  }, [handleSaveAsNewVersion])

  const handleKeepEditing = useCallback(() => {
    setConflict(undefined)
    setConflictError(undefined)
  }, [])

  const busy = saveMutation.isPending || restoreMutation.isPending || resolvingConflict
  return (
    <Dialog t={t} title={loadedDoc?.document.title ?? t('editorAriaLabel')} testId="document-editor-dialog"
      busy={busy || Boolean(conflict)} dirty={isDirty} onClose={onClose}>
      <div className={styles.editorPane}>
        <RenderErrorBoundary area="editor" resetKey={selectedDocumentId} message={t('errorRender')} retryLabel={t('retry')}>
          {contentQuery.isPending || (!contentQuery.isError && loadedDoc && draftDocId !== loadedDoc.documentId) ? (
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
                    <span className={styles.kindBadge}>{t(kindLocaleKey(loadedDoc.document.kind))}</span>
                    <span className={styles.countChip} data-testid="document-version-badge">
                      {t('versionBadge', { version: preview?.version ?? baseVersion })}
                    </span>
                    <span className={styles.statusText}>{t(authorLocaleKey(preview?.author ?? loadedDoc.author))}</span>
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
                      disabled={contentQuery.isFetching || busy}
                      onClick={() => { setPreview(undefined); handleManualRefresh() }}
                    >
                      {t(preview ? 'showLatest' : 'refresh')}
                    </button>
                    <button
                      type="button"
                      className={styles.primaryButton}
                      disabled={blocked || !isDirty || busy}
                      onClick={() => { void handleSave() }}
                    >
                      {t('saveButton')}
                    </button>
                  </div>
                </div>

                {!preview && stalenessQuery.data?.stale ? (
                  <StalenessBanner
                    key={loadedDoc.documentId}
                    documentTitle={loadedDoc.document.title}
                    staleness={stalenessQuery.data}
                    upstreamTitles={upstreamTitles}
                    actions={actions}
                    isSyncing={busy || blocked}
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
                  readOnly={Boolean(preview) || busy || Boolean(conflict)}
                  onChange={handleEditorChange}
                />

                {historyOpen ? (
                  <VersionHistoryDrawer
                    documentId={loadedDoc.documentId}
                    documentTitle={loadedDoc.document.title}
                    currentVersion={baseVersion}
                    actions={actions}
                    isRestoring={restoreMutation.isPending}
                    dirty={isDirty || busy}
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
      </div>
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
    </Dialog>
  )
}

/**
 * Editor wrapped in its TanStack `QueryClientProvider`.
 * @param props - Remote actions, query client, and bound translator.
 * @returns Rendered editor dialog.
 */
export function DocumentEditor(props: DocumentEditorProps) {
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
        <Editor {...props} />
      </RenderErrorBoundary>
    </QueryClientProvider>
  )
}

/** Active editor shared with the overlay slot. */
export interface EditorStore {
  subscribe(this: void, listener: () => void): () => void
  current(this: void): DocumentContent | undefined
  close(this: void): void
}

/**
 * @param props - Editor service and localized controls.
 * @returns A single editor over the owning work or canvas.
 */
export function DocumentOverlay({ store, ...props }: Pick<DocumentEditorProps, 'queryClient' | 'actions' | 't'> & { store: EditorStore }) {
  const opened = useSyncExternalStore(store.subscribe, store.current)
  if (!opened) return null
  return <DocumentEditor {...props} documentId={opened.documentId} onClose={store.close}
    previous={opened.version < opened.document.currentVersion ? opened : undefined} />
}
