import { asc, eq, inArray } from 'drizzle-orm'
import { KnowledgeClassifyCandidateResultSchema, KnowledgeRelationCandidatePayloadSchema, type KnowledgeClassifyCandidate } from '@mina/contracts/modules/knowledge'
import type { MinaDbClient } from '../../../db/client'
import { knowledgeImportCandidates as candidates, knowledgeImports as imports, knowledgeAuditEvents as audits, knowledgeEntities as entities, knowledgeEntityVersions as versions, knowledgeBases as bases, knowledgeDocuments as documents, knowledgeDocumentVersions as documentVersions } from '../../../db/knowledge-schema'
import { contentFingerprint } from '../domain/content-fingerprint'
import { normalizeCondition } from '../domain/graph-rules'
import type { CheckedKnowledgeCandidate } from '../domain/extraction-candidates'
import { invalidDatabaseJsonPath } from '../domain/database-json'
import { knowledgeError } from '../knowledge-error'
import { conflict, graphLock, notFound } from './knowledge-db.helpers'
import { lockKnowledgeCandidate, validateKnowledgeCandidate, blockedKnowledgeCandidate } from './knowledge-candidate-write'
import { knowledgeCandidateDto, readKnowledgeCandidate } from './knowledge-candidate-read'
import { ensureKnowledgeConceptReference } from './knowledge-concept-reference'
import type { KnowledgeWriteActor } from './knowledge-content.repository'

/** Classifying a selection creates reviewable candidates, never approved edges.
 * Each selection is an independent transaction; the immutable audit is also its
 * retry receipt, so a lost batch response can be retried without duplicate work. */
export function classifyKnowledgeCandidate(db: MinaDbClient, importId: string, id: string, input: KnowledgeClassifyCandidate, actor: KnowledgeWriteActor) {
  if (invalidDatabaseJsonPath(input) !== null) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Classification input contains unsupported text or JSON values.')
  return db.transaction(async tx => {
    await graphLock(tx)
    const [record] = await tx.select().from(imports).where(eq(imports.id, importId)).for('update')
    if (!record) throw notFound()
    const operationId = `kcc_${contentFingerprint({ importId, id, operationKey: input.operationKey })}`, requestHash = contentFingerprint(input)
    const [receipt] = await tx.select().from(audits).where(eq(audits.id, operationId))
    if (receipt) {
      if (receipt.beforeHash !== requestHash) throw conflict(input.expectedRevision)
      return KnowledgeClassifyCandidateResultSchema.parse(receipt.metadata.result)
    }
    const { row } = await lockKnowledgeCandidate(tx, importId, id, input.expectedRevision), current = (await readKnowledgeCandidate(tx, id))!
    if (row.decision === 'rejected') throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Reopen this rejected candidate before classifying it.')
    if (current.proposal?.kind !== 'entity' || current.proposal.entityKind === 'concept') throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Select non-concept entry candidates. Concept hierarchies use is_a relations.')
    const checked = await validateKnowledgeCandidate(tx, record, row, current.proposal)
    if (checked.issues.length) throw blockedKnowledgeCandidate(checked.issues)
    const [concept] = await tx.select({ identity: entities, version: versions }).from(entities).innerJoin(versions, eq(versions.id, entities.headVersionId)).where(eq(entities.id, input.concept.entityId))
    if (!concept) throw notFound()
    if (concept.identity.revision !== input.concept.expectedRevision || concept.version.id !== input.concept.versionId) throw conflict(concept.identity.revision)
    if (concept.identity.kind !== 'concept') throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Choose a concept as the classification target.')
    if (concept.identity.archivedAt || concept.identity.mergedIntoId) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Choose an active classification concept.')
    const [source] = await tx.select({ baseId: documents.baseId, archivedAt: documents.archivedAt }).from(documentVersions).innerJoin(documents, eq(documents.id, documentVersions.documentId)).where(eq(documentVersions.id, record.documentVersionId))
    const baseIds = [...new Set([concept.identity.primaryBaseId, source!.baseId, ...(row.primaryBaseId ? [row.primaryBaseId] : [])])]
    const available = await tx.select().from(bases).where(inArray(bases.id, baseIds)).for('share')
    if (source!.archivedAt || available.length !== baseIds.length || available.some(base => base.archivedAt)) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'The source and classification knowledge bases must remain active.')
    const condition = normalizeCondition(input.condition), rows = await tx.select().from(candidates).where(eq(candidates.importId, importId)).orderBy(asc(candidates.id))
    const references = await tx.select({ candidateId: candidates.id, entityId: versions.entityId }).from(candidates).innerJoin(versions, eq(versions.id, candidates.materializedEntityVersionId)).where(eq(candidates.importId, importId))
    const endpoints = new Map(rows.map(row => [row.temporaryKey, row]))
    const duplicate = rows.find(other => {
      const proposal = knowledgeCandidateDto(other).proposal
      if (other.decision === 'rejected' || proposal?.kind !== 'relation' || proposal.relationType !== 'classified_as' || proposal.fromKey !== row.temporaryKey) return false
      const endpoint = endpoints.get(proposal.toKey)
      return endpoint && references.some(reference => reference.candidateId === endpoint.id && reference.entityId === concept.identity.id) && contentFingerprint(normalizeCondition(proposal.condition)) === contentFingerprint(condition)
    })
    if (duplicate) throw knowledgeError('KNOWLEDGE_RELATION_DUPLICATE', 'A classification candidate already targets this concept with the same condition. Review it, or reject it before creating a replacement.', { candidateId: duplicate.id })
    const { id: referenceId, temporaryKey: referenceKey } = await ensureKnowledgeConceptReference(tx, importId, { entityId: concept.identity.id, versionId: concept.version.id, primaryBaseId: concept.identity.primaryBaseId }, 'classification')
    const relationId = `kic_${operationId}`, temporaryKey = `classification_${operationId}:relation`
    const proposal = KnowledgeRelationCandidatePayloadSchema.parse({ kind: 'relation', key: temporaryKey, relationType: 'classified_as', fromKey: row.temporaryKey, toKey: referenceKey, condition, origin: 'curator_assertion', rationale: input.reason, evidence: checked.proposal!.evidence, extractorConfidence: null })
    const payload: CheckedKnowledgeCandidate & { curatorEdited: true } = { temporaryKey, kind: 'relation', proposal, raw: { curation: { kind: 'classification', operationId, sourceCandidateId: row.id, conceptId: concept.identity.id, conceptVersionId: concept.version.id } }, issues: [], sourceSpanIds: checked.sourceSpanIds, duplicateCandidateKeys: [], curatorEdited: true }
    await tx.insert(candidates).values({ id: relationId, importId, kind: 'relation', temporaryKey, payloadJson: payload, sourceSpanIds: payload.sourceSpanIds })
    const result = KnowledgeClassifyCandidateResultSchema.parse({ candidate: current, relationCandidateId: relationId, referenceCandidateId: referenceId })
    await tx.insert(audits).values({ id: operationId, actorId: actor.userId, requestId: actor.requestId, action: 'candidate.classify', targetType: 'import_candidate', targetId: id, beforeHash: requestHash, afterHash: contentFingerprint(result), metadata: { input, importId, result } })
    return result
  })
}
