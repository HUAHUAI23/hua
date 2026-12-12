import { z } from 'zod'
import { KnowledgeStageSchema, knowledgeFactCatalog } from './condition.schemas'
import { KnowledgeIdSchema } from './entity.schemas'

export const KnowledgeFactSourceSchema = z.enum(['explicit_user', 'persisted_source', 'runtime_model_config', 'inferred'])
const fact = <T extends z.ZodType>(value: T) => z.strictObject({ value: value.nullable(), source: KnowledgeFactSourceSchema })
export const KnowledgeTaskFactsSchema = z.strictObject({
  targetKey: z.string().min(1).max(240),
  stage: KnowledgeStageSchema,
  chainKey: z.string().min(1).max(100),
  instruction: z.string().max(24000),
  sourceText: z.string().max(120000),
  modelId: fact(z.string().min(1).max(160)),
  styleKeys: fact(z.array(z.string().max(160)).max(50)),
  sceneConcepts: fact(z.array(z.string().max(160)).max(100)),
  actorIds: fact(z.array(KnowledgeIdSchema).max(100)),
  durationSeconds: fact(z.number().positive()),
  shotMode: fact(z.enum(['single', 'multi'])),
  dialogue: fact(z.string().max(24000)),
  speechMode: fact(z.enum(['synchronous', 'voiceover', 'inner_monologue', 'none'])),
  referenceAvailable: fact(z.boolean()),
  allowedFields: fact(z.array(z.string().max(160)).max(50)),
  assetBindings: z.array(z.strictObject({ assetId: KnowledgeIdSchema, referenceId: z.string().max(160) })).max(100),
  beats: z.array(z.strictObject({ key: z.string().max(160), actorIds: z.array(KnowledgeIdSchema).max(100), startSeconds: z.number().nonnegative(), endSeconds: z.number().positive() }).refine(value => value.endSeconds > value.startSeconds)).max(100),
})
export type KnowledgeTaskFacts = z.infer<typeof KnowledgeTaskFactsSchema>
export const KnowledgeNeedPlanSchema = z.strictObject({
  targetKey: z.string().min(1).max(240), stage: KnowledgeStageSchema,
  needs: z.array(z.strictObject({ conceptKey: z.string().min(1).max(160), priority: z.enum(['primary', 'supporting']) })).max(20),
  baseKeys: z.array(z.string().min(1).max(80)).max(5), avoid: z.array(z.string().max(160)).max(50),
  unknownFacts: z.array(z.enum(Object.keys(knowledgeFactCatalog) as [keyof typeof knowledgeFactCatalog, ...(keyof typeof knowledgeFactCatalog)[]])).max(30),
  summary: z.string().max(2000),
})
export type KnowledgeNeedPlan = z.infer<typeof KnowledgeNeedPlanSchema>
export const KnowledgeEvaluationCaseContentSchema = z.strictObject({
  title: z.string().trim().min(1).max(240), facts: KnowledgeTaskFactsSchema,
  expectedInclude: z.array(KnowledgeIdSchema).max(100), expectedExclude: z.array(KnowledgeIdSchema).max(100),
  invariants: z.array(z.string().max(1000)).max(100), tags: z.array(z.string().max(100)).max(50),
}).refine(value => !value.expectedInclude.some(id => value.expectedExclude.includes(id)), { message: 'Expected include and exclude sets must be disjoint.' })
export const KnowledgeEvaluationKindSchema = z.enum(['lab', 'retrieval', 'text_generation', 'media_review'])
