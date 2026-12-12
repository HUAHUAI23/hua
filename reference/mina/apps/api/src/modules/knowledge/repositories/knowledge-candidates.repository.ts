import type { z } from 'zod'
import type { KnowledgeAcceptCandidateSchema, KnowledgeDecideCandidateSchema, KnowledgeEditCandidateSchema, KnowledgeImportCandidate, KnowledgeCandidateMatches, KnowledgeCandidateUpdateRequest, KnowledgeCandidateUpdatePreview, KnowledgeApplyCandidateUpdate } from '@mina/contracts/modules/knowledge'
import type { KnowledgeWriteActor } from './knowledge-content.repository'
import type { KnowledgeRestructureRequest, KnowledgeRestructurePreview, KnowledgeRestructureResult } from '@mina/contracts/modules/knowledge'
import type { KnowledgeClassifyCandidate, KnowledgeClassifyCandidateResult } from '@mina/contracts/modules/knowledge'

export interface KnowledgeCandidatesRepository {
  get(importId: string, id: string): Promise<KnowledgeImportCandidate | undefined>
  classify(importId: string, id: string, input: KnowledgeClassifyCandidate, actor: KnowledgeWriteActor): Promise<KnowledgeClassifyCandidateResult>
  matches(importId: string, id: string, limit: number): Promise<KnowledgeCandidateMatches>
  updatePreview(importId: string, id: string, input: KnowledgeCandidateUpdateRequest): Promise<KnowledgeCandidateUpdatePreview>
  updateExisting(importId: string, id: string, input: KnowledgeApplyCandidateUpdate, actor: KnowledgeWriteActor): Promise<KnowledgeImportCandidate>
  restructurePreview(importId: string, input: KnowledgeRestructureRequest): Promise<KnowledgeRestructurePreview>
  restructure(importId: string, input: KnowledgeRestructureRequest, fingerprint: string, actor: KnowledgeWriteActor): Promise<KnowledgeRestructureResult>
  getRestructure(importId: string, id: string): Promise<KnowledgeRestructureResult | undefined>
  edit(importId: string, id: string, input: z.infer<typeof KnowledgeEditCandidateSchema>, actor: KnowledgeWriteActor, evidenceReviewed?: boolean): Promise<KnowledgeImportCandidate>
  decide(importId: string, id: string, input: z.infer<typeof KnowledgeDecideCandidateSchema>, actor: KnowledgeWriteActor): Promise<KnowledgeImportCandidate>
  accept(importId: string, id: string, input: z.infer<typeof KnowledgeAcceptCandidateSchema>, actor: KnowledgeWriteActor): Promise<KnowledgeImportCandidate>
}
