import type { KnowledgeEvaluateRequest, KnowledgeEvaluationCase, KnowledgeEvaluationRun, KnowledgeLabRequest, KnowledgeLabResult, KnowledgePage, KnowledgeSaveEvaluationCase } from '@mina/contracts/modules/knowledge'
import type { KnowledgeRunBinding } from '../knowledge-runtime.port'
import type { KnowledgeWriteActor } from './knowledge-content.repository'
import type { KnowledgeLease } from './knowledge-jobs.repository'
import type { KnowledgeRetrievalProfiles } from './knowledge-retrieval-models'
export interface KnowledgeLabRepository {
  createLab(input: KnowledgeLabRequest, actor: KnowledgeWriteActor, profiles?: KnowledgeRetrievalProfiles): Promise<{ id: string; binding: KnowledgeRunBinding }>
  completeLab(id: string): Promise<KnowledgeLabResult>
  getLab(id: string): Promise<KnowledgeLabResult>
  saveCase(id: string | null, input: KnowledgeSaveEvaluationCase, actor: KnowledgeWriteActor): Promise<KnowledgeEvaluationCase>
  cases(query: { page: number; pageSize: number }): Promise<KnowledgePage<KnowledgeEvaluationCase>>
  queue(input: KnowledgeEvaluateRequest, actor: KnowledgeWriteActor): Promise<KnowledgeEvaluationRun>
  getRun(id: string): Promise<KnowledgeEvaluationRun>
  runs(query: { page: number; pageSize: number }): Promise<KnowledgePage<KnowledgeEvaluationRun>>
  caseVersions(ids: string[]): Promise<KnowledgeEvaluationCase[]>
  checkpoint(lease: KnowledgeLease, runId: string, versionId: string, result: { labId: string; selected: string[]; missing: string[]; forbidden: string[]; recall: number; recallAt20: number; degraded: boolean }): Promise<void>
  finalize(lease: KnowledgeLease, runId: string): Promise<void>
}
