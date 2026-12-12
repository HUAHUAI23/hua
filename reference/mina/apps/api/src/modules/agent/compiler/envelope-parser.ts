import { normalizeStoryboardText, parseStoryboardProtocol as parseSharedStoryboardProtocol, readDurationValue, stripInvisibleMarks } from '@mina/contracts/modules/series/storyboard-protocol'

import type {
  EnvelopeParseError,
  ParsedDuration,
  ParsedShotProduction,
  ParsedStoryboardShot,
  ParseResult,
} from './compiler-types'

const fenceRegex = /```[a-zA-Z0-9_-]*[ \t]*\n([\s\S]*?)\n```/g
/** Separates the video body from the optional opening-still prompt. */
const keyframeSectionRegex = /^[ \t]*---[ \t]*keyframe[ \t]*---[ \t]*$/im
/** Setting keys a reply may write above "---", with the words people use for them. */
const headerKeyAliases: Record<string, 'duration' | 'aspect' | 'plan' | 'keyframe'> = {
  duration: 'duration', length: 'duration', 时长: 'duration', 时间: 'duration',
  aspect: 'aspect', ratio: 'aspect', 'aspect ratio': 'aspect', 画幅: 'aspect', 比例: 'aspect', 画面比例: 'aspect',
  plan: 'plan', mode: 'plan', 模式: 'plan', 方案: 'plan',
  keyframe: 'keyframe', 关键帧: 'keyframe', 静帧: 'keyframe',
}

/**
 * The envelope inside a reply. A model may say a sentence before it or add notes after it; when
 * the reply fences an envelope, that block is the envelope and the words around it are not.
 */
const envelopeText = (raw: string): string => {
  const input = stripInvisibleMarks(raw)
  for (const match of input.matchAll(fenceRegex)) if (match[1]!.includes('---')) return match[1]!
  return input
}

const parseHeaderLine = (lineText: string): { key?: 'duration' | 'aspect' | 'plan' | 'keyframe'; value?: string } => {
  const trimmed = lineText.trim()
  const separator = /[:：]/.exec(trimmed)
  if (!separator || separator.index <= 0) return {}
  const key = headerKeyAliases[trimmed.slice(0, separator.index).trim().toLowerCase()]
  return key ? { key, value: trimmed.slice(separator.index + 1).trim() } : {}
}

/** `16:9`, `16：9`, `16x9`, `9:16 竖屏` → `16:9`; anything else names no aspect. */
const readAspect = (value: string): string | undefined => {
  const match = /(\d+)\s*[:：xX×/]\s*(\d+)/.exec(value)
  return match ? `${match[1]}:${match[2]}` : undefined
}

const readPlan = (value: string): ParsedShotProduction['plan'] | undefined => {
  const normalized = value.trim().toLowerCase()
  if (['t2v', 'text', 'text_to_video', 'text-to-video', '文生视频'].includes(normalized)) return 'text_to_video'
  if (['i2v', 'reference', 'references', 'reference_images', 'image_to_video', '图生视频', '参考图'].includes(normalized)) return 'reference_images'
  return undefined
}

const splitEnvelope = (
  raw: string,
  baseLine: number,
): { body?: string; errors: EnvelopeParseError[]; headerLines?: Array<{ line: number; text: string }> } => {
  const delimiter = /^[ \t]*---+[ \t]*$/m.exec(raw)
  if (!delimiter) {
    // No "---": the setting lines at the top are the header and the rest is the prompt. A reply
    // that is only prose is a prompt with no settings, which is still a usable shot.
    const lines = raw.split('\n')
    let settings = 0
    while (settings < lines.length && (parseHeaderLine(lines[settings] ?? '').key || !(lines[settings] ?? '').trim()) && settings < 8) settings += 1
    const body = lines.slice(settings).join('\n').trim()
    return body ? {
      body,
      errors: [],
      headerLines: lines.slice(0, settings).map((text, offset) => ({ line: baseLine + offset, text })),
    } : { errors: [{ code: 'missing_body', line: baseLine, message: 'The reply has no video prompt.' }] }
  }
  const header = raw.slice(0, delimiter.index)
  const body = raw.slice(delimiter.index + delimiter[0].length).trim()
  return {
    body,
    errors: [],
    headerLines: header.split('\n').map((text, offset) => ({
      line: baseLine + offset,
      text,
    })),
  }
}

