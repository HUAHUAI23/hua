/** Client plugin registering the Writing main panel, its conversation, the sidebar entry, and the canvas final cut entry. */
import { WritingPresentation } from './WritingPresentation.tsx'
import type {} from '@hua/chains/remote'
import type {} from '@hua/ui-settings-models/client'
import { IconListPenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@hua/canvas-yjs/remote'
import type {} from '@hua/documents/remote'
import type {} from '@hua/story-assets/remote'
import { findDocumentOwner } from './document-owner.ts'
import type {} from '@hua/ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@hua/ui-layout-host/remote'
import type { EnsureCanvasMainSessionRequest } from '@hua/ui-layout-host/types'
import writingRemote from '@hua/ui-playbooks/remote'
import type {} from '@hua/knowledge/remote'
import composeRemote from '@hua/compose/remote'
import playbooksRemote from '@hua/playbooks/remote'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SelectionMessage, selectionRule } from './selectionMessage.tsx'
import { completeHandoff } from './handoffLibraries.ts'
import { HandoffReference, handoffRule } from './handoffReference.tsx'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createElement } from 'react'
import { BUILTIN_METHOD_ID } from '@hua/playbooks/types'
import { CanvasCompose } from './CanvasCompose.tsx'
import { createComposeSessions } from './composeSession.ts'
import { ConversationDockHost, createConversationDock } from './conversationDock.tsx'
import { createPlaceStore } from './place.ts'
import { CreateScriptModal, emptyScriptDraft, type CreateScriptModalProps, type ScriptDraft } from './CreateScriptModal.tsx'
import {
  buildMethodPickerItems,
  computeBookCompletedStages,
  extractPlaybookErrorCode,
  filterMethods,
  filterScripts,
  isSamePlaybookScope,
  isSourceDocumentEligible,
  mapPlaybookErrorKey,
  MAX_SCRIPT_TITLE_LENGTH,
  formatUpdatedAt,
  parseEpisodeInput,
  resolveCanvasPlaybookScope,
  validateCreateScriptForm,
  type CreateScriptDraft,
  type CreateScriptValidationResult,
} from './domain.ts'
import {
  autoWriteReach,
  buildEpisodeScope,
  deriveStageEpisodeScope,
  episodeProgressState,
  episodeScopeMeter,
  formatAutoWriteCost,
  type EpisodeProgressState,
  type EpisodeScope,
  type EpisodeScopeEntry,
  type EpisodeScopeStatus,
  type StageEpisodeScope,
} from './episodeScope.ts'
import { EpisodeScopePicker, type EpisodeScopePickerProps } from './EpisodeScopePicker.tsx'
import { en, formatMessage, zh, type PlaybooksLocaleKey, type TranslateFn } from './locales.ts'
import { MethodLibraryView, type MethodLibraryViewProps } from './MethodLibraryView.tsx'
import { MethodPicker, type MethodPickerProps } from './MethodPicker.tsx'
import { PlaybookBookCover, type PlaybookBookCoverProps } from './PlaybookBookCover.tsx'
import { ScriptCard, type ScriptCardProps } from './ScriptCard.tsx'
import {
  PlaybooksWorkspace,
  type PlaybooksPanelView,
  type PlaybooksWorkspaceProps,
} from './PlaybooksWorkspace.tsx'
import {
  createPlaybooksQueryClient,
  playbooksKeys,
  useCanvasScopesQuery,
  useCreateScriptMutation,
  useMethodSnapshotQuery,
  useMethodsPagesQuery,
  useScriptsPagesQuery,
  useScriptViewQuery,
  useSourceDocumentsQuery,
  type CreateScriptVariables,
  type PlaybookCanvasSummary,
  type PlaybookNavigateTarget,
  type PlaybooksActions,
} from './queries.ts'
import { ScriptDetailShell, type ScriptDetailShellProps } from './ScriptDetailShell.tsx'

