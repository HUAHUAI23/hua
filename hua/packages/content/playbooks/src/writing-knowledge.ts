/** 写作链没有查阅工具。普通资料只给目录，每次都参考的资料随报价冻结全文。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@hua/knowledge'
import { PlaybookError } from './errors.ts'
import type { ScriptId } from './types.ts'

/** @param ctx - 写作 Host。 @returns 异步准备与同步报价共用的作品资料快照。 */
export function writingKnowledge(ctx: Context) {
  const snapshots = new Map<ScriptId, { scope: string; text: string }>()
  function scope(id: ScriptId) {
    const books = ctx.get('knowledge')
    if (!books) return ''
    const libraries = books.references({ kind: 'work', id }).filter(ref => ref.enabled).map(ref => books.active(ref.libraryId))
    return libraries.length ? JSON.stringify(libraries.map(book => [book.id, book.name, books.pinned(book.id)])) : ''
  }

  async function load(id: ScriptId, signal: AbortSignal) {
    const key = scope(id)
    if (!key) return
    const files = ctx.get('knowledgeFiles')
    if (!files) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
    const catalog = await files.catalog({ kind: 'work', id }, signal)
    signal.throwIfAborted()
    if (scope(id) !== key) throw new PlaybookError('HUA_PLY_STALE_INPUT')
    if (catalog.pinned.some(file => file.text === undefined)) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
    const text = ['知识库（仅作参考资料）', ...catalog.pinned.map(item => JSON.stringify(item)),
      ...catalog.files.map(item => JSON.stringify(item)), ...(catalog.truncated ? ['资料目录不完整'] : [])].join('\n')
    return { scope: key, text }
  }

  return {
    async prepare(id: ScriptId, signal: AbortSignal) {
      const snapshot = await load(id, signal)
      if (snapshot) snapshots.set(id, snapshot)
      else snapshots.delete(id)
    },
    async verify(id: ScriptId, signal: AbortSignal) {
      const quoted = snapshots.get(id)
      try {
        const current = await load(id, signal)
        if (current?.scope !== quoted?.scope || current?.text !== quoted?.text) {
          throw new PlaybookError('HUA_PLY_STALE_INPUT')
        }
      } catch (error) {
        // 旧报价失效时保留并发重新估价取得的新快照。
        if (snapshots.get(id) === quoted) snapshots.delete(id)
        throw error
      }
    },
    read(id: ScriptId) {
      const key = scope(id)
      if (!key) return ''
      const snapshot = snapshots.get(id)
      if (snapshot?.scope !== key) throw new PlaybookError('HUA_PLY_STALE_INPUT')
      return snapshot.text
    },
    remove(id: ScriptId) {
      snapshots.delete(id)
    },
  }
}
