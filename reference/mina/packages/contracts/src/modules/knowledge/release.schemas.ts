import { z } from 'zod'
import { KnowledgeStageSchema } from './condition.schemas'
import { KnowledgeHashSchema, KnowledgeIdSchema } from './entity.schemas'

export const KnowledgeJobStateSchema = z.enum(['queued', 'running', 'retry_wait', 'succeeded', 'failed', 'canceled'])
export const KnowledgeJobKindSchema = z.enum(['ingest', 'extract', 'index', 'evaluate'])
export const KnowledgeReleaseStateSchema = z.enum(['draft', 'building', 'ready', 'failed', 'retired', 'revoked'])
export const KnowledgeBuildStateSchema = z.enum(['queued', 'running', 'succeeded', 'failed', 'canceled'])
export const KnowledgeModelPurposeSchema = z.enum(['extraction', 'embedding', 'reranking', 'planning'])
export const KnowledgeManifestSchema = z.strictObject({
  baseVersionIds: z.array(KnowledgeIdSchema).max(100),
  entityVersionIds: z.array(KnowledgeIdSchema).max(100000),
  relationVersionIds: z.array(KnowledgeIdSchema).max(400000),
  policyVersionId: KnowledgeIdSchema,
  embeddingProfileVersionId: KnowledgeIdSchema.nullable(),
}).superRefine((value, ctx) => {
  for (const key of ['baseVersionIds', 'entityVersionIds', 'relationVersionIds'] as const) {
    if (new Set(value[key]).size !== value[key].length) ctx.addIssue({ code: 'custom', path: [key], message: 'Manifest members must be unique.' })
  }
})
export const ActivateKnowledgeReleaseSchema = z.strictObject({
  buildId: KnowledgeIdSchema,
  reportHash: KnowledgeHashSchema,
  expectedPointerRevision: z.number().int().nonnegative(),
  reason: z.string().trim().min(1).max(2000),
})
export const KnowledgeRuntimeSettingsSchema = z.strictObject({
  enabled: z.boolean().default(false),
  enabledStages: z.array(KnowledgeStageSchema).max(3).default([]),
  rollout: z.strictObject({
    adminOnly: z.boolean().default(true),
    percentage: z.number().int().min(0).max(100).default(0),
  }).default({ adminOnly: true, percentage: 0 }),
})
export const KnowledgePolicySchema = z.strictObject({
  evaluatorVersion: z.literal(1),
  routing: z.strictObject({ maxBases: z.number().int().min(1).max(5).default(3) }),
  ranking: z.strictObject({ lexicalTopK: z.number().int().min(1).max(100).default(30), vectorTopK: z.number().int().min(1).max(100).default(30), rrfK: z.number().int().positive().default(60) }),
  budgets: z.strictObject({
    storyboard: z.number().int().min(0).max(16000).default(3000),
    image_prompt: z.number().int().min(0).max(16000).default(1200),
    video_prompt: z.number().int().min(0).max(16000).default(2200),
    maxBundleSize: z.number().int().min(1).max(100).default(50),
    timeoutMs: z.number().int().min(100).max(10000).default(3000),
  }),
  sourcePolicy: z.strictObject({ allowUserPrompt: z.boolean().default(false), allowUserCredential: z.boolean().default(false), allowLexicalOnlyProduction: z.boolean().default(false) }),
})
export type KnowledgePolicy = z.infer<typeof KnowledgePolicySchema>
export const DEFAULT_KNOWLEDGE_POLICY: KnowledgePolicy = KnowledgePolicySchema.parse({ evaluatorVersion: 1, routing: {}, ranking: {}, budgets: {}, sourcePolicy: {} })
export const KnowledgeBuildReportSchema = z.strictObject({
  manifestHash: KnowledgeHashSchema,
  buildSpecHash: KnowledgeHashSchema,
  conclusion: z.enum(['publishable', 'blocked', 'warnings']),
  counts: z.strictObject({ entities: z.number().int().nonnegative(), projections: z.number().int().nonnegative(), relations: z.number().int().nonnegative(), embedded: z.number().int().nonnegative(), reused: z.number().int().nonnegative(), failed: z.number().int().nonnegative() }),
  issues: z.array(z.strictObject({ code: z.string().min(1), severity: z.enum(['blocker', 'warning']), targetId: KnowledgeIdSchema.optional(), message: z.string().max(4000) })),
  durationMs: z.number().nonnegative(),
  costEstimate: z.number().nonnegative().nullable(),
  suiteHash: KnowledgeHashSchema.nullable(),
  testsPassed: z.boolean(),
})