export {
  autoWriteReach,
  buildEpisodeScope,
  buildMethodPickerItems,
  computeBookCompletedStages,
  createPlaybooksQueryClient,
  CreateScriptModal,
  deriveStageEpisodeScope,
  emptyScriptDraft,
  en,
  episodeProgressState,
  episodeScopeMeter,
  EpisodeScopePicker,
  extractPlaybookErrorCode,
  filterMethods,
  filterScripts,
  formatAutoWriteCost,
  formatMessage,
  isSamePlaybookScope,
  isSourceDocumentEligible,
  mapPlaybookErrorKey,
  MAX_SCRIPT_TITLE_LENGTH,
  MethodLibraryView,
  MethodPicker,
  PlaybookBookCover,
  playbooksKeys,
  PlaybooksWorkspace,
  BUILTIN_METHOD_ID,
  formatUpdatedAt,
  parseEpisodeInput,
  resolveCanvasPlaybookScope,
  ScriptCard,
  ScriptDetailShell,
  useCanvasScopesQuery,
  useCreateScriptMutation,
  useMethodSnapshotQuery,
  useMethodsPagesQuery,
  useScriptsPagesQuery,
  useScriptViewQuery,
  useSourceDocumentsQuery,
  validateCreateScriptForm,
  zh,
  type CreateScriptDraft,
  type CreateScriptModalProps,
  type ScriptDraft,
  type CreateScriptValidationResult,
  type CreateScriptVariables,
  type EpisodeProgressState,
  type EpisodeScope,
  type EpisodeScopeEntry,
  type EpisodeScopePickerProps,
  type EpisodeScopeStatus,
  type MethodLibraryViewProps,
  type MethodPickerProps,
  type PlaybookBookCoverProps,
  type PlaybookCanvasSummary,
  type PlaybookNavigateTarget,
  type PlaybooksActions,
  type PlaybooksLocaleKey,
  type PlaybooksPanelView,
  type PlaybooksWorkspaceProps,
  type ScriptCardProps,
  type ScriptDetailShellProps,
  type StageEpisodeScope,
  type TranslateFn,
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Open the Playbooks workbench panel at the script list, method library, or a specific script.
     * @mode emit
     * @param target - View, source canvas, scope, method or script and optional recorded position.
     */
    'hua/playbooks/navigate'(target: PlaybookNavigateTarget): void
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { huaPlaybooks: PlaybooksLocaleKey }
  interface SlotMap {
    'hua.playbooks.conversation': { kind: 'single'; scope: 'session-maybe' }
  }
}

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap { huaPlaybooks: unknown }
}

/** Main panel identifier registered with `ctx.layout.selectPanel`. */
export const PLAYBOOKS_PANEL_ID = 'hua-playbooks' as MainPanelId

const CANVAS_PANEL_ID = 'hua-canvas' as MainPanelId
const NS = 'huaPlaybooks'

/** Required Client services; canvas, layout, documents and chains remotes are mounted by their owning plugins. */
export const inject = ['slots', 'locale', 'remote', 'layout', 'sessions', 'uiWorkspace', 'remote.canvas', 'remote.canvasLayout', 'remote.documents']

function isClientSessions(value: object): value is ISessions {
  return 'retain' in value && typeof (value as { readonly retain?: unknown }).retain === 'function'
}

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) {
    const error = new Error(result.error.message) as Error & { code?: string }
    if (typeof result.error.code === 'string') error.code = result.error.code
    Object.assign(error, { details: result.error.details })
    throw error
  }
  return result.value
}

