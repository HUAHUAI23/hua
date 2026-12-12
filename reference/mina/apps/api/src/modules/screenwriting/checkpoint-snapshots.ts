import type { PlaybookStage, ScriptCheckpointDocument, ScriptCheckpointRecord } from '@mina/contracts/modules/screenwriting'

type DocumentRow = {
  id: string; docType: string; episodeId: string | null; title: string
  ownerStage?: number | null | undefined; ownerStepId?: string | null | undefined
  contentFormat?: string | null | undefined; bodySectionId?: string | null | undefined
}

/** Documents a stage's checkpoints track: its own outputs and step results. */
export function inCheckpointScope(definition: PlaybookStage | undefined, stage: number) {
  if (!definition) return () => true
  const types = new Set<string>([...definition.deliverable.map(item => item.docType), ...definition.steps.flatMap(step => step.writes.map(write => write.docType))])
  return (document: { docType: string; ownerStage?: number | null | undefined }) =>
    document.docType === 'step_result' ? document.ownerStage === stage : types.has(document.docType)
}

/** Keeps full entries only for owned documents; the rest of the stage's
 * documents become a version map. Owned documents carry the checkpoint's
 * meaning, the map lets a later rollback or stage reference find the rest. */
export function compactCheckpointSnapshots(input: {
  ownedDocumentIds: readonly string[]; beforeDocuments: ScriptCheckpointDocument[]; afterDocuments: ScriptCheckpointDocument[]
  definition: PlaybookStage | undefined; stage: number
}) {
  const owned = new Set(input.ownedDocumentIds), inScope = inCheckpointScope(input.definition, input.stage)
  return {
    beforeDocuments: input.beforeDocuments.filter(document => owned.has(document.id)),
    afterDocuments: input.afterDocuments.filter(document => owned.has(document.id)),
    scopeVersions: Object.fromEntries(input.afterDocuments.filter(document => !owned.has(document.id) && inScope(document))
      .map(document => [document.id, [document.version, document.finalizedVersion] as [number, number | null]])),
  }
}

/** One side of a checkpoint with map-only documents expanded from their current
 * row. A document never changes type, episode or owner, so those fields are
 * exact; `contentHash` stays empty until the caller reads the immutable version.
 * A checkpoint changes only its owned documents, so both sides share the map. */
export function checkpointSnapshot(checkpoint: Pick<ScriptCheckpointRecord, 'beforeDocuments' | 'afterDocuments' | 'scopeVersions'>, side: 'before' | 'after',
  documents: readonly DocumentRow[], ids?: Iterable<string>): ScriptCheckpointDocument[] {
  const listed = side === 'before' ? checkpoint.beforeDocuments : checkpoint.afterDocuments
  const scope = checkpoint.scopeVersions
  if (!scope) return listed
  const present = new Set(listed.map(item => item.id)), rows = new Map(documents.map(item => [item.id, item]))
  const wanted = ids ? [...new Set(ids)] : Object.keys(scope)
  const expanded = wanted.flatMap(id => {
    const versions = scope[id], row = rows.get(id)
    if (present.has(id) || !versions || !row) return []
    return [{ ...(row.ownerStage && row.ownerStepId ? { ownerStage: row.ownerStage, ownerStepId: row.ownerStepId } : {}), id, docType: row.docType as ScriptCheckpointDocument['docType'],
      episodeId: row.episodeId, title: row.title, version: versions[0], finalizedVersion: versions[1], contentHash: '',
      ...(row.contentFormat === 'freeform' ? { contentFormat: 'freeform' as const, bodySectionId: row.bodySectionId ?? null } : {}) }]
  })
  return [...listed, ...expanded]
}
