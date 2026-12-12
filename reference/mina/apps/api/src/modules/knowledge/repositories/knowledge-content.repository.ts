import type { z } from 'zod'
import type {
  KnowledgeEntityMergeRequest, KnowledgeEntityMergePreview, KnowledgeApplyEntityMerge, KnowledgeEntityMergeResult,
  ConfirmKnowledgeArchiveSchema, CreateKnowledgeBaseSchema, CreateKnowledgeDocumentSchema, CreateKnowledgeDocumentVersionSchema,
  CreateKnowledgeEntitySchema, CreateKnowledgeEntityVersionSchema, KnowledgeBase, KnowledgeBaseDetail, KnowledgeDocument,
  KnowledgeDocumentVersion, KnowledgeDocumentDetail, KnowledgeEntityDetail, KnowledgeEntityListQuerySchema, KnowledgeEntitySummary, KnowledgeEntityVersion,
  KnowledgeImpact, KnowledgeListQuerySchema, KnowledgeOverview, KnowledgePage, KnowledgeReviewSchema, KnowledgeSubmitReviewSchema, UpdateKnowledgeBaseSchema,
} from '@mina/contracts/modules/knowledge'

export interface KnowledgeWriteActor { userId: string; requestId: string }
export type KnowledgeListQuery = z.infer<typeof KnowledgeListQuerySchema>
export type KnowledgeEntityListQuery = z.infer<typeof KnowledgeEntityListQuerySchema>
export type KnowledgeArchiveInput = z.infer<typeof ConfirmKnowledgeArchiveSchema>
export interface KnowledgeContentRepository {
  mergePreview(input: KnowledgeEntityMergeRequest): Promise<KnowledgeEntityMergePreview>
  merge(input: KnowledgeApplyEntityMerge, actor: KnowledgeWriteActor): Promise<KnowledgeEntityMergeResult>
  overview(): Promise<KnowledgeOverview>
  listBases(query: KnowledgeListQuery): Promise<KnowledgePage<KnowledgeBase>>
  getBase(id: string): Promise<KnowledgeBaseDetail | undefined>
  createBase(input: z.infer<typeof CreateKnowledgeBaseSchema>, actor: KnowledgeWriteActor): Promise<KnowledgeBaseDetail>
  updateBase(id: string, input: z.infer<typeof UpdateKnowledgeBaseSchema>, actor: KnowledgeWriteActor): Promise<KnowledgeBaseDetail>
  baseImpact(id: string): Promise<KnowledgeImpact>
  archiveBase(id: string, input: KnowledgeArchiveInput, actor: KnowledgeWriteActor): Promise<void>
  listEntities(query: KnowledgeEntityListQuery): Promise<KnowledgePage<KnowledgeEntitySummary>>
  getEntity(id: string): Promise<KnowledgeEntityDetail | undefined>
  getEntityVersion(id: string, versionId: string): Promise<KnowledgeEntityVersion | undefined>
  createEntity(input: z.infer<typeof CreateKnowledgeEntitySchema>, actor: KnowledgeWriteActor): Promise<KnowledgeEntityDetail>
  createEntityVersion(id: string, input: z.infer<typeof CreateKnowledgeEntityVersionSchema>, actor: KnowledgeWriteActor): Promise<KnowledgeEntityDetail>
  entityImpact(id: string): Promise<KnowledgeImpact>
  archiveEntity(id: string, input: KnowledgeArchiveInput, actor: KnowledgeWriteActor): Promise<void>
  submitReview(id: string, input: z.infer<typeof KnowledgeSubmitReviewSchema>, actor: KnowledgeWriteActor): Promise<void>
  review(input: z.infer<typeof KnowledgeReviewSchema>, actor: KnowledgeWriteActor): Promise<void>
  listDocuments(query: KnowledgeListQuery & { base?: string | undefined }): Promise<KnowledgePage<KnowledgeDocument>>
  getDocument(id: string): Promise<KnowledgeDocumentDetail | undefined>
  getDocumentVersion(id: string, versionId: string): Promise<KnowledgeDocumentVersion | undefined>
  documentObjectKey(id: string, versionId: string): Promise<string | undefined>
  isDocumentObjectReferenced(key: string): Promise<boolean>
  createDocument(input: z.infer<typeof CreateKnowledgeDocumentSchema>, stored: { objectKey: string; originalHash: string }, actor: KnowledgeWriteActor): Promise<KnowledgeDocumentVersion>
  createDocumentVersion(id: string, input: z.infer<typeof CreateKnowledgeDocumentVersionSchema>, stored: { objectKey: string; originalHash: string }, actor: KnowledgeWriteActor): Promise<KnowledgeDocumentVersion>
}
