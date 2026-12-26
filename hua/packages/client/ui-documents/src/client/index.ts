/** Client plugin registering the Hua Documents main panel and sidebar entry. */
import { IconBrowseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@hua/canvas-yjs/remote'
import type {} from '@hua/story-assets/remote'
import documentsRemote from '@hua/documents/remote'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@hua/documents/types'
import {
  buildDocumentConflict,
  computeLineDiff,
  type ConflictDiffLine,
  type DocumentConflictState,
} from './conflict.ts'
import { ConflictDialog, type ConflictDialogProps, type TranslateFn } from './ConflictDialog.tsx'
import {
  CreateDocumentModal,
  type CreateDocumentFormValues,
  type CreateDocumentModalProps,
} from './CreateDocumentModal.tsx'
import { DocumentsWorkspace, type DocumentsWorkspaceProps } from './DocumentsWorkspace.tsx'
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
  isSameDocumentScope,
  mapDocumentErrorKey,
  resolveCanvasDocumentScope,
  useCanvasScopesQuery,
  useCreateDocumentMutation,
  useDocumentContentQuery,
  useDocumentHistoryQuery,
  useDocumentsListQuery,
  useDocumentStalenessQuery,
  useDocumentVersionQuery,
  useRestoreDocumentVersionMutation,
  useSaveDocumentMutation,
  type CreateDocumentVariables,
  type DocumentAgentSyncRequest,
  type DocumentAgentSyncResult,
  type DocumentCanvasSummary,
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
  CreateDocumentModal,
  createDocumentsQueryClient,
  DocumentPlateEditor,
  documentsKeys,
  DocumentsWorkspace,
  en,
  extractDocumentErrorCode,
  formatVersionTimestamp,
  freeMarkdownToPlate,
  fromPlateValue,
  fromScriptEditorValue,
  isDocumentVersionConflict,
  isSameDocumentScope,
  mapDocumentErrorKey,
  pickDefaultComparePair,
  plateToScriptMarkdown,
  resolveBasisRefsForSync,
  resolveCanvasDocumentScope,
  scriptMarkdownToPlate,
  StalenessBanner,
  toFreeMarkdownValue,
  toPlateValue,
  toScriptEditorValue,
  useCanvasScopesQuery,
  useCreateDocumentMutation,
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
  type CreateDocumentFormValues,
  type CreateDocumentModalProps,
  type CreateDocumentVariables,
  type DiffContextWindowItem,
  type DiffNumberedLine,
  type DocumentAgentSyncRequest,
  type DocumentAgentSyncResult,
  type DocumentCanvasSummary,
  type DocumentClientUpdatePayload,
  type DocumentConflictState,
  type DocumentEditorLabels,
  type DocumentNavigateTarget,
  type DocumentPlateEditorProps,
  type DocumentsActions,
  type DocumentsLocaleKey,
  type DocumentsWorkspaceProps,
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
     * Open the Documents main panel focused on a specific document.
     * @mode emit
     * @param target - Target document identifier and optional workspace scope.
     */
    'hua/documents/navigate'(target: DocumentNavigateTarget): void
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

/** Main panel identifier registered with `ctx.layout.selectPanel`. */
export const DOCUMENTS_PANEL_ID = 'hua-documents' as MainPanelId

const NS = 'huaDocuments'

/** Required Client services for main panel registration, i18n, and remote queries. */
export const inject = ['slots', 'locale', 'remote', 'layout', 'remote.canvas']

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) {
    const error = new Error(result.error.message) as Error & { code?: string }
    if (typeof result.error.code === 'string') error.code = result.error.code
    throw error
  }
  return result.value
}

/**
 * Mount the `@hua/documents` remote, then register the Documents main panel and sidebar entry.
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

  let queuedNavigate: DocumentNavigateTarget | undefined
  let navigateListener: ((target: DocumentNavigateTarget) => void) | undefined
  ctx.on('hua/documents/navigate', target => {
    if (navigateListener) navigateListener(target)
    else queuedNavigate = target
    ctx.layout.selectPanel(DOCUMENTS_PANEL_ID)
  })

  const actions: DocumentsActions = {
    deferLeave: prompt => ctx.layout.deferPanelLeave?.(DOCUMENTS_PANEL_ID, prompt) ?? (() => {}),
    listPromptAssets: async scope => {
      const canvas = scope.kind === 'canvas'
        ? (await ctx.remote.canvas.list().then(unwrap)).items.find(item => item.id === scope.id)
        : undefined
      return ctx.remote.storyAssets.list(canvas?.projectId ? { kind: 'project', id: canvas.projectId } : scope, undefined).then(unwrap)
    },
    listCanvases: async () => (await ctx.remote.canvas.list().then(unwrap)).items,
    listDocuments: (scope, filter) => ctx.remote.documents.list(scope, filter).then(unwrap),
    readDocument: (id, options) => ctx.remote.documents.read(id, options).then(unwrap),
    createDocument: (scope, input) => ctx.remote.documents.create(scope, input).then(unwrap),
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
    onNavigate: (listener) => {
      navigateListener = listener
      if (queuedNavigate) {
        const target = queuedNavigate
        queuedNavigate = undefined
        listener(target)
      }
      return () => {
        if (navigateListener === listener) navigateListener = undefined
      }
    },
  }

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: DOCUMENTS_PANEL_ID,
    locale: NS,
    inject: () => ({ actions, queryClient }),
  }, DocumentsWorkspace))

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: DOCUMENTS_PANEL_ID,
    order: 7,
    locale: NS,
    label: () => ctx.locale.bind(NS)('panel'),
  }, IconBrowseOutlineRegular))
}
