/** 位置均为原文 UTF-16 半开区间。命中片段保留原文的大小写和换行。 */
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { CollectionId, KnowledgePassage, KnowledgeText, PassageRequest } from './types.ts'

function splitPair(text: string, index: number): boolean {
  return index > 0 && index < text.length && /[\uD800-\uDBFF]/u.test(text.charAt(index - 1)) && /[\uDC00-\uDFFF]/u.test(text.charAt(index))
}

/** @param libraryId - 知识库。 @param path - 资料。 @param doc - 原文。 @param request - 版本和区间。 @returns 单段及续读位置。 */
export function readPassage(libraryId: CollectionId, path: string, doc: KnowledgeText, request: PassageRequest) {
  if (request.version !== undefined && request.version !== doc.version) {
    throw new RemoteError('knowledge/stale', '资料已更新，请从头读取新版本。', {})
  }
  const { start = 0, limit = 4096 } = request
  const { text, version } = doc
  if (!Number.isSafeInteger(start) || start < 0 || start > text.length || splitPair(text, start)
    || !Number.isSafeInteger(limit) || limit < 1 || limit > 4096) {
    throw new RemoteError('knowledge/invalid-range', '请检查读取起点和长度（1–4096）。', {})
  }
  let end = Math.min(text.length, start + limit)
  if (splitPair(text, end)) {
    if (limit === 1) throw new RemoteError('knowledge/invalid-range', '请增加长度以读完一个字符。', {})
    end--
  }
  const passage: KnowledgePassage = { libraryId, path, version, start, end, text: text.slice(start, end), relevance: 1 }
  return { passage, ...(end < text.length ? { nextStart: end } : {}) }
}

/** @param libraryId - 知识库。 @param path - 资料。 @param doc - 原文。 @param term - 文字查询。 @param pattern - 按原文匹配的文字表达式。 @returns 距首个命中位置最近的原文。 */
export function matchPassage(libraryId: CollectionId, path: string, doc: KnowledgeText, term: string, pattern: RegExp): KnowledgePassage | undefined {
  const { text, version } = doc
  const hit = text.search(pattern)
  const title = path.slice(path.lastIndexOf('/') + 1, path.lastIndexOf('.'))
  if (hit < 0 && !title.toLowerCase().includes(term.toLowerCase())) return
  const at = Math.max(0, hit)
  const line = text.indexOf('\n', at + term.length)
  let start = Math.max(0, at ? text.lastIndexOf('\n', at - 1) + 1 : 0, at - 100)
  let end = Math.min(line < 0 ? text.length : line, at + term.length + 140)
  if (splitPair(text, start)) start--
  if (splitPair(text, end)) end++
  return { libraryId, path, version, start, end, text: text.slice(start, end), relevance: hit < 0 ? 0.5 : 1 }
}
