/** Insert a copy of the saved text; future asset edits do not rewrite prompts. `inserted` spans the
 * copied text itself, without the line breaks added around it, so it can be pointed out. */
export function insertTextReference(value: string, content: string, selection?: { start: number; end: number }) {
  const start = Math.max(0, Math.min(selection?.start ?? value.length, value.length))
  const end = Math.max(start, Math.min(selection?.end ?? start, value.length))
  const before = value.slice(0, start)
  const after = value.slice(end)
  const leading = before && !/\s$/.test(before) ? '\n' : ''
  const inserted = `${leading}${content}${after && !/^\s/.test(after) ? '\n' : ''}`
  const insertedStart = before.length + leading.length
  return { value: before + inserted + after, cursor: before.length + inserted.length,
    inserted: { start: insertedStart, end: insertedStart + content.length } }
}
