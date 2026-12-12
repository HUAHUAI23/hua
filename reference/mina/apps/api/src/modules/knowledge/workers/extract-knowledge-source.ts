import { ZodError } from 'zod'
import { HttpError } from '../../../lib/http/http-error'
import { extractionSystem, extractionPrompt, extractionPromptHash } from '../domain/extraction-plan'
import { knowledgeModelRequestKey } from '../domain/model-request-key'
import type { KnowledgePlatformModel } from '../providers/platform-knowledge-model'
import { KnowledgeExtractionInputSchema, type KnowledgeExtractionRepository } from '../repositories/knowledge-extraction.repository'
import type { ClaimedKnowledgeJob, KnowledgeJobsRepository } from '../repositories/knowledge-jobs.repository'
import { KnowledgeJobFailure, type KnowledgeJobHandler } from './knowledge-worker'

export class ExtractKnowledgeSource implements KnowledgeJobHandler {
  constructor(private readonly jobs: KnowledgeJobsRepository, private readonly repository: KnowledgeExtractionRepository, private readonly model: KnowledgePlatformModel) {}
  async run(claim: ClaimedKnowledgeJob, signal: AbortSignal) {
    signal.throwIfAborted()
    const parsed = KnowledgeExtractionInputSchema.safeParse(claim.job.inputSnapshot)
    if (!parsed.success) throw new KnowledgeJobFailure('KNOWLEDGE_INVALID_JOB_INPUT')
    const input = parsed.data, spans = await this.repository.source(input)
    for (const window of input.windows) {
      signal.throwIfAborted()
      const item = await this.jobs.startItem(claim.lease, window.key)
      if (!item) continue
      const prompt = extractionPrompt(input.source, spans, window, input)
      if (extractionPromptHash(prompt, input.extractorVersion) !== window.promptHash || item.inputHash !== window.promptHash) throw new KnowledgeJobFailure('KNOWLEDGE_SOURCE_HASH_MISMATCH')
      try {
        const response = await this.model.generate({ purpose: 'extraction', profileVersionId: input.profileVersionId, requestKey: knowledgeModelRequestKey('extract', claim.job.id, window.key, item.callGeneration), lease: claim.lease, signal, system: extractionSystem(input.extractorVersion), prompt })
        signal.throwIfAborted()
        let value: unknown
        try { value = JSON.parse(response) } catch { throw new KnowledgeJobFailure('KNOWLEDGE_EXTRACTION_RESPONSE_INVALID') }
        await this.repository.completeWindow(claim.lease, input, window.key, value)
      } catch (error) {
        signal.throwIfAborted()
        // Invalid envelopes remain failed units. Continue with independent source
        // windows; retries preserve all committed candidates and call receipts.
        if (error instanceof ZodError || error instanceof KnowledgeJobFailure && error.code === 'KNOWLEDGE_EXTRACTION_RESPONSE_INVALID') {
          await this.jobs.failItem(claim.lease, window.key, 'KNOWLEDGE_EXTRACTION_RESPONSE_INVALID'); continue
        }
        if (error instanceof HttpError) throw new KnowledgeJobFailure(error.code)
        throw error
      }
    }
  }
}
