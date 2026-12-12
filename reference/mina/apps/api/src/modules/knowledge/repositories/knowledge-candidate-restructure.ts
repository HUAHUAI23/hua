import { and, asc, eq, inArray } from 'drizzle-orm'
import { KnowledgeImportCandidateSchema, KnowledgeRestructurePreviewSchema, KnowledgeRestructureResultSchema, type KnowledgeRestructureRequest, type KnowledgeRestructurePreview } from '@mina/contracts/modules/knowledge'
import type { MinaDbClient, MinaDbTransaction } from '../../../db/client'
import { knowledgeImports as imports, knowledgeImportCandidates as candidates, knowledgeCandidateRestructures as operations, knowledgeSourceSpans as spans, knowledgeDocuments as documents, knowledgeDocumentVersions as documentVersions, knowledgeBases as bases } from '../../../db/knowledge-schema'
import { checkCandidateEvidence, candidateSemanticFingerprint } from '../domain/extraction-candidates'
import { invalidDatabaseJsonPath } from '../domain/database-json'
import { contentFingerprint } from '../domain/content-fingerprint'
import { knowledgeError } from '../knowledge-error'
import { audit, conflict, iso, notFound } from './knowledge-db.helpers'
import { candidateIdentities, knowledgeCandidateDto } from './knowledge-candidate-read'
import { validateKnowledgeCandidate } from './knowledge-candidate-write'
import type { KnowledgeWriteActor } from './knowledge-content.repository'

const operationId = (request: KnowledgeRestructureRequest) => `kcr_${request.operationKey}`
const operationResult = (row: typeof operations.$inferSelect) => KnowledgeRestructureResultSchema.parse({ preview: row.snapshotJson, createdAt: iso(row.createdAt), createdBy: row.createdBy })
export async function getKnowledgeRestructure(db: MinaDbClient, importId: string, id: string) {
  const [row] = await db.select().from(operations).where(and(eq(operations.importId, importId), eq(operations.id, id)))
  return row ? operationResult(row) : undefined
}

