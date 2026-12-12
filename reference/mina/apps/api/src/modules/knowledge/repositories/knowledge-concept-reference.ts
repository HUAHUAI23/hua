import { eq } from 'drizzle-orm'
import type { KnowledgeImportCandidate } from '@mina/contracts/modules/knowledge'
import { knowledgeImportCandidates as candidates } from '../../../db/knowledge-schema'
import { contentFingerprint } from '../domain/content-fingerprint'
import type { CheckedKnowledgeCandidate } from '../domain/extraction-candidates'
import type { KnowledgeDb } from './knowledge-db.helpers'
import { notFound } from './knowledge-db.helpers'
import { readKnowledgeEntityContent } from './knowledge-entity-read'

export function knowledgeConceptReference(importId: string, entityVersionId: string) {
  const hash = contentFingerprint({ importId, entityVersionId })
  return { id: `kic_ref_${hash}`, temporaryKey: `reference_${hash}:entity` }
}
/** Call with the import row locked. References reuse existing immutable content;
 * their accepted state means resolved identity, never a new approval decision. */
export async function ensureKnowledgeConceptReference(db: KnowledgeDb, importId: string, concept: { entityId: string; versionId: string; primaryBaseId: string }, purpose: NonNullable<KnowledgeImportCandidate['reference']>['purpose']) {
  const identity = knowledgeConceptReference(importId, concept.versionId)
  const [existing] = await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.id, identity.id))
  if (existing) return identity
  const content = await readKnowledgeEntityContent(db, concept.versionId)
  if (!content) throw notFound()
  const payload: CheckedKnowledgeCandidate & { reference: NonNullable<KnowledgeImportCandidate['reference']> } = {
    temporaryKey: identity.temporaryKey, kind: 'entity', proposal: { kind: 'entity', key: identity.temporaryKey, entityKind: 'concept', content, evidence: [], notes: '' },
    reference: { purpose, entityId: concept.entityId, versionId: concept.versionId },
    raw: { curation: { kind: `${purpose}_reference`, entityId: concept.entityId, entityVersionId: concept.versionId } },
    issues: [], sourceSpanIds: content.sources.map(source => source.spanId), duplicateCandidateKeys: [],
  }
  await db.insert(candidates).values({ ...identity, importId, kind: 'entity', primaryBaseId: concept.primaryBaseId, proposedEntityId: concept.entityId, payloadJson: payload, sourceSpanIds: payload.sourceSpanIds, decision: 'accepted', materializedEntityVersionId: concept.versionId })
  return identity
}
