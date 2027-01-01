/** Client plugin for editing a document in its owning work or canvas. */
import type {} from '@hua/canvas-yjs/remote'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@hua/ui-layout/client'
import type {} from '@hua/story-assets/remote'
import documentsRemote from '@hua/documents/remote'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import { WRITING_SCOPE, type DocumentContent } from '@hua/documents/types'
import {
  buildDocumentConflict,
  computeLineDiff,
  type ConflictDiffLine,
  type DocumentConflictState,
} from './conflict.ts'
import { ConflictDialog, type ConflictDialogProps, type TranslateFn } from './ConflictDialog.tsx'
import { DocumentEditor, DocumentOverlay, type DocumentEditorProps, type EditorStore } from './DocumentEditor.tsx'
import {
  DocumentPlateEditor,
  type DocumentEditorLabels,
  type DocumentPlateEditorProps,
} from './editor/DocumentPlateEditor.tsx'
import {
  fromScriptEditorValue,
  toFreeMarkdownValue,
  toScriptEditorValue,
  type ScriptEditorNode,
  type ScriptRecordKind,
} from './editor/ast.ts'
import {
  freeMarkdownToPlate,
  fromPlateValue,
  plateToScriptMarkdown,
  scriptMarkdownToPlate,
  toPlateValue,
} from './editor/plate-value.ts'
import { en, zh, type DocumentsLocaleKey } from './locales.ts'
import {
  createDocumentsQueryClient,
  documentsKeys,
  extractDocumentErrorCode,
  isDocumentVersionConflict,
  mapDocumentErrorKey,
  useDocumentContentQuery,
  useDocumentHistoryQuery,
  useDocumentsListQuery,
  useDocumentStalenessQuery,
  useDocumentVersionQuery,
  useRestoreDocumentVersionMutation,
  useSaveDocumentMutation,
  type DocumentAgentSyncRequest,
  type DocumentAgentSyncResult,
  type DocumentClientUpdatePayload,
  type DocumentNavigateTarget,
  type DocumentsActions,
  type RestoreDocumentVersionVariables,
  type SaveDocumentVariables,
} from './queries.ts'
import { StalenessBanner, type StalenessBannerProps } from './StalenessBanner.tsx'
import {
  buildAgentSyncPrompt,
  buildVersionDiff,
  contextWindowItems,
  formatVersionTimestamp,
  pickDefaultComparePair,
  resolveBasisRefsForSync,
  type DiffContextWindowItem,
  type DiffNumberedLine,
  type SplitDiffRow,
  type UnifiedDiffRow,
  type VersionComparePair,
  type VersionDiffModel,
  type VersionDiffSegment,
  type VersionDiffStats,
} from './version-diff.ts'
import { VersionDiffView, type VersionDiffLayout, type VersionDiffViewProps } from './VersionDiffView.tsx'
import { VersionHistoryDrawer, type VersionHistoryDrawerProps } from './VersionHistoryDrawer.tsx'

export {
  buildAgentSyncPrompt,
  buildDocumentConflict,
  buildVersionDiff,
  computeLineDiff,
  ConflictDialog,
  contextWindowItems,
  createDocumentsQueryClient,
  DocumentPlateEditor,
  documentsKeys,
  DocumentEditor,
  en,
  extractDocumentErrorCode,
  formatVersionTimestamp,
  freeMarkdownToPlate,
  fromPlateValue,
  fromScriptEditorValue,
  isDocumentVersionConflict,
  mapDocumentErrorKey,
  pickDefaultComparePair,
  plateToScriptMarkdown,
  resolveBasisRefsForSync,
  scriptMarkdownToPlate,
  StalenessBanner,
  toFreeMarkdownValue,
  toPlateValue,
  toScriptEditorValue,
  useDocumentContentQuery,
  useDocumentHistoryQuery,
  useDocumentsListQuery,
  useDocumentStalenessQuery,
  useDocumentVersionQuery,
  useRestoreDocumentVersionMutation,
  useSaveDocumentMutation,
  VersionDiffView,
  VersionHistoryDrawer,
  zh,
  type ConflictDialogProps,
  type ConflictDiffLine,
  type DiffContextWindowItem,
  type DiffNumberedLine,
  type DocumentAgentSyncRequest,
  type DocumentAgentSyncResult,
  type DocumentClientUpdatePayload,
  type DocumentConflictState,
  type DocumentEditorLabels,
  type DocumentNavigateTarget,
  type DocumentPlateEditorProps,
  type DocumentsActions,
  type DocumentsLocaleKey,
  type DocumentEditorProps,
  type RestoreDocumentVersionVariables,
  type SaveDocumentVariables,
  type ScriptEditorNode,
  type ScriptRecordKind,
  type SplitDiffRow,
  type StalenessBannerProps,
  type TranslateFn,
  type UnifiedDiffRow,
  type VersionComparePair,
  type VersionDiffLayout,
  type VersionDiffModel,
  type VersionDiffSegment,
  type VersionDiffStats,
  type VersionDiffViewProps,
  type VersionHistoryDrawerProps,
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Request that an Agent conversation update a stale document from changed upstream basis documents.
     * @mode bail
     * @param request - Target document and stale upstream change summary.
     * @returns Promise resolving to whether a conversation surface handled the sync request.
     */
    'hua/documents/request-agent-sync'(request: DocumentAgentSyncRequest): Promise<DocumentAgentSyncResult> | undefined
    /**
     * Open the editor only after resolving the owner and requested version.
     * @mode bail
     * @param target - Document link, including any known work or canvas.
     * @returns Whether the destination is available.
     */
    'hua/documents/navigate'(target: DocumentNavigateTarget): Promise<boolean> | undefined
    /**
     * Locate the source, material or checkpoint in a live work.
     * @mode bail
     * @param target - Writing document and optional work id.
     * @returns Whether the work was opened.
     */
    'hua/documents/locate-writing'(target: DocumentNavigateTarget): Promise<boolean> | undefined
    /**
     * Notify client subscribers that a document was saved or restored in the editor.
     * @mode emit
     * @param payload - Updated document id and new version number.
     */
    'hua/documents/client-updated'(payload: DocumentClientUpdatePayload): void
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { huaDocuments: DocumentsLocaleKey }
}

