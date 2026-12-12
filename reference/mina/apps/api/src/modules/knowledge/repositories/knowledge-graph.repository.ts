import type { z } from 'zod'
import type { CreateKnowledgeRelationSchema, CreateKnowledgeRelationVersionSchema, KnowledgeGraphEdge, KnowledgeGraphNode, KnowledgeGraphView, KnowledgeGraphViewContentSchema, KnowledgePage, KnowledgeRelationArchiveSchema, KnowledgeRelationDetail, KnowledgeRelationImpact, KnowledgeRelationListQuerySchema, KnowledgeRelationSummary, KnowledgeRelationValidation, KnowledgeRelationVersion, UpdateKnowledgeGraphViewSchema } from '@mina/contracts/modules/knowledge'
import type { GraphRelation } from '../domain/graph-rules'
import type { KnowledgeWriteActor } from './knowledge-content.repository'

export interface KnowledgeGraphSnapshot { graphRevision: number; nodes: KnowledgeGraphNode[]; edges: KnowledgeGraphEdge[]; relations: GraphRelation[] }
export interface KnowledgeGraphRepository {
  snapshot(releaseId?: string): Promise<KnowledgeGraphSnapshot>
  list(query: z.infer<typeof KnowledgeRelationListQuerySchema>): Promise<KnowledgePage<KnowledgeRelationSummary>>
  get(id: string): Promise<KnowledgeRelationDetail | undefined>
  version(id: string, versionId: string): Promise<KnowledgeRelationVersion | undefined>
  validate(input: z.infer<typeof CreateKnowledgeRelationSchema>, relationId?: string): Promise<KnowledgeRelationValidation>
  create(input: z.infer<typeof CreateKnowledgeRelationSchema>, actor: KnowledgeWriteActor): Promise<KnowledgeRelationDetail>
  update(id: string, input: z.infer<typeof CreateKnowledgeRelationVersionSchema>, actor: KnowledgeWriteActor): Promise<KnowledgeRelationDetail>
  impact(id: string): Promise<KnowledgeRelationImpact>
  archive(id: string, input: z.infer<typeof KnowledgeRelationArchiveSchema>, actor: KnowledgeWriteActor): Promise<void>
  rebase(id: string): Promise<{ relation: KnowledgeRelationDetail; proposed: z.infer<typeof CreateKnowledgeRelationVersionSchema>; validation: KnowledgeRelationValidation }>
  listViews(adminId: string): Promise<KnowledgeGraphView[]>
  createView(input: z.infer<typeof KnowledgeGraphViewContentSchema>, actor: KnowledgeWriteActor): Promise<KnowledgeGraphView>
  updateView(id: string, input: z.infer<typeof UpdateKnowledgeGraphViewSchema>, actor: KnowledgeWriteActor): Promise<KnowledgeGraphView>
  deleteView(id: string, revision: number, adminId: string): Promise<void>
}