/**
 * Mount the playbooks and compose remotes, then register the Playbooks main panel,
 * embedded conversation slot, and sidebar switcher entry.
 * @param ctx - Client Cordis context.
 * @returns Cleanup releasing the remote descriptors.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const disposePlaybooks = await ctx.remote.$mount(playbooksRemote)
  let disposeCompose: (() => Promise<void>) | undefined
  let disposeWriting: (() => Promise<void>) | undefined
  const dispose = async () => {
    try {
      await disposeWriting?.()
    } finally {
      try {
        await disposeCompose?.()
      } finally {
        await disposePlaybooks()
      }
    }
  }
  try {
    disposeWriting = await ctx.remote.$mount(writingRemote)
    disposeCompose = await ctx.remote.$mount(composeRemote)
    ctx.inject(['remote.knowledge', 'remote.playbooks', 'remote.writingContext', 'remote.composeAudio', 'remote.compose', 'remote.chains', 'remote.storyAssets'], registerPlaybooks)
    return dispose
  } catch (error) {
    await dispose()
    throw error
  }
}

function registerPlaybooks(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'hua-ui-playbooks: locales')

  async function ensureSession(request: EnsureCanvasMainSessionRequest, signal: AbortSignal) {
    const result = unwrap(await ctx.remote.canvasLayout.ensureMainSession(request))
    const listed = ctx.bail('hua/workspace/wait-for-session', result.sessionId, signal)
    if (!listed) throw new Error('HUA_PLY_STORAGE_FAILED')
    await listed
    return result
  }

  const queryClient = createPlaybooksQueryClient()
  ctx.effect(() => () => { queryClient.clear() }, 'hua-ui-playbooks: query client')

  function refreshQueries(queryKey: readonly string[]) {
    // 首次查询还没有缓存数据时，直接失效会复用事件发生前的请求。
    const filters = { queryKey }
    void queryClient.cancelQueries(filters).then(() => queryClient.invalidateQueries(filters))
  }

  const resetListeners = new Set<() => void>()
  ctx.on('connection/reset', () => {
    refreshQueries(playbooksKeys.all)
    for (const listener of resetListeners) listener()
  })

  let queuedNavigate: PlaybookNavigateTarget | undefined
  let navigateListener: ((target: PlaybookNavigateTarget) => void) | undefined
  ctx.on('hua/playbooks/navigate', target => {
    if (navigateListener) navigateListener(target)
    else queuedNavigate = target
    ctx.layout.selectPanel(PLAYBOOKS_PANEL_ID)
  })

  ctx.on('hua/canvas/changed', id => {
    refreshQueries(playbooksKeys.clips(id))
    refreshQueries(playbooksKeys.canvases())
  })


  const actions: PlaybooksActions = {
    compose: {
      audio: canvasId => ctx.remote.composeAudio.list({ canvasId }).then(unwrap),
      async insertAudio(canvasId, media, x) {
        unwrap(await ctx.remote.canvas.edit({ canvasId }, {
          op: 'add_node', x, y: 0,
          node: { nodeType: 'local_upload', title: media.name.slice(0, 200), media },
        }))
      },
      watch: (owner, signal) => ctx.remote.compose.watch(owner, signal),
      onReset: listener => {
        resetListeners.add(listener)
        return () => { resetListeners.delete(listener) }
      },
      cancel: target => ctx.remote.compose.cancel(target).then(unwrap),
      save: target => ctx.remote.compose.save(target).then(unwrap),
      exportMaterials: request => ctx.remote.compose.exportMaterials(request).then(unwrap),
      plan: scope => ctx.remote.compose.plan(scope).then(unwrap),
      validate: input => ctx.remote.compose.validate(input).then(unwrap),
      create: (input, key) => ctx.remote.compose.create(input, key).then(unwrap),
    },
    async listCanvases() {
      const { items, workspaces } = unwrap(await ctx.remote.canvas.list(undefined))
      const titles = new Map(workspaces?.map(item => [item.projectId, item.title]))
      return items.map(item => {
        const workspaceTitle = item.projectId && titles.get(item.projectId)
        return workspaceTitle ? { ...item, workspaceTitle } : item
      })
    },
    listScripts: (scope, page) => ctx.remote.playbooks.list(scope, page).then(unwrap),
    readScript: (id, focus) => ctx.remote.playbooks.read(id, focus).then(unwrap),
    readHistory: id => ctx.remote.playbooks.history(id).then(unwrap),
    createScript: (scope, input) => ctx.remote.playbooks.create(scope, input).then(unwrap),
    listModels: scope => ctx.remote.playbooks.listModels(scope).then(unwrap),
    listMethods: (scope, page) => ctx.remote.playbooks.listMethods(scope, page).then(unwrap),
    copyMethod: (scope, id, name) => ctx.remote.playbooks.copyMethod(scope, id, name).then(unwrap),
    renameMethod: (scope, id, name) => ctx.remote.playbooks.renameMethod(scope, id, name).then(unwrap),
    deleteMethod: (scope, id) => ctx.remote.playbooks.deleteMethod(scope, id).then(unwrap),
    setDefaultMethod: (scope, id) => ctx.remote.playbooks.setDefaultMethod(scope, id).then(unwrap),
    previewMethodImport: (scope, json) => ctx.remote.playbooks.previewMethodImport(scope, json).then(unwrap),
    readMethod: (id) => ctx.remote.playbooks.method(id).then(unwrap),
    publishMethod: (scope, definition) => ctx.remote.playbooks.publish(scope, definition).then(unwrap),
    // Remote 按声明的参数个数校验调用，省略的可选参数也要占位。
    listStoryAssets: async selectedCanvas => {
      const { items, workspaces } = await ctx.remote.canvas.list(undefined).then(unwrap)
      const registered = workspaces?.filter(item => item.registered) ?? []
      if (!selectedCanvas && registered.length !== 1) return []
      const projectId = selectedCanvas ? items.find(item => item.id === selectedCanvas)?.projectId : registered[0]?.projectId
      if (!projectId || !registered.some(item => item.projectId === projectId)) return []
      return ctx.remote.storyAssets.list({ kind: 'project', id: projectId }, undefined).then(unwrap)
    },
    listSourceDocuments: (scope) => ctx.remote.documents.list(scope, undefined).then(unwrap),
    createFromText: async (scope, input) => {
      const created = unwrap(await ctx.remote.playbooks.createFromText(scope, input))
      ctx.emit('hua/documents/client-updated', created.source)
      return created
    },
    saveSource: async (id, content, expectedVersion) => {
      const saved = unwrap(await ctx.remote.documents.save(id, content, { expectedVersion, author: 'person' }))
      ctx.emit('hua/documents/client-updated', { documentId: id, version: saved.version })
      return { documentId: id, version: saved.version }
    },
    updateScript: (edit, change) => ctx.remote.playbooks.update(edit, change).then(unwrap),
    removeScript: edit => ctx.remote.playbooks.removeScript(edit).then(unwrap),
    readChainOutcome: (session, id) => ctx.remote.chains.outcome(session, id).then(unwrap),
    readDraft: (id, version) => ctx.remote.documents.read(id, version === undefined ? undefined : { version }).then(unwrap),
    draftStaleness: id => ctx.remote.documents.staleness(id).then(unwrap),
    draftHistory: id => ctx.remote.documents.history(id).then(unwrap),
    restoreDraft: async (id, version, expectedVersion) => {
      const restored = unwrap(await ctx.remote.documents.restoreVersion(id, version, { expectedVersion, author: 'person' }))
      ctx.emit('hua/documents/client-updated', { documentId: id, version: restored.version })
    },
    estimate: step => ctx.remote.playbooks.estimate(step).then(unwrap),
    estimateAutoWrite: request => ctx.remote.playbooks.estimateAutoWrite(request).then(unwrap),
    startAutoWrite: (request, quoteId, requestId) => ctx.remote.playbooks.startAutoWrite(request, quoteId, requestId).then(unwrap),
    stopAutoWrite: (id, autoId) => ctx.remote.playbooks.stopAutoWrite(id, autoId).then(unwrap),
    openModelPrice: modelKey => { ctx.emit('hua/models/open-price', modelKey) },
    run: (step, quoteId, requestId) => ctx.remote.playbooks.run(step, quoteId, requestId).then(unwrap),
    cancel: id => ctx.remote.playbooks.cancel(id).then(unwrap),
    reconcile: id => ctx.remote.playbooks.reconcile(id).then(unwrap),
    decide: (edit, id, action) => ctx.remote.playbooks.decide(edit, id, action).then(unwrap),
    exportWork: (id, options) => ctx.remote.playbooks.exportWork(id, options).then(unwrap),
    async startProduction(workspaceId, title, message, summary, signal, work) {
      const sessions = ctx.get('sessions')
      const conversation = ctx.get('conversation')
      if (!conversation || !sessions || !isClientSessions(sessions)) throw new Error('HUA_PLY_STORAGE_FAILED')
      const sessionId = await sessions.create({ workspaceId })
      signal.throwIfAborted()
      await sessions.using(sessionId, { source: 'huaPlaybooks', signal }, async ({ binding }) => {
        signal.throwIfAborted()
        unwrap(await binding.session.rename(title))
        signal.throwIfAborted()
        const finish = () => {
          if (!conversation.input.for(binding.ctx).insertQuote(message, summary)) throw new Error('HUA_PLY_STORAGE_FAILED')
          ctx.uiWorkspace.openSession(sessionId)
        }
        if (!work) {
          finish()
          return
        }
        const { currentProjectId } = unwrap(await ctx.remote.canvas.list(sessionId))
        if (!currentProjectId) throw new Error('HUA_PLY_STORAGE_FAILED')
        const books = ctx.remote.knowledge
        const [refs, existing, libraries] = await Promise.all([
          books.references({ kind: 'work', id: work }).then(unwrap),
          books.references({ kind: 'workspace', id: currentProjectId }).then(unwrap),
          books.libraries(false).then(unwrap),
        ])
        const retained = new Set(existing.map(ref => ref.libraryId))
        const names = new Map(libraries.map(book => [book.id, book.name]))
        const additions = refs.filter(ref => ref.enabled && !retained.has(ref.libraryId))
        await completeHandoff({
          names: new Map(additions.map(({ libraryId }) => [libraryId, names.get(libraryId) ?? libraryId])),
          change: (id, ids, action) => books.handoffReferences({ kind: 'workspace', id: currentProjectId }, id, ids, action).then(unwrap),
        }, signal, finish)
      })
    },
    handoff: (id, episode) => ctx.remote.playbooks.handoff(id, episode).then(unwrap),
    watchChain: (session, id, signal) => ctx.remote.chains.watch(session, id, signal),
    previewReopen: target => ctx.remote.playbooks.previewReopen(target).then(unwrap),
    reopen: (target, fingerprint) => ctx.remote.playbooks.reopen(target, fingerprint).then(unwrap),
    amend: (step, draft) => ctx.remote.playbooks.amend(step, draft).then(unwrap),
    onDocumentUpdate: listener => ctx.on('hua/documents/client-updated', event => { listener(event.documentId) }),
    followWriting: (session, focus, signal) => ctx.remote.writingContext.follow(session, focus, signal),
    selectionConversation: id => {
      const sessions = ctx.get('sessions')
      if (!sessions || !isClientSessions(sessions)) return
      const binding = sessions.binding(id)
      const conversation = ctx.get('uiConversation')
      const composer = ctx.get('conversation')
      if (!binding || !conversation || !composer) return
      const input = composer.input.for(binding.ctx)
      const blocks = composer.blocks.storeFor(id)
      return {
        submission: {
          subscribe(listener) {
            const offInput = input.state.subscribe(listener)
            const offBlock = blocks.subscribe(listener)
            return () => { offInput(); offBlock() }
          },
          getSnapshot() {
            if (input.state.getSnapshot().phase === 'claimed') return 'command'
            return input.canInsertReferences() ? 'ready' : 'locked'
          },
        },
        chat: conversation.binding(binding).target('chat'),
        send: async text => { unwrap(await binding.session.prompt([{ type: 'text', text }], 'queue')) },
      }
    },
    showPlaceholder: (session, text) => ctx.slots.register({
      name: 'conversation.input.placeholder',
      select: owner => owner.sessionId === session ? text : null,
    }, ({ matched }) => createElement('span', null, matched)),
    watchScript: (request, signal) => ctx.remote.playbooks.watch(request, signal),
    watchWriting: (id, signal) => ctx.remote.playbooks.watchWriting(id, signal),
    ensureWritingSession: (scriptId, signal) => ensureSession({ scriptId }, signal),
    retainSession: (sessionId: SessionId) => {
      const sessions = ctx.get('sessions')
      if (!sessions || !isClientSessions(sessions)) {
        throw new Error('HUA_PLY_STORAGE_FAILED')
      }
      return sessions.retain(sessionId, {
        source: 'huaPlaybooks',
        facets: { conversation: true },
      })
    },
    openCanvas: canvasId => {
      if (canvasId) ctx.emit('hua/canvas/navigate', { canvasId })
      else ctx.layout.selectPanel(CANVAS_PANEL_ID)
    },
    openDocuments: async (scriptId, documentId, version) =>
      await ctx.bail('hua/documents/navigate', { scriptId, documentId, fromWork: true, ...(version !== undefined && { version }) }) ?? false,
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
    onReset: (listener) => {
      resetListeners.add(listener)
      return () => {
        resetListeners.delete(listener)
      }
    },
  }

  ctx.on('hua/documents/locate-writing', async link => {
    const owner = await findDocumentOwner(actions, link)
    if (!owner) return false
    if (!link.fromWork || owner.position) ctx.emit('hua/playbooks/navigate', owner)
    return true
  })

  const place = createPlaceStore(typeof localStorage === 'undefined' ? undefined : localStorage)
  const dock = createConversationDock()
  const composeSessions = createComposeSessions(typeof localStorage === 'undefined' ? undefined : localStorage)

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PLAYBOOKS_PANEL_ID,
    children: { 'hua.playbooks.conversation': { kind: 'single', scope: 'session-maybe' } },
    locale: NS,
    inject: () => ({ actions, queryClient, place, dock, documentCopy: ctx.locale.bind('huaDocuments') }),
  }, function WritingPanel({ useWorkspaces, useSessions, renderFactorySlot, ...props }) {
    const items = useWorkspaces(state => state.items)
    const current = useSessions(state => Object.values(state.byId).find(item => (item.retainedBy.mainView ?? 0) > 0)?.id)
    const selected = current && items.find(item => item.sessionIds.includes(current))
    return createElement(PlaybooksWorkspace, {
      ...props, destinations: { items, renderFactorySlot, ...(selected && { current: selected.workspaceId }) },
    })
  }))

  ctx.slots.inject('hua.playbooks.conversation', () => ctx.slots.register({
    name: 'hua.playbooks.conversation',
  }, ({ renderFactorySlot }) => renderFactorySlot('conversation.content', {
    variant: 'embedded',
    phase: 'active',
    hero: false,
    onWorkspaceSelected: async () => {},
  })))

  ctx.inject(['uiConversation', 'slots'], scope => {
    scope.effect(() => scope.uiConversation.userText.register(handoffRule), 'hua-playbooks: final draft references')
    scope.effect(() => scope.uiConversation.userText.register(selectionRule), 'hua-playbooks: passage requests')
    scope.slots.inject('conversation.user.text.node', function* () {
      yield scope.slots.register({ name: 'conversation.user.text.node', key: 'playbookDraft', priority: 100 }, HandoffReference)
      yield scope.slots.register({ name: 'conversation.user.text.node', key: 'playbookSelection', priority: 100 }, SelectionMessage)
    })
  })

  ctx.slots.inject('conversation.chat.presentation', function* () {
    for (const key of ['turn-trigger', 'context', 'assistant-step', 'turn-process', 'turn-tail']) {
      yield ctx.slots.register({ name: 'conversation.chat.presentation', id: 'hua-writing', key }, WritingPresentation)
    }
  })

  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'hua-writing',
    order: 10,
    inject: () => ({ dock }),
  }, ConversationDockHost))

  ctx.slots.inject('hua.canvas.actions', () => ctx.slots.register({
    name: 'hua.canvas.actions',
    id: 'hua-compose',
    order: 0,
    locale: NS,
    inject: () => ({ actions, queryClient, composeSessions }),
  }, ({ canvasId, ...props }) => createElement(CanvasCompose, { key: canvasId, canvasId, ...props })))


  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PLAYBOOKS_PANEL_ID,
    order: -2,
    locale: NS,
    label: () => ctx.locale.bind(NS)('panel'),
  }, IconListPenOutlineRegular))
}
