import type { ScriptCheckpointSummary } from '@mina/contracts/modules/screenwriting'

const TIMELINE_KINDS = new Set<string>(['commit', 'amend'])

/** Keep an episode's steps and successive confirmations together. */
export function groupScriptHistory<T extends Pick<ScriptCheckpointSummary, 'stage' | 'kind' | 'label' | 'cursorFrom' | 'cursorTo' | 'sequence'>>(items: readonly T[], stage: number, search: string) {
  const groups = new Map<string, { key: string; from: number; to: number; items: T[] }>()
  const query = search.trim().toLocaleLowerCase()
  for (const item of items) {
    // Revisions sit on the same timeline as the step confirmations they follow.
    if (item.stage !== stage || !TIMELINE_KINDS.has(item.kind)) continue
    const searchable = `${item.label?.stageTitle ?? ''} ${item.label?.stepTitle ?? ''} ${item.label?.step ?? ''} 第 ${item.cursorFrom} 集 第${item.cursorFrom}集 Episode ${item.cursorFrom} ${item.cursorTo}`.toLocaleLowerCase()
    if (query && !searchable.includes(query)) continue
    const key = `${item.cursorFrom}:${item.cursorTo}`
    const group = groups.get(key) ?? { key, from: item.cursorFrom, to: item.cursorTo, items: [] }
    group.items.push(item); groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) => a.from - b.from || a.to - b.to).map(group => ({ ...group,
    items: group.items.sort((a, b) => (a.label?.step ?? a.sequence) - (b.label?.step ?? b.sequence) || b.sequence - a.sequence) }))
}
