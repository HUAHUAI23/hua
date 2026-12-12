import { z } from 'zod'
import type { ChatDocumentOutlineEntry } from '@mina/contracts/modules/chat'
import { ScriptBatchSummarySchema, type ScriptBatchSummary } from '@mina/contracts/modules/series/script-batch'

import type { ProtocolParser } from '../../../core/runtime/protocol-completion'
import { jsonProtocolParser } from '../../../core/runtime/json-protocol'

const OutlineSchema = z.array(z.object({
  anchor: z.string().trim().min(1).max(500),
  level: z.enum(['episode', 'scene']),
  title: z.string().trim().min(1).max(300),
})).min(1).max(2_000)

const OUTLINE_OPEN = '<mina-outline>'
const OUTLINE_CLOSE = '</mina-outline>'
const SCRIPT_OPEN = '<mina-script>'
const SCRIPT_CLOSE = '</mina-script>'
const SUMMARY_OPEN = '<mina-batch-summary>'
const SUMMARY_CLOSE = '</mina-batch-summary>'

export interface ScreenplayOutputEnvelope {
  outline: ChatDocumentOutlineEntry[]
  script: string
  summary: ScriptBatchSummary
}

const between = (raw: string, open: string, close: string): string | undefined => {
  const start = raw.indexOf(open)
  const end = raw.lastIndexOf(close)
  if (start < 0 || end < start + open.length) {
    return undefined
  }
  return raw.slice(start + open.length, end).trim()
}

/** Parse the protocol without interpreting screenplay headings in application code. */
export const parseScreenplayOutputEnvelope: ProtocolParser<ScreenplayOutputEnvelope> = (raw) => {
  const outlineText = between(raw, OUTLINE_OPEN, OUTLINE_CLOSE)
  const script = between(raw, SCRIPT_OPEN, SCRIPT_CLOSE)
  const summaryText = between(raw, SUMMARY_OPEN, SUMMARY_CLOSE)
  const errors: string[] = []
  if (outlineText === undefined) {
    errors.push('Missing mina-outline envelope.')
  }
  if (!script) {
    errors.push('Missing or empty mina-script envelope.')
  }
  if (summaryText === undefined) {
    errors.push('Missing mina-batch-summary envelope.')
  }
  if (errors.length > 0 || outlineText === undefined || !script || summaryText === undefined) {
    return { errors, ok: false }
  }
  const parsedOutline = jsonProtocolParser(OutlineSchema)(outlineText)
  if (!parsedOutline.ok) {
    return {
      errors: parsedOutline.errors.map(error => `mina-outline: ${error}`),
      ok: false,
    }
  }
  const parsedSummary = jsonProtocolParser(ScriptBatchSummarySchema)(summaryText)
  if (!parsedSummary.ok) {
    return {
      errors: parsedSummary.errors.map(error => `mina-batch-summary: ${error}`),
      ok: false,
    }
  }
  const scriptLines = new Set(script.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))
  const missingAnchors = parsedOutline.value
    .filter((entry) => !scriptLines.has(entry.anchor))
    .map((entry) => entry.anchor)
  if (missingAnchors.length > 0) {
    return {
      errors: missingAnchors.slice(0, 10).map((anchor) => `Outline anchor is not present in script: ${anchor}`),
      ok: false,
    }
  }
  return { ok: true, value: { outline: parsedOutline.value, script, summary: parsedSummary.value } }
}

export const screenplayOutlineProtocol = (locale: 'en' | 'zh-Hans'): string =>
  locale === 'zh-Hans'
    ? `\n\n## 本次运行的结构化输出协议\n只返回以下三个标签，不要代码围栏或标签外文字：\n<mina-outline>\n[{"level":"episode","title":"本集标题","anchor":"从剧本正文逐字复制的标题行"},{"level":"scene","title":"场景摘要","anchor":"从剧本正文逐字复制的场景标题行"}]\n</mina-outline>\n<mina-batch-summary>\n{"storySummary":"本批次剧情进展摘要","continuityNotes":["后续批次必须延续的角色、关系、线索或状态"],"episodes":[{"episodeNumber":1,"title":"本集标题","synopsis":"本集剧情摘要"}]}\n</mina-batch-summary>\n<mina-script>\n完整规范化剧本正文\n</mina-script>\n\n大纲和摘要必须由你根据剧情语义分析生成。anchor 必须是你在 mina-script 中实际输出的完整独立行；按正文顺序列出每一集和主要场景。episodes 使用剧本里的实际集号。title 是便于用户浏览的简洁语义标题。`
    : `\n\n## Structured output protocol for this run\nReturn only these three tags, without a code fence or text outside the tags:\n<mina-outline>\n[{"level":"episode","title":"Episode title","anchor":"An exact heading line copied from the screenplay"},{"level":"scene","title":"Scene summary","anchor":"An exact scene-heading line copied from the screenplay"}]\n</mina-outline>\n<mina-batch-summary>\n{"storySummary":"Story progress in this batch","continuityNotes":["Character, relationship, clue, or state that later batches must preserve"],"episodes":[{"episodeNumber":1,"title":"Episode title","synopsis":"Episode synopsis"}]}\n</mina-batch-summary>\n<mina-script>\nThe complete normalized screenplay\n</mina-script>\n\nYou must create the outline and summary by analyzing story semantics. Every anchor must be a complete standalone line that you actually output in mina-script. List each episode and major scene in screenplay order. Use actual screenplay episode numbers in episodes. Keep titles concise and useful for navigation.`
