/** 从选段消息还原对话气泡，模型与会话记录保留完整要求。 */
import type { UserTextNodeProps, UserTextRule } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { formatQuoteText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { en, formatMessage, zh, type TranslateFn } from './locales.ts'
import styles from './workspace.module.css'

/** 只读选段只提问，快捷操作只改写，主输入框由助手按要求判断。 */
export type SelectionIntent = 'ask' | 'rewrite' | 'auto'

const headers = { ask: 'discussPrompt', rewrite: 'rewritePrompt', auto: 'passagePrompt' } as const

/** @param reply - 助手的完整回复。
 * @returns 明确标为修改建议的正文。普通回答留在对话里。
 */
export function suggestedText(reply: string) {
  const [heading, ...body] = reply.split(/\r?\n/u)
  if ([zh, en].some(locale => heading?.trim() === '### ' + locale.suggestionLabel)) return body.join('\n').trim()
}

/** @param request - 本轮选段消息中的原文和当前建议。
 * @param reply - 已结束的助手正文。
 * @returns 仅新的替换正文生成可处理的建议。
 */
export function selectionSuggestion(request: { intent: SelectionIntent, original: string, proposal?: string | undefined }, reply: string) {
  const text = request.intent === 'rewrite' ? reply : request.intent === 'auto' ? suggestedText(reply) : undefined
  if (!reply || text === '') return { kind: 'failed' } as const
  if (text === undefined) return { kind: 'answer' } as const
  if (text === request.original || text === request.proposal) return { kind: 'unchanged' } as const
  return { kind: 'suggestion', text } as const
}

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface UserTextDataMap {
    playbookSelection: { title: string, original: string, proposal?: string, instruction: string, intent: SelectionIntent }
  }
}

/**
 * @param t - 发送时的语言。
 * @param request - 本轮的原文、可选的上版建议和用户要求。
 * @returns 可区分正文与指令的完整消息，引用中的同名行仍属于引用。
 */
export function selectionMessage(t: TranslateFn, request: {
  title: string, original: string, proposal?: string | undefined, instruction: string, intent: SelectionIntent
}) {
  const { title, original, proposal, instruction, intent } = request
  return [
    formatMessage(t(headers[intent]), { title: title.replace(/[\r\n]+/gu, ' ') }),
    formatQuoteText(original),
    ...(proposal ? [t('previousSuggestion'), formatQuoteText(proposal)] : []),
    t(intent === 'ask' ? 'selectionQuestion' : 'selectionRequest') + instruction.trim(),
  ].join('\n')
}

function readSelection(text: string) {
  const end = text.indexOf('\n')
  if (end < 0) return
  const header = text.slice(0, end)
  for (const locale of [zh, en]) {
    for (const intent of ['ask', 'rewrite', 'auto'] as const) {
      const [prefix, suffix] = locale[headers[intent]].split('{title}')
      if (!prefix || !suffix || !header.startsWith(prefix) || !header.endsWith(suffix)) continue
      const lines = text.slice(end + 1).split('\n')
      let index = 0
      function quote() {
        const start = index
        while (lines[index]?.startsWith('> ')) index++
        return lines.slice(start, index).map(line => line.slice(2)).join('\n')
      }
      const original = quote()
      if (!original.trim()) return
      let proposal
      if (lines[index] === locale.previousSuggestion) {
        index++
        proposal = quote()
        if (!proposal.trim()) return
      }
      const label = intent === 'ask' ? locale.selectionQuestion : locale.selectionRequest
      if (!lines[index]?.startsWith(label)) return
      const instruction = lines.slice(index).join('\n').slice(label.length)
      if (instruction.trim()) return { title: header.slice(prefix.length, -suffix.length), original, ...(proposal && { proposal }), instruction, intent }
    }
  }
}

/** 只替换完整的选段消息，普通对话和残缺的引用沿用默认显示。 */
export const selectionRule = {
  id: 'playbookSelection',
  order: -20,
  match(text, from) {
    if (from !== 0) return
    const data = readSelection(text)
    if (data) return { id: 'playbookSelection', start: 0, end: text.length, data }
  },
} satisfies UserTextRule<'playbookSelection'>

/** @param props - 从本轮请求读取的原文与要求。
 * @returns 用户气泡里的引用和要求。
 */
export function SelectionMessage({ node }: UserTextNodeProps<'playbookSelection'>) {
  return <><span className={styles.passageQuote}>{node.data.original}</span>{node.data.instruction}</>
}
