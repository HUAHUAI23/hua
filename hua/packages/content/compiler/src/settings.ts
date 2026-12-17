/** Shared text normalization and duration settings. */
/** Parsed duration for one storyboard shot. */
export type ShotDuration = { kind: 'default' } | { kind: 'seconds'; seconds: number }

/** Duration header aliases shared by both formats. */
export const durationKeys = new Set(['duration', 'length', '时长', '时间', '镜头时长'])
const durationWords = new Set(['default', 'auto', '默认', '自动', '缺省'])
const durationNumber = /^(?:约|大约|大概|about|approx\.?|~|≈)?\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds|秒|秒钟)?$/
const durationRange = /^(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*[-~～到至]\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds|秒|秒钟)?$/
/**
 * @param value Raw duration header.
 * @returns Rounded seconds or an explicit default when recognized.
 */
export const readDuration = (value: string): ShotDuration | undefined => {
  const normalized = value.trim().toLowerCase().replace(/[（(][^)）]*[)）]/g, '').replace(/[。.,，;；]+$/, '').trim()
  if (!normalized) return undefined
  if (durationWords.has(normalized)) return { kind: 'default' }
  const single = durationNumber.exec(normalized)
  if (single?.[1]) return { kind: 'seconds', seconds: Math.max(1, Math.round(Number(single[1]))) }
  const range = durationRange.exec(normalized)
  if (range?.[1] && range[2]) return { kind: 'seconds', seconds: Math.max(1, Math.round((Number(range[1]) + Number(range[2])) / 2)) }
  return undefined
}

/**
 * @param text Model output or storyboard source.
 * @returns LF text without relay marks, preserving joiners inside emoji.
 */
export function stripMarks(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\u200B\u200C\u2060\uFEFF]/g, '').replace(/^\u200D+|\u200D+$/gm, '')
}

/** Complete upstream frame markers outside the manifest key grammar. */
export const frameMarker = /(?<!@)@(prev|keyframe)(?![\w-])/g
