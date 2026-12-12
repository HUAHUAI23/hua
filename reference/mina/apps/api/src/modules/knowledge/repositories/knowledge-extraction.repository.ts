import { z } from 'zod'
import { KnowledgeExtractionCatalogSchema, KnowledgeHashSchema, KnowledgeIdSchema, type KnowledgeExtractionPreview, type KnowledgeStartExtraction, type KnowledgeImportListQuery, type KnowledgeCandidateListQuery, type KnowledgeImportDetail, type KnowledgeImportSummary, type KnowledgeImportCandidate, type KnowledgePage } from '@mina/contracts/modules/knowledge'
import type { ExtractionPlanSpan } from '../domain/extraction-plan'
import type { KnowledgeWriteActor } from './knowledge-content.repository'
import type { KnowledgeLease } from './knowledge-jobs.repository'

export const KnowledgeExtractionInputSchema = z.strictObject({
  format: z.literal('knowledge-extraction-v1'), importId: KnowledgeIdSchema, documentVersionId: KnowledgeIdSchema,
  profileVersionId: KnowledgeIdSchema, profileConfigHash: KnowledgeHashSchema, textHash: KnowledgeHashSchema,
  extractorVersion: z.enum(['knowledge-extractor-v1', 'knowledge-extractor-v2', 'knowledge-extractor-v3']), catalog: KnowledgeExtractionCatalogSchema.optional(), actorId: z.string().min(1),
  source: z.strictObject({ title: z.string(), language: z.enum(['en', 'zh-Hans']), declaredMissingSections: z.array(z.string()) }),
  windows: z.array(z.strictObject({ key: z.string().regex(/^window_\d{5}$/), ownedSpanIds: z.array(KnowledgeIdSchema).min(1).max(40), contextSpanIds: z.array(KnowledgeIdSchema).max(2), promptHash: KnowledgeHashSchema })).min(1).max(1000),
}).refine(value => value.extractorVersion === 'knowledge-extractor-v1' ? value.catalog === undefined : value.catalog !== undefined, { message: 'The extractor version and catalog snapshot must match.' })
export type KnowledgeExtractionInput = z.infer<typeof KnowledgeExtractionInputSchema>
export interface KnowledgeExtractionRepository {
  preview(input: Pick<KnowledgeStartExtraction, 'documentVersionId' | 'profileVersionId' | 'concepts'>): Promise<KnowledgeExtractionPreview>
  start(input: KnowledgeStartExtraction, actor: KnowledgeWriteActor): Promise<KnowledgeImportDetail>
  list(query: KnowledgeImportListQuery): Promise<KnowledgePage<KnowledgeImportSummary>>
  detail(id: string): Promise<KnowledgeImportDetail | undefined>
  candidates(id: string, query: KnowledgeCandidateListQuery): Promise<KnowledgePage<KnowledgeImportCandidate>>
  source(input: KnowledgeExtractionInput): Promise<ExtractionPlanSpan[]>
  completeWindow(lease: KnowledgeLease, input: KnowledgeExtractionInput, key: string, response: unknown): Promise<void>
}
