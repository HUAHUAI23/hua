import type { ScriptDocument, ScriptRevisionDocumentState, ScriptDocumentSummary } from '@mina/contracts/modules/screenwriting'

/** A stage's own manuscripts: its outputs and its step results. */
export const documentInStage = (document: Pick<ScriptDocument, 'docType' | 'ownerStage'>, stage: { number: number; docTypes: readonly string[] }) =>
  document.docType === 'step_result' ? document.ownerStage === stage.number : stage.docTypes.includes(document.docType)

/** Manuscripts written from `documentId`; adopting it marks them for sync. */
export const revisionDependents = (documentId: string, states: readonly ScriptRevisionDocumentState[], documents: readonly ScriptDocumentSummary[]) =>
  states.flatMap(state => state.basis[documentId] === undefined ? [] : documents.filter(document => document.id === state.id))

/** The stage's manuscripts whose upstream has moved on. */
export const staleInStage = (states: readonly ScriptRevisionDocumentState[], documents: readonly ScriptDocumentSummary[], stage: { number: number; docTypes: readonly string[] }) =>
  states.filter(state => state.stale.length && documents.some(document => document.id === state.id && documentInStage(document, stage)))

/** Episode order first, then title, so batch lists read like the script. */
export const byEpisodeOrder = (episodes: readonly { id: string; number: number }[]) => {
  const numbers = new Map(episodes.map(episode => [episode.id, episode.number]))
  return (a: Pick<ScriptDocument, 'episodeId' | 'title'>, b: Pick<ScriptDocument, 'episodeId' | 'title'>) =>
    (numbers.get(a.episodeId ?? '') ?? 0) - (numbers.get(b.episodeId ?? '') ?? 0) || a.title.localeCompare(b.title)
}

/** Total episode counts as outlines state them ("共 40 集", "40-episode series"); never "第 3 集" or "episode 3". */
const STATED_TOTALS = [
  /(?:共|全剧共?|总共|一共|合计|全长)\s*(\d{1,4})\s*集/,
  /(\d{1,4})\s*集(?:的)?(?:短剧|剧集|连续剧|网剧|竖屏剧)/,
  /\b(\d{1,4})[- ]episode (?:series|season|drama|show)\b/i,
  /\b(?:total of|in total|altogether)\s+(\d{1,4})\s+episodes\b/i,
  /\b(\d{1,4})\s+episodes\s+(?:in total|total)\b/i,
]
export const statedEpisodeCount = (text: string): number | undefined => {
  for (const pattern of STATED_TOTALS) {
    const count = Number(text.match(pattern)?.[1])
    if (count >= 1 && count <= 10_000) return count
  }
  return undefined
}

/** An episode manuscript's opening line, without the episode label the row already shows. */
export const episodePreview = (content: string): string | undefined => content.split('\n')
  .map(line => line.replace(/^[#>*\-\s]+/, '').replace(/^(?:第\s*\d+\s*集|Episode\s+\d+)\s*[:：·\-—]\s*/i, '').trim()).find(Boolean)