async function prepare(tx: MinaDbTransaction, importId: string, request: KnowledgeRestructureRequest) {
  const [record] = await tx.select().from(imports).where(eq(imports.id, importId)).for('update')
  if (!record) throw notFound()
  const [existing] = await tx.select().from(operations).where(eq(operations.id, operationId(request)))
  if (existing) {
    if (existing.importId !== importId || existing.requestHash !== contentFingerprint(request)) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'This curation operation key was already used for a different request.')
    return { existing: operationResult(existing) } as const
  }
  const invalidPath = invalidDatabaseJsonPath(request)
  if (invalidPath !== null) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Candidate curation contains unsupported Unicode or JSON values.', { path: invalidPath })
  const all = await tx.select({ row: candidates, ...candidateIdentities }).from(candidates).where(eq(candidates.importId, importId)).orderBy(asc(candidates.id))
  const selected = request.sources.map(item => {
    const found = all.find(result => result.row.id === item.id)
    if (!found) throw notFound()
    if (found.row.revision !== item.expectedRevision) throw conflict(found.row.revision)
    if (found.row.decision === 'accepted' || found.row.supersededByRestructureId) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Choose current unaccepted candidates. Accepted and replaced candidates are immutable.')
    const candidate = knowledgeCandidateDto(found.row, found)
    if (candidate.proposal?.kind !== 'entity') throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Edit the source into a valid entity candidate before splitting or merging it.')
    return candidate
  })
  const sourceKeys = new Set(selected.map(candidate => candidate.temporaryKey)), sourceIds = new Set(selected.map(candidate => candidate.id)), id = operationId(request)
  const [source] = await tx.select({ baseId: documents.baseId, archivedAt: documents.archivedAt }).from(documentVersions).innerJoin(documents, eq(documents.id, documentVersions.documentId)).where(eq(documentVersions.id, record.documentVersionId)).for('share')
  const baseIds = [...new Set([source!.baseId, ...request.outputs.map(output => output.primaryBaseId)])]
  const available = await tx.select().from(bases).where(inArray(bases.id, baseIds)).for('share')
  if (source!.archivedAt || available.length !== baseIds.length || available.some(base => base.archivedAt)) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'The original source and every destination knowledge base must remain active.')
  const sourceSpans = await tx.select({ id: spans.id, quote: spans.quote }).from(spans).where(eq(spans.documentVersionId, record.documentVersionId))
  const blockers: KnowledgeRestructurePreview['blockers'] = []
  const outputs = request.outputs.map((output, index) => {
    const temporaryKey = `curation_${request.operationKey}:entity:${index}`, candidateId = `kic_${request.operationKey}_${index}`
    const { primaryBaseId, ...fields } = output
    // A curator's new statement has no model-generated confidence score. The
    // original score stays available on its immutable source candidate.
    const checked = checkCandidateEvidence({ ...fields, content: { ...fields.content, extractorConfidence: null }, kind: 'entity', key: temporaryKey }, { spans: sourceSpans, ownedSpanIds: sourceSpans.map(span => span.id) }, 'curator')
    if (output.content.validation.level !== 'unverified') checked.issues.push({ code: 'UNVERIFIED_CLAIM', path: 'content.validation' })
    if (checked.issues.length) blockers.push({ code: 'invalid_output', candidateId, outputIndex: index })
    return KnowledgeImportCandidateSchema.parse({ ...checked, id: candidateId, importId, temporaryKey, kind: 'entity', revision: 1, decision: 'pending', primaryBaseId, createdByRestructureId: id, derivedFromIds: [...sourceIds],
      raw: { curation: { operationId: id, kind: request.kind, sourceCandidateIds: [...sourceIds] } }, duplicateCandidateKeys: [], materializedEntityVersionId: null, materializedRelationVersionId: null })
  })
  const remaining = all.filter(item => !sourceIds.has(item.row.id)).map(item => knowledgeCandidateDto(item.row, item))
  for (const output of outputs) output.duplicateCandidateKeys = [...remaining, ...outputs].filter(other => other.id !== output.id && other.decision !== 'rejected' && !other.supersededByRestructureId && other.proposal && candidateSemanticFingerprint(other.proposal) === candidateSemanticFingerprint(output.proposal!)).map(other => other.temporaryKey).sort()
  const endpointOverrides = [...outputs, ...selected.map(candidate => ({ ...candidate, decision: 'rejected' }))]
  const affected = all.filter(({ row }) => { const proposal = knowledgeCandidateDto(row).proposal; return proposal?.kind === 'relation' && (sourceKeys.has(proposal.fromKey) || sourceKeys.has(proposal.toKey)) })
  if (request.relations.some(item => !affected.some(({ row }) => row.id === item.id))) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'A selected relation no longer belongs to this curation impact.')
  const relations: KnowledgeRestructurePreview['relations'] = [], relationWrites: { row: typeof candidates.$inferSelect; payload: Awaited<ReturnType<typeof validateKnowledgeCandidate>> | null }[] = []
  for (const { row } of affected) {
    const current = knowledgeCandidateDto(row), before = current.proposal!
    if (before.kind !== 'relation') continue
    if (row.decision === 'accepted') throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'An accepted relation protects these original candidates.')
    const assignment = request.relations.find(item => item.id === row.id), fromAffected = sourceKeys.has(before.fromKey), toAffected = sourceKeys.has(before.toKey)
    if (assignment && assignment.expectedRevision !== row.revision) throw conflict(row.revision)
    if (!assignment) { blockers.push({ code: 'missing_assignment', candidateId: row.id, outputIndex: null }); relations.push({ candidateId: row.id, expectedRevision: row.revision, before, after: null, action: null, fromAffected, toAffected, issues: [], duplicateCandidateKeys: [] }); continue }
    if (assignment.action === 'reject') { relationWrites.push({ row, payload: null }); relations.push({ candidateId: row.id, expectedRevision: row.revision, before, after: null, action: 'reject', fromAffected, toAffected, issues: [], duplicateCandidateKeys: [] }); continue }
    if (fromAffected !== (assignment.fromOutput !== null) || toAffected !== (assignment.toOutput !== null)) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Assign every affected endpoint, and keep unrelated endpoints unchanged.')
    const after = { ...before, fromKey: fromAffected ? outputs[assignment.fromOutput!]!.temporaryKey : before.fromKey, toKey: toAffected ? outputs[assignment.toOutput!]!.temporaryKey : before.toKey }
    // Choosing new endpoints does not certify a model quotation or ambiguous key.
    const payload = await validateKnowledgeCandidate(tx, record, row, after, false, endpointOverrides)
    if (payload.issues.length) blockers.push({ code: 'invalid_relation', candidateId: row.id, outputIndex: null })
    relationWrites.push({ row, payload }); relations.push({ candidateId: row.id, expectedRevision: row.revision, before, after, action: 'rewrite', fromAffected, toAffected, issues: payload.issues, duplicateCandidateKeys: [] })
  }
  const activeRelations = [...remaining.filter(item => item.kind === 'relation' && item.decision !== 'rejected' && !affected.some(({ row }) => row.id === item.id)).map(item => ({ temporaryKey: item.temporaryKey, proposal: item.proposal })), ...relations.filter(item => item.action === 'rewrite').map(item => ({ temporaryKey: item.before.key, proposal: item.after }))]
  for (const relation of relations) {
    if (!relation.after) continue
    relation.duplicateCandidateKeys = activeRelations.filter(other => other.temporaryKey !== relation.before.key && other.proposal && candidateSemanticFingerprint(other.proposal) === candidateSemanticFingerprint(relation.after!)).map(other => other.temporaryKey).sort()
    if (relation.duplicateCandidateKeys.length) blockers.push({ code: 'duplicate_relation', candidateId: relation.candidateId, outputIndex: null })
    const write = relationWrites.find(item => item.row.id === relation.candidateId)
    if (write?.payload) write.payload.duplicateCandidateKeys = relation.duplicateCandidateKeys
  }
  const details = { operationId: id, importId, request, sources: selected, outputs, relations, canApply: blockers.length === 0, blockers }
  const fingerprint = contentFingerprint(details)
  return { preview: KnowledgeRestructurePreviewSchema.parse({ ...details, fingerprint }), relationWrites } as const
}

