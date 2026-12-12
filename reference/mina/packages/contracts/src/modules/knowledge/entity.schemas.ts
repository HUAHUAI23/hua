import { z } from 'zod'
import { KnowledgeApplicabilitySchema, KnowledgeStageSchema } from './condition.schemas'

export const KnowledgeIdSchema = z.string().min(1).max(160)
export const KnowledgeHashSchema = z.string().regex(/^[a-f0-9]{64}$/)
export const KnowledgeEntityKindSchema = z.enum(['concept', 'rule', 'method', 'template', 'example'])
export const KnowledgeStrengthSchema = z.enum(['guidance', 'constraint'])
export const KnowledgeProvenanceSchema = z.enum(['documented', 'anecdotal', 'inferred'])
export const KnowledgeReviewDecisionSchema = z.enum(['approve', 'reject', 'request_changes', 'withdraw'])
export const KnowledgeReviewStateSchema = z.enum(['draft', 'pending', 'approved', 'changes_requested', 'rejected', 'withdrawn'])
export type KnowledgeEntityKind = z.infer<typeof KnowledgeEntityKindSchema>

export const KnowledgeValidationSchema = z.strictObject({
  level: z.enum(['unverified', 'text_checked', 'image_observed', 'video_observed']),
  modelId: z.string().min(1).max(160).optional(),
  observedAt: z.iso.datetime().optional(),
  taskDescription: z.string().max(4000).optional(),
  artifactRefs: z.array(KnowledgeIdSchema).max(50).default([]),
  notes: z.string().max(4000).default(''),
}).superRefine((value, ctx) => {
  if (value.level !== 'unverified' && (!value.modelId || !value.observedAt || !value.taskDescription || value.artifactRefs.length === 0)) {
    ctx.addIssue({ code: 'custom', message: 'Validation claims require a model, observation date, task and evidence.' })
  }
})
export const KnowledgeProjectionSchema = z.strictObject({
  stage: KnowledgeStageSchema,
  slot: z.enum(['visual', 'performance', 'sound', 'camera', 'action', 'composition', 'structure']),
  text: z.string().trim().min(1).max(12000),
  when: KnowledgeApplicabilitySchema.shape.when,
}).superRefine((value, ctx) => {
  if (value.stage === 'image_prompt' && value.slot === 'sound') ctx.addIssue({ code: 'custom', path: ['slot'], message: 'Sound projections cannot target still images.' })
})
export const KnowledgeEntityContentSchema = z.strictObject({
  title: z.string().trim().min(1).max(240),
  aliases: z.array(z.string().trim().min(1).max(160)).max(50).default([]),
  summary: z.string().max(2000).default(''),
  content: z.strictObject({
    principle: z.string().max(24000).default(''),
    steps: z.array(z.string().max(4000)).max(50).default([]),
    positiveExamples: z.array(z.string().max(4000)).max(20).default([]),
    negativeExamples: z.array(z.string().max(4000)).max(20).default([]),
    failureModes: z.array(z.string().max(4000)).max(20).default([]),
  }),
  applicability: KnowledgeApplicabilitySchema,
  strength: KnowledgeStrengthSchema.default('guidance'),
  provenanceKind: KnowledgeProvenanceSchema,
  extractorConfidence: z.number().min(0).max(1).nullable().default(null),
  validation: KnowledgeValidationSchema.default({ level: 'unverified', artifactRefs: [], notes: '' }),
  projections: z.array(KnowledgeProjectionSchema).max(21),
  sources: z.array(z.strictObject({ spanId: KnowledgeIdSchema, role: z.enum(['support', 'counterexample', 'supplement']) })).max(100).default([]),
}).superRefine((value, ctx) => {
  const slots = new Set<string>()
  value.projections.forEach((projection, i) => {
    const key = `${projection.stage}:${projection.slot}`
    if (slots.has(key)) ctx.addIssue({ code: 'custom', path: ['projections', i], message: 'Duplicate stage and slot.' })
    if (!value.applicability.stages.includes(projection.stage)) ctx.addIssue({ code: 'custom', path: ['projections', i, 'stage'], message: 'Projection stage is outside entity applicability.' })
    slots.add(key)
  })
  const sourceKeys = new Set<string>()
  value.sources.forEach((source, index) => {
    const key = `${source.spanId}:${source.role}`
    if (sourceKeys.has(key)) ctx.addIssue({ code: 'custom', path: ['sources', index], message: 'This evidence passage and role are already selected.' })
    sourceKeys.add(key)
  })
})
export type KnowledgeEntityContent = z.infer<typeof KnowledgeEntityContentSchema>
export const CreateKnowledgeEntitySchema = z.strictObject({
  primaryBaseId: KnowledgeIdSchema,
  kind: KnowledgeEntityKindSchema,
  content: KnowledgeEntityContentSchema,
}).superRefine((value, ctx) => {
  if (value.kind !== 'concept' && value.content.projections.length === 0) ctx.addIssue({ code: 'custom', path: ['content', 'projections'], message: 'Executable entries require a stage projection.' })
})
export const CreateKnowledgeEntityVersionSchema = z.strictObject({ expectedRevision: z.number().int().positive(), content: KnowledgeEntityContentSchema })
export const KnowledgeBaseContentSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  description: z.string().max(4000).default(''),
  routingSummary: z.string().max(2000).default(''),
  enabledStages: z.array(KnowledgeStageSchema).min(1).max(3),
})
export const CreateKnowledgeBaseSchema = z.strictObject({ key: z.string().regex(/^[a-z][a-z0-9-]{0,79}$/), content: KnowledgeBaseContentSchema })
export const UpdateKnowledgeBaseSchema = z.strictObject({ expectedRevision: z.number().int().positive(), content: KnowledgeBaseContentSchema })
export const KnowledgeSourceMetadataSchema = z.strictObject({
  author: z.string().max(240).default(''),
  source: z.string().max(2000).default(''),
  declaredDate: z.iso.date().nullable().default(null),
  usageNotes: z.string().max(4000),
  missingSections: z.array(z.string().max(1000)).max(100).default([]),
  language: z.enum(['zh-Hans', 'en']).default('zh-Hans'),
})
export const KnowledgeSourceSpanSchema = z.strictObject({
  id: KnowledgeIdSchema,
  documentVersionId: KnowledgeIdSchema,
  ordinal: z.number().int().nonnegative(),
  headingPath: z.array(z.string().max(500)).max(20),
  charStart: z.number().int().nonnegative(),
  charEnd: z.number().int().positive(),
  pageStart: z.number().int().positive().nullable(),
  pageEnd: z.number().int().positive().nullable(),
  quote: z.string().min(1).max(120000),
  quoteHash: KnowledgeHashSchema,
  parentContext: z.strictObject({
    version: z.literal('parent-excerpt-v1'), charStart: z.number().int().nonnegative(), charEnd: z.number().int().positive(), partial: z.boolean(),
    excerpts: z.array(z.strictObject({ charStart: z.number().int().nonnegative(), charEnd: z.number().int().positive(), text: z.string().max(1200) })).min(1).max(2),
  }).optional(),
}).superRefine((value, ctx) => {
  if (value.charEnd <= value.charStart || Array.from(value.quote).length !== value.charEnd - value.charStart) ctx.addIssue({ code: 'custom', path: ['quote'], message: 'Quote must match the Unicode code point interval.' })
  if ((value.pageStart === null) !== (value.pageEnd === null) || (value.pageStart !== null && value.pageEnd !== null && value.pageEnd < value.pageStart)) ctx.addIssue({ code: 'custom', path: ['pageEnd'], message: 'Invalid page interval.' })
})