const toParsedShot = (shot: ReturnType<typeof parseSharedStoryboardProtocol>['value'][number]): ParsedStoryboardShot => ({
  body: shot.body,
  ...(shot.duration
    ? {
        duration: shot.duration.kind === 'seconds'
          ? { kind: 'seconds' as const, seconds: shot.duration.seconds ?? 0 }
          : { kind: 'default' as const },
      }
    : {}),
  index: shot.index,
  raw: shot.raw,
  ...(shot.shotId ? { shotId: shot.shotId } : {}),
  ...(shot.title ? { title: shot.title } : {}),
  ...(shot.continues ? { continues: shot.continues } : {}),
})

const toEnvelopeError = (error: { code: string; line: number; message: string; path?: string }): EnvelopeParseError => ({
  code: error.code,
  line: error.line,
  message: error.message,
  ...(error.path ? { path: error.path } : {}),
})

/**
 * Every shot that can be read, with what could not. Producing work from a storyboard uses the
 * shots it has: one damaged block is reported, it does not take the other shots down with it.
 */
export const readStoryboard = (input: string): { shots: ParsedStoryboardShot[]; errors: EnvelopeParseError[]; warnings: EnvelopeParseError[] } => {
  const parsed = parseSharedStoryboardProtocol(normalizeStoryboardText(input))
  return { shots: parsed.value.map(toParsedShot), errors: parsed.errors.map(toEnvelopeError), warnings: parsed.warnings.map(toEnvelopeError) }
}

export const parseStoryboardProtocol = (input: string): ParseResult<ParsedStoryboardShot[]> => {
  // The grammar and its parser live in contracts so the web shot table
  // and this compiler input can never drift; this wrapper only maps to
  // the compiler's envelope error/shape types.
  const parsed = parseSharedStoryboardProtocol(normalizeStoryboardText(input))
  if (!parsed.ok || !parsed.value) return { errors: parsed.errors.map(toEnvelopeError), ok: false }
  return { errors: [], ok: true, value: parsed.value.map(toParsedShot) }
}

export const parseShotProductionProtocol = (
  input: string,
  options: { requirePlan?: boolean } = {},
): ParseResult<ParsedShotProduction> => {
  const text = envelopeText(input).trim()
  const envelope = splitEnvelope(text, 1)
  const errors = [...envelope.errors]
  if (!envelope.headerLines || envelope.body === undefined) {
    return { errors, ok: false }
  }

  let aspect: string | undefined
  let duration: ParsedDuration | undefined
  let plan: ParsedShotProduction['plan']
  let keyframeReason: string | undefined

  for (const headerLineItem of envelope.headerLines) {
    // Only the settings this protocol defines are read, in the words people use for them. Any
    // other line above the delimiter is the model talking, and a value that cannot be read is
    // left to the defaults (the storyboard's duration, the profile's aspect) rather than refused.
    const parsed = parseHeaderLine(headerLineItem.text)
    if (!parsed.key) continue
    if (parsed.key === 'duration') {
      const read = readDurationValue(parsed.value ?? '')
      if (read) duration = read
      continue
    }
    if (parsed.key === 'aspect') {
      aspect = readAspect(parsed.value ?? '') ?? aspect
      continue
    }
    if (parsed.key === 'keyframe') {
      keyframeReason = parsed.value || undefined
      continue
    }
    plan = readPlan(parsed.value ?? '') ?? plan
  }

  const sections = envelope.body.split(keyframeSectionRegex)
  const body = sections[0]!.trim()
  // Several still sections are one still described in parts; they are read together.
  const keyframePrompt = sections.slice(1).map(section => section.trim()).filter(Boolean).join('\n')
  // A still is whatever the keyframe section holds. A header that announces one, or a section left
  // empty, wrote no still: the shot has none, and its video prompt stands as written.

  // A reply with settings and no prompt has produced nothing to render.
  if (!body && !keyframePrompt) {
    errors.push({ code: 'missing_body', line: 1, message: 'The reply has no video prompt.', path: 'body' })
  }

  if (options.requirePlan && !plan) {
    errors.push({
      code: 'missing_plan',
      line: 1,
      message: 'Single-shot production output must include a plan header.',
      path: 'plan',
    })
  }

  return {
    errors,
    ok: errors.length === 0,
    ...(errors.length === 0
      ? {
          value: {
            ...(aspect ? { aspect } : {}),
            body,
            ...(duration ? { duration } : {}),
            ...(keyframePrompt ? { keyframe: { prompt: keyframePrompt, ...(keyframeReason ? { reason: keyframeReason } : {}) } } : {}),
            ...(plan ? { plan } : {}),
            raw: text,
          },
        }
      : {}),
  }
}
