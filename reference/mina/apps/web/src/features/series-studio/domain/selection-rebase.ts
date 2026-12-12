/** Follow the same passage when a saved revision changes its length or position. */
export function rebaseSelection(before: string, after: string, range: { start: number; end: number }) {
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let suffix = 0
  while (suffix < before.length - start && suffix < after.length - start && before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++
  const previousEnd = before.length - suffix, nextEnd = after.length - suffix
  const delta = after.length - before.length
  const from = range.start <= start ? range.start : range.start >= previousEnd ? range.start + delta : start
  const to = range.end < start ? range.end : range.end >= previousEnd ? range.end + delta : nextEnd
  return { start: Math.max(0, Math.min(after.length, from)), end: Math.max(from, Math.min(after.length, to)) }
}
