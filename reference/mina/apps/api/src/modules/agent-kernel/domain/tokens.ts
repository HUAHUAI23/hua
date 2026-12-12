/** A cheap upper-leaning estimate, written with each item so assembly never tokenizes. */
export const estimateTokens = (value: unknown): number => {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '')
  let wide = 0
  for (let index = 0; index < text.length; index += 1) if (text.charCodeAt(index) > 0x2e7f) wide += 1
  return Math.ceil(wide * 1.1 + (text.length - wide) / 3.5) + 4
}

const MAX_TEXT = 20_000
const MAX_DATA_BYTES = 4_096

export const clampText = (text: string, max = MAX_TEXT): string => text.length > max ? `${text.slice(0, max)}\n…[truncated ${text.length - max} characters]` : text

/** A tool result's data stays small: handles and counts, never bodies. */
export const clampData = (data: unknown, max = MAX_DATA_BYTES): unknown => {
  if (data === undefined) return undefined
  const text = JSON.stringify(data)
  if (text.length <= max) return data
  return { truncated: true, note: `Result data exceeded ${max} characters and was cut. Read details with a read tool.`, preview: text.slice(0, max - 200) }
}

/** What a tool result keeps in the working log; the whole result stays readable with read_result. */
export const RESULT_SUMMARY_CHARS = 16_000
export const RESULT_DATA_CHARS = 24_000
/** A physical ceiling on one kept result, far above any normal one. */
export const RESULT_FULL_CHARS = 1_000_000
/** One page of read_result. */
export const RESULT_PAGE_CHARS = 8_000

const BOUNDARIES = ['\n\n', '\n', '。', '. ', '！', '？', '；', '; ', '，', ', ', ' ']

/** The longest head of the text that fits and ends at a paragraph, line, sentence or word. */
export const cutAtBoundary = (text: string, max: number): string => {
  if (text.length <= max) return text
  const window = text.slice(0, Math.max(0, max))
  for (const mark of BOUNDARIES) {
    const at = window.lastIndexOf(mark)
    if (at >= window.length * 0.6) return window.slice(0, at + mark.length).trimEnd()
  }
  return window
}

const sizeOf = (value: unknown): number => JSON.stringify(value)?.length ?? 0

const fitValue = (value: unknown, budget: number): unknown => {
  if (sizeOf(value) <= budget) return value
  if (typeof value === 'string') {
    // Measured as JSON: line breaks and quotes take two characters there.
    const expansion = Math.max(1, sizeOf(value) / Math.max(1, value.length))
    let kept = cutAtBoundary(value, Math.max(40, Math.floor((budget - 48) / expansion)))
    while (kept.length > 40 && sizeOf(kept) > budget - 48) kept = cutAtBoundary(kept, Math.floor(kept.length * 0.9))
    return `${kept}…[${value.length - kept.length} more characters]`
  }
  if (Array.isArray(value)) {
    // Every item gets a fair share of what is left; a small one leaves the rest to those after it.
    const out: unknown[] = []
    let remaining = budget - 2
    for (let index = 0; index < value.length; index += 1) {
      const left = value.length - index
      if (remaining < 80) { out.push(`…[${left} more items]`); break }
      const share = Math.max(80, Math.floor(remaining / left))
      const item = fitValue(value[index], share)
      out.push(item)
      remaining -= sizeOf(item) + 1
    }
    return out
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    const out: Record<string, unknown> = {}
    let remaining = budget - 2
    for (let index = 0; index < entries.length; index += 1) {
      const [key, child] = entries[index]!
      const left = entries.length - index
      const share = Math.max(60, Math.floor((remaining - key.length - 4) / left))
      const fitted = fitValue(child, share)
      out[key] = fitted
      remaining -= sizeOf(fitted) + key.length + 4
    }
    return out
  }
  return value
}

/**
 * Structured data shortened to about max characters of JSON without breaking its structure: long
 * texts end at a sentence, lists keep their first items with a count of the rest. Never a cut string
 * of escaped JSON.
 */
export const projectData = (data: unknown, max: number): { value: unknown; cut: boolean } => {
  if (data === undefined || sizeOf(data) <= max) return { value: data, cut: false }
  return { value: fitValue(data, max), cut: true }
}

/** Data as a person would read it: texts with their own line breaks, nested values indented. */
export const readableText = (value: unknown, indent = ''): string => {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'string') return value.includes('\n') ? `\n${value.split('\n').map(line => `${indent}  ${line}`).join('\n')}` : value
  if (typeof value !== 'object') return String(value)
  if (Array.isArray(value)) {
    if (!value.length) return '[]'
    return '\n' + value.map(item => {
      const body = readableText(item, `${indent}  `)
      return `${indent}- ${body.startsWith('\n') ? body.trimStart() : body}`
    }).join('\n')
  }
  const entries = Object.entries(value as Record<string, unknown>)
  if (!entries.length) return '{}'
  return '\n' + entries.map(([key, child]) => `${indent}${key}: ${readableText(child, `${indent}  `)}`).join('\n')
}

export interface ShapedResult {
  summary: string
  data?: unknown
  /** The whole result, kept outside the working log when the log holds a shortened one. */
  full?: { summary: string; data?: unknown }
  /** Characters of the whole result as read_result reads it. */
  characters?: number
}

/** The whole result as read_result pages it. */
export const resultText = (result: { summary: string; data?: unknown }): string =>
  [result.summary.trim(), result.data !== undefined ? readableText(result.data).trim() : ''].filter(Boolean).join('\n\n')

/**
 * A tool result as the working log keeps it. Nothing is lost: when the log holds a shortened
 * summary or data, the whole result is returned beside it to be kept for read_result.
 */
export const shapeResult = (summary: string, data?: unknown): ShapedResult => {
  const shortSummary = cutAtBoundary(summary, RESULT_SUMMARY_CHARS)
  const projected = projectData(data, RESULT_DATA_CHARS)
  const summaryCut = shortSummary.length < summary.length
  if (!summaryCut && !projected.cut) return { summary, ...(data !== undefined ? { data } : {}) }
  const whole = { summary: summary.slice(0, RESULT_FULL_CHARS), ...(data !== undefined && sizeOf(data) <= RESULT_FULL_CHARS ? { data } : data !== undefined ? { data: projectData(data, RESULT_FULL_CHARS).value } : {}) }
  return {
    summary: summaryCut ? `${shortSummary}\n…[${summary.length - shortSummary.length} more characters]` : summary,
    ...(data !== undefined ? { data: projected.value } : {}),
    full: whole, characters: resultText(whole).length,
  }
}

/** The note a shortened result carries: exactly how to read the rest. */
export const readResultNote = (callId: string, characters?: number): string =>
  `[Shortened here. read_result callId=${callId} reads the whole result${characters ? ` (${characters} characters)` : ''}.]`
