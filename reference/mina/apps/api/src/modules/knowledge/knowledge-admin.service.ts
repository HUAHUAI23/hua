import { z } from 'zod'
import {
  KnowledgeEntityMergeRequestSchema, KnowledgeApplyEntityMergeSchema,
  ConfirmKnowledgeArchiveSchema, CreateKnowledgeBaseSchema, CreateKnowledgeDocumentSchema, CreateKnowledgeDocumentVersionSchema,
  CreateKnowledgeEntitySchema, CreateKnowledgeEntityVersionSchema, KnowledgeBatchReviewSchema, KnowledgeEntityListQuerySchema,
  KnowledgeListQuerySchema, KnowledgeReviewSchema, KnowledgeSubmitReviewSchema, UpdateKnowledgeBaseSchema,
  type KnowledgeEntityContent,
} from '@mina/contracts/modules/knowledge'
import { assertAdmin } from '../accounts/authorization'
import type { AuthActor } from '../accounts/auth-context'
import { HttpError } from '../../lib/http/http-error'
import { toApiValidationIssues } from '../../lib/http/validation'
import { knowledgeError } from './knowledge-error'
import type { KnowledgeContentRepository, KnowledgeWriteActor } from './repositories/knowledge-content.repository'
import type { KnowledgeDocumentStore } from './providers/knowledge-document.port'

const parse = <T extends z.ZodType>(schema: T, input: unknown): z.output<T> => {
  const result = schema.safeParse(input)
  if (!result.success) throw new HttpError(400, 'VALIDATION_FAILED', { fallbackMessage: 'The request is invalid.', issues: toApiValidationIssues(result.error.issues) })
  return result.data
}
const found = <T>(value: T | undefined): T => { if (value === undefined) throw knowledgeError('KNOWLEDGE_NOT_FOUND', 'Knowledge item was not found.'); return value }
const writeActor = (actor: AuthActor, requestId: string): KnowledgeWriteActor => ({ userId: actor.userId, requestId })
const normalized = (content: KnowledgeEntityContent): KnowledgeEntityContent => ({ ...content,
  projections: [...content.projections].sort((a, b) => `${a.stage}:${a.slot}`.localeCompare(`${b.stage}:${b.slot}`)),
  sources: [...content.sources].sort((a, b) => `${a.spanId}:${a.role}`.localeCompare(`${b.spanId}:${b.role}`)),
})

