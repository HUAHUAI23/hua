import { z } from 'zod'
import { KnowledgeBatchCandidatesSchema, type KnowledgeBatchCandidateResults, KnowledgeExtractionPreviewQuerySchema, KnowledgeAcceptCandidateSchema, KnowledgeDecideCandidateSchema, KnowledgeEditCandidateSchema, KnowledgeCandidateListQuerySchema, KnowledgeImportListQuerySchema, KnowledgeStartExtractionSchema } from '@mina/contracts/modules/knowledge'
import { KnowledgeCandidateMatchQuerySchema, KnowledgeCandidateUpdateRequestSchema, KnowledgeApplyCandidateUpdateSchema } from '@mina/contracts/modules/knowledge'
import { KnowledgeApplyRestructureSchema, KnowledgeRestructureRequestSchema } from '@mina/contracts/modules/knowledge'
import { HttpError } from '../../lib/http/http-error'
import { toApiValidationIssues } from '../../lib/http/validation'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import { knowledgeError } from './knowledge-error'
import type { KnowledgeExtractionRepository } from './repositories/knowledge-extraction.repository'
import type { KnowledgeCandidatesRepository } from './repositories/knowledge-candidates.repository'

const parse = <S extends z.ZodType>(schema: S, value: unknown): z.output<S> => {
  const result = schema.safeParse(value)
  if (!result.success) throw new HttpError(400, 'VALIDATION_FAILED', { fallbackMessage: 'The extraction request is invalid.', issues: toApiValidationIssues(result.error.issues) })
  return result.data
}
export class KnowledgeExtractionService {
  constructor(private readonly repository: KnowledgeExtractionRepository, private readonly candidateRepository: KnowledgeCandidatesRepository, private readonly wake: () => void = () => {}) {}
  preview(actor: AuthActor, value: unknown) { assertAdmin(actor); return this.repository.preview(parse(KnowledgeExtractionPreviewQuerySchema, value)) }
  async start(actor: AuthActor, value: unknown, requestId: string) { assertAdmin(actor); const result = await this.repository.start(parse(KnowledgeStartExtractionSchema, value), { userId: actor.userId, requestId }); this.wake(); return result }
  list(actor: AuthActor, query: unknown) { assertAdmin(actor); return this.repository.list(parse(KnowledgeImportListQuerySchema, query)) }
  async detail(actor: AuthActor, id: string) { assertAdmin(actor); const result = await this.repository.detail(id); if (!result) throw knowledgeError('KNOWLEDGE_NOT_FOUND', 'Knowledge import was not found.'); return result }
  candidates(actor: AuthActor, id: string, query: unknown) { assertAdmin(actor); return this.repository.candidates(id, parse(KnowledgeCandidateListQuerySchema, query)) }
  async candidate(actor: AuthActor, importId: string, id: string) { assertAdmin(actor); const result = await this.candidateRepository.get(importId, id); if (!result) throw knowledgeError('KNOWLEDGE_NOT_FOUND', 'Import candidate was not found.'); return result }
  candidateMatches(actor: AuthActor, importId: string, id: string, query: unknown) { assertAdmin(actor); return this.candidateRepository.matches(importId, id, parse(KnowledgeCandidateMatchQuerySchema, query).limit) }
  candidateUpdatePreview(actor: AuthActor, importId: string, id: string, value: unknown) { assertAdmin(actor); return this.candidateRepository.updatePreview(importId, id, parse(KnowledgeCandidateUpdateRequestSchema, value)) }
  updateCandidateExisting(actor: AuthActor, importId: string, id: string, value: unknown, requestId: string) { assertAdmin(actor); return this.candidateRepository.updateExisting(importId, id, parse(KnowledgeApplyCandidateUpdateSchema, value), { userId: actor.userId, requestId }) }
  restructurePreview(actor: AuthActor, importId: string, value: unknown) { assertAdmin(actor); return this.candidateRepository.restructurePreview(importId, parse(KnowledgeRestructureRequestSchema, value)) }
  restructureCandidates(actor: AuthActor, importId: string, value: unknown, requestId: string) { assertAdmin(actor); const input = parse(KnowledgeApplyRestructureSchema, value); return this.candidateRepository.restructure(importId, input.request, input.fingerprint, { userId: actor.userId, requestId }) }
  async candidateRestructure(actor: AuthActor, importId: string, id: string) { assertAdmin(actor); const result = await this.candidateRepository.getRestructure(importId, id); if (!result) throw knowledgeError('KNOWLEDGE_NOT_FOUND', 'Candidate curation record was not found.'); return result }
  async batchCandidates(actor: AuthActor, importId: string, value: unknown, requestId: string): Promise<KnowledgeBatchCandidateResults> {
    assertAdmin(actor)
    const input = parse(KnowledgeBatchCandidatesSchema, value), results: KnowledgeBatchCandidateResults['results'] = []
    await this.detail(actor, importId)
    // Each explicitly selected revision has its own transaction. An unrelated
    // conflict must not roll back successes or silently select newer revisions.
    for (const item of input.items) {
      try {
        let updated, classification: { relationCandidateId: string; referenceCandidateId: string } | undefined
        const change = input.change, writeActor = { userId: actor.userId, requestId }
        if (change.kind === 'decision') updated = await this.candidateRepository.decide(importId, item.id, { expectedRevision: item.expectedRevision, decision: change.decision, reason: change.reason }, writeActor)
        else if (change.kind === 'classify') {
          const { kind: _kind, ...fields } = change
          const result = await this.candidateRepository.classify(importId, item.id, { ...fields, expectedRevision: item.expectedRevision }, writeActor)
          updated = result.candidate; classification = { relationCandidateId: result.relationCandidateId, referenceCandidateId: result.referenceCandidateId }
        } else {
          const current = await this.candidate(actor, importId, item.id)
          if (current.revision !== item.expectedRevision) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'This selected candidate changed. Compare it and select its current revision again.')
          if (current.kind !== 'entity' || current.proposal?.kind !== 'entity') throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'This batch operation requires valid entity candidates. Relations are reviewed separately.')
          if (change.kind === 'accept_entities') updated = await this.candidateRepository.accept(importId, item.id, { expectedRevision: item.expectedRevision, expectedGraphRevision: null }, writeActor)
          else {
            const proposal = parse(KnowledgeEditCandidateSchema.shape.proposal, { ...current.proposal, ...(change.entityKind ? { entityKind: change.entityKind } : {}), content: { ...current.proposal.content, applicability: { ...current.proposal.content.applicability, ...(change.stages ? { stages: change.stages } : {}), ...(change.modelIds ? { modelIds: change.modelIds } : {}) } } })
            updated = await this.candidateRepository.edit(importId, item.id, { expectedRevision: item.expectedRevision, proposal, ...(change.primaryBaseId ? { primaryBaseId: change.primaryBaseId } : {}) }, writeActor, false)
          }
        }
        results.push({ candidateId: item.id, expectedRevision: item.expectedRevision, ok: true, revision: updated.revision, issueCount: updated.issues.length, ...classification })
      } catch (error) {
        if (!(error instanceof HttpError)) throw error
        results.push({ candidateId: item.id, expectedRevision: item.expectedRevision, ok: false, code: error.code, message: error.fallbackMessage ?? 'This selected candidate could not be updated.' })
      }
    }
    return { results }
  }
  editCandidate(actor: AuthActor, importId: string, id: string, value: unknown, requestId: string) { assertAdmin(actor); return this.candidateRepository.edit(importId, id, parse(KnowledgeEditCandidateSchema, value), { userId: actor.userId, requestId }) }
  decideCandidate(actor: AuthActor, importId: string, id: string, value: unknown, requestId: string) { assertAdmin(actor); return this.candidateRepository.decide(importId, id, parse(KnowledgeDecideCandidateSchema, value), { userId: actor.userId, requestId }) }
  acceptCandidate(actor: AuthActor, importId: string, id: string, value: unknown, requestId: string) { assertAdmin(actor); return this.candidateRepository.accept(importId, id, parse(KnowledgeAcceptCandidateSchema, value), { userId: actor.userId, requestId }) }
}
