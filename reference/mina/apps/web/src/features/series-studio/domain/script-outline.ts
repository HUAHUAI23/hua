import type { ChatDocumentOutlineEntry } from '@mina/contracts/modules/chat'

export interface OutlineEntry {
  /** Character offset of the heading line in the document. */
  offset: number
  level: 'episode' | 'scene'
  title: string
}

/** Resolve AI-authored anchors to offsets without inferring screenplay semantics. */
export const resolveScriptOutline = (
  content: string,
  outline: readonly ChatDocumentOutlineEntry[],
): OutlineEntry[] => {
  const entries: OutlineEntry[] = []
  let cursor = 0
  for (const item of outline) {
    let offset = content.indexOf(item.anchor, cursor)
    if (offset < 0) {
      offset = content.indexOf(item.anchor)
    }
    if (offset >= 0) {
      entries.push({ level: item.level, offset, title: item.title })
      cursor = offset + item.anchor.length
    }
  }
  return entries
}

export const outlineEpisodeCount = (entries: readonly Pick<ChatDocumentOutlineEntry, 'level'>[]): number =>
  entries.filter((entry) => entry.level === 'episode').length
