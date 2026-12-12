/** Upstream bookkeeping for amend and sync (docs/design/script-revision-sync). A
 * document's basis lists the upstream versions its body was written from; it is
 * stale once one of them is no longer the adopted text. */

type BasisDocument = { id: string; docType: string; episodeId?: string | null | undefined; version: number; ownerStage?: number | null | undefined; basisRefs?: Record<string, number> | null | undefined }

/** Each target's basis: the adopted material the step read, never the drafts
 * being written beside it. Of the
 * episode-scoped material only its own episode, plus the stage's own adopted
 * results of the episodes it continues from. Batch neighbours are context,
 * not the source a target was written from.
 *
 * The basis follows the stage boundary: reading an earlier step of the same
 * stage also inherits that step's basis outside the stage. However a stage
 * chooses its reads, a change upstream reaches the stage's result. */
export function scriptBasisByTarget(input: {
  stage: { stage: number; continuity: number }
  episodeNumbers: ReadonlyMap<string, number>
  targets: readonly { documentId: string; episodeId?: string | undefined }[]
  documents: readonly BasisDocument[]
  readSections: readonly { documentId: string }[]
  upstream: Record<string, number>
}): Record<string, Record<string, number>> {
  const byId = new Map(input.documents.map(document => [document.id, document]))
  // The documents being written are inputs only as this step's own current text. A batch neighbour's
  // slot was not read as a source: recording it made an adopted neighbour mark this one for sync.
  const written = new Set(input.targets.map(target => target.documentId))
  const refs: Record<string, number> = Object.fromEntries(Object.entries(input.upstream).filter(([id]) => !written.has(id)))
  for (const section of input.readSections) {
    const document = byId.get(section.documentId)
    if (document && refs[document.id] === undefined) refs[document.id] = document.version
  }
  for (const id of Object.keys(refs)) {
    const document = byId.get(id)
    if (document?.ownerStage !== input.stage.stage) continue
    for (const [upstreamId, version] of Object.entries(document.basisRefs ?? {})) {
      if (byId.get(upstreamId)?.ownerStage !== input.stage.stage && refs[upstreamId] === undefined) refs[upstreamId] = version
    }
  }
  const number = (episodeId: string | null | undefined) => episodeId ? input.episodeNumbers.get(episodeId) ?? 0 : 0
  const continues = (document: BasisDocument, target: number) => document.ownerStage === input.stage.stage && document.docType !== 'step_result'
    && number(document.episodeId) < target && number(document.episodeId) >= target - input.stage.continuity
  return Object.fromEntries(input.targets.map(target => [target.documentId, Object.fromEntries(Object.entries(refs).filter(([id]) => {
    if (id === target.documentId) return false
    const document = byId.get(id)
    if (!document?.episodeId || !target.episodeId || document.episodeId === target.episodeId) return true
    return continues(document, number(target.episodeId))
  }))]))
}

export type ScriptStaleReference = { documentId: string; fromVersion: number; toVersion: number }

/** The version downstream work should follow: the adopted one, or the latest
 * when a document is never adopted on its own (step results, the bible). */
export const adoptedVersion = (document: { version: number; finalizedVersion?: number | null | undefined }) =>
  document.finalizedVersion ?? document.version

/** Basis entries whose upstream moved to different text. Equal bodies under a
 * new version number (a discarded edit, a re-adoption) are not a change. */
export function staleReferences(basis: Record<string, number> | null | undefined,
  upstream: ReadonlyMap<string, { version: number; finalizedVersion?: number | null | undefined; deleted?: boolean }>,
  hashes: ReadonlyMap<string, string | null>): ScriptStaleReference[] {
  if (!basis) return []
  return Object.entries(basis).flatMap(([documentId, fromVersion]) => {
    const document = upstream.get(documentId)
    if (!document || document.deleted) return []
    const toVersion = adoptedVersion(document)
    if (toVersion === fromVersion) return []
    const before = hashes.get(`${documentId}:${fromVersion}`), after = hashes.get(`${documentId}:${toVersion}`)
    return before && after && before === after ? [] : [{ documentId, fromVersion, toVersion }]
  })
}
