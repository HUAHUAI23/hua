import { z } from 'zod'
import { KnowledgeHashSchema, KnowledgeIdSchema } from '@mina/contracts/modules/knowledge'
import type { KnowledgeLease } from './knowledge-jobs.repository'

export const KnowledgeIndexInputSchema = z.strictObject({ format: z.literal('knowledge-index-v1'), releaseId: KnowledgeIdSchema, buildId: KnowledgeIdSchema, manifestHash: KnowledgeHashSchema, specHash: KnowledgeHashSchema, mode: z.enum(['full', 'incremental']), profileVersionId: KnowledgeIdSchema.nullable() })
export type KnowledgeIndexInput = z.infer<typeof KnowledgeIndexInputSchema>
export interface KnowledgeIndexUnit { id: string; entityVersionId: string; stage: 'storyboard' | 'image_prompt' | 'video_prompt'; slot: string; searchText: string; inputHash: string; projectionHash: string }
export interface KnowledgeIndexRepository {
  begin(lease: KnowledgeLease, input: KnowledgeIndexInput): Promise<{ units: KnowledgeIndexUnit[]; profileVersionId: string | null; dimensions: number | null }>
  cached(input: KnowledgeIndexInput, hash: string): Promise<number[] | null>
  complete(lease: KnowledgeLease, input: KnowledgeIndexInput, unit: KnowledgeIndexUnit, vector: number[] | null, reused: boolean): Promise<void>
  finalize(lease: KnowledgeLease, input: KnowledgeIndexInput): Promise<void>
}
