import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { IconHubOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import layoutRemote from '@hua/ui-layout-host/remote'
import canvasRemote from '@hua/canvas-yjs/remote'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { CanvasLocaleKey } from './locales.ts'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@hua/ui-settings-models/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-permission-presets/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { AssetVariantId, CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import {
  CanvasHome,
  SessionCanvas,
  CanvasPane,
  CanvasTopicDock,
  type PaneInput,
  type CanvasTopic,
  type CanvasFocus,
  type CanvasNodeReferenceItem,
  type CanvasNodeReferenceRequest,
  type CanvasNodeReferenceResult,
  type CanvasPanelInjected,
  type ConversationLocateResult,
  type ConversationLocateTarget,
} from './panel.tsx'
import { en, zh } from './locales.ts'

export type {
  CanvasFocus,
  CanvasNodeReferenceItem,
  CanvasNodeReferenceRequest,
  CanvasNodeReferenceResult,
  ConversationLocateResult,
  ConversationLocateTarget,
}

/** A use of a story asset on the active canvas. */
export interface CanvasAssetUse {
  readonly id: NodeId
  readonly title: string
}

/** A generated node and the conversation that requested it. */
export interface ViewingTarget {
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly sessionId?: SessionId
}

/** Shared only by the surface and asset panel of one canvas pane. */
export interface CanvasAssetLinks {
  readonly canvasId: CanvasId
  readonly target: NodeId | undefined
  readonly usage: ReadonlyMap<string, readonly CanvasAssetUse[]>
  readonly imageProducer: (variant: AssetVariantId, bindings?: readonly { variantId: AssetVariantId; nodeId: NodeId }[]) => NodeId | undefined
  readonly highlight: (ids: readonly NodeId[]) => void
  readonly attach: (target: NodeId, mediaObjectId: MediaObjectId, name: string) => void
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Open the canvas panel, optionally at an existing node.
     * @mode emit
     * @param target - Host-checked canvas and optional node. mainConversation opens the canvas with its own conversation.
     */
    'hua/canvas/navigate'(target: CanvasFocus & { mainConversation?: boolean }): void
    /**
     * Whether the user currently sees a canvas node, or the conversation that generated it.
     * @mode bail
     * @param target - node and, for assistant tasks, the originating conversation.
     * @returns True only while one of them is on screen and not covered.
     */
    'hua/workspace/is-viewing'(target: ViewingTarget): boolean | undefined
    /**
     * Refresh undo availability after a confirmed canvas update.
     * @mode emit
     * @param id - updated canvas.
     */
    'hua/canvas/changed'(id: CanvasId): void
    /**
     * 取得主视图的会话。面板内的临时会话不改变工作区。
     * @mode bail
     * @returns 主视图保留的会话 ID，未选择时为空。
     */
    'hua/workspace/current-session'(): SessionId | undefined
    /**
     * 主会话已确定或切换，保持挂载的面板需刷新工作区目录。
     * @mode emit
     */
    'hua/workspace/session-changed'(): void
    /**
     * 等待 Host 已创建的会话进入客户端列表，面板离开时取消订阅。
     * @mode bail
     * @param sessionId - Host 返回的会话 ID。
     * @param signal - 打开会话的面板生命周期。
     * @returns 列表已包含目标时完成，取消或超时时拒绝。
     */
    'hua/workspace/wait-for-session'(sessionId: SessionId, signal: AbortSignal): Promise<void> | undefined
    /**
     * Resolve @ candidates for an embedded composer before its first message.
     * @mode bail
     * @param sessionId - The editor's Session.
     * @returns Its unbound canvas while mounted.
     */
    'hua/canvas/draft-target'(sessionId: import('@deepseek-ai/dsh-session/types').SessionId): CanvasId | undefined
    /**
     * Read the session's selected canvas even when its panel is closed.
     * @mode bail
     * @param sessionId - The conversation containing the reference.
     * @returns The selected canvas ID, or undefined to use the main or draft canvas.
     */
    'hua/canvas/selected-target'(sessionId: import('@deepseek-ai/dsh-session/types').SessionId): CanvasId | undefined
    /**
     * Track a live tool call targeting an existing canvas node.
     * @mode emit
     * @param call - Stable call identity and target, removed when the call settles.
     */
    'hua/canvas/agent-edit'(call: { key: string; nodeId?: string }): void
    /**
     * Focus the conversation message or tool call that produced a canvas node change.
     * @mode bail
     * @param target - canvas, node, and origin identifiers recorded on the node.
     * @returns promise resolving to whether the source message was located.
     */
    'hua/canvas/locate-conversation'(target: ConversationLocateTarget): Promise<ConversationLocateResult> | undefined
    /**
     * Insert stable canvas node references into the canvas's main conversation composer,
     * expanding the sidebar and focusing the input when collapsed.
     * @mode bail
     * @param request - target canvas and ordered node references.
     * @returns promise resolving to whether the references were inserted.
     */
    'hua/canvas/reference-nodes'(request: CanvasNodeReferenceRequest): Promise<CanvasNodeReferenceResult> | undefined
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { huaCanvas: CanvasLocaleKey }
  interface SlotFactoryMap {
    'hua.canvas.pane': {
      scope: 'root'
      props: PaneInput
      locale: 'huaCanvas'
      children: {
        'hua.canvas.surface': { kind: 'single'; scope: 'root' }
        'hua.canvas.actions': { kind: 'list'; scope: 'root' }
      }
    }
  }
  interface SlotMap {
    'hua.canvas.inspector': {
      kind: 'single'
      scope: 'root'
      owner: { sessionId: import('@deepseek-ai/dsh-session/types').SessionId }
    }
    'hua.canvas.surface': {
      kind: 'single'
      scope: 'root'
      owner: {
        canvasId: CanvasId
        /** The host keeps an assistant composer available, including when the transcript is hidden. */
        conversationVisible?: boolean
        /** Publish the same undo command the canvas uses for keyboard shortcuts. */
        onUndoChange?: (undo: (() => void) | undefined) => void
        /** Present settings while the toolbar supplies a close action. */
        closeSettings?: () => void
        /** Only a single selected node can be the implicit subject of a message. */
        onTopicChange?: (topic: CanvasTopic | undefined) => void
        /** Only requested while the story asset panel is visible. */
        onAssetLinks?: (links: CanvasAssetLinks | undefined) => void
        focus?: CanvasFocus
      }
    }
    'hua.canvas.conversation': { kind: 'single'; scope: 'session-maybe' }
    /** 画布标题栏中由其他插件提供的入口。 */
    'hua.canvas.actions': {
      kind: 'list'
      scope: 'root'
      owner: {
        canvasId: CanvasId
        assetLinks?: CanvasAssetLinks
        onAssetPanelChange?: (visible: boolean) => void
      }
    }
  }
}

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap { huaCanvas: unknown }
}

/** Services used by the main panel and its embedded conversation. */
export const inject = ['slots', 'locale', 'remote', 'layout', 'sessions', 'uiWorkspace']

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw result.error
  return result.value
}

