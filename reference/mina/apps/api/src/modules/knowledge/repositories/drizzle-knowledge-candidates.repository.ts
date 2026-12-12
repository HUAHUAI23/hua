import { classifyKnowledgeCandidate } from './knowledge-candidate-classification'
import { and, eq, inArray } from 'drizzle-orm'
import type { MinaDbClient } from '../../../db/client'
import { knowledgeImportCandidates as candidates, knowledgeDocuments as documents, knowledgeDocumentVersions as versions, knowledgeBases as bases, knowledgeEntities as entities } from '../../../db/knowledge-schema'
import { contentFingerprint } from '../domain/content-fingerprint'
import { knowledgeError } from '../knowledge-error'
import { audit, bumpGraph, graphLock, newId } from './knowledge-db.helpers'
import { lockKnowledgeCandidate as lock, validateKnowledgeCandidate as validate, blockedKnowledgeCandidate as blocked } from './knowledge-candidate-write'
import { insertKnowledgeEntityVersion } from './knowledge-entity-write'
import { createKnowledgeRelationDraft } from './drizzle-knowledge-graph.repository'
import type { KnowledgeCandidatesRepository } from './knowledge-candidates.repository'
import { knowledgeCandidateDto as dto, readKnowledgeCandidate } from './knowledge-candidate-read'
import type { KnowledgeWriteActor } from './knowledge-content.repository'
import { matchKnowledgeCandidate, prepareKnowledgeCandidateUpdate } from './knowledge-candidate-update'
import { applyKnowledgeRestructure, getKnowledgeRestructure, previewKnowledgeRestructure } from './knowledge-candidate-restructure'

