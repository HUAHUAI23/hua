import type { KnowledgePage, KnowledgeReconcileCost, KnowledgeUsageCall, KnowledgeUsageListQuery, KnowledgeUsageSummary } from '@mina/contracts/modules/knowledge'
import type { KnowledgeWriteActor } from './knowledge-content.repository'

export interface KnowledgeUsageRepository {
  list(query: KnowledgeUsageListQuery): Promise<KnowledgePage<KnowledgeUsageCall>>
  get(id: string): Promise<KnowledgeUsageCall | undefined>
  summary(): Promise<Omit<KnowledgeUsageSummary, 'dailyBudgetUsd' | 'jobBudgetUsd'>>
  reconcile(id: string, input: KnowledgeReconcileCost, actor: KnowledgeWriteActor): Promise<KnowledgeUsageCall>
}
