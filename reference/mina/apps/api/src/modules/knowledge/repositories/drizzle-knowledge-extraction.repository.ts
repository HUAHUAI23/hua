import { and, arrayContains, asc, count, desc, eq, sql } from 'drizzle-orm'
import { KnowledgeImportSummarySchema, KnowledgeImportDetailSchema, KnowledgeSourceMetadataSchema, KnowledgeModelParametersSchema, KnowledgeExtractionPreviewSchema, type KnowledgeStartExtraction, type KnowledgeImportListQuery, type KnowledgeCandidateListQuery, type KnowledgeExtractionWindowReport } from '@mina/contracts/modules/knowledge'
import type { MinaDbClient } from '../../../db/client'
import { knowledgeImports as imports, knowledgeImportCandidates as candidates, knowledgeJobs as jobs, knowledgeJobItems as items, knowledgeDocumentVersions as versions, knowledgeDocuments as documents, knowledgeSourceSpans as spans, knowledgeBases as bases, knowledgeModelProfileVersions as profileVersions, knowledgeModelProfiles as profiles, knowledgePlatformBindingVersions as secrets, knowledgePlatformBindings as bindings } from '../../../db/knowledge-schema'
import { contentFingerprint, textHash } from '../domain/content-fingerprint'
import { sourceParentContexts } from '../domain/source-parent-context'
import { checkExtractionResponse, candidateSemanticFingerprint } from '../domain/extraction-candidates'
import { KNOWLEDGE_EXTRACTOR_VERSION, extractionPrompt, extractionPromptHash, extractionInputBound, planKnowledgeExtraction } from '../domain/extraction-plan'
import { knowledgeError } from '../knowledge-error'
import { audit, conflict, graphLock, newId, notFound, type KnowledgeDb } from './knowledge-db.helpers'
import { checkpointKnowledgeItem, enqueueKnowledgeJob, lockKnowledgeLease } from './drizzle-knowledge-jobs.repository'
import { knowledgeCandidateDto as candidateDto, candidateIdentities } from './knowledge-candidate-read'
import type { KnowledgeWriteActor } from './knowledge-content.repository'
import type { KnowledgeLease } from './knowledge-jobs.repository'
import { readKnowledgeExtractionCatalog } from './knowledge-extraction-catalog'
import { ensureKnowledgeConceptReference, knowledgeConceptReference } from './knowledge-concept-reference'
import { KnowledgeExtractionInputSchema, type KnowledgeExtractionInput, type KnowledgeExtractionRepository } from './knowledge-extraction.repository'

async function source(db: KnowledgeDb, input: KnowledgeExtractionInput) {
  const [profile] = await db.select({ hash: profileVersions.configHash }).from(profileVersions).where(eq(profileVersions.id, input.profileVersionId))
  if (!profile || profile.hash !== input.profileConfigHash) throw knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'The fixed extraction configuration is unavailable.')
  const [version] = await db.select().from(versions).where(eq(versions.id, input.documentVersionId))
  if (!version || version.textHash !== input.textHash || textHash(version.extractedText) !== input.textHash) throw knowledgeError('KNOWLEDGE_SOURCE_SPAN_INVALID', 'The fixed extraction source is unavailable.')
  const rows = await db.select().from(spans).where(eq(spans.documentVersionId, version.id)).orderBy(asc(spans.ordinal))
  const parents = input.extractorVersion === 'knowledge-extractor-v3' ? sourceParentContexts(version.extractedText, rows) : new Map()
  return rows.map(span => ({ id: span.id, quote: span.quote, headingPath: span.headingPath, ...(parents.has(span.id) ? { parentContext: parents.get(span.id) } : {}) }))
}
const selection = { record: imports, documentId: versions.documentId, title: versions.title, jobState: jobs.state,
  candidateCount: sql<number>`(select count(*)::int from knowledge_import_candidates c where c.import_id = knowledge_imports.id)`,
  acceptedCount: sql<number>`(select count(*)::int from knowledge_import_candidates c where c.import_id = knowledge_imports.id and c.decision = 'accepted')`,
  rejectedCount: sql<number>`(select count(*)::int from knowledge_import_candidates c where c.import_id = knowledge_imports.id and c.decision = 'rejected')`,
}
type SummaryRow = { record: typeof imports.$inferSelect; documentId: string; title: string; jobState: typeof jobs.$inferSelect['state']; candidateCount: number; acceptedCount: number; rejectedCount: number }
const summary = (row: SummaryRow) => KnowledgeImportSummarySchema.parse({
  id: row.record.id, documentId: row.documentId, documentVersionId: row.record.documentVersionId, title: row.title,
  profileVersionId: row.record.extractionProfileVersionId, jobId: row.record.jobId, jobState: row.jobState, batch: row.record.candidateBatch, createdAt: row.record.createdAt.toISOString(),
  candidateCount: row.candidateCount, acceptedCount: row.acceptedCount, rejectedCount: row.rejectedCount,
  state: row.jobState === 'succeeded' ? row.acceptedCount + row.rejectedCount === row.candidateCount ? 'completed' : 'reviewing' : row.jobState === 'failed' || row.jobState === 'canceled' ? row.jobState : 'extracting',
})

