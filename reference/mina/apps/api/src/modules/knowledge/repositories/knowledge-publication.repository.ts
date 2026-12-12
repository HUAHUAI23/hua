import type { z } from 'zod'
import type { ActivateKnowledgeReleaseSchema, CreateKnowledgeRelease, KnowledgeActivePointer, KnowledgeBuildRequest, KnowledgePage, KnowledgeReleaseDetail, KnowledgeReleaseRevoke, KnowledgeReleaseSummary, KnowledgeRuntimeState, KnowledgeRuntimeUpdate } from '@mina/contracts/modules/knowledge'
import type { KnowledgeWriteActor } from './knowledge-content.repository'
export interface KnowledgePublicationRepository {
  health(): Promise<import('@mina/contracts/modules/knowledge').KnowledgeHealth>
  list(query: { page: number; pageSize: number }): Promise<KnowledgePage<KnowledgeReleaseSummary>>
  get(id: string): Promise<KnowledgeReleaseDetail>
  create(input: CreateKnowledgeRelease, actor: KnowledgeWriteActor): Promise<KnowledgeReleaseDetail>
  build(id: string, input: KnowledgeBuildRequest, actor: KnowledgeWriteActor): Promise<KnowledgeReleaseDetail>
  active(): Promise<KnowledgeActivePointer>
  proposal(): Promise<Omit<import('@mina/contracts/modules/knowledge').KnowledgeReleaseProposal, 'serverRuntimeEnabled'>>
  activate(id: string, input: z.infer<typeof ActivateKnowledgeReleaseSchema>, actor: KnowledgeWriteActor, rollback: boolean): Promise<KnowledgeActivePointer>
  revoke(id: string, input: KnowledgeReleaseRevoke, actor: KnowledgeWriteActor): Promise<KnowledgeReleaseDetail>
  settings(): Promise<KnowledgeRuntimeState>
  updateSettings(input: KnowledgeRuntimeUpdate, actor: KnowledgeWriteActor): Promise<KnowledgeRuntimeState>
}
