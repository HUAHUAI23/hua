import { HttpError } from '../../../lib/http/http-error'
import { knowledgeModelRequestKey } from '../domain/model-request-key'
import type { KnowledgePlatformModel } from '../providers/platform-knowledge-model'
import { KnowledgeIndexInputSchema, type KnowledgeIndexRepository } from '../repositories/knowledge-index.repository'
import type { ClaimedKnowledgeJob, KnowledgeJobsRepository } from '../repositories/knowledge-jobs.repository'
import { KnowledgeJobFailure, type KnowledgeJobHandler } from './knowledge-worker'

export class BuildKnowledgeIndex implements KnowledgeJobHandler {
  constructor(private readonly jobs: KnowledgeJobsRepository, private readonly repository: KnowledgeIndexRepository, private readonly model: KnowledgePlatformModel) {}
  async run(claim: ClaimedKnowledgeJob, signal: AbortSignal) {
    const parsed = KnowledgeIndexInputSchema.safeParse(claim.job.inputSnapshot)
    if (!parsed.success) throw new KnowledgeJobFailure('KNOWLEDGE_INVALID_JOB_INPUT')
    const input = parsed.data, material = await this.repository.begin(claim.lease, input)
    for (const unit of material.units) {
      signal.throwIfAborted()
      const item = await this.jobs.startItem(claim.lease, unit.id)
      if (!item) continue
      if (item.inputHash !== unit.projectionHash) throw new KnowledgeJobFailure('KNOWLEDGE_SOURCE_HASH_MISMATCH')
      try {
        const cached = await this.repository.cached(input, unit.inputHash)
        const vector = cached ?? (material.profileVersionId ? await this.model.embedding({ profileVersionId: material.profileVersionId, requestKey: knowledgeModelRequestKey('index', claim.job.id, unit.id, item.callGeneration), lease: claim.lease, signal, value: unit.searchText }) : null)
        signal.throwIfAborted()
        await this.repository.complete(claim.lease, input, unit, vector, Boolean(cached))
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof HttpError && error.code === 'KNOWLEDGE_LEASE_LOST') throw error
        await this.jobs.failItem(claim.lease, unit.id, error instanceof HttpError ? error.code : 'KNOWLEDGE_INDEX_UNIT_FAILED')
      }
    }
    signal.throwIfAborted()
    if (await this.jobs.startItem(claim.lease, 'finalize')) await this.repository.finalize(claim.lease, input)
  }
}