async function prepareExtraction(tx: KnowledgeDb, version: typeof versions.$inferSelect, profileVersionId: string, concepts: KnowledgeStartExtraction['concepts']) {
      const catalog = await readKnowledgeExtractionCatalog(tx, concepts)
      const [document] = await tx.select().from(documents).where(eq(documents.id, version.documentId)).for('share')
      const [base] = await tx.select().from(bases).where(eq(bases.id, document!.baseId)).for('share')
      if (document!.archivedAt || base!.archivedAt) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Archived sources cannot start an extraction.')
      const [profile] = await tx.select({ version: profileVersions, purpose: profiles.purpose, retired: profiles.retiredAt, bindingRetired: bindings.retiredAt, revoked: secrets.revokedAt }).from(profileVersions)
        .innerJoin(profiles, eq(profiles.id, profileVersions.profileId)).innerJoin(secrets, eq(secrets.id, profileVersions.encryptedBindingVersionId)).innerJoin(bindings, eq(bindings.id, secrets.bindingId))
        .where(eq(profileVersions.id, profileVersionId)).for('share')
      if (!profile || profile.purpose !== 'extraction' || profile.retired || profile.bindingRetired || profile.revoked) throw knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'An available extraction model profile version is required.')
      const parameters = KnowledgeModelParametersSchema.parse(profile.version.parameters), metadata = KnowledgeSourceMetadataSchema.parse(version.sourceMetadata)
      const context = { title: version.title, language: metadata.language, declaredMissingSections: metadata.missingSections }
      const rows = await tx.select().from(spans).where(eq(spans.documentVersionId, version.id)).orderBy(asc(spans.ordinal)), parents = sourceParentContexts(version.extractedText, rows)
      const sourceSpans = rows.map(span => ({ id: span.id, quote: span.quote, headingPath: span.headingPath, ...(parents.has(span.id) ? { parentContext: parents.get(span.id)! } : {}) }))
      const windows = planKnowledgeExtraction(context, sourceSpans, parameters.maxInputTokens, { catalog })
  return { profile, parameters, context, windows, catalog, maxPlannedInputTokens: Math.max(...windows.map(window => extractionInputBound(extractionPrompt(context, sourceSpans, window, { catalog })))) }
}

