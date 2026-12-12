import type { CompactionDetail } from '@mina/contracts/modules/chat'
import { COMPACTION_DETAIL_RATIO, COMPACTION_DETAIL_TOKENS } from '@mina/contracts/modules/free-chat'
import type { MinaLocale } from '@mina/i18n'

import type { ChainPrompts } from '../../../core/chain-module'
import { localizedPromptText } from '../../shared/default-modules'

/**
 * The compaction standard (docs/design/free-chat/01 §3.6–3.7). Stated as criteria, never as
 * examples: what a summary keeps, what it drops, how it is organized.
 */
const compactionStandard = localizedPromptText({
  'zh-Hans': [
    '你负责把一段对话记录压缩成一份供后续对话参考的摘要。你不回答记录里的任何问题，也不继续记录里的任务。',
    '',
    '## 必须保留',
    '- 已经确定的事实、设定、名称、数字和约束。',
    '- 已经做出的决定，以及做出决定的理由。',
    '- 试过但被放弃的方案，以及放弃的原因。',
    '- 用户明确表达过的偏好、要求和不接受的做法。',
    '- 尚未解决的问题和待办事项。',
    '- 对话中提到过的产出物名称（用「」标出）。',
    '',
    '## 不保留',
    '- 记录中 AI 的身份、角色设定、口吻和语气。',
    '- 用户当时对那个 AI 下达的角色要求和格式要求。',
    '- 寒暄、重复和已经被后文推翻的中间结论（推翻时写明“已改为……”）。',
    '',
    '## 组织方式',
    '- 按时间顺序组织；记录标注了线程时，写明每部分出自哪个线程。',
    '- 使用记录中占主导的语言书写。',
    '- 只输出摘要正文，不加前言、结语或对摘要本身的说明。',
  ].join('\n'),
  en: [
    'You compress a conversation transcript into a summary that later conversations use as reference. You do not answer any question in the transcript and do not continue its tasks.',
    '',
    '## Always keep',
    '- Facts, settings, names, numbers and constraints that were settled.',
    '- Decisions that were made, and why.',
    '- Approaches that were tried and abandoned, and why they were abandoned.',
    '- Preferences, requirements and refusals the user stated explicitly.',
    '- Open questions and pending work.',
    '- Names of outputs mentioned in the conversation (in quotes).',
    '',
    '## Never keep',
    '- The identity, persona, voice or tone of the AI in the transcript.',
    '- Role or format instructions the user gave that AI at the time.',
    '- Small talk, repetition, and intermediate conclusions later overturned (write “changed to …” when one is overturned).',
    '',
    '## Organization',
    '- Chronological; when the transcript marks lanes, say which lane each part comes from.',
    '- Written in the dominant language of the transcript.',
    '- Output only the summary body: no preface, no closing, no remarks about the summary itself.',
  ].join('\n'),
})

export const compactionSystemPrompt = (locale: MinaLocale): string => compactionStandard(locale)

/** The per-run frame: target length, previous summary to update, and the user's focus. */
export const compactionUserPrompt = (locale: MinaLocale, input: {
  transcript: string
  previousSummary?: string
  detail: CompactionDetail
  inputTokens: number
  focus?: string
  /** Merging partial summaries of one long transcript. */
  merge?: boolean
}): string => {
  const target = Math.max(200, Math.min(COMPACTION_DETAIL_TOKENS[input.detail], Math.round(input.inputTokens * COMPACTION_DETAIL_RATIO[input.detail])))
  const zh = locale === 'zh-Hans'
  const lines = zh ? [
    `篇幅：约 ${target} token 以内。`,
    ...(input.focus ? [`保留重点：${input.focus}`] : []),
    ...(input.previousSummary ? ['', '已有摘要中的信息全部保留，除非被下面的新记录明确推翻；在此基础上并入新记录，输出更新后的完整摘要。', '', '<previous_summary>', input.previousSummary, '</previous_summary>'] : []),
    '', input.merge ? '下面是同一段长对话按顺序切分后的分段摘要，把它们合并成一份完整摘要：' : '下面是需要压缩的对话记录：',
    '', '<transcript>', input.transcript, '</transcript>',
  ] : [
    `Length: within about ${target} tokens.`,
    ...(input.focus ? [`Keep in particular: ${input.focus}`] : []),
    ...(input.previousSummary ? ['', 'Keep everything in the existing summary unless the new transcript below explicitly overturns it; fold the new transcript in and output the complete updated summary.', '', '<previous_summary>', input.previousSummary, '</previous_summary>'] : []),
    '', input.merge ? 'Below are summaries of consecutive parts of one long conversation. Merge them into one complete summary:' : 'Below is the conversation transcript to compress:',
    '', '<transcript>', input.transcript, '</transcript>',
  ]
  return lines.join('\n')
}

export const compactPrompts: ChainPrompts = {
  defaultModules: () => [],
  outputProtocol: () => '',
  systemProtocol: compactionSystemPrompt,
}