export class DrizzleKnowledgeCandidatesRepository implements KnowledgeCandidatesRepository {
  constructor(private readonly db: MinaDbClient) {}
  classify(importId: string, id: string, input: Parameters<KnowledgeCandidatesRepository['classify']>[2], actor: KnowledgeWriteActor) { return classifyKnowledgeCandidate(this.db, importId, id, input, actor) }
  restructurePreview(importId: string, input: Parameters<KnowledgeCandidatesRepository['restructurePreview']>[1]) { return previewKnowledgeRestructure(this.db, importId, input) }
  restructure(importId: string, input: Parameters<KnowledgeCandidatesRepository['restructure']>[1], fingerprint: string, actor: KnowledgeWriteActor) { return applyKnowledgeRestructure(this.db, importId, input, fingerprint, actor) }
  getRestructure(importId: string, id: string) { return getKnowledgeRestructure(this.db, importId, id) }
  async get(importId: string, id: string) {
    const result = await readKnowledgeCandidate(this.db, id)
    return result?.importId === importId ? result : undefined
  }
  matches(importId: string, id: string, limit: number) { return matchKnowledgeCandidate(this.db, importId, id, limit) }
  updatePreview(importId: string, id: string, input: Parameters<KnowledgeCandidatesRepository['updatePreview']>[2]) {
    return this.db.transaction(async tx => (await prepareKnowledgeCandidateUpdate(tx, importId, id, input)).preview)
  }
  async updateExisting(importId: string, id: string, input: Parameters<KnowledgeCandidatesRepository['updateExisting']>[2], actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      const { fingerprint, ...request } = input
      const { preview, row, payload, head } = await prepareKnowledgeCandidateUpdate(tx, importId, id, request)
      if (preview.fingerprint !== fingerprint) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'The update impact changed. Review a new preview before applying it.')
      const version = await insertKnowledgeEntityVersion(tx, preview.target.id, head.version + 1, preview.proposed)
      await tx.update(entities).set({ headVersionId: version.id, revision: preview.target.revision + 1 }).where(eq(entities.id, preview.target.id))
      await tx.update(candidates).set({ decision: 'accepted', proposedEntityId: preview.target.id, primaryBaseId: preview.target.primaryBaseId, payloadJson: payload, sourceSpanIds: payload.sourceSpanIds, materializedEntityVersionId: version.id, revision: row.revision + 1 }).where(eq(candidates.id, id))
      await bumpGraph(tx)
      const metadata = { importId, candidateId: id, entityId: preview.target.id, entityVersionId: version.id, previousVersionId: head.id, sourcePolicy: request.sourcePolicy, impactHash: fingerprint }
      await audit(tx, actor, 'entity.version', 'entity', preview.target.id, head.contentHash, version.hash, metadata)
      await audit(tx, actor, 'candidate.update_existing', 'import_candidate', id, contentFingerprint(row.payloadJson), contentFingerprint(payload), metadata)
    })
    return (await this.get(importId, id))!
  }
  async edit(importId: string, id: string, input: Parameters<KnowledgeCandidatesRepository['edit']>[2], actor: KnowledgeWriteActor, evidenceReviewed = true) {
    await this.db.transaction(async tx => {
      const { record, row } = await lock(tx, importId, id, input.expectedRevision)
      const payload = await validate(tx, record, row, input.proposal, evidenceReviewed)
      const primaryBaseId = input.primaryBaseId === undefined ? row.primaryBaseId : input.primaryBaseId
      if (primaryBaseId) {
        if (row.kind !== 'entity') throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Only entity candidates have a primary knowledge base.')
        const [base] = await tx.select().from(bases).where(eq(bases.id, primaryBaseId)).for('share')
        if (!base || base.archivedAt) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Choose an active primary knowledge base.')
      }
      await tx.update(candidates).set({ primaryBaseId, payloadJson: payload, sourceSpanIds: payload.sourceSpanIds, revision: row.revision + 1 }).where(eq(candidates.id, row.id))
      await audit(tx, actor, 'candidate.edit', 'import_candidate', row.id, contentFingerprint({ payload: row.payloadJson, primaryBaseId: row.primaryBaseId }), contentFingerprint({ payload, primaryBaseId }), { importId })
    })
    return (await this.get(importId, id))!
  }
  async decide(importId: string, id: string, input: Parameters<KnowledgeCandidatesRepository['decide']>[2], actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      const { row } = await lock(tx, importId, id, input.expectedRevision)
      await tx.update(candidates).set({ decision: input.decision, revision: row.revision + 1 }).where(eq(candidates.id, id))
      await audit(tx, actor, `candidate.${input.decision}`, 'import_candidate', id, contentFingerprint({ decision: row.decision }), contentFingerprint({ decision: input.decision }), { importId, reason: input.reason })
    })
    return (await this.get(importId, id))!
  }
  async accept(importId: string, id: string, input: Parameters<KnowledgeCandidatesRepository['accept']>[2], actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      // All graph writers take this lock before candidate/base/identity locks.
      await graphLock(tx)
      const { record, row } = await lock(tx, importId, id, input.expectedRevision)
      if (row.decision === 'rejected') throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Reopen this rejected candidate before accepting it.')
      const current = dto(row)
      if (!current.proposal) throw blocked(current.issues)
      const payload = await validate(tx, record, row, current.proposal)
      if (payload.issues.length) throw blocked(payload.issues)
      const proposal = payload.proposal!
      const [source] = await tx.select({ baseId: documents.baseId, archivedAt: documents.archivedAt }).from(versions).innerJoin(documents, eq(documents.id, versions.documentId)).where(eq(versions.id, record.documentVersionId)).for('share')
      const [base] = await tx.select().from(bases).where(eq(bases.id, source!.baseId)).for('share')
      if (source!.archivedAt || base!.archivedAt) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Archived sources cannot materialize new drafts.')
      let destination = base!
      if (row.primaryBaseId && row.primaryBaseId !== destination.id) {
        const [selected] = await tx.select().from(bases).where(eq(bases.id, row.primaryBaseId)).for('share')
        if (!selected || selected.archivedAt) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'The selected primary knowledge base is unavailable.')
        destination = selected
      }
      let entityVersionId: string | null = null, relationVersionId: string | null = null
      if (proposal.kind === 'entity') {
        const entityId = newId('ke')
        await tx.insert(entities).values({ id: entityId, primaryBaseId: destination.id, kind: proposal.entityKind })
        const version = await insertKnowledgeEntityVersion(tx, entityId, 1, proposal.content)
        await tx.update(entities).set({ headVersionId: version.id }).where(eq(entities.id, entityId)); await bumpGraph(tx)
        await audit(tx, actor, 'entity.create', 'entity', entityId, null, version.hash, { importId, candidateId: id })
        entityVersionId = version.id
      } else {
        if (input.expectedGraphRevision === null) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'A current graph revision is required to accept a relation.')
        const endpoints = await tx.select().from(candidates).where(and(eq(candidates.importId, record.id), inArray(candidates.temporaryKey, [proposal.fromKey, proposal.toKey])))
        const from = endpoints.find(endpoint => endpoint.temporaryKey === proposal.fromKey), to = endpoints.find(endpoint => endpoint.temporaryKey === proposal.toKey)
        if (from?.decision !== 'accepted' || to?.decision !== 'accepted' || !from.materializedEntityVersionId || !to.materializedEntityVersionId) throw knowledgeError('KNOWLEDGE_DEPENDENCY_MISSING', 'Accept both endpoint candidates before accepting this relation.')
        const relation = await createKnowledgeRelationDraft(tx, { type: proposal.relationType, fromVersionId: from.materializedEntityVersionId, toVersionId: to.materializedEntityVersionId, condition: proposal.condition, origin: proposal.origin, rationale: proposal.rationale, extractorConfidence: proposal.extractorConfidence, evidenceSpanIds: payload.sourceSpanIds, expectedGraphRevision: input.expectedGraphRevision }, actor)
        relationVersionId = relation.version.id
      }
      await tx.update(candidates).set({ decision: 'accepted', payloadJson: payload, sourceSpanIds: payload.sourceSpanIds, materializedEntityVersionId: entityVersionId, materializedRelationVersionId: relationVersionId, revision: row.revision + 1 }).where(eq(candidates.id, id))
      await audit(tx, actor, 'candidate.accept', 'import_candidate', id, contentFingerprint(row.payloadJson), contentFingerprint(payload), { importId, entityVersionId, relationVersionId })
    })
    return (await this.get(importId, id))!
  }
}
