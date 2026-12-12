import { z } from 'zod'
import { createHash } from 'node:crypto'
import { KnowledgeJobListQuerySchema, KnowledgeRetryJobSchema, KnowledgeUploadMetadataSchema, KnowledgeUploadPreviewQuerySchema } from '@mina/contracts/modules/knowledge'
import { DOCUMENT_MAX_BYTES, documentTextParserKey } from '@mina/contracts/modules/media/document-text'
import { HttpError } from '../../lib/http/http-error'
import { toApiValidationIssues } from '../../lib/http/validation'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import { contentFingerprint } from './domain/content-fingerprint'
import { KNOWLEDGE_SEGMENTER_VERSION } from './domain/segment-source'
import { knowledgeError } from './knowledge-error'
import type { KnowledgeContentRepository } from './repositories/knowledge-content.repository'
import type { KnowledgeJobsRepository } from './repositories/knowledge-jobs.repository'
import type { KnowledgeIngestionRepository, KnowledgeIngestInput } from './repositories/knowledge-ingestion.repository'
import type { KnowledgeDocumentStore } from './providers/knowledge-document.port'

const parse = <S extends z.ZodType>(schema: S, input: unknown): z.output<S> => { const parsed = schema.safeParse(input); if (!parsed.success) throw new HttpError(400, 'VALIDATION_FAILED', { fallbackMessage: 'The knowledge import request is invalid.', issues: toApiValidationIssues(parsed.error.issues) }); return parsed.data }
const mimeTypes: Record<string, string> = { txt: 'text/plain', md: 'text/markdown', pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }
function validateFile(file: File) {
  if (!file.size || file.size > DOCUMENT_MAX_BYTES) throw new HttpError(413, 'ATTACHMENT_TOO_LARGE', 'The source file must be between 1 byte and 8 MB.')
  if (typeof file.name !== 'string') throw new HttpError(422, 'ATTACHMENT_UNSUPPORTED', 'The source file must have a valid filename.')
  const extension = file.name.toLowerCase().split('.').pop() ?? '', mimeType = mimeTypes[extension]
  if (!mimeType || file.name.length > 240 || /[\x00-\x1f\\/]/.test(file.name)) throw new HttpError(422, 'ATTACHMENT_UNSUPPORTED', 'Use a PDF, Word, TXT or Markdown file with a valid filename.')
  return { extension, mimeType }
}
export class KnowledgeIngestionService {
  constructor(private readonly repository: KnowledgeIngestionRepository, private readonly jobs: KnowledgeJobsRepository, private readonly content: KnowledgeContentRepository, private readonly store: KnowledgeDocumentStore, private readonly wake: () => void = () => {}) {}
  list(actor: AuthActor, query: unknown) { assertAdmin(actor); return this.repository.listJobs(parse(KnowledgeJobListQuerySchema, query)) }
  async detail(actor: AuthActor, id: string) { assertAdmin(actor); const result = await this.repository.jobDetail(id); if (!result) throw knowledgeError('KNOWLEDGE_NOT_FOUND', 'Knowledge task was not found.'); return result }
  async cancel(actor: AuthActor, id: string) { assertAdmin(actor); await this.jobs.cancel(id); this.wake(); return this.detail(actor, id) }
  retryPreview(actor: AuthActor, id: string) { assertAdmin(actor); return this.jobs.retryPreview(id) }
  async retry(actor: AuthActor, id: string, value: unknown = {}, requestId: string = crypto.randomUUID()) { assertAdmin(actor); await this.jobs.retry(id, parse(KnowledgeRetryJobSchema, value), { userId: actor.userId, requestId }); this.wake(); return this.detail(actor, id) }
  async previewUpload(actor: AuthActor, query: unknown, file: File) {
    assertAdmin(actor)
    const { page } = parse(KnowledgeUploadPreviewQuerySchema, query)
    validateFile(file)
    const originalHash = createHash('sha256').update(new Uint8Array(await file.arrayBuffer())).digest('hex')
    return this.repository.previewUpload(originalHash, page)
  }
  async upload(actor: AuthActor, metadata: unknown, file: File) {
    assertAdmin(actor)
    const input = parse(KnowledgeUploadMetadataSchema, metadata)
    const { extension, mimeType } = validateFile(file)
    const base = await this.content.getBase(input.baseId)
    if (!base || base.archivedAt) throw knowledgeError('KNOWLEDGE_NOT_FOUND', 'Knowledge base was not found.')
    if (input.documentId) {
      const document = await this.content.getDocument(input.documentId)
      if (!document || document.archivedAt || document.baseId !== input.baseId) throw knowledgeError('KNOWLEDGE_NOT_FOUND', 'Source document was not found.')
      if (document.revision !== input.expectedRevision) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'Source document has changed.')
    }
    const stored = await this.store.storeRaw(new Uint8Array(await file.arrayBuffer()), extension, mimeType)
    const snapshot: KnowledgeIngestInput = { ...input, ...stored, format: 'knowledge-ingest-v1', name: file.name, mimeType, parserVersion: `${documentTextParserKey(file.name, mimeType)}:${KNOWLEDGE_SEGMENTER_VERSION}`, actorId: actor.userId }
    const fingerprint = contentFingerprint(snapshot)
    const job = await this.jobs.enqueue({ kind: 'ingest', targetId: input.documentId ?? input.baseId, inputSnapshot: snapshot, idempotencyKey: `ingest:${fingerprint}`, items: [{ key: 'parse', inputHash: fingerprint }] })
    this.wake()
    return this.detail(actor, job.id)
  }
}
