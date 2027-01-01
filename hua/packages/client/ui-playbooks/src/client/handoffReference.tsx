/** 输入框、会话回放都从交接消息本身还原标签，不另存会话到稿件的映射。 */
import type { UserTextNodeProps, UserTextRule } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { QuotePreview, type QuoteSummary } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { en, formatMessage, zh } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface UserTextDataMap {
    playbookDraft: { title: string, body: string }
  }
}

/** @param text - 含精确版本的制作要求，不含 Markdown 引用前缀。
 * @returns 仅在整段符合交接格式时生成摘要，保留用户在引用前后写的文字。
 */
export function handoffSummary(text: string): QuoteSummary | undefined {
  const lines = text.split('\n')
  const work = lines.shift()
  const id = lines.pop()
  if (!work || !id || !lines.length) return
  for (const locale of [zh, en]) {
    const [prefix, suffix] = locale.handoffWork.split('{title}')
    if (!prefix || !suffix || !work.startsWith(prefix) || !work.endsWith(suffix)) continue
    const key = locale.handoffReference.replace('{id}', '')
    if (!id.startsWith(key) || !/^[\w-]+$/u.test(id.slice(key.length))) continue
    const title = work.slice(0, -suffix.length) + suffix.charAt(0)
    const last = lines.at(-1)
    let cast = ''
    if (last?.startsWith(locale.handoffCast)) {
      let profiles: unknown
      try {
        profiles = JSON.parse(last.slice(locale.handoffCast.length))
      } catch {
        return
      }
      if (!Array.isArray(profiles) || !profiles.length || lines.length < 2) return
      cast = ' · ' + formatMessage(locale.handoffCastHint, { count: profiles.length })
      lines.pop()
    }
    const labels = lines.map(line => /^(.+[（(]v[1-9]\d*)[，,]\s*documentId [\w-]+([）)])$/u.exec(line))
    if (labels.some(label => !label)) return
    return { label: title, title, body: labels.map(label => `${label?.[1]}${label?.[2]}`).join(' · ') + cast }
  }
}

/** 先于普通引用处理完整的制作要求。 */
export const handoffRule = {
  id: 'playbookDraft',
  order: -20,
  match(text, from) {
    const pattern = /^> [^\n]+(?:\n> [^\n]+)+/gmu
    pattern.lastIndex = from
    for (const match of text.matchAll(pattern)) {
      const summary = handoffSummary(match[0].replace(/^> /gmu, ''))
      if (summary) return { id: 'playbookDraft', start: match.index, end: match.index + match[0].length,
        data: { title: summary.title, body: summary.body } }
    }
  },
} satisfies UserTextRule<'playbookDraft'>

/** @param props - 消息中的定稿引用。
 * @returns 带作品、集号和版本的可展开标签。
 */
export function HandoffReference({ node, raw }: UserTextNodeProps<'playbookDraft'>) {
  return <QuotePreview text={raw} summary={{ label: node.data.title, ...node.data }} />
}
