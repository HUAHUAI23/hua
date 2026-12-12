/** One recorded change to a pending draft, as the proposal keeps it. */
export interface ScriptDraftRevisionRecord { after: string; changeKind: string }

/**
 * The passages of a draft the author wrote or changed by hand since the AI
 * last wrote it: consecutive lines of the current text that the AI's last
 * version did not contain. They are listed to the next revision as text the
 * author chose, so a request about one passage leaves them in place.
 */
export function authorEditedPassages(revisions: readonly ScriptDraftRevisionRecord[] | undefined, current: string): string[] {
  if (!revisions?.length) return []
  const lastAi = revisions.findLastIndex(revision => revision.changeKind === 'ai')
  if (lastAi < 0 || !revisions.slice(lastAi + 1).some(revision => revision.changeKind === 'manual')) return []
  const written = new Set(revisions[lastAi]!.after.split('\n').map(line => line.trim()).filter(Boolean))
  const passages: string[] = []
  let open: string[] = []
  for (const line of current.split('\n')) {
    const text = line.trim()
    if (text && !written.has(text)) { open.push(line); continue }
    if (open.length && !text) { open.push(line); continue }
    if (open.length) { passages.push(open.join('\n').trim()); open = [] }
  }
  if (open.length) passages.push(open.join('\n').trim())
  return passages.filter(Boolean)
}
