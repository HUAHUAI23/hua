/** 只从本轮知识库工具的成功结果取出段落，忽略模型正文和其他工具。 */
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/types'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { isUuidV7 } from '@hua/ids'
import type { KnowledgePassage, KnowledgeText } from '@hua/knowledge/types'

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface ConversationTurnDataMap {
    huaPassages: readonly KnowledgePassage[]
  }
}

interface State {
  readonly turn: number
  readonly calls: ReadonlySet<string>
  readonly passages: readonly KnowledgePassage[]
}

function passage(value: unknown): value is KnowledgePassage {
  if (!value || typeof value !== 'object') return false
  return 'libraryId' in value && typeof value.libraryId === 'string' && isUuidV7(value.libraryId)
    && 'path' in value && typeof value.path === 'string' && value.path.startsWith('知识库/')
    && 'version' in value && typeof value.version === 'string' && !!value.version
    && 'start' in value && typeof value.start === 'number' && Number.isSafeInteger(value.start) && value.start >= 0
    && 'end' in value && typeof value.end === 'number' && Number.isSafeInteger(value.end)
    && 'text' in value && typeof value.text === 'string' && value.end - value.start === value.text.length
    && 'relevance' in value && typeof value.relevance === 'number'
}

/** @param meta - 工具保存的展示数据。 @returns 通过版本和区间校验的段落。 */
export function readPassages(meta: unknown): KnowledgePassage[] {
  if (!meta || typeof meta !== 'object' || !('schema' in meta) || meta.schema !== 'hua.knowledge.passages.v1'
    || !('version' in meta) || meta.version !== 1 || !('passages' in meta) || !Array.isArray(meta.passages)) return []
  return meta.passages.filter(passage)
}

/** @param file - 打开预览时读到的资料。 @param item - 回执中的原文区间。 @returns 同版引用前后最近的非空段落，版本或原文不符时不补。 */
export function surroundingParagraphs(file: KnowledgeText, item: KnowledgePassage) {
  const { text } = file
  const { start, end } = item
  if (file.version !== item.version || !item.text || end > text.length || text.slice(start, end) !== item.text) return
  // 读取区间可能从行中开始或结束，跳过引用所在行剩下的部分。
  const head = text.slice(0, start)
  const before = head.slice(0, head.lastIndexOf('\n') + 1).trimEnd()
  const next = text.indexOf('\n', end - 1)
  const after = next < 0 ? '' : text.slice(next + 1).trimStart()
  return {
    before: before.slice(before.lastIndexOf('\n') + 1).trimStart(),
    after: after.split('\n', 1)[0]?.trimEnd(),
  }
}

export const passageDefinition: ConversationNodeDefinition<State> = {
  kind: 'huaPassages',
  match(event) {
    if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' }
    if ((event.type === 'tool/call' && ['knowledge_read', 'knowledge_search'].includes(event.data.name))
      || (event.type === 'tool/result' && isAppendSurfaceEvent(event))) return { id: String(event.data.turn), role: 'update' }
    return null
  },
  start(_context, { event }) {
    if (event.type !== 'turn/start') throw new Error('Missing turn start')
    return { turn: event.data.turn, calls: new Set(), passages: [] }
  },
  update({ state }, { event }) {
    if (event.type === 'tool/call') return { ...state, calls: new Set(state.calls).add(event.data.callId) }
    if (event.type !== 'tool/result' || event.data.message.isError || !state.calls.has(event.data.message.source.callId)) return state
    const found = readPassages(event.data.meta)
    if (!found.length) return state
    return { ...state, passages: [...state.passages, ...found] }
  },
  buildLocationData({ state }, scope) {
    if (scope !== 'turn' || !state?.passages.length) return null
    return { kind: 'turn', turn: state.turn, key: 'huaPassages', value: state.passages }
  },
}
