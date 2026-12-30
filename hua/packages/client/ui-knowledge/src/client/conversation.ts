/** 以发消息的会话为准，包含尚未发送首条消息的空白会话。 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { isUuidV7, uuidv7 } from '@hua/ids'
import type { CollectionId, KnowledgeOwner } from '@hua/knowledge/types'
import { enabled, Picker, type Choices, type PickerFace } from './Picker.tsx'
import { ROOT } from './text.ts'
import type { KnowledgeActions } from './types.ts'

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw result.error
  return result.value
}

/** @param ctx - 已挂载知识库的客户端。 @param actions - 页面共用的读写入口。 @param create - 新建知识库。 @returns 为新对话启用指定库。 */
export function registerPicker(ctx: Context, actions: KnowledgeActions, create: () => void) {
  const books = ctx.remote.knowledge
  const listeners = new Set<() => void>()
  const refresh = () => { for (const listener of listeners) listener() }
  ctx.on('connection/reset', refresh)
  ctx.on('hua/workspace/session-changed', refresh)
  const t = ctx.locale.bind('huaKnowledge')
  async function load(id: SessionId): Promise<Choices> {
    const work = id.slice('writing-'.length)
    const writing = id.startsWith('writing-') && isUuidV7(work)
    const [libraries, directory, overrides] = await Promise.all([
      actions.libraries(), writing ? undefined : ctx.remote.canvas.list(id).then(unwrap),
      books.references({ kind: 'conversation', id }).then(unwrap),
    ])
    const project = directory?.currentProjectId
    const parent: KnowledgeOwner | undefined = writing
      ? { kind: 'work', id: brandString<Extract<KnowledgeOwner, { kind: 'work' }>['id']>(work) }
      : project ? { kind: 'workspace', id: project } : undefined
    const title = directory?.workspaces?.find(item => item.projectId === project)?.title
    const inherited = parent ? await books.references(parent).then(unwrap) : []
    return {
      books: libraries, ...(parent && { parent }), ...(title && { title }),
      defaults: new Set(inherited.filter(ref => ref.enabled).map(ref => ref.libraryId)),
      overrides: new Map(overrides.map(ref => [ref.libraryId, ref.enabled])),
    }
  }
  async function change(owner: KnowledgeOwner, library: CollectionId, value: boolean | null) {
    unwrap(await books.reference(owner, library, value))
    refresh()
  }
  const face: PickerFace = {
    load, change, create, list: actions.list,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left', id: 'hua-knowledge', order: 5, locale: 'huaKnowledge', inject: () => face,
  }, Picker))

  ctx.inject(['inputTriggers'], scope => {
    // 同一资料可在两个会话同时选中。提交前只等待本次选取的写入。
    const pending = new Map<string, Promise<boolean>>()
    const display = (ref: string) => ref.slice(ref.indexOf('@'))
    scope.effect(() => scope.inputTriggers.registerSource({
      name: 'huaKnowledge', trigger: '@', order: -12, showGroupTitle: false,
      async candidates(_session, { query, signal, quoted, drilled }) {
        if (quoted || drilled) return []
        const libraries = await actions.libraries()
        const rows: { name: string; section: string; value: string }[] = []
        for (const book of libraries) {
          signal.throwIfAborted()
          const add = (name: string, path?: string) => {
            if (name.toLowerCase().includes(query.toLowerCase())) {
              rows.push({ name, section: t('panel'), value: JSON.stringify({ libraryId: book.id, name: book.name, path }) })
            }
          }
          add(book.name)
          const tree = await booksForMention(book.id, signal)
          for (const entry of tree) if (entry.kind === 'file') add(book.name + ' · ' + entry.path.slice(ROOT.length + 1), entry.path)
        }
        return rows
      },
      onPick({ candidate, session }) {
        if (!candidate.value) return
        const { libraryId } = JSON.parse(candidate.value) as { libraryId: CollectionId }
        const ref = uuidv7() + '@' + candidate.value
        const id = session.sessionId
        const write = load(id).then(async state => {
          if (!enabled(state, libraryId)) await change({ kind: 'conversation', id }, libraryId, state.defaults.has(libraryId) ? null : true)
          return true
        }).catch(() => false)
        pending.set(ref, write)
        void write.then(saved => { if (saved) pending.delete(ref) })
        return { insert: { source: 'huaKnowledge', label: candidate.name, ref, clipboardText: display(ref) } }
      },
      codec: {
        clipboardText: display,
        async serialize(ref, signal) {
          if (await pending.get(ref) === false) throw new Error(t('loadFailed'))
          signal.throwIfAborted()
          return display(ref)
        },
      },
    }), 'hua-knowledge: @ libraries and files')
  })
  return (id: SessionId, library: CollectionId) => change({ kind: 'conversation', id }, library, true)

  async function booksForMention(libraryId: CollectionId, signal: AbortSignal) {
    const result = await ctx.remote.knowledgeFiles.list({ libraryId }, signal)
    return result.ok ? result.value.entries : []
  }
}
