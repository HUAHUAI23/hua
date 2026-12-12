import { z } from 'zod'

export const KNOWLEDGE_CONDITION_VERSION = 1 as const
export const KnowledgeStageSchema = z.enum(['storyboard', 'image_prompt', 'video_prompt'])
export type KnowledgeStage = z.infer<typeof KnowledgeStageSchema>

// A versioned, closed fact catalog. Never resolve arbitrary property paths.
export const knowledgeFactCatalog = {
  stage: { type: 'enum', values: KnowledgeStageSchema.options },
  'model.id': { type: 'string' },
  'style.keys': { type: 'strings' },
  'scene.concepts': { type: 'strings' },
  'scene.actorCount': { type: 'number' },
  'shot.durationSeconds': { type: 'number' },
  'shot.mode': { type: 'enum', values: ['single', 'multi'] },
  'speech.mode': { type: 'enum', values: ['synchronous', 'voiceover', 'inner_monologue', 'none'] },
  'speech.hasDialogue': { type: 'boolean' },
  'assets.referenceAvailable': { type: 'boolean' },
  'revision.allowedFields': { type: 'strings' },
  'binding.sameActor': { type: 'boolean' },
  'binding.timeOverlaps': { type: 'boolean' },
} as const
export type KnowledgeFactField = keyof typeof knowledgeFactCatalog
export type KnowledgeFactValue = string | number | boolean | string[]
export type KnowledgeCondition =
  | { field: KnowledgeFactField; op: 'eq' | 'in' | 'containsAny' | 'gte' | 'lte' | 'exists'; value: KnowledgeFactValue | number[] | boolean[] }
  | { all: KnowledgeCondition[] }
  | { any: KnowledgeCondition[] }
  | { not: KnowledgeCondition }

const primitive = z.union([z.string().min(1).max(240), z.number().finite().nonnegative(), z.boolean()])
const leaf = z.strictObject({
  field: z.enum(Object.keys(knowledgeFactCatalog) as [KnowledgeFactField, ...KnowledgeFactField[]]),
  op: z.enum(['eq', 'in', 'containsAny', 'gte', 'lte', 'exists']),
  value: z.union([primitive, z.array(primitive).min(1).max(50)]),
}).superRefine((value, ctx) => {
  const spec = knowledgeFactCatalog[value.field]
  const scalarMatches = (item: unknown) => spec.type === 'enum'
    ? typeof item === 'string' && (spec.values as readonly string[]).includes(item)
    : typeof item === (spec.type === 'strings' ? 'string' : spec.type)
  const valid = value.op === 'exists' ? typeof value.value === 'boolean'
    : value.op === 'gte' || value.op === 'lte' ? spec.type === 'number' && typeof value.value === 'number'
    : value.op === 'containsAny' ? spec.type === 'strings' && Array.isArray(value.value) && value.value.every(scalarMatches)
    : value.op === 'in' ? spec.type !== 'strings' && Array.isArray(value.value) && value.value.every(scalarMatches)
    : spec.type !== 'strings' && !Array.isArray(value.value) && scalarMatches(value.value)
  if (!valid) ctx.addIssue({ code: 'custom', path: ['value'], message: 'Operator or value does not match the fact type.' })
})

// Build a bounded schema instead of recursing over untrusted input before
// checking depth. At most three groups and twenty leaf conditions are accepted.
function atDepth(depth: number): z.ZodType<KnowledgeCondition> {
  if (depth === 3) return leaf as z.ZodType<KnowledgeCondition>
  const child = atDepth(depth + 1)
  return z.union([
    leaf,
    z.strictObject({ all: z.array(child).min(1).max(20) }),
    z.strictObject({ any: z.array(child).min(1).max(20) }),
    z.strictObject({ not: child }),
  ]) as z.ZodType<KnowledgeCondition>
}
export const KnowledgeConditionSchema = atDepth(0).superRefine((condition, ctx) => {
  const count = (node: KnowledgeCondition): number => 'field' in node ? 1
    : 'not' in node ? count(node.not) : ('all' in node ? node.all : node.any).reduce((sum, child) => sum + count(child), 0)
  if (count(condition) > 20) ctx.addIssue({ code: 'custom', message: 'At most twenty leaf conditions are allowed.' })
})
export const KnowledgeApplicabilitySchema = z.strictObject({
  version: z.literal(KNOWLEDGE_CONDITION_VERSION).default(KNOWLEDGE_CONDITION_VERSION),
  stages: z.array(KnowledgeStageSchema).min(1).max(3),
  modelIds: z.array(z.string().min(1).max(160)).max(100).default([]),
  when: KnowledgeConditionSchema.nullable().default(null),
  unless: KnowledgeConditionSchema.nullable().default(null),
})
export type KnowledgeApplicability = z.infer<typeof KnowledgeApplicabilitySchema>
