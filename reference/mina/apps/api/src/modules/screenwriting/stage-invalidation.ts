import type { PlaybookStage } from '@mina/contracts/modules/screenwriting'

/** Invalidation keeps manuscripts and versions; only their adopted status is retired. */
export function affectedStageDocumentIds(input: {
  definitions: readonly PlaybookStage[]
  documents: readonly { id: string; docType: string; episodeId: string | null; ownerStage?: number | null | undefined; ownerStepId?: string | null | undefined }[]
  episodes: readonly { id: string; number: number }[]
  cursorFrom?: number
  preservedIds?: ReadonlySet<string>
}) {
  const types = new Set<string>(input.definitions.flatMap(stage => stage.steps.flatMap(step => step.writes.map(write => write.docType))))
  const owners = new Set(input.definitions.map(stage => stage.stage))
  const episodes = new Map(input.episodes.map(episode => [episode.id, episode.number]))
  return input.documents.filter(document => !input.preservedIds?.has(document.id) && types.has(document.docType)
    && (document.docType !== 'step_result' || Boolean(document.ownerStage && owners.has(document.ownerStage)))
    && (!document.episodeId || !input.cursorFrom || (episodes.get(document.episodeId) ?? 0) >= input.cursorFrom)).map(document => document.id)
}

/**
 * Later stages holding manuscripts written from any of `changedIds`. Changing
 * a manuscript never resets those stages; their manuscripts show as stale
 * through their basis and the author syncs them (docs/design/script-episode-follow).
 */
export function dependentStages(input: {
  definitions: readonly PlaybookStage[]
  following: ReadonlySet<number>
  documents: readonly { id: string; docType: string; ownerStage?: number | null | undefined; basisRefs?: Record<string, number> | null | undefined; deletedAt?: Date | string | null | undefined }[]
  changedIds: ReadonlySet<string>
}): number[] {
  const owner = (document: { docType: string; ownerStage?: number | null | undefined }) => document.docType === 'step_result'
    ? document.ownerStage ?? undefined
    : input.definitions.find(stage => stage.deliverable.some(item => item.docType === document.docType))?.stage
  const stages = new Set<number>()
  for (const document of input.documents) {
    if (document.deletedAt || !Object.keys(document.basisRefs ?? {}).some(id => input.changedIds.has(id))) continue
    const stage = owner(document)
    if (stage !== undefined && input.following.has(stage)) stages.add(stage)
  }
  return [...stages].sort((a, b) => a - b)
}
