/**
 * 封装跨端文本差异计算，使业务模块不直接依赖 JsDiff 的返回结构。
 * 这里只负责分词、预算和超时；稳定 hunk、语义与审阅状态仍由各业务模块维护。
 */
import { diffLines, diffWords } from 'diff'

export interface TextDiffChange {
  added?: true
  removed?: true
  value: string
}

export interface TextDiffOptions {
  locale?: string | string[]
  maxInputChars?: number
  timeoutMs?: number
}

const exceedsInputBudget = (before: string, after: string, maxInputChars?: number): boolean =>
  maxInputChars !== undefined && before.length + after.length > maxInputChars

const normalizeChanges = (
  changes: ReturnType<typeof diffLines> | ReturnType<typeof diffWords> | undefined,
): TextDiffChange[] | undefined => changes?.map((change) => ({
  ...(change.added ? { added: true as const } : {}),
  ...(change.removed ? { removed: true as const } : {}),
  value: change.value,
}))

export const computeTextLineDiff = (
  before: string,
  after: string,
  options: TextDiffOptions = {},
): TextDiffChange[] | undefined => {
  if (exceedsInputBudget(before, after, options.maxInputChars)) return undefined
  return normalizeChanges(diffLines(before, after, { timeout: options.timeoutMs ?? 1_000 }))
}

export const computeTextWordDiff = (
  before: string,
  after: string,
  options: TextDiffOptions = {},
): TextDiffChange[] | undefined => {
  if (exceedsInputBudget(before, after, options.maxInputChars)) return undefined
  const Segmenter = globalThis.Intl?.Segmenter
  const intlSegmenter = Segmenter
    ? new Segmenter(options.locale, { granularity: 'word' })
    : undefined
  return normalizeChanges(diffWords(before, after, {
    ...(intlSegmenter ? { intlSegmenter } : {}),
    timeout: options.timeoutMs ?? 250,
  }))
}