export function previewKnowledgeRestructure(db: MinaDbClient, importId: string, request: KnowledgeRestructureRequest) {
  return db.transaction(async tx => { const result = await prepare(tx, importId, request); return 'existing' in result ? result.existing.preview : result.preview })
}
export function applyKnowledgeRestructure(db: MinaDbClient, importId: string, request: KnowledgeRestructureRequest, fingerprint: string, actor: KnowledgeWriteActor) {
  return db.transaction(async tx => {
    const result = await prepare(tx, importId, request)
    const preview = 'existing' in result ? result.existing.preview : result.preview
    if (preview.fingerprint !== fingerprint) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'The split or merge impact changed. Review a new preview before applying it.')
    if ('existing' in result) return result.existing
    if (!preview.canApply) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Resolve the curation preview blockers before applying it.', { blockers: JSON.stringify(preview.blockers) })
    const [operation] = await tx.insert(operations).values({ id: preview.operationId, importId, kind: request.kind, sourceCandidateIds: preview.sources.map(item => item.id), outputCandidateIds: preview.outputs.map(item => item.id), requestHash: contentFingerprint(request), previewHash: fingerprint, snapshotJson: preview, createdBy: actor.userId }).returning()
    for (const output of preview.outputs) {
      const payload = { temporaryKey: output.temporaryKey, kind: output.kind, raw: output.raw, proposal: output.proposal, issues: output.issues, sourceSpanIds: output.sourceSpanIds, duplicateCandidateKeys: output.duplicateCandidateKeys, curatorEdited: true }
      await tx.insert(candidates).values({ id: output.id, importId, kind: 'entity', temporaryKey: output.temporaryKey, primaryBaseId: output.primaryBaseId, createdByRestructureId: preview.operationId, payloadJson: payload, sourceSpanIds: output.sourceSpanIds })
    }
    for (const { row, payload } of result.relationWrites) {
      await tx.update(candidates).set({ revision: row.revision + 1, decision: payload ? 'pending' : 'rejected', ...(payload ? { payloadJson: payload, sourceSpanIds: payload.sourceSpanIds } : {}) }).where(eq(candidates.id, row.id))
      await audit(tx, actor, payload ? 'candidate.restructure_rewire' : 'candidate.restructure_reject', 'import_candidate', row.id, contentFingerprint(row.payloadJson), payload ? contentFingerprint(payload) : null, { operationId: preview.operationId, importId, reason: request.reason })
    }
    for (const source of preview.sources) await tx.update(candidates).set({ decision: 'rejected', revision: source.revision + 1, supersededByRestructureId: preview.operationId }).where(eq(candidates.id, source.id))
    await audit(tx, actor, `candidate.${request.kind}`, 'candidate_restructure', preview.operationId, null, fingerprint, { importId, sourceCandidateIds: preview.sources.map(item => item.id), outputCandidateIds: preview.outputs.map(item => item.id), reason: request.reason })
    return operationResult(operation!)
  })
}
