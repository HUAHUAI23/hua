import { z } from 'zod'

export const RetentionDurationSchema = z.union([z.number().int().min(1).max(3650), z.literal('forever')])
/** Collection is on by default. Durations still decide what can expire, and
 * writing history keeps an explicit `forever` default. */
const rule = (days: number | 'forever') => z.object({
  days: RetentionDurationSchema.default(days), enabled: z.boolean().default(true),
}).default({ days, enabled: true })

/** Only independently disposable data can be enabled. Enforced on the server as
 * well as the form: old clients cannot bypass dependency protection. */
export const RUNTIME_RETENTION_READINESS = {
  processEvents: true, keyEvents: true, successfulDiagnostics: true, failedDiagnostics: true,
  callRequests: true, temporaryText: true, proposalCopies: true,
  checkpoints: true, documentHistory: true, autosaveSessions: true, validationChecks: true, cleanupAudit: true,
} as const
export type RuntimeRetentionCategory = keyof typeof RUNTIME_RETENTION_READINESS

export const RuntimeRetentionPolicySchema = z.object({
  rules: z.object({
    processEvents: rule(1), keyEvents: rule(90), successfulDiagnostics: rule(7), failedDiagnostics: rule(30),
    callRequests: rule(90), temporaryText: rule(7), proposalCopies: rule('forever'),
    checkpoints: rule('forever'), documentHistory: rule('forever'),
    /** Intermediate saves of one editing session; the session's last save always stays. */
    autosaveSessions: rule(1), validationChecks: rule(7), cleanupAudit: rule(180),
  }).default({ processEvents: { days: 1, enabled: true }, keyEvents: { days: 90, enabled: true },
    successfulDiagnostics: { days: 7, enabled: true }, failedDiagnostics: { days: 30, enabled: true },
    callRequests: { days: 90, enabled: true }, temporaryText: { days: 7, enabled: true },
    proposalCopies: { days: 'forever', enabled: true }, checkpoints: { days: 'forever', enabled: true },
    documentHistory: { days: 'forever', enabled: true }, autosaveSessions: { days: 1, enabled: true }, validationChecks: { days: 7, enabled: true },
    cleanupAudit: { days: 180, enabled: true } }),
  intervalMinutes: z.number().int().min(1).max(1440).default(10),
  batchSize: z.number().int().min(1).max(1000).default(100),
  budgetSeconds: z.number().int().min(1).max(30).default(10),
}).superRefine((policy, context) => {
  for (const [category, ready] of Object.entries(RUNTIME_RETENTION_READINESS)) {
    if (!ready && policy.rules[category as RuntimeRetentionCategory].enabled) context.addIssue({
      code: 'custom', path: ['rules', category, 'enabled'], message: 'This category is protected until its recovery dependencies are migrated.',
    })
  }
})
export type RuntimeRetentionPolicy = z.infer<typeof RuntimeRetentionPolicySchema>
export const DEFAULT_RUNTIME_RETENTION_POLICY = RuntimeRetentionPolicySchema.parse({})
export const UpdateRuntimeRetentionPolicySchema = z.object({
  policy: RuntimeRetentionPolicySchema, expectedRevision: z.number().int().nonnegative(),
})
export type UpdateRuntimeRetentionPolicyInput = z.infer<typeof UpdateRuntimeRetentionPolicySchema>
export const RuntimeRetentionViewSchema = z.object({
  policy: RuntimeRetentionPolicySchema, revision: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime().optional(), effectiveAt: z.iso.datetime().optional(),
  /** First rollout covers only calls created after settings were first saved. */
  newDataFrom: z.iso.datetime().optional(),
})
export type RuntimeRetentionView = z.infer<typeof RuntimeRetentionViewSchema>
export const RuntimeRetentionResponseSchema = z.object({ item: RuntimeRetentionViewSchema })
export const RuntimeRetentionPreviewSchema = z.object({
  proposalCopies: z.number().int().nonnegative().default(0),
  validationChecks: z.number().int().nonnegative().default(0),
  documentHistory: z.number().int().nonnegative().default(0),
  checkpoints: z.number().int().nonnegative().default(0),
  successfulDiagnostics: z.number().int().nonnegative().default(0), failedDiagnostics: z.number().int().nonnegative().default(0),
  processEvents: z.number().int().nonnegative().default(0), keyEvents: z.number().int().nonnegative().default(0),
  callRequests: z.number().int().nonnegative(), temporaryText: z.number().int().nonnegative().default(0), cleanupAudit: z.number().int().nonnegative(),
  effectiveAt: z.iso.datetime().optional(), sampled: z.boolean(),
})
export const RuntimeRetentionPreviewResponseSchema = z.object({ item: RuntimeRetentionPreviewSchema })
export const RuntimeRetentionRunSchema = z.object({
  proposalCopies: z.number().int().nonnegative().default(0),
  validationChecks: z.number().int().nonnegative().default(0),
  documentHistory: z.number().int().nonnegative().default(0),
  checkpoints: z.number().int().nonnegative().default(0),
  successfulDiagnostics: z.number().int().nonnegative().default(0), failedDiagnostics: z.number().int().nonnegative().default(0),
  id: z.string(), revision: z.number().int(), callRequests: z.number().int().nonnegative(),
  processEvents: z.number().int().nonnegative().default(0), keyEvents: z.number().int().nonnegative().default(0),
  temporaryText: z.number().int().nonnegative().default(0),
  cleanupAudit: z.number().int().nonnegative(), startedAt: z.iso.datetime(), finishedAt: z.iso.datetime(),
})
export const RuntimeRetentionRunsResponseSchema = z.object({ items: z.array(RuntimeRetentionRunSchema) })
export type RuntimeRetentionResponse = z.infer<typeof RuntimeRetentionResponseSchema>
export type RuntimeRetentionPreviewResponse = z.infer<typeof RuntimeRetentionPreviewResponseSchema>
export type RuntimeRetentionRunsResponse = z.infer<typeof RuntimeRetentionRunsResponseSchema>
