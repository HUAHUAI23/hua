/** 注册侧边栏「知识库」页面。资料由 Host 直接读写各知识库的文件。 */
import { createElement } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@hua/canvas-yjs/remote'
import knowledgeRemote from '@hua/knowledge/remote'
import type {} from '@hua/ui-layout/client'
import { registerPicker } from './conversation.ts'
import { registerSources } from './Sources.tsx'
import type { Selection } from './LibraryHome.tsx'
import { KnowledgePage } from './KnowledgePage.tsx'
import { en, zh, type KnowledgeLocaleKey } from './locales.ts'
import type { KnowledgeActions } from './types.ts'

export { KnowledgePage, type KnowledgePageProps } from './KnowledgePage.tsx'
export { en, zh, type KnowledgeLocaleKey } from './locales.ts'
export type { KnowledgeActions, KnowledgeTranslate } from './types.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { huaKnowledge: KnowledgeLocaleKey }
}

/** `ctx.layout.selectPanel` 使用的页面标识。 */
export const KNOWLEDGE_PANEL_ID = 'hua-knowledge' as MainPanelId

const NS = 'huaKnowledge'

/** 页面、侧边栏和工作区列表所需的客户端服务。 */
export const inject = ['slots', 'locale', 'remote', 'layout', 'uiWorkspace', 'remote.canvas']

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw result.error
  return result.value
}

/**
 * @param ctx - 客户端上下文。
 * @returns 释放本插件挂载的远程服务。
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const dispose = await ctx.remote.$mount(knowledgeRemote)
  ctx.inject(['remote.knowledge', 'remote.knowledgeFiles'], register)
  return dispose
}

function register(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'hua-ui-knowledge: locales')
  const books = ctx.remote.knowledge
  const files = ctx.remote.knowledgeFiles
  const actions: KnowledgeActions = {
    onWorkspaceChange: changed => ctx.on('hua/workspace/session-changed', changed),
    workspaces: () => ctx.remote.canvas.list(ctx.bail('hua/workspace/current-session')).then(unwrap),
    libraries: () => books.libraries(false).then(unwrap),
    createLibrary: input => books.createLibrary(input).then(unwrap),
    references: id => books.references({ kind: 'workspace', id }).then(unwrap),
    reference: (id, library, enabled) => books.reference({ kind: 'workspace', id }, library, enabled).then(unwrap),
    pinned: library => books.pinned(library).then(unwrap),
    setAlways: (library, path, enabled) => files.setAlways(library, path, enabled).then(unwrap),
    list: scope => files.list(scope).then(unwrap),
    opening: async (library, path, signal) => unwrap(await files.passage(library, path, {}, signal)).passage.text,
    read: (scope, path) => files.read(scope, path).then(unwrap),
    write: (scope, path, text, version) => files.write(scope, path, text, version).then(unwrap),
    create: (scope, draft) => files.create(scope, draft).then(unwrap),
    move: (scope, path, target) => files.move(scope, path, target).then(unwrap),
    remove: (scope, path) => files.trash(scope, path).then(unwrap),
    listDeleted: scope => files.listDeleted(scope).then(unwrap),
    restore: (scope, path) => files.restore(scope, path).then(unwrap),
    search: (scope, query, signal) => files.search(scope, query, signal).then(unwrap),
    watch: (scope, changed) => {
      const stream = ctx.remote.$stream({
        name: 'knowledgeFiles',
        open: signal => files.watch(scope, signal),
        ended: () => new Error('Knowledge stream ended'),
      })
      void (async () => {
        for await (const frame of stream) {
          changed()
          frame.accept()
        }
      })().catch((_error: unknown) => {
        // 无法监听时，页面在重新获得焦点和重连后刷新。
      })
      const reset = ctx.on('connection/reset', changed)
      return () => {
        reset()
        void stream.dispose()
      }
    },
    deferLeave: prompt => ctx.layout.deferPanelLeave?.(KNOWLEDGE_PANEL_ID, prompt) ?? (() => {}),
  }

  let target: Selection | 'new' | undefined
  const navigate = (to: Selection | 'new') => {
    target = to
    ctx.layout.selectPanel(KNOWLEDGE_PANEL_ID)
  }
  const enable = registerPicker(ctx, actions, () => { navigate('new') })
  registerSources(ctx, actions, navigate)
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: KNOWLEDGE_PANEL_ID, locale: NS, inject: () => ({ actions, takeTarget: () => {
      const next = target
      target = undefined
      return next
    } }),
  }, function LibraryPanel({ useWorkspaces, ...props }) {
    const items = useWorkspaces(state => state.items)
    return createElement(KnowledgePage, {
      ...props,
      async startChat(libraryId) {
        const current = ctx.uiWorkspace.mainSession.getSnapshot()
        const selected = current ? items.find(item => item.sessionIds.includes(current)) : undefined
        const target = selected ?? items[0]
        if (!target) return 'errorWorkspace'
        const navigation = ctx.layout.beginNavigation()
        const active = () => !navigation.aborted
        try {
          await actions.list({ libraryId })
        } catch {
          return 'loadFailed'
        }
        if (!active()) return
        const id = await ctx.uiWorkspace.connectWorkspace(target.workspaceId)
        if (!active()) return
        await enable(id, libraryId)
        if (active()) ctx.uiWorkspace.openSession(id)
      },
    })
  }))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: KNOWLEDGE_PANEL_ID,
    order: -0.5,
    locale: NS,
    label: () => ctx.locale.bind(NS)('panel'),
  }, IconFolderOpenOutlineRegular))
}
