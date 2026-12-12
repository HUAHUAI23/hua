import { z } from 'zod'
import { KnowledgeConditionSchema } from './condition.schemas'
import { KnowledgeIdSchema, type KnowledgeEntityKind } from './entity.schemas'

export const KnowledgeRelationTypeSchema = z.enum(['classified_as', 'is_a', 'requires', 'recommends', 'conflicts_with', 'exemplifies', 'supersedes'])
export type KnowledgeRelationType = z.infer<typeof KnowledgeRelationTypeSchema>
const executable = ['rule', 'method', 'template'] as const
const nonConcept = [...executable, 'example'] as const
export const knowledgeRelationEndpoints: Record<KnowledgeRelationType, { from: readonly KnowledgeEntityKind[]; to: readonly KnowledgeEntityKind[] }> = {
  classified_as: { from: nonConcept, to: ['concept'] },
  is_a: { from: ['concept'], to: ['concept'] },
  requires: { from: executable, to: executable },
  recommends: { from: executable, to: nonConcept },
  conflicts_with: { from: executable, to: executable },
  exemplifies: { from: ['example'], to: executable },
  supersedes: { from: nonConcept, to: nonConcept },
}
export const KnowledgeRelationContentSchema = z.strictObject({
  fromVersionId: KnowledgeIdSchema,
  toVersionId: KnowledgeIdSchema,
  condition: KnowledgeConditionSchema.nullable().default(null),
  origin: z.enum(['documented', 'inferred', 'curator_assertion']),
  rationale: z.string().trim().min(1).max(4000),
  extractorConfidence: z.number().min(0).max(1).nullable().default(null),
  evidenceSpanIds: z.array(KnowledgeIdSchema).max(100).default([]),
})
export const CreateKnowledgeRelationSchema = KnowledgeRelationContentSchema.extend({
  type: KnowledgeRelationTypeSchema,
  expectedGraphRevision: z.number().int().nonnegative(),
})
export const CreateKnowledgeRelationVersionSchema = KnowledgeRelationContentSchema.extend({
  expectedRevision: z.number().int().positive(),
  expectedGraphRevision: z.number().int().nonnegative(),
})
export const KnowledgeGraphQuerySchema = z.strictObject({
  rootIds: z.array(KnowledgeIdSchema).min(1).max(20),
  types: z.array(KnowledgeRelationTypeSchema).max(7).default([]),
  direction: z.enum(['incoming', 'outgoing', 'both']).default('both'),
  depth: z.number().int().min(1).max(3).default(1),
  viewKind: z.enum(['working', 'release']).default('working'),
  releaseId: KnowledgeIdSchema.optional(),
  maxNodes: z.number().int().min(1).max(200).default(80),
  maxEdges: z.number().int().min(1).max(400).default(150),
}).refine(value => value.viewKind !== 'release' || value.releaseId !== undefined, { message: 'Release views require a release ID.', path: ['releaseId'] })
export const KnowledgeGraphViewContentSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  filter: KnowledgeGraphQuerySchema,
  pinnedPositions: z.record(KnowledgeIdSchema, z.strictObject({ x: z.number().finite(), y: z.number().finite() })).refine(value => Object.keys(value).length <= 200),
  collapsedIds: z.array(KnowledgeIdSchema).max(200),
  viewport: z.strictObject({ x: z.number().finite(), y: z.number().finite(), zoom: z.number().min(0.1).max(4) }),
})
