import { z } from 'zod'
import { KnowledgeUploadMetadataSchema, KnowledgeHashSchema, type KnowledgeUploadPreview, type KnowledgeJobSummary, type KnowledgeJobDetail, type KnowledgeJobListQuery, type KnowledgePage } from '@mina/contracts/modules/knowledge'
import type { KnowledgeLease } from './knowledge-jobs.repository'

/** The durable input is internal; object keys never appear in the job DTO. */
export const KnowledgeIngestInputSchema = KnowledgeUploadMetadataSchema.safeExtend({
  format: z.literal('knowledge-ingest-v1'), actorId: z.string().min(1),
  objectKey: z.string().min(1).max(2000), originalHash: KnowledgeHashSchema,
  name: z.string().min(1).max(240), mimeType: z.string().min(1).max(240), parserVersion: z.string().min(1).max(240),
})
export type KnowledgeIngestInput = z.infer<typeof KnowledgeIngestInputSchema>
export interface KnowledgeIngestionRepository {
  previewUpload(originalHash: string, page: number): Promise<KnowledgeUploadPreview>
  listJobs(query: KnowledgeJobListQuery): Promise<KnowledgePage<KnowledgeJobSummary>>
  jobDetail(id: string): Promise<KnowledgeJobDetail | undefined>
  completeParsed(lease: KnowledgeLease, input: KnowledgeIngestInput, text: string): Promise<string>
}
