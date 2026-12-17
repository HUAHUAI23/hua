/** Single-shot production settings and prompt sections. */
import { durationKeys, readDuration, stripMarks, type ShotDuration } from './settings.ts'

/** Model draft before source timing and generation capabilities are applied. */
export interface ShotEnvelope {
  readonly body: string
  readonly duration?: ShotDuration
  readonly aspect?: string
  readonly plan?: 'text_to_video' | 'reference_images'
  readonly keyframe?: { readonly prompt: string; readonly reason?: string }
}

/** A reply containing only settings cannot produce a shot. */
export type ShotEnvelopeResult =
  | { readonly ok: true; readonly value: ShotEnvelope }
  | { readonly ok: false; readonly code: 'missing_body' | 'missing_plan' }

const delimiter = /^[ \t]*---+[ \t]*$/m
const stillSection = /^[ \t]*---[ \t]*(?:keyframe|first_frame|首帧|关键帧)[ \t]*---[ \t]*$/im

function envelopeText(reply: string): string {
  const text = stripMarks(reply)
  for (const match of text.matchAll(/^```[\w-]*[ \t]*\n([\s\S]*?)\n```/gm)) {
    if (match[1] && delimiter.test(match[1])) return match[1].trim()
  }
  return text.trim()
}

/**
 * @param reply A single production draft, optionally inside a Markdown fence.
 * @param options Require a recognized production plan for standalone drafts.
 * @returns The requested settings and separate prompts, or a missing field.
 */
export function parseShotEnvelope(reply: string, options: { requirePlan?: boolean } = {}): ShotEnvelopeResult {
  const text = envelopeText(reply)
  const separator = delimiter.exec(text)
  const lines = text.slice(0, separator?.index).split('\n')
  let duration: ShotDuration | undefined
  let aspect: string | undefined
  let plan: ShotEnvelope['plan']
  let reason: string | undefined
  let index = 0
  for (const line of lines) {
    const header = /^\s*([^:：]+)[:：](.*)$/.exec(line)
    const key = header?.[1]?.trim().toLowerCase() ?? ''
    const value = header?.[2]?.trim() ?? ''
    if (durationKeys.has(key)) {
      duration = readDuration(value) ?? duration
    } else if (['aspect', 'ratio', 'aspect ratio', '画幅', '比例', '画面比例'].includes(key)) {
      const ratio = /(\d+)\s*[:：xX×/]\s*(\d+)/.exec(value)
      if (ratio) aspect = `${ratio[1]}:${ratio[2]}`
    } else if (['plan', 'mode', '模式', '方案'].includes(key)) {
      const mode = value.toLowerCase()
      if (['t2v', 'text', 'text_to_video', 'text-to-video', '文生视频'].includes(mode)) plan = 'text_to_video'
      if (['i2v', 'reference', 'references', 'reference_images', 'image_to_video', '图生视频', '参考图'].includes(mode)) plan = 'reference_images'
    } else if (['keyframe', '关键帧', '静帧', '首帧', 'first_frame'].includes(key)) {
      reason = value
    } else if (!separator && line.trim()) {
      break
    }
    index++
  }

  const prompts = separator ? text.slice(separator.index + separator[0].length) : lines.slice(index).join('\n')
  const [video, ...stills] = prompts.split(stillSection)
  const body = video?.trim() ?? ''
  const prompt = stills.map(section => section.trim()).filter(Boolean).join('\n')
  if (!body && !prompt) return { ok: false, code: 'missing_body' }
  if (options.requirePlan && !plan) return { ok: false, code: 'missing_plan' }
  return {
    ok: true,
    value: {
      body,
      ...(duration && { duration }),
      ...(aspect && { aspect }),
      ...(plan && { plan }),
      ...(prompt && { keyframe: { prompt, ...(reason && { reason }) } }),
    },
  }
}
