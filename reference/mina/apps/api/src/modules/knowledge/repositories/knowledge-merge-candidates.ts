import { and, asc, eq, inArray } from 'drizzle-orm'
import type { KnowledgeEntityMergePreview, KnowledgeEntityMergeRequest, KnowledgeCandidatePayload } from '@mina/contracts/modules/knowledge'
import type { MinaDbTransaction } from '../../../db/client'
import { knowledgeImportCandidates as candidates, knowledgeImports as imports, knowledgeEntityVersions as versions } from '../../../db/knowledge-schema'
import { candidateSemanticFingerprint, type CheckedKnowledgeCandidate } from '../domain/extraction-candidates'
import { contentFingerprint } from '../domain/content-fingerprint'
import { knowledgeCandidateDto } from './knowledge-candidate-read'
import { conflict } from './knowledge-db.helpers'

/** Accepted source candidates remain immutable. A new accepted reference in each
 * affected import pins the retained entity's new version for pending relations. */
export async function prepareMergeCandidates(tx: MinaDbTransaction, request: KnowledgeEntityMergeRequest) {
  const ids = [request.target.id, ...request.sources.map(item => item.id)]
  const accepted = await tx.select({ row: candidates }).from(candidates).innerJoin(versions, eq(versions.id, candidates.materializedEntityVersionId))
    .where(and(eq(candidates.decision, 'accepted'), inArray(versions.entityId, ids))).orderBy(asc(candidates.id))
  const importIds = [...new Set(accepted.map(item => item.row.importId))].sort()
  if (importIds.length) await tx.select({ id: imports.id }).from(imports).where(inArray(imports.id, importIds)).orderBy(asc(imports.id)).for('update')
  const rows = importIds.length ? await tx.select().from(candidates).where(inArray(candidates.importId, importIds)).orderBy(asc(candidates.id)) : []
  const replacements = new Map(accepted.map(({ row }) => [`${row.importId}:${row.temporaryKey}`, `merge_${request.operationKey}:entity`]))
  const effects: KnowledgeEntityMergePreview['candidateRelations'] = [], blockers: KnowledgeEntityMergePreview['blockers'] = []
  for (const row of rows) {
    const before = knowledgeCandidateDto(row), proposal = before.proposal
    if (row.decision === 'accepted' || row.decision === 'rejected' || proposal?.kind !== 'relation' || proposal.relationType === 'supersedes') continue
    const from = replacements.get(`${row.importId}:${proposal.fromKey}`), to = replacements.get(`${row.importId}:${proposal.toKey}`)
    if (!from && !to) continue
    const choice = request.candidateRelations.find(item => item.id === row.id)
    if (choice && choice.expectedRevision !== row.revision) throw conflict(row.revision)
    if (!choice) blockers.push({ code: 'missing_candidate_decision', id: row.id })
    const after = choice?.action === 'reject' ? null : { ...proposal, fromKey: from ?? proposal.fromKey, toKey: to ?? proposal.toKey, extractorConfidence: null }
    if (after && after.fromKey === after.toKey) blockers.push({ code: 'candidate_self_relation', id: row.id })
    effects.push({ before, after, action: choice?.action ?? null })
  }
  for (const choice of request.candidateRelations) if (!effects.some(item => item.before.id === choice.id)) throw conflict(0)
  for (const effect of effects) {
    if (!effect.after) continue
    const hash = candidateSemanticFingerprint(effect.after)
    if (rows.some(row => {
      if (row.id === effect.before.id || row.importId !== effect.before.importId || row.decision === 'rejected') return false
      const other = effects.find(item => item.before.id === row.id), proposal = other ? other.after : knowledgeCandidateDto(row).proposal
      return proposal && candidateSemanticFingerprint(proposal) === hash
    })) blockers.push({ code: 'candidate_duplicate', id: effect.before.id })
  }
  // Include all candidates from the locked imports: endpoint edits and new
  // duplicate proposals must invalidate an already reviewed merge preview.
  return { effects, blockers, rows, accepted, fingerprint: contentFingerprint(rows.map(row => ({ ...row }))) }
}

export async function applyMergeCandidates(tx: MinaDbTransaction, prepared: Awaited<ReturnType<typeof prepareMergeCandidates>>, preview: KnowledgeEntityMergePreview) {
  const createdIds: string[] = []
  for (const importId of [...new Set(prepared.effects.filter(item => item.action === 'rebind').map(item => item.before.importId))]) {
    const id = `kic_merge_${preview.request.operationKey}_${createdIds.length}`, temporaryKey = `merge_${preview.request.operationKey}:entity`
    const proposal: KnowledgeCandidatePayload = { kind: 'entity', key: temporaryKey, entityKind: preview.target.kind, content: preview.proposed, evidence: [], notes: preview.request.reason }
    const sourceCandidateIds = prepared.accepted.filter(item => item.row.importId === importId).map(item => item.row.id)
    const payload: CheckedKnowledgeCandidate = { temporaryKey, kind: 'entity', proposal, raw: { curation: { entityMergeId: preview.operationId, sourceCandidateIds } }, issues: [], sourceSpanIds: preview.proposed.sources.map(item => item.spanId), duplicateCandidateKeys: [] }
    await tx.insert(candidates).values({ id, importId, kind: 'entity', temporaryKey, primaryBaseId: preview.target.primaryBaseId, proposedEntityId: preview.target.id, payloadJson: payload, sourceSpanIds: payload.sourceSpanIds, decision: 'accepted', materializedEntityVersionId: preview.proposedVersionId })
    createdIds.push(id)
  }
  for (const effect of prepared.effects) {
    const row = prepared.rows.find(row => row.id === effect.before.id)!, stored = row.payloadJson as CheckedKnowledgeCandidate
    await tx.update(candidates).set({ decision: effect.action === 'reject' ? 'rejected' : 'pending', revision: row.revision + 1,
      payloadJson: effect.after ? { ...stored, proposal: effect.after, duplicateCandidateKeys: [], entityMergeId: preview.operationId } : stored,
    }).where(eq(candidates.id, row.id))
  }
  return createdIds
}
