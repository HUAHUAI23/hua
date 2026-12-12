import { and, asc, count, countDistinct, desc, eq, inArray } from 'drizzle-orm'
import { KnowledgeJobSummarySchema, KnowledgeJobDetailSchema, KnowledgeUploadPreviewSchema, type KnowledgeJobListQuery } from '@mina/contracts/modules/knowledge'
import type { MinaDbClient } from '../../../db/client'
import { knowledgeJobs as jobs, knowledgeJobItems as items, knowledgeJobEvents as events, knowledgeBases as bases, knowledgeBaseVersions as baseVersions, knowledgeDocuments as documents, knowledgeDocumentVersions as versions } from '../../../db/knowledge-schema'
import { segmentKnowledgeSource } from '../domain/segment-source'
import { insertKnowledgeDocumentVersion } from './knowledge-document-write'
import { audit, conflict, newId, notFound } from './knowledge-db.helpers'
import { checkpointKnowledgeItem, lockKnowledgeLease } from './drizzle-knowledge-jobs.repository'
import type { KnowledgeLease } from './knowledge-jobs.repository'
import { KnowledgeIngestInputSchema, type KnowledgeIngestInput, type KnowledgeIngestionRepository } from './knowledge-ingestion.repository'
import { contentFingerprint } from '../domain/content-fingerprint'
import { knowledgeError } from '../knowledge-error'

