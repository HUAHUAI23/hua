import { AGENT_GOAL_MAX_CHARS } from '@mina/contracts/modules/agent-kernel'
import type { MinaLocale } from '@mina/i18n'

/** Offsets use JS string units, like the composer. Never persist a lone half of an emoji. */
export const textBoundary = (text: string, offset: number): number => {
  const code = text.charCodeAt(offset)
  return code >= 0xdc00 && code <= 0xdfff ? Math.max(0, offset - 1) : offset
}

/** A view of the request, with room for instructions after a pasted source. */
export const messageExcerpt = (text: string, keep: number, marker: string): string => {
  if (text.length <= keep) return text
  const head = textBoundary(text, Math.ceil(keep / 2))
  const tail = textBoundary(text, text.length - Math.floor(keep / 2))
  return text.slice(0, head) + marker + text.slice(tail)
}

export const messageMarker = (seq: number, length: number) =>
  `\n[Middle omitted. Full text (${length} characters) via read_session_history messageSeq=${seq} offset=0. Follow nextOffset.]\n`

/** Short requests are final. Long requests keep a source reference until the model supplies a goal. */
export const initialTaskGoal = (text: string, seq: number, locale: MinaLocale): string => {
  const request = text.trim()
  if (request.length <= AGENT_GOAL_MAX_CHARS) return request
  const label = locale === 'zh-Hans' ? `按第 ${seq} 条会话记录中的完整要求执行（以下为首尾摘录）` :
    `Follow the full request in session entry ${seq} (opening and closing excerpts below)`
  return `${label}\n${messageExcerpt(request, 600, '\n…\n')}`
}
