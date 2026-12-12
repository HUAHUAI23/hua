// Platform integrity describes document delivery, never creative quality.
import { z } from 'zod'
import { ScriptDocumentTypeSchema,ScriptIdSchema,ScriptLocaleSchema,ScriptSectionIdSchema } from './base.schemas'
export const ScriptCheckWhenSchema = z.enum(['after_write', 'before_consume', 'before_finalize', 'on_demand'])
export const ScriptCheckStatusSchema = z.enum(['pass', 'fail', 'error'])
export const ScriptValidationSettingsSchema = z.strictObject({
  /**
   * Not a generation time limit: each model call bounds itself by liveness. This only retires a
   * round nobody will ever resume, so it is a day, not minutes.
   */
  maxAttempts: z.number().int().min(1).max(3), roundDeadlineMs: z.number().int().min(1000).max(7 * 86_400_000),
  /** Legacy persisted metadata. Generation no longer enforces a local token ceiling. */
  maxGenerationTokens: z.number().int().min(1).max(500_000).optional(),
})
export const ScriptCheckLocationSchema = z.object({
  documentId: ScriptIdSchema.optional(), docType: ScriptDocumentTypeSchema.optional(),
  sectionId: ScriptSectionIdSchema.optional(), episodeNumber: z.number().int().positive().optional(),
  start: z.number().int().nonnegative().optional(), end: z.number().int().nonnegative().optional(),
})
export const ScriptCheckResultSchema = z.object({
  checkId: ScriptIdSchema,
  contractKey: z.string().max(160).optional(), status: ScriptCheckStatusSchema,
  category: z.literal('structural'), effect: z.literal('required'), repair: z.literal('none'),
  origin: z.literal('system'), errorKind: z.enum(['configuration', 'dependency', 'execution']).optional(),
  location: ScriptCheckLocationSchema, messageKey: z.string().min(1).max(200),
  params: z.record(z.string(), z.unknown()), actual: z.unknown().optional(), expected: z.unknown().optional(),
  evidence: z.array(z.object({ quote: z.string().max(5000), start: z.number().int().nonnegative(), end: z.number().int().nonnegative() })).max(20),
  fixes: z.array(z.object({ label: z.string().max(200), instruction: z.string().max(5000) })).max(3),
  inputHash: z.string().min(1).max(128),
})
export const ScriptValidationDecisionSchema = z.object({
  action: z.enum(['ready', 'needs_edit', 'configuration_error']),
  findingIds: z.array(ScriptIdSchema),
  reason: z.enum(['clean', 'required_validation', 'generation_budget_exhausted', 'configuration_error', 'runtime_error', 'dependency_changed']),
})
export const ScriptValidationSnapshotSchema = z.strictObject({
  schemaVersion: z.literal(3), locale: ScriptLocaleSchema, methodFingerprint: z.string().min(1),
})

export type ScriptCheckResult = z.infer<typeof ScriptCheckResultSchema>
export type ScriptCheckLocation = z.infer<typeof ScriptCheckLocationSchema>
export type ScriptCheckWhen = z.infer<typeof ScriptCheckWhenSchema>
export type ScriptValidationDecision = z.infer<typeof ScriptValidationDecisionSchema>
export type ScriptValidationSettings = z.infer<typeof ScriptValidationSettingsSchema>
export type ScriptValidationSnapshot = z.infer<typeof ScriptValidationSnapshotSchema>
