import { knowledgeModelRequestKey } from '../domain/model-request-key'
import { knowledgeEvaluationMetrics } from '../domain/evaluation-metrics'
import { z } from 'zod'
import { KnowledgeEvaluateRequestSchema, KnowledgeHashSchema, KnowledgeIdSchema } from '@mina/contracts/modules/knowledge'
import { runKnowledgeLab } from '../knowledge-lab.service'
import type { KnowledgeRuntimePort } from '../knowledge-runtime.port'
import type { KnowledgeLabRepository } from '../repositories/knowledge-lab.repository'
import type { ClaimedKnowledgeJob, KnowledgeJobsRepository } from '../repositories/knowledge-jobs.repository'
import { KnowledgeJobFailure, type KnowledgeJobHandler } from './knowledge-worker'
const inputSchema = KnowledgeEvaluateRequestSchema.extend({ format: z.literal('knowledge-evaluate-v1'), runId: KnowledgeIdSchema, profileVersionId: KnowledgeIdSchema.nullable().optional(), planningProfileVersionId: KnowledgeIdSchema.nullable(), rerankingProfileVersionId: KnowledgeIdSchema.nullable(), actorId: z.string().min(1), suiteHash: KnowledgeHashSchema })
export class EvaluateKnowledge implements KnowledgeJobHandler {
  constructor(private readonly jobs: KnowledgeJobsRepository, private readonly repository: KnowledgeLabRepository, private readonly runtime: KnowledgeRuntimePort) {}
  async run(claim: ClaimedKnowledgeJob, signal: AbortSignal) {
    const parsed = inputSchema.safeParse(claim.job.inputSnapshot)
    if (!parsed.success) throw new KnowledgeJobFailure('KNOWLEDGE_INVALID_JOB_INPUT')
    const input = parsed.data, cases = await this.repository.caseVersions(input.caseVersionIds)
    for (const example of cases) {
      signal.throwIfAborted()
      const item = await this.jobs.startItem(claim.lease, example.versionId); if (!item) continue
      if (item.inputHash !== example.contentHash) throw new KnowledgeJobFailure('KNOWLEDGE_SOURCE_HASH_MISMATCH')
      try {
        const result = await runKnowledgeLab(this.repository, this.runtime, { releaseId: input.releaseId, buildId: input.buildId, facts: example.content.facts, availableTokens: input.availableTokens }, { userId: input.actorId, requestId: `${claim.job.id}:${example.versionId}` }, signal, claim.lease, knowledgeModelRequestKey('evaluate', claim.job.id, example.versionId, item.callGeneration), { planningProfileVersionId: input.planningProfileVersionId, rerankingProfileVersionId: input.rerankingProfileVersionId })
        await this.repository.checkpoint(claim.lease, input.runId, example.versionId, { labId: result.id, ...knowledgeEvaluationMetrics(result.items, example.content), degraded: Boolean(result.snapshot.degradedReason) })
      } catch (error) {
        signal.throwIfAborted()
        await this.jobs.failItem(claim.lease, example.versionId, 'KNOWLEDGE_EVALUATION_FAILED')
      }
    }
    if (await this.jobs.startItem(claim.lease, 'finalize')) await this.repository.finalize(claim.lease, input.runId)
  }
}