export class KnowledgeAdminService {
  constructor(private readonly repository: KnowledgeContentRepository, private readonly documentStore: KnowledgeDocumentStore) {}
  private async discardUnreferenced(key: string) {
    // A connection loss may happen after COMMIT. Keep the object if database
    // ownership cannot be verified; the retained staging sweep can retry later.
    try { if (!await this.repository.isDocumentObjectReferenced(key)) await this.documentStore.discard(key) } catch { /* Retain uncertain objects. */ }
  }
  mergePreview(actor: AuthActor, input: unknown) { assertAdmin(actor); return this.repository.mergePreview(parse(KnowledgeEntityMergeRequestSchema, input)) }
  merge(actor: AuthActor, input: unknown, requestId: string) { assertAdmin(actor); return this.repository.merge(parse(KnowledgeApplyEntityMergeSchema, input), writeActor(actor, requestId)) }
  overview(actor: AuthActor) { assertAdmin(actor); return this.repository.overview() }
  listBases(actor: AuthActor, query: unknown) { assertAdmin(actor); return this.repository.listBases(parse(KnowledgeListQuerySchema, query)) }
  async getBase(actor: AuthActor, id: string) { assertAdmin(actor); return found(await this.repository.getBase(id)) }
  createBase(actor: AuthActor, input: unknown, requestId: string) { assertAdmin(actor); return this.repository.createBase(parse(CreateKnowledgeBaseSchema, input), writeActor(actor, requestId)) }
  updateBase(actor: AuthActor, id: string, input: unknown, requestId: string) { assertAdmin(actor); return this.repository.updateBase(id, parse(UpdateKnowledgeBaseSchema, input), writeActor(actor, requestId)) }
  baseImpact(actor: AuthActor, id: string) { assertAdmin(actor); return this.repository.baseImpact(id) }
  archiveBase(actor: AuthActor, id: string, input: unknown, requestId: string) { assertAdmin(actor); return this.repository.archiveBase(id, parse(ConfirmKnowledgeArchiveSchema, input), writeActor(actor, requestId)) }
  listEntities(actor: AuthActor, query: unknown) { assertAdmin(actor); return this.repository.listEntities(parse(KnowledgeEntityListQuerySchema, query)) }
  async getEntity(actor: AuthActor, id: string) { assertAdmin(actor); return found(await this.repository.getEntity(id)) }
  async getEntityVersion(actor: AuthActor, id: string, versionId: string) { assertAdmin(actor); return found(await this.repository.getEntityVersion(id, versionId)) }
  createEntity(actor: AuthActor, input: unknown, requestId: string) {
    assertAdmin(actor); const parsed = parse(CreateKnowledgeEntitySchema, input)
    return this.repository.createEntity({ ...parsed, content: normalized(parsed.content) }, writeActor(actor, requestId))
  }
  createEntityVersion(actor: AuthActor, id: string, input: unknown, requestId: string) {
    assertAdmin(actor); const parsed = parse(CreateKnowledgeEntityVersionSchema, input)
    return this.repository.createEntityVersion(id, { ...parsed, content: normalized(parsed.content) }, writeActor(actor, requestId))
  }
  entityImpact(actor: AuthActor, id: string) { assertAdmin(actor); return this.repository.entityImpact(id) }
  archiveEntity(actor: AuthActor, id: string, input: unknown, requestId: string) { assertAdmin(actor); return this.repository.archiveEntity(id, parse(ConfirmKnowledgeArchiveSchema, input), writeActor(actor, requestId)) }
  submitReview(actor: AuthActor, id: string, input: unknown, requestId: string) { assertAdmin(actor); return this.repository.submitReview(id, parse(KnowledgeSubmitReviewSchema, input), writeActor(actor, requestId)) }
  review(actor: AuthActor, input: unknown, requestId: string) { assertAdmin(actor); return this.repository.review(parse(KnowledgeReviewSchema, input), writeActor(actor, requestId)) }
  async batchReview(actor: AuthActor, input: unknown, requestId: string) {
    assertAdmin(actor); const parsed = parse(KnowledgeBatchReviewSchema, input)
    const results: { target: z.infer<typeof KnowledgeReviewSchema>['target']; ok: boolean; code?: string; message?: string }[] = []
    for (const [index, review] of parsed.reviews.entries()) {
      try { await this.repository.review(review, writeActor(actor, `${requestId}:${index}`)); results.push({ target: review.target, ok: true }) }
      catch (error) { if (!(error instanceof HttpError)) throw error; results.push({ target: review.target, ok: false, code: error.code, message: error.fallbackMessage }) }
    }
    return { results }
  }
  listDocuments(actor: AuthActor, query: unknown) { assertAdmin(actor); return this.repository.listDocuments(parse(KnowledgeListQuerySchema.extend({ base: z.string().max(160).optional() }), query)) }
  async getDocumentVersion(actor: AuthActor, id: string, versionId: string) { assertAdmin(actor); return found(await this.repository.getDocumentVersion(id, versionId)) }
  async getDocument(actor: AuthActor, id: string) { assertAdmin(actor); return found(await this.repository.getDocument(id)) }
  async readDocument(actor: AuthActor, id: string, versionId: string) {
    assertAdmin(actor)
    const key = found(await this.repository.documentObjectKey(id, versionId)), extension = /\.(pdf|docx?|txt|md)$/i.exec(key)?.[1]?.toLowerCase() ?? 'txt'
    return { ...await this.documentStore.read(key), filename: `knowledge-source.${extension}` }
  }
  async createDocument(actor: AuthActor, input: unknown, requestId: string) {
    assertAdmin(actor); const parsed = parse(CreateKnowledgeDocumentSchema, input)
    const base = found(await this.repository.getBase(parsed.baseId))
    if (base.archivedAt) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'This base is archived.')
    const stored = await this.documentStore.storeText(parsed.text)
    try { return await this.repository.createDocument(parsed, stored, writeActor(actor, requestId)) }
    catch (error) { await this.discardUnreferenced(stored.objectKey); throw error }
  }
  async createDocumentVersion(actor: AuthActor, id: string, input: unknown, requestId: string) {
    assertAdmin(actor); const parsed = parse(CreateKnowledgeDocumentVersionSchema, input)
    const stored = await this.documentStore.storeText(parsed.text)
    try {
      const result = await this.repository.createDocumentVersion(id, parsed, stored, writeActor(actor, requestId))
      if (await this.repository.documentObjectKey(id, result.id) !== stored.objectKey) await this.documentStore.discard(stored.objectKey)
      return result
    } catch (error) { await this.discardUnreferenced(stored.objectKey); throw error }
  }
}
