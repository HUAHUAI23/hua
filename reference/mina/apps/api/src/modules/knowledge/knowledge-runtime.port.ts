import type { PromptSource } from '@mina/contracts/modules/market'
import type { KnowledgeNeedPlan, KnowledgeTaskFacts } from '@mina/contracts/modules/knowledge'
import type { KnowledgeLease } from './repositories/knowledge-jobs.repository'

export type KnowledgeRunBinding =
  | { id: string | null; decision: 'off' | 'skipped'; reason: string }
  | { id: string; decision: 'enabled'; releaseId: string; buildId: string; policyVersionId: string }
export interface KnowledgeRunBindingInput {
  assistantRunId: string; accountId: string; actorIsAdmin: boolean
  promptSource: PromptSource; credentialSource: 'system' | 'user'; signal?: AbortSignal
}
export interface KnowledgeContextSnapshot {
  id: string | null; text: string; hash: string; tokenCount: number
  visibility: 'user' | 'platform_restricted'; degradedReason: string | null
  constraints: { entityVersionId: string; instruction: string }[]
}
/** Provided only by the authenticated assistant run; credentials stay in its model factory. */
export interface KnowledgeRunRetrievalModel {
  assistantRunId: string
  accountId: string
  maxInputTokens: number
  timeoutMs: number
  canUseModels(): Promise<boolean>
  embedding(input: { profileVersionId: string; requestKey: string; retrievalId: string; value: string; signal: AbortSignal }): Promise<number[]>
  generate(input: { purpose: 'planning' | 'reranking'; profileVersionId?: string; requestKey: string; retrievalId: string; system: string; prompt: string; signal: AbortSignal }): Promise<string>
}
/** Receipt/accounting failures must not be swallowed by optional retrieval fallback. */
export class KnowledgeRetrievalAccountingError extends Error {
  constructor(cause?: unknown) { super('Knowledge retrieval usage could not be recorded.', { cause }); this.name = 'KnowledgeRetrievalAccountingError' }
}
export interface KnowledgeRuntimePort {
  /** Includes the pinned optional planning/reranking model deadlines. */
  retrievalTimeoutMs?(binding: KnowledgeRunBinding): Promise<number>
  /** Rechecked immediately before every external generation/repair, including cache reuse. */
  assertUsable?(binding: KnowledgeRunBinding): Promise<void>
  bindRun(input: KnowledgeRunBindingInput): Promise<KnowledgeRunBinding>
  prepareBatch(input: { binding: KnowledgeRunBinding; facts: KnowledgeTaskFacts[]; signal?: AbortSignal }): Promise<KnowledgeNeedPlan[]>
  resolveTarget(input: { binding: KnowledgeRunBinding; facts: KnowledgeTaskFacts; plan: KnowledgeNeedPlan; availableTokens: number; attempt: number; signal?: AbortSignal; lease?: KnowledgeLease; modelRequestKey?: string; runModel?: KnowledgeRunRetrievalModel }): Promise<KnowledgeContextSnapshot>
}