export class DrizzleKnowledgeExtractionRepository implements KnowledgeExtractionRepository {
  constructor(private readonly db: MinaDbClient) {}
  async preview(input: Pick<KnowledgeStartExtraction, 'documentVersionId' | 'profileVersionId' | 'concepts'>) {
    return this.db.transaction(async tx => {
      await graphLock(tx)
      const [version] = await tx.select().from(versions).where(eq(versions.id, input.documentVersionId)).for('share')
      if (!version) throw notFound()
      const { profile, parameters, windows, catalog, maxPlannedInputTokens } = await prepareExtraction(tx, version, input.profileVersionId, input.concepts)
      const [latest] = await tx.select({ batch: sql<number>`coalesce(max(${imports.candidateBatch}),0)::int` }).from(imports).where(eq(imports.documentVersionId, version.id))
      return KnowledgeExtractionPreviewSchema.parse({ request: { ...input, expectedLatestBatch: latest!.batch, catalogHash: contentFingerprint(catalog) }, catalog, maxPlannedInputTokens, windowCount: windows.length, maxCostUsd: windows.length * parameters.maxCallUsd, model: profile.version.model, maxInputTokens: parameters.maxInputTokens, maxOutputTokens: parameters.maxOutputTokens })
    })
  }
  async start(input: KnowledgeStartExtraction, actor: KnowledgeWriteActor) {
    const id = await this.db.transaction(async tx => {
      await graphLock(tx)
      // The immutable document row also serializes batch numbering. Repeated
      // submissions resolve before the latest-batch CAS, even after completion.
      const [version] = await tx.select().from(versions).where(eq(versions.id, input.documentVersionId)).for('update')
      if (!version) throw notFound()
      const key = `extract:${contentFingerprint({ ...input, concepts: [...(input.concepts ?? [])].sort((a, b) => a.entityId.localeCompare(b.entityId)), catalogHash: input.catalogHash ?? contentFingerprint([]), extractorVersion: KNOWLEDGE_EXTRACTOR_VERSION })}`
      const [existing] = await tx.select({ id: imports.id }).from(jobs).innerJoin(imports, eq(imports.jobId, jobs.id)).where(eq(jobs.idempotencyKey, key))
      if (existing) return existing.id
      const v2Key = `extract:${contentFingerprint({ ...input, concepts: [...(input.concepts ?? [])].sort((a, b) => a.entityId.localeCompare(b.entityId)), catalogHash: input.catalogHash ?? contentFingerprint([]), extractorVersion: 'knowledge-extractor-v2' })}`
      const [v2] = await tx.select({ id: imports.id }).from(jobs).innerJoin(imports, eq(imports.jobId, jobs.id)).where(eq(jobs.idempotencyKey, v2Key))
      if (v2) return v2.id
      // A legacy client retry must still find the original v1 receipt.
      if (input.concepts === undefined && input.catalogHash === undefined) {
        const legacyKey = `extract:${contentFingerprint({ ...input, extractorVersion: 'knowledge-extractor-v1' })}`
        const [legacy] = await tx.select({ id: imports.id }).from(jobs).innerJoin(imports, eq(imports.jobId, jobs.id)).where(eq(jobs.idempotencyKey, legacyKey))
        if (legacy) return legacy.id
      }
      const [latest] = await tx.select({ batch: sql<number>`coalesce(max(${imports.candidateBatch}),0)::int` }).from(imports).where(eq(imports.documentVersionId, version.id))
      if (latest!.batch !== input.expectedLatestBatch) throw conflict(latest!.batch)
      const { profile, context, windows, catalog } = await prepareExtraction(tx, version, input.profileVersionId, input.concepts), importId = newId('ki')
      if (input.catalogHash !== undefined && input.catalogHash !== contentFingerprint(catalog)) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'The selected catalog changed. Preview it again before starting extraction.')
      const snapshot = KnowledgeExtractionInputSchema.parse({ format: 'knowledge-extraction-v1', importId, documentVersionId: version.id, textHash: version.textHash, profileVersionId: profile.version.id, profileConfigHash: profile.version.configHash, extractorVersion: KNOWLEDGE_EXTRACTOR_VERSION, actorId: actor.userId, source: context, windows, catalog })
      const job = await enqueueKnowledgeJob(tx, { kind: 'extract', targetId: importId, inputSnapshot: snapshot, idempotencyKey: key, items: windows.map(window => ({ key: window.key, inputHash: window.promptHash })) })
      await tx.insert(imports).values({ id: importId, documentVersionId: version.id, jobId: job.id, extractionProfileVersionId: profile.version.id, candidateBatch: latest!.batch + 1, createdBy: actor.userId, state: 'extracting' })
      await audit(tx, actor, 'import.extract', 'import', importId, null, contentFingerprint(snapshot), { documentVersionId: version.id, profileVersionId: profile.version.id, batch: latest!.batch + 1, jobId: job.id })
      return importId
    })
    return (await this.detail(id))!
  }
  async list(query: KnowledgeImportListQuery) {
    const where = query.documentVersionId ? eq(imports.documentVersionId, query.documentVersionId) : undefined
    const rows = await this.db.select(selection).from(imports).innerJoin(versions, eq(versions.id, imports.documentVersionId)).innerJoin(jobs, eq(jobs.id, imports.jobId)).where(where).orderBy(desc(imports.createdAt), desc(imports.id)).limit(query.pageSize).offset((query.page - 1) * query.pageSize)
    const [total] = await this.db.select({ n: count() }).from(imports).where(where)
    return { items: rows.map(summary), total: total!.n, page: query.page, pageSize: query.pageSize }
  }
  async detail(id: string) {
    const [row] = await this.db.select({ ...selection, input: jobs.inputSnapshot }).from(imports).innerJoin(versions, eq(versions.id, imports.documentVersionId)).innerJoin(jobs, eq(jobs.id, imports.jobId)).where(eq(imports.id, id))
    return row ? KnowledgeImportDetailSchema.parse({ ...summary(row), catalog: KnowledgeExtractionInputSchema.parse(row.input).catalog ?? [], extractorVersion: KnowledgeExtractionInputSchema.parse(row.input).extractorVersion, reports: Object.values(row.record.reportJson as Record<string, KnowledgeExtractionWindowReport>).sort((a, b) => a.key.localeCompare(b.key)) }) : undefined
  }
  async candidates(id: string, query: KnowledgeCandidateListQuery) {
    if (!await this.detail(id)) throw notFound()
    const where = and(eq(candidates.importId, id), query.sourceSpanId ? arrayContains(candidates.sourceSpanIds, [query.sourceSpanId]) : undefined, query.kind ? eq(candidates.kind, query.kind) : undefined, query.decision ? eq(candidates.decision, query.decision) : undefined, query.q ? sql`strpos(lower(coalesce(${candidates.payloadJson}->'proposal'->'content'->>'title', ${candidates.temporaryKey}) || ' ' || ${candidates.temporaryKey}), lower(${query.q})) > 0` : undefined)
    const rows = await this.db.select({ row: candidates, ...candidateIdentities }).from(candidates).where(where).orderBy(sql`split_part(${candidates.temporaryKey}, ':', 1)`, asc(candidates.kind), sql`case when ${candidates.temporaryKey} ~ '^window_[0-9]{5}:(entity|relation):[0-9]+$' then split_part(${candidates.temporaryKey}, ':', 3)::numeric else 0 end`, asc(candidates.temporaryKey), asc(candidates.id)).limit(query.pageSize).offset((query.page - 1) * query.pageSize)
    const [total] = await this.db.select({ n: count() }).from(candidates).where(where)
    return { items: rows.map(result => candidateDto(result.row, result)), total: total!.n, page: query.page, pageSize: query.pageSize }
  }
  source(input: KnowledgeExtractionInput) { return source(this.db, input) }
  async completeWindow(lease: KnowledgeLease, input: KnowledgeExtractionInput, key: string, response: unknown) {
    await this.db.transaction(async tx => {
      const job = await lockKnowledgeLease(tx, lease)
      if (job.kind !== 'extract' || job.targetId !== input.importId || contentFingerprint(job.inputSnapshot) !== contentFingerprint(input)) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'The extraction result does not match its fixed task.')
      const window = input.windows.find(item => item.key === key)
      if (!window) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'The extraction window does not belong to this task.')
      const sourceSpans = await source(tx, input)
      if (extractionPromptHash(extractionPrompt(input.source, sourceSpans, window, input), input.extractorVersion) !== window.promptHash) throw knowledgeError('KNOWLEDGE_SOURCE_SPAN_INVALID', 'The extraction prompt has changed.')
      const scope = new Set([...window.ownedSpanIds, ...window.contextSpanIds])
      const catalog = (input.catalog ?? []).map(concept => ({ ...concept, ...knowledgeConceptReference(input.importId, concept.versionId), entityKind: 'concept' as const }))
      const checked = checkExtractionResponse(response, key, { ownedSpanIds: window.ownedSpanIds, spans: sourceSpans.filter(span => scope.has(span.id)) }, catalog, input.extractorVersion !== 'knowledge-extractor-v1')
      const [record] = await tx.select().from(imports).where(and(eq(imports.id, input.importId), eq(imports.jobId, lease.jobId))).for('update')
      if (!record) throw notFound()
      const usedKeys = new Set(checked.catalogKeys)
      for (const concept of catalog) if (usedKeys.has(concept.key)) await ensureKnowledgeConceptReference(tx, record.id, { entityId: concept.entityId, versionId: concept.versionId, primaryBaseId: concept.base.id }, 'extraction_catalog')
      const previous = await tx.select().from(candidates).where(eq(candidates.importId, record.id))
      const fingerprints = new Map<string, string[]>()
      for (const row of previous) { const candidate = candidateDto(row); if (!candidate.proposal || candidate.issues.length || candidate.supersededByRestructureId) continue; const hash = candidateSemanticFingerprint(candidate.proposal); fingerprints.set(hash, [...(fingerprints.get(hash) ?? []), candidate.temporaryKey]) }
      for (const candidate of checked.candidates) if (candidate.proposal && !candidate.issues.length) candidate.duplicateCandidateKeys.push(...(fingerprints.get(candidateSemanticFingerprint(candidate.proposal)) ?? []))
      if (checked.candidates.length) await tx.insert(candidates).values(checked.candidates.map(candidate => ({ id: newId('kic'), importId: record.id, temporaryKey: candidate.temporaryKey, kind: candidate.kind, payloadJson: candidate, sourceSpanIds: candidate.sourceSpanIds })))
      const report: KnowledgeExtractionWindowReport = { key, candidateCount: checked.candidates.length, missingSections: checked.missingSections,
        observations: checked.observations.map(observation => ({ ...observation, spanIds: observation.spanIds.filter(id => scope.has(id)) })),
        invalidObservationSpanIds: [...new Set(checked.observations.flatMap(observation => observation.spanIds.filter(id => !scope.has(id))))],
      }
      await checkpointKnowledgeItem(tx, lease, key, `${record.id}:${key}`)
      const [remaining] = await tx.select({ n: count() }).from(items).where(and(eq(items.jobId, lease.jobId), sql`${items.state} <> 'succeeded'`))
      await tx.update(imports).set({ reportJson: { ...(record.reportJson as object), [key]: report }, state: remaining!.n ? 'extracting' : 'reviewing' }).where(eq(imports.id, record.id))
    })
  }
}
