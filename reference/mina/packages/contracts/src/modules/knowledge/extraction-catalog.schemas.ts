import { z } from 'zod'
import { KnowledgeStageSchema } from './condition.schemas'
import { KnowledgeEntityContentSchema, KnowledgeIdSchema } from './entity.schemas'

export const KnowledgeExtractionConceptSelectionSchema = z.array(z.strictObject({
  entityId: KnowledgeIdSchema, versionId: KnowledgeIdSchema, expectedRevision: z.number().int().positive(),
})).max(50).refine(items => new Set(items.map(item => item.entityId)).size === items.length, { message: 'Select each concept only once.' })
/** This is the complete taxonomy supplied to the model, pinned in the job. */
export const KnowledgeExtractionCatalogSchema = z.array(z.strictObject({
  key: z.string().regex(/^catalog:[a-f0-9]{64}$/), entityId: KnowledgeIdSchema, versionId: KnowledgeIdSchema,
  version: z.number().int().positive(), revision: z.number().int().positive(),
  title: KnowledgeEntityContentSchema.shape.title, aliases: z.array(z.string()), summary: z.string(),
  stages: z.array(KnowledgeStageSchema),
  base: z.strictObject({ id: KnowledgeIdSchema, versionId: KnowledgeIdSchema, key: z.string(), name: z.string() }),
})).max(50)
export type KnowledgeExtractionCatalog = z.infer<typeof KnowledgeExtractionCatalogSchema>
