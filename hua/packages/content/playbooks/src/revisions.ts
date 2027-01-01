/** 移植 mina 的 document-diff 和 document-reversal。版本内从 1 开始编号，偏移按 UTF-16 计。 */
import { diffChars, diffLines } from 'diff'

/** 两个相邻版本之间的一处修改。 */
export interface DraftChange {
  readonly beforeStart: number
  readonly beforeText: string
  readonly afterStart: number
  readonly afterText: string
}

/**
 * @param before - 旧版正文。
 * @param after - 新版正文。
 * @returns 按行分组的修改。过长或计算超时时不提供局部操作。
 */
export function draftChanges(before: string, after: string): DraftChange[] | undefined {
  if (before.length + after.length > 1_000_000) return
  const parts = diffLines(before, after, { timeout: 1000 })
  if (!parts) return
  const changes: DraftChange[] = []
  let a = 0
  let b = 0
  for (let i = 0; i < parts.length;) {
    const part = parts[i]
    if (!part) break
    if (!part.added && !part.removed) {
      a += part.value.length
      b += part.value.length
      i++
      continue
    }
    const startA = a
    const startB = b
    while (i < parts.length) {
      const current = parts[i]
      if (!current) break
      if (current.added) b += current.value.length
      else if (current.removed) a += current.value.length
      else break
      i++
    }
    // 同一行内只取实际变化范围，保留后来在两侧补写的文字。
    let left = 0
    let right = 0
    const length = Math.min(a - startA, b - startB)
    while (left < length && before[startA + left] === after[startB + left]) left++
    while (right < length - left && before[a - right - 1] === after[b - right - 1]) right++
    if (left && /[\uD800-\uDBFF]/u.test(before.charAt(startA + left - 1))) left--
    if (right && /[\uDC00-\uDFFF]/u.test(before.charAt(a - right))) right--
    changes.push({
      beforeStart: startA + left, beforeText: before.slice(startA + left, a - right),
      afterStart: startB + left, afterText: after.slice(startB + left, b - right),
    })
    if (changes.length > 5000) return
  }
  return changes
}

/** 将同一段内相隔的修改分开，按原稿坐标从后往前应用。
 * @param before - 选中的原文。
 * @param after - 助手建议的替换文字。
 * @param mode - 处理建议时合并相邻修改，对照时保留中间每个未改字符。
 * @returns 逐处建议。计算量过大时将整个选区作为一处。
 */
export function passageChanges(before: string, after: string, mode: 'suggestion' | 'highlight' = 'suggestion'): DraftChange[] {
  if (before === after) return []
  const whole = [{ beforeStart: 0, afterStart: 0, beforeText: before, afterText: after }]
  const parts = diffChars(before, after, { timeout: 100, maxEditLength: 2048 })
  if (!parts) return whole
  let a = 0
  let b = 0
  const edits: DraftChange[] = []
  for (const { value, added, removed } of parts) {
    const left = a
    const right = b
    if (!added) a += value.length
    if (!removed) b += value.length
    if (!added && !removed) continue
    const last = edits.at(-1)
    const merge = last && left - last.beforeStart - last.beforeText.length < (mode === 'highlight' ? 1 : 3)
    const beforeStart = merge ? last.beforeStart : left
    const afterStart = merge ? last.afterStart : right
    if (merge) edits.pop()
    edits.push({ beforeStart, afterStart, beforeText: before.slice(beforeStart, a), afterText: after.slice(afterStart, b) })
    if (edits.length > 100) return whole
  }
  return edits
}

interface Edit {
  start: number
  end: number
  text: string
  later: boolean
}

/** 当前稿与拟替换文本发生重叠，必须逐处明确选择。 */
export interface DraftConflict {
  readonly current: string
  readonly proposed: string
}

/**
 * @param input - 相邻两版、当前稿、方向、可选修改序号，以及按冲突顺序指定的处理方式。
 * @returns 预览。未决定的重叠保留当前文字，不得保存。序号无效或超出计算上限时返回 undefined。
 */
export function reverseDraft(input: {
  before: string
  after: string
  current: string
  direction: 'undo' | 'redo'
  changes?: readonly number[] | undefined
  choices?: readonly ('current' | 'proposed' | undefined)[] | undefined
}): { content: string, conflicts: DraftConflict[], unresolved: boolean } | undefined {
  const { before, after, current, choices = [] } = input
  const undo = input.direction === 'undo'
  const base = undo ? after : before
  const original = draftChanges(before, after)
  const later = draftChanges(base, current)
  if (!original || !later) return
  const picked = new Set(input.changes ?? original.map((_, i) => i + 1))
  if (!picked.size || [...picked].some(i => !original[i - 1])) return
  const edits: Edit[] = later.map(h => ({
    start: h.beforeStart, end: h.beforeStart + h.beforeText.length, text: h.afterText, later: true,
  }))
  original.forEach((h, i) => {
    if (!picked.has(i + 1)) return
    const start = undo ? h.afterStart : h.beforeStart
    edits.push({
      start, end: start + (undo ? h.afterText : h.beforeText).length,
      text: undo ? h.beforeText : h.afterText, later: false,
    })
  })
  edits.sort((a, b) => a.start - b.start || a.end - b.end)
  const conflicts: DraftConflict[] = []
  let content = ''
  let cursor = 0
  for (let i = 0; i < edits.length;) {
    const first = edits[i++]
    if (!first) break
    const group = [first]
    const { start } = first
    let end = first.end
    // 相邻插入保留，只有同一点的两次插入或严格相交的区间属于同一组。
    while (i < edits.length) {
      const next = edits[i]
      if (!next) break
      if (next.start >= end && !(start === end && next.start === start && next.end === end)) break
      group.push(next)
      end = Math.max(end, next.end)
      i++
    }
    const render = (isLater: boolean) => {
      let result = ''
      let offset = start
      for (const edit of group) {
        if (edit.later !== isLater) continue
        result += base.slice(offset, edit.start) + edit.text
        offset = edit.end
      }
      return result + base.slice(offset, end)
    }
    let replacement = first.text
    if (group.length > 1) {
      const actual = render(true)
      const proposed = render(false)
      if (actual !== proposed) {
        replacement = choices[conflicts.length] === 'proposed' ? proposed : actual
        conflicts.push({ current: actual, proposed })
      }
    }
    content += base.slice(cursor, start) + replacement
    cursor = end
  }
  if (choices.length > conflicts.length) return
  return { content: content + base.slice(cursor), conflicts, unresolved: conflicts.some((_, i) => !choices[i]) }
}
