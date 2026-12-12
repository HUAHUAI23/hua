import { z } from 'zod'

/**
 * Concurrency and scheduling limits an administrator tunes at runtime. Environment
 * variables supply the defaults; a saved configuration replaces them on every replica.
 * Ranges match the environment schema so a default is always a valid configuration.
 */
export const RUNTIME_TUNING_LIMITS = {
  chatMaxConcurrentRuns: { min: 1, max: 1024 },
  freeChatRunsPerAccount: { min: 1, max: 64 },
  modelConcurrency: { min: 1, max: 1024 },
  userModelConcurrency: { min: 1, max: 256 },
  modelMaxWaiting: { min: 0, max: 10_000 },
  taskConcurrency: { min: 1, max: 128 },
  taskClaimBatchSize: { min: 1, max: 1000 },
  taskPollIntervalSeconds: { min: 0, max: 600 },
  taskPollMaxIntervalSeconds: { min: 1, max: 3600 },
  taskProviderErrorMaxRetries: { min: 0, max: 50 },
  taskMaxRunningSeconds: { min: 300, max: 604_800 },
} as const

const bounded = (limits: { min: number; max: number }) => z.number().int().min(limits.min).max(limits.max)
const L = RUNTIME_TUNING_LIMITS

/** How much a reasoning model thinks per call; `default` sends nothing and leaves it to the model. */
export const ReasoningEffortSettingSchema = z.enum(['default', 'low', 'medium', 'high'])
export type ReasoningEffortSetting = z.infer<typeof ReasoningEffortSettingSchema>
export const AGENT_REASONING_DEFAULTS = { turnReasoningEffort: 'default', chainReasoningEffort: 'default' } as const

export const RuntimeTuningConfigSchema = z.object({
  chat: z.object({
    /** Assistant runs executing at once on one replica; the rest wait in its queue. */
    maxConcurrentRuns: bounded(L.chatMaxConcurrentRuns),
    /** Free chat replies one account may generate at once; the rest wait their turn. */
    freeChatRunsPerAccount: bounded(L.freeChatRunsPerAccount).default(3),
    /** Agent task runs one account may generate at once; the rest remain durably queued. */
    agentRunsPerAccount: bounded(L.freeChatRunsPerAccount).default(2),
  }),
  /** The platform's own model key, shared by every replica. */
  platformModel: z.object({
    concurrency: bounded(L.modelConcurrency),
    maxWaiting: bounded(L.modelMaxWaiting),
  }),
  /** Each user's own (BYOK) model key, per replica. */
  userModel: z.object({
    concurrency: bounded(L.userModelConcurrency),
    maxWaiting: bounded(L.modelMaxWaiting),
  }),
  tasks: z.object({
    startOnCreate: z.boolean(),
    startConcurrency: bounded(L.taskConcurrency),
    pollConcurrency: bounded(L.taskConcurrency),
    claimBatchSize: bounded(L.taskClaimBatchSize),
    pollIntervalSeconds: bounded(L.taskPollIntervalSeconds),
    pollMaxIntervalSeconds: bounded(L.taskPollMaxIntervalSeconds),
    providerErrorMaxRetries: bounded(L.taskProviderErrorMaxRetries),
    maxRunningSeconds: bounded(L.taskMaxRunningSeconds),
  }).refine(tasks => tasks.pollMaxIntervalSeconds >= tasks.pollIntervalSeconds, {
    path: ['pollMaxIntervalSeconds'],
    message: 'The longest retry wait cannot be shorter than the polling interval.',
  }),
  agent: z.object({
    /** Each step of an agent deciding what to do next. */
    turnReasoningEffort: ReasoningEffortSettingSchema.default('default'),
    /** The agent's background work: writing, compiling, watching and reviewing. */
    chainReasoningEffort: ReasoningEffortSettingSchema.default('default'),
  }).default(AGENT_REASONING_DEFAULTS),
})

export const SaveRuntimeTuningSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  config: RuntimeTuningConfigSchema,
})
export const ResetRuntimeTuningSchema = z.object({ expectedRevision: z.number().int().nonnegative() })
export const RuntimeTuningViewSchema = z.object({
  source: z.enum(['env', 'database']),
  revision: z.number().int().nonnegative(),
  config: RuntimeTuningConfigSchema,
  defaults: RuntimeTuningConfigSchema,
  /** How long a saved change takes to reach replicas that did not save it. */
  propagationSeconds: z.number().int().positive(),
  updatedAt: z.string().datetime().optional(),
})

export type RuntimeTuningConfig = z.infer<typeof RuntimeTuningConfigSchema>
export type SaveRuntimeTuning = z.infer<typeof SaveRuntimeTuningSchema>
export type RuntimeTuningView = z.infer<typeof RuntimeTuningViewSchema>