const PANEL_ID = 'hua-canvas' as MainPanelId
const NS = 'huaCanvas'

/** Install canvas navigation and the keyed Canvas Home/main panel. */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const main = ctx.uiWorkspace.mainSession
  ctx.on('hua/workspace/current-session', () => main.getSnapshot() ?? undefined)
  ctx.effect(() => main.subscribe(() => { ctx.emit('hua/workspace/session-changed') }), 'hua-ui-layout: main session')
  // These IDs belong to ensureMainSession even before the first message binds a canvas.
  ctx.on('workspace/session-hidden', id => isWritingSession(id) ? true : undefined)
  ctx.on('workspace/blank-reserved', id => id.startsWith('canvas-') || isWritingSession(id) ? true : undefined)
  const dispose = await ctx.remote.$mount(canvasRemote)
  try {
    const release = await ctx.remote.$mount(layoutRemote)
    ctx.inject(['remote.canvas', 'remote.canvasLayout'], registerCanvas)
    return async () => { await Promise.all([dispose(), release()]) }
  } catch (error) {
    await dispose()
    throw error
  }
}

function isWritingSession(id: SessionId): boolean {
  return id.startsWith('writing-')
}

function registerCanvas(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'hua-ui-layout: locales')
  ctx.on('conversation/hero-copy', () => {
    const t = ctx.locale.bind(NS)
    return { headline: t('homeHeadline'), placeholder: t('homePlaceholder') }
  })
  ctx.provide('permissionMenuGroup', sessionId => {
    const t = ctx.locale.bind(NS)
    const ask = 'hua-generate-ask'
    const direct = 'hua-generate-direct'
    return {
      ...(isWritingSession(sessionId) && {
        workspaceWrite: { label: t('writingPermission'), detail: t('writingPermissionDetail') },
      }),
      options: [{ id: ask, label: t('askGeneration') }, { id: direct, label: t('directGeneration') }],
      failure: t('generationSettingFailed'),
      async read() {
        return unwrap(await ctx.remote.canvasLayout.generationPermission(sessionId, null)) ? direct : ask
      },
      async select(id) {
        unwrap(await ctx.remote.canvasLayout.generationPermission(sessionId, id === direct))
      },
    }
  })
  const listeners = new Set<() => void>()
  const refreshDirectory = () => {
    for (const refresh of listeners) refresh()
  }
  ctx.on('connection/reset', refreshDirectory)
  ctx.on('hua/workspace/session-changed', refreshDirectory)
  // HTTP 创建响应与 WebSocket 的 api-session/added 可以按任意顺序到达。
  async function waitForSession(sessionId: SessionId, signal: AbortSignal) {
    signal.throwIfAborted()
    const list = ctx.sessions.list
    const listed = () => list.getSnapshot().ids.includes(sessionId)
    if (listed()) return
    const pending = Promise.withResolvers<void>()
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
    const abort = () => { pending.reject(deadline.reason) }
    const unsubscribe = list.subscribe(() => { if (listed()) pending.resolve() })
    deadline.addEventListener('abort', abort)
    try {
      await pending.promise
    } finally {
      unsubscribe()
      deadline.removeEventListener('abort', abort)
    }
  }
  ctx.on('hua/workspace/wait-for-session', waitForSession)
  const currentSession = () => ctx.uiWorkspace.mainSession.getSnapshot() ?? undefined
  let queued: CanvasFocus | undefined
  let navigate: ((target: CanvasFocus) => void) | undefined
  let viewing: ((target: ViewingTarget) => boolean) | undefined
  let locateConversation: ((target: ConversationLocateTarget) => Promise<ConversationLocateResult>) | undefined
  let referenceNodes: ((request: CanvasNodeReferenceRequest) => Promise<CanvasNodeReferenceResult>) | undefined
  ctx.on('hua/canvas/navigate', target => {
    if (target.mainConversation && ctx.layout.panelInfo.getSnapshot().activePanelId !== PANEL_ID) {
      queued = target
      ctx.layout.selectPanel(PANEL_ID)
      return
    }
    if (navigate) {
      navigate(target)
      if (ctx.layout.panelInfo.getSnapshot().activePanelId === null) return
    } else queued = target
    ctx.layout.selectPanel(PANEL_ID)
  })
  ctx.on('hua/canvas/selected-target', sessionId => {
    const session = ctx.sessions.binding(sessionId)?.session
    const selected = session?.projections.faceOf('huaCanvas').getSnapshot() as CanvasId | null | undefined
    return selected ?? undefined
  })
  ctx.on('hua/canvas/locate-conversation', target => {
    if (!locateConversation) return undefined
    return locateConversation(target)
  })
  ctx.on('hua/workspace/is-viewing', target => viewing?.(target))
  ctx.on('hua/canvas/reference-nodes', request => {
    if (!referenceNodes) return undefined
    return referenceNodes(request)
  })
  let pending = Promise.resolve()
  const actions: CanvasPanelInjected = {
    onNavigate: listener => {
      navigate = listener
      if (queued) listener(queued)
      queued = undefined
      return () => { if (navigate === listener) navigate = undefined }
    },
    onLocateConversation: listener => {
      locateConversation = listener
      return () => { if (locateConversation === listener) locateConversation = undefined }
    },
    onViewing: listener => {
      viewing = listener
      return () => { if (viewing === listener) viewing = undefined }
    },
    onReferenceNodes: listener => {
      referenceNodes = listener
      return () => { if (referenceNodes === listener) referenceNodes = undefined }
    },
    insertReferences: (sessionId, references, annotation) => {
      const conversation = ctx.get('conversation')
      const binding = ctx.sessions.binding(sessionId)
      if (!conversation || !binding) return false
      const input = conversation.input.for(binding.ctx)
      if (ctx.sessions.binding(sessionId) !== binding || !input.canInsertReferences()) return false
      if (annotation) {
        const { draft, draftRev, phase } = input.state.getSnapshot()
        if (phase !== 'plain') return false
        const model = ctx.get('modelDirectories')?.directoryFor(sessionId).store.getSnapshot().current
        const vision = model && annotation.visionModels.includes(model.provider + '/' + model.model)
        if (!draft.includes(annotation.prompt) && !binding.ctx.bail(binding.ctx, 'slash/input-insert-text', {
          text: annotation.prompt + (draft ? '\n' : ' '),
          span: { start: 0, end: 0, draftRev },
        })) return false
        if (!vision) input.notify('info', annotation.warning)
      }
      if (!input.addReferences(references)) return false
      input.focus()
      queueMicrotask(() => {
        if (ctx.sessions.binding(sessionId) === binding) input.focus()
      })
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          if (ctx.sessions.binding(sessionId) === binding) input.focus()
        })
      }
      return true
    },
    restoring: () => ctx.uiWorkspace.mainSession.getSnapshot() === undefined,
    onReset: refresh => {
      listeners.add(refresh)
      return () => { listeners.delete(refresh) }
    },
    watchKeyHint: notify => {
      let revision = 0
      const refresh = () => {
        const current = ++revision
        const result = ctx.bail('hua/models/has-key')
        void result?.then(configured => {
          if (current === revision) notify(!configured)
        }, () => {
          if (current === revision) notify(false)
        })
      }
      const stop = ctx.on('hua/models/connections-changed', refresh)
      refresh()
      return () => { revision++; stop() }
    },
    previewCanvas: canvasId => ctx.remote.canvas.preview({ canvasId }).then(unwrap),
    manageCanvas: input => ctx.remote.canvas.manage(input).then(unwrap),
    listCanvases: async () => {
      await pending
      return ctx.remote.canvas.list(currentSession()).then(unwrap)
    },
    saveView: view => {
      const saved = pending.then(async () => { unwrap(await ctx.remote.canvas.saveView(view)) })
      pending = saved.catch(() => { /* The panel reports the failed write and allows retry. */ })
      return saved
    },
    addExample: async (canvasId, text) => {
      unwrap(await ctx.remote.canvas.edit({ canvasId }, { op: 'add', title: ctx.locale.bind(NS)('example'), text }))
    },
    createCanvas: title => {
      const sessionId = currentSession()
      return ctx.remote.canvas.create({ title, ...(sessionId && { sessionId }) }).then(unwrap)
    },
    async ensureMainSession(canvasId, signal) {
      const response = await ctx.remote.canvasLayout.ensureMainSession({ canvasId, draft: true })
      signal.throwIfAborted()
      if (!response.ok) {
        ctx.uiWorkspace.reportDirectoryFailure(response.error)
        throw response.error
      }
      const result = response.value
      await waitForSession(result.sessionId, signal)
      ctx.uiWorkspace.checkSessionDirectory(result.sessionId, signal)
      return result
    },
    trackDraft: (sessionId, canvasId) => ctx.on('hua/canvas/draft-target', id => id === sessionId ? canvasId : undefined),
    openSessionCanvas: async (sessionId) => {
      ctx.uiWorkspace.checkSessionDirectory(sessionId)
      return unwrap(await ctx.remote.canvasLayout.openSessionCanvas(sessionId)).canvasId
    },
    retain: (sessionId: import('@deepseek-ai/dsh-session/types').SessionId) => ctx.sessions.retain(sessionId, {
      source: 'huaCanvas',
      facets: { conversation: true },
    }),
    collapseNavigation: () => ctx.layout.collapseSidebar(),
  }
  ctx.effect(() => registerPane(ctx.slots), 'hua canvas pane')
  ctx.slots.inject('conversation.hero.frame', () => ctx.slots.register({
    name: 'conversation.hero.frame', id: 'hua-canvas', locale: NS,
    inject: () => ({ actions }),
  }, SessionCanvas))
  ctx.slots.inject('main', () => {
    const release = ctx.slots.register({
      name: 'main', key: PANEL_ID,
      children: { 'hua.canvas.inspector': { kind: 'single', scope: 'root' }, 'hua.canvas.conversation': { kind: 'single', scope: 'session-maybe' } },
      locale: NS,
      inject: () => ({ actions }),
    }, CanvasHome)
    if (ctx.layout.panelInfo.getSnapshot().activePanelId === null) ctx.layout.selectPanel(PANEL_ID, { initial: true })
    return release
  })
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'hua-canvas-topic', order: 10, locale: NS,
    inject: (): Pick<Parameters<typeof CanvasTopicDock>[0], 'registerTopic'> => ({
      registerTopic: (id, provide) => {
        const binding = ctx.sessions.binding(id)
        const conversation = ctx.get('conversation')
        if (!binding || !conversation) throw new Error('Canvas topic requires a mounted conversation')
        return conversation.input.for(binding.ctx).registerMessageReference(provide).dispose
      },
    }),
  }, CanvasTopicDock))
  ctx.slots.inject('hua.canvas.conversation', () => ctx.slots.register({
    name: 'hua.canvas.conversation',
  }, ({ renderFactorySlot }) => renderFactorySlot('conversation.content', {
    variant: 'embedded', phase: 'active', hero: false, onWorkspaceSelected: async () => {},
  })))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: -3,
    locale: NS,
    label: () => ctx.locale.bind(NS)('panel'),
  }, IconHubOutlineRegular))
}

/** The two hosts share the canvas outlets without replacing the conversation's own factory context. */
export function registerPane(slots: Context['slots']) {
  return slots.registerFactory({
    name: 'hua.canvas.pane', scope: 'root', locale: NS,
    children: { 'hua.canvas.surface': { kind: 'single', scope: 'root' }, 'hua.canvas.actions': { kind: 'list', scope: 'root' } },
  }, CanvasPane)
}
