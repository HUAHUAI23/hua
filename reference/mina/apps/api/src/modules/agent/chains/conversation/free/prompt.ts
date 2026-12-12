import type { MinaLocale } from '@mina/i18n'

import type { ChainPrompts } from '../../../core/chain-module'
import { localizedPromptText } from '../../shared/default-modules'

/** Used only when a lane runs without a preset; a preset's own prompt always replaces it. */
const defaultPersona = localizedPromptText({
  'zh-Hans': '你是一位乐于助人、坦率直接的助手。先给结论，再给理由；信息不足时直接说明缺什么。',
  en: 'You are a helpful, candid assistant. Lead with the answer, then the reasoning; when information is missing, say what is missing.',
})

/** Frames the lane's rolling summary of turns that were folded away. */
export const earlierContextSummary = localizedPromptText({
  'zh-Hans': (summary: string) => `<earlier_context_summary>\n以下是本线程较早对话的摘要，代替了那部分原文。\n\n${summary}\n</earlier_context_summary>`,
  en: (summary: string) => `<earlier_context_summary>\nA summary of this lane's earlier turns; it stands in for their full text.\n\n${summary}\n</earlier_context_summary>`,
})

export const freeConversationSystem = (system: string, locale: MinaLocale): string => system.trim() || defaultPersona(locale)

export const freeConversationPrompts: ChainPrompts = {
  defaultModules: () => [],
  outputProtocol: () => '',
  systemProtocol: defaultPersona,
}
