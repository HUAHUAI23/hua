import type {
ScriptDocument,
ScriptDocumentProposal,
ScriptDocumentType,
ScriptEpisode,
} from '@mina/contracts/modules/screenwriting'
import type { DocumentDiff } from '@mina/contracts/modules/diff/document'

import type { useMessages } from '../../../app/i18n-provider'

export type ScriptSectionState = 'empty' | 'pending' | 'clean' | 'warn' | 'blocked'

/**
 * Documents are named in the reader's language from their type, never from the
 * stored title: that one is written once at stage start, in whatever locale the
 * server happened to be told about, and reads as `1. synopsis_package`.
 */
export const scriptDocumentName = (
  m: ReturnType<typeof useMessages>,
  docType: ScriptDocumentType,
  episodeNumber?: number,
): string => {
  if (docType === 'step_result') return m.script_doc_step_result()
  if (docType === 'synopsis_package') return m.script_doc_synopsis_package()
  if (docType === 'outline_package') return m.script_doc_outline_package()
  if (docType === 'story_bible') return m.script_doc_story_bible()
  if (docType === 'episode_plan') return m.script_doc_episode_plan()
  const number = episodeNumber ?? 0
  if (docType === 'episode_continuity') return m.script_doc_episode_continuity({ number })
  if (docType === 'episode_beatsheet') return m.script_doc_episode_beatsheet({ number })
  if (docType === 'episode_screenplay') return m.script_doc_episode_screenplay({ number })
  return docType
}

export const scriptDocumentLabel = (
  m: ReturnType<typeof useMessages>,
  document: Pick<ScriptDocument, 'docType' | 'episodeId'> & Partial<Pick<ScriptDocument, 'title'>>,
  episodes: readonly ScriptEpisode[],
): string => {
  if (document.docType === 'step_result') return document.title?.trim() && !/^(?:step_result|step[_ -]?\d+)$/i.test(document.title.trim())
    ? document.title : m.script_doc_step_result()
  const episodeNumber = episodes.find((episode) => episode.id === document.episodeId)?.number
  if (episodeNumber === undefined && document.docType.startsWith('episode_') && document.title) return document.title
  const name = scriptDocumentName(
  m,
  document.docType,
  episodeNumber,
  )
  return name === document.docType ? document.title ?? name : name
}

/** Section headings and bodies with the `[sec_*]` anchors left in the source. */
export const sectionStates = (document: ScriptDocument, proposal?: ScriptDocumentProposal, _violations: Array<{ severity: 'block' | 'warn'; where: string }> = []) => [{
  id: document.bodySectionId ?? 'sec_body', title: document.title, body: document.content, level: 2,
  state: (proposal?.status === 'pending' ? 'pending' : document.content.trim() ? 'clean' : 'empty') as ScriptSectionState,
}]

export interface ScriptChangeSummary {
  addedLines: number
  hunkCount: number
  removedLines: number
  sections: string[]
}

export const changeSummary = (
  diff: DocumentDiff | undefined,
  _proposedContent: string,
  sectionIds: readonly string[],
): ScriptChangeSummary | undefined => {
  if (!diff) return undefined
  return {
    addedLines: diff.stats.addedLines,
    hunkCount: diff.hunks.length,
    removedLines: diff.stats.deletedLines,
    sections: sectionIds.filter(id => id !== 'sec_body'),
  }
}
