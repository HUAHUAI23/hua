import { createHash } from 'node:crypto'
import { extractDocumentText } from '../../../lib/documents/extract-document-text'
import { HttpError } from '../../../lib/http/http-error'
import type { KnowledgeDocumentStore } from '../providers/knowledge-document.port'
import { KnowledgeIngestInputSchema, type KnowledgeIngestionRepository } from '../repositories/knowledge-ingestion.repository'
import type { ClaimedKnowledgeJob, KnowledgeJobsRepository } from '../repositories/knowledge-jobs.repository'
import { KnowledgeJobFailure, type KnowledgeJobHandler } from './knowledge-worker'

export class IngestKnowledgeSource implements KnowledgeJobHandler {
  constructor(private readonly jobs: KnowledgeJobsRepository, private readonly repository: KnowledgeIngestionRepository, private readonly store: KnowledgeDocumentStore) {}
  async run(claim: ClaimedKnowledgeJob, signal: AbortSignal) {
    signal.throwIfAborted()
    const input = KnowledgeIngestInputSchema.safeParse(claim.job.inputSnapshot)
    if (!input.success) throw new KnowledgeJobFailure('KNOWLEDGE_INVALID_JOB_INPUT')
    const item = await this.jobs.startItem(claim.lease, 'parse'); if (!item) return
    try {
      const original = await this.store.read(input.data.objectKey)
      signal.throwIfAborted()
      if (createHash('sha256').update(original.body).digest('hex') !== input.data.originalHash) throw new KnowledgeJobFailure('KNOWLEDGE_SOURCE_HASH_MISMATCH')
      const parsed = await extractDocumentText(original.body, input.data.name, input.data.mimeType)
      signal.throwIfAborted()
      await this.repository.completeParsed(claim.lease, input.data, parsed.text)
    } catch (error) { if (error instanceof HttpError) throw new KnowledgeJobFailure(error.code); throw error }
  }
}
