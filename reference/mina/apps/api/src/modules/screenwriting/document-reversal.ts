import { computeDocumentDiff, type DocumentMergeConflict } from '@mina/contracts/modules/diff/document'

type Edit = { start: number; end: number; text: string; side: 'current' | 'reversal' }
const overlaps = (a: Edit, b: Edit) => a.start === a.end && b.start === b.end ? a.start === b.start
  : a.start === a.end ? a.start > b.start && a.start < b.end
    : b.start === b.end ? b.start > a.start && b.start < a.end
      : a.start < b.end && b.start < a.end

/** Rebase an inverse patch on the current draft, resolving only overlapping spans. */
export function reverseDocumentChange(input: {
  before: string; after: string; current: string; fromVersion: number; toVersion: number
  hunkIds?: string[] | undefined; direction: 'undo' | 'redo'; resolutions: Record<string, 'current' | 'reversal'>
}) {
  const original = computeDocumentDiff(input)
  if (original.limited) throw new Error('SCRIPT_CHANGE_TOO_LARGE')
  const selected = new Set(input.hunkIds ?? original.hunks.map(hunk => hunk.id))
  if (!selected.size || [...selected].some(id => !original.hunks.some(hunk => hunk.id === id))) throw new Error('SCRIPT_CHANGE_HUNK_INVALID')
  const undo = input.direction === 'undo', base = undo ? input.after : input.before
  const later = computeDocumentDiff({ before: base, after: input.current, fromVersion: 0, toVersion: 1 })
  if (later.limited) throw new Error('SCRIPT_CHANGE_TOO_LARGE')
  const edits: Edit[] = [
    ...later.hunks.map(hunk => ({ start: hunk.beforeStart, end: hunk.beforeEnd, text: hunk.afterText, side: 'current' as const })),
    ...original.hunks.filter(hunk => selected.has(hunk.id)).map(hunk => ({ start: undo ? hunk.afterStart : hunk.beforeStart,
      end: undo ? hunk.afterEnd : hunk.beforeEnd, text: undo ? hunk.beforeText : hunk.afterText, side: 'reversal' as const })),
  ].sort((a, b) => a.start - b.start || a.end - b.end)
  const groups: Edit[][] = []
  for (const edit of edits) {
    const matching = groups.filter(group => group.some(item => overlaps(edit, item)))
    if (!matching.length) groups.push([edit])
    else {
      const first = matching[0]!
      first.push(edit)
      for (const other of matching.slice(1)) { first.push(...other); groups.splice(groups.indexOf(other), 1) }
    }
  }
  const conflicts: DocumentMergeConflict[] = []
  let content = '', cursor = 0
  for (const group of groups.sort((a, b) => Math.min(...a.map(edit => edit.start)) - Math.min(...b.map(edit => edit.start)) || Math.max(...a.map(edit => edit.end)) - Math.max(...b.map(edit => edit.end)))) {
    const start = Math.min(...group.map(edit => edit.start)), end = Math.max(...group.map(edit => edit.end))
    const render = (side: Edit['side']) => {
      let value = '', position = start
      for (const edit of group.filter(edit => edit.side === side).sort((a, b) => a.start - b.start || a.end - b.end)) {
        value += base.slice(position, edit.start) + edit.text; position = edit.end
      }
      return value + base.slice(position, end)
    }
    const current = render('current'), reversal = render('reversal')
    const collision = group.some(edit => edit.side === 'current') && group.some(edit => edit.side === 'reversal') && current !== reversal
    const id = `conflict_${start}_${end}`
    if (collision) conflicts.push({ id, baseStart: start, baseEnd: end, baseText: base.slice(start, end), currentText: current, proposedText: reversal })
    const text = collision ? input.resolutions[id] === 'reversal' ? reversal : current
      : group.some(edit => edit.side === 'reversal') ? reversal : current
    content += base.slice(cursor, start) + text; cursor = end
  }
  if (Object.keys(input.resolutions).some(id => !conflicts.some(conflict => conflict.id === id))) throw new Error('SCRIPT_CHANGE_RESOLUTION_INVALID')
  return { content: content + base.slice(cursor), conflicts, unresolved: conflicts.some(conflict => !input.resolutions[conflict.id]) }
}