const NS = 'huaDocuments'

/** Required Client services for editor registration, i18n, and remote queries. */
export const inject = ['slots', 'locale', 'remote', 'remote.canvas']

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) {
    const error = new Error(result.error.message) as Error & { code?: string }
    if (typeof result.error.code === 'string') error.code = result.error.code
    throw error
  }
  return result.value
}

/**
 * Mount the `@hua/documents` remote, then register the shared editor.
 * @param ctx - Client Cordis context.
 * @returns Cleanup releasing mounted remote descriptors.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const disposeDocuments = await ctx.remote.$mount(documentsRemote)
  try {
    ctx.inject(['remote.documents', 'remote.storyAssets'], registerDocuments)
    return disposeDocuments
  } catch (error) {
    await disposeDocuments()
    throw error
  }
}

function registerDocuments(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'hua-ui-documents: locales')

  const queryClient = createDocumentsQueryClient()
  ctx.effect(() => () => { queryClient.clear() }, 'hua-ui-documents: query client')

  ctx.on('hua/story-assets/changed', () => {
    void queryClient.invalidateQueries({ queryKey: [...documentsKeys.all, 'prompt-assets'] })
  })
  ctx.on('connection/reset', () => {
    void queryClient.invalidateQueries({ queryKey: documentsKeys.all })
  })

  const actions: DocumentsActions = {
    listPromptAssets: async scope => {
      const canvas = scope.kind === 'canvas'
        ? (await ctx.remote.canvas.list(undefined).then(unwrap)).items.find(item => item.id === scope.id)
        : undefined
      return ctx.remote.storyAssets.list(canvas?.projectId ? { kind: 'project', id: canvas.projectId } : scope, undefined).then(unwrap)
    },
    listDocuments: (scope, filter) => ctx.remote.documents.list(scope, filter).then(unwrap),
    readDocument: (id, options) => ctx.remote.documents.read(id, options).then(unwrap),
    saveDocument: async (id, content, options) => {
      const saved = await ctx.remote.documents.save(id, content, options).then(unwrap)
      ctx.emit('hua/documents/client-updated', { documentId: saved.documentId, version: saved.version })
      return saved
    },
    history: (id) => ctx.remote.documents.history(id).then(unwrap),
    restoreVersion: async (id, version, options) => {
      const restored = await ctx.remote.documents.restoreVersion(id, version, options).then(unwrap)
      ctx.emit('hua/documents/client-updated', { documentId: restored.documentId, version: restored.version })
      return restored
    },
    staleness: (id) => ctx.remote.documents.staleness(id).then(unwrap),
    requestAgentSync: async (request) => {
      const handled = await ctx.bail('hua/documents/request-agent-sync', request)
      return handled ?? { handled: false }
    },
  }

  let current: DocumentContent | undefined
  let opening = false
  const listeners = new Set<() => void>()
  const store: EditorStore = {
    current: () => current,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    close() {
      current = undefined
      for (const notify of listeners) notify()
    },
  }
  ctx.on('hua/documents/navigate', async target => {
    const { documentId, version, canvasId } = target
    if (opening || current || (version !== undefined && (!Number.isSafeInteger(version) || version < 1))) return false
    opening = true
    try {
      const opened = await actions.readDocument(documentId, version === undefined ? undefined : { version })
      const { scope } = opened.document
      if (scope.kind === 'project' && scope.id === WRITING_SCOPE.id) {
        const { version: requested, ...link } = target
        return await ctx.bail('hua/documents/locate-writing', requested === opened.document.currentVersion ? link : target) ?? false
      } else {
        const { items } = unwrap(await ctx.remote.canvas.list(undefined))
        const owners = items.filter(item => scope.kind === 'canvas' ? item.id === scope.id : item.projectId === scope.id)
        const { sessionId } = target
        let matched = owners
        if (canvasId !== undefined) {
          matched = owners.filter(item => item.id === canvasId)
        } else if (sessionId && scope.kind === 'project') {
          const bound = owners.filter(item => item.sessionId === sessionId || `canvas-${item.id}` === sessionId)
          if (bound.length || sessionId.startsWith('canvas-')) matched = bound
        }
        const owner = matched.length === 1 ? matched[0] : undefined
        if (!owner) return false
        ctx.emit('hua/canvas/navigate', { canvasId: owner.id })
      }
      if (opened.version === opened.document.currentVersion) queryClient.setQueryData(documentsKeys.content(documentId), opened)
      else queryClient.removeQueries({ queryKey: documentsKeys.content(documentId) })
      current = opened
      for (const notify of listeners) notify()
      return true
    } catch {
      // The caller keeps the link in place and reports an unavailable destination.
      return false
    } finally {
      opening = false
    }
  })

  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'hua.document.editor', order: 59, locale: NS,
    inject: () => ({ actions, queryClient, store }),
  }, DocumentOverlay))
}