const summary = (job: typeof jobs.$inferSelect, units: { state: string }[]) => KnowledgeJobSummarySchema.parse({ ...job, createdAt: job.createdAt.toISOString(), availableAt: job.availableAt.toISOString(), cancelRequestedAt: job.cancelRequestedAt?.toISOString() ?? null, total: units.length, succeeded: units.filter(i => i.state === 'succeeded').length, failed: units.filter(i => i.state === 'failed').length })
export class DrizzleKnowledgeIngestionRepository implements KnowledgeIngestionRepository {
  constructor(private readonly db: MinaDbClient) {}
  async previewUpload(originalHash: string, page: number) {
    const pageSize = 10
    const [rows, totals] = await Promise.all([
      this.db.selectDistinctOn([versions.documentId], {
        document: { id: documents.id, baseId: documents.baseId, title: documents.title, headVersionId: documents.headVersionId, revision: documents.revision, archivedAt: documents.archivedAt, createdAt: documents.createdAt },
        base: { id: bases.id, key: bases.key, name: baseVersions.name, archivedAt: bases.archivedAt },
        version: { id: versions.id, documentId: versions.documentId, version: versions.version, title: versions.title, originalHash: versions.originalHash, textHash: versions.textHash, parserVersion: versions.parserVersion, sourceMetadata: versions.sourceMetadata, createdAt: versions.createdAt },
      }).from(versions).innerJoin(documents, eq(documents.id, versions.documentId)).innerJoin(bases, eq(bases.id, documents.baseId)).innerJoin(baseVersions, eq(baseVersions.id, bases.headVersionId))
        .where(eq(versions.originalHash, originalHash)).orderBy(asc(versions.documentId), desc(versions.version)).limit(pageSize).offset((page - 1) * pageSize),
      this.db.select({ total: countDistinct(versions.documentId) }).from(versions).where(eq(versions.originalHash, originalHash)),
    ])
    return KnowledgeUploadPreviewSchema.parse({ originalHash, page, pageSize, total: totals[0]!.total, items: rows.map(row => ({
      document: { ...row.document, archivedAt: row.document.archivedAt?.toISOString() ?? null, createdAt: row.document.createdAt.toISOString() },
      base: { ...row.base, archivedAt: row.base.archivedAt?.toISOString() ?? null },
      version: { ...row.version, createdAt: row.version.createdAt.toISOString() },
    })) })
  }
  async listJobs(query: KnowledgeJobListQuery) {
    const filter = and(query.kind ? eq(jobs.kind, query.kind) : undefined, query.state ? eq(jobs.state, query.state) : undefined)
    const [rows, total] = await Promise.all([this.db.select().from(jobs).where(filter).orderBy(desc(jobs.createdAt), desc(jobs.id)).limit(query.pageSize).offset((query.page - 1) * query.pageSize), this.db.select({ total: count() }).from(jobs).where(filter)])
    const units = rows.length ? await this.db.select({ jobId: items.jobId, state: items.state }).from(items).where(inArray(items.jobId, rows.map(row => row.id))) : []
    return { items: rows.map(row => summary(row, units.filter(unit => unit.jobId === row.id))), total: total[0]!.total, page: query.page, pageSize: query.pageSize }
  }
  async jobDetail(id: string) {
    const [job] = await this.db.select().from(jobs).where(eq(jobs.id, id)); if (!job) return undefined
    const [units, timeline, sourceVersions] = await Promise.all([
      this.db.select().from(items).where(eq(items.jobId, id)).orderBy(asc(items.itemKey)),
      this.db.select().from(events).where(eq(events.jobId, id)).orderBy(desc(events.sequence)).limit(200),
      this.db.select({ documentId: versions.documentId, versionId: versions.id, title: versions.title }).from(versions).innerJoin(items, eq(items.resultRef, versions.id)).where(eq(items.jobId, id)),
    ])
    return KnowledgeJobDetailSchema.parse({ ...summary(job, units), items: units, sourceVersions, events: timeline.reverse().map(event => ({ sequence: event.sequence, type: event.type, summary: event.publicSummary, createdAt: event.createdAt.toISOString() })) })
  }
  async completeParsed(lease: KnowledgeLease, input: KnowledgeIngestInput, text: string) {
    return this.db.transaction(async tx => {
      const job = await lockKnowledgeLease(tx, lease)
      if (job.kind !== 'ingest' || contentFingerprint(KnowledgeIngestInputSchema.parse(job.inputSnapshot)) !== contentFingerprint(input)) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'The parser result does not match the fixed task input.')
      const segmenter = input.parserVersion.endsWith(':knowledge-segments-v1') ? 'knowledge-segments-v1' : input.parserVersion.endsWith(':knowledge-segments-v2') ? 'knowledge-segments-v2' : null
      if (!segmenter) throw knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'The fixed source segmenter version is unavailable.')
      const [base] = await tx.select().from(bases).where(eq(bases.id, input.baseId)).for('share')
      if (!base || base.archivedAt) throw notFound()
      const documentId = input.documentId ?? newId('kd')
      let version = 1, previousHash: string | null = null
      if (input.documentId) {
        const [document] = await tx.select().from(documents).where(eq(documents.id, documentId)).for('update')
        if (!document || document.archivedAt || document.baseId !== input.baseId) throw notFound()
        if (document.revision !== input.expectedRevision) throw conflict(document.revision)
        const [head] = await tx.select().from(versions).where(eq(versions.id, document.headVersionId!))
        version = head!.version + 1; previousHash = head!.originalHash
      } else await tx.insert(documents).values({ id: documentId, baseId: input.baseId, title: input.title })
      const versionId = await insertKnowledgeDocumentVersion(tx, documentId, version, { title: input.title, text, sourceMetadata: input.sourceMetadata }, { objectKey: input.objectKey, originalHash: input.originalHash }, { parserVersion: input.parserVersion, segments: segmentKnowledgeSource(text, 4000, segmenter) })
      await tx.update(documents).set({ headVersionId: versionId, title: input.title, revision: input.expectedRevision === null ? 1 : input.expectedRevision + 1 }).where(eq(documents.id, documentId))
      await audit(tx, { userId: input.actorId, requestId: job.id }, 'document.ingest', 'document', documentId, previousHash, input.originalHash)
      await checkpointKnowledgeItem(tx, lease, 'parse', versionId)
      return versionId
    })
  }
}
