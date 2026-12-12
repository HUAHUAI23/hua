import type { KnowledgeNeedPlan, KnowledgePolicy, KnowledgeTaskFacts } from '@mina/contracts/modules/knowledge'
import type { KnowledgeContextSnapshot, KnowledgeRunBinding, KnowledgeRunBindingInput } from '../knowledge-runtime.port'
import type { RetrievalCatalog, RetrievalResult } from '../domain/retrieval'
export type KnowledgeRetrievalModel = { source?: 'platform'; profileVersionId: string; timeoutMs: number; maxInputTokens: number }
  | { source: 'user'; assistantRunId: string; accountId: string; timeoutMs: number; maxInputTokens: number }
export interface KnowledgeRuntimeMaterial { run?: { assistantRunId: string; accountId: string }; catalog: RetrievalCatalog; policy: KnowledgePolicy; policyHash: string; profileVersionId: string | null; spaceId: string | null; dimensions: number | null; planning: KnowledgeRetrievalModel | null; reranking: KnowledgeRetrievalModel | null }
export interface KnowledgeRuntimeRepository {
  bind(input: KnowledgeRunBindingInput, enabled: boolean): Promise<KnowledgeRunBinding>
  material(binding: KnowledgeRunBinding): Promise<KnowledgeRuntimeMaterial>
  stageEnabled(binding: KnowledgeRunBinding, stage: KnowledgeTaskFacts['stage']): Promise<boolean>
  assertUsable(binding: KnowledgeRunBinding): Promise<void>
  start(binding: KnowledgeRunBinding, facts: KnowledgeTaskFacts, plan: KnowledgeNeedPlan, inputHash: string): Promise<{ id: string; created: boolean; snapshot?: KnowledgeContextSnapshot }>
  snapshot(retrievalId: string): Promise<KnowledgeContextSnapshot | undefined>
  failAccounting(retrievalId: string, binding: KnowledgeRunBinding): Promise<void>
  vectors(binding: KnowledgeRunBinding, projectionIds: string[], vector: number[], limit: number): Promise<Map<string, number>>
  finish(retrievalId: string, binding: KnowledgeRunBinding, result: RetrievalResult, policyHash: string, timings: Record<string, number>, degradedReason: string | null): Promise<KnowledgeContextSnapshot>
}
