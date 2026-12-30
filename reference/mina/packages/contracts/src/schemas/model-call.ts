import { z } from 'zod'
import { ModelCallRouteSchema } from './ai-routing'

const milliseconds = z.number().int().nonnegative()

/** Observable evidence, never an inference from a worker heartbeat or an open connection. */
export const ModelCallProgressSchema = z.object({
  modelCallId: z.string().max(160).optional(),
  modelCallFinished: z.boolean().optional(),
  modelState: z.enum(['queued', 'waiting', 'reasoning', 'text', 'tool']),
  modelCallStartedAt: milliseconds,
  modelObservedAt: milliseconds,
  modelLastProgressAt: milliseconds.optional(),
  modelTextCharacters: milliseconds,
  modelReasoningEvents: milliseconds,
  modelProgressEvents: milliseconds,
  modelWaitLimitMs: milliseconds.optional(),
  modelDeadlineAt: milliseconds.optional(),
  /** While queued: how many calls the connection (or pool) takes at once, so a wait reads as capacity, not a slow model. */
  modelQueueCapacity: z.number().int().positive().optional(),
})
export type ModelCallProgress = z.infer<typeof ModelCallProgressSchema>
export const modelCallProgressData = (progress: ModelCallProgress | undefined): Record<string, string | number | boolean> =>
  Object.fromEntries(Object.entries(progress ?? {}).filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined))
export const MODEL_PROGRESS_STALE_MS = 60_000

/**
 * The output limit a call asks for when nobody configured one. Current flagship models write 32K
 * to 128K tokens, reasoning included; 64K leaves a 128K-context model room for its input, and a
 * smaller model's rejection is adapted per channel instead of capping every model at its size.
 */
export const DEFAULT_MAX_OUTPUT_TOKENS = 65_536
export const MAX_OUTPUT_TOKENS = 1_000_000
export const MAX_CONTEXT_WINDOW_TOKENS = 10_000_000
/** A stream that keeps producing is never cut short before this. */
export const DEFAULT_STREAM_SAFETY_MS = 60 * 60_000
export const MAX_STREAM_SAFETY_MS = 4 * 60 * 60_000
/** A request whose answer arrives in one piece shows no progress; this is all it is given. */
export const DEFAULT_ONE_SHOT_TIMEOUT_MS = 10 * 60_000
export const MAX_ONE_SHOT_TIMEOUT_MS = 60 * 60_000
/** Relays that buffer the whole answer and reasoning models that think silently start late. */
export const DEFAULT_FIRST_CHUNK_TIMEOUT_MS = 10 * 60_000
export const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000
/** The whole chat task includes multiple calls and review, rather than the old ten-minute cap. */
export const DEFAULT_CHAT_RUN_TIMEOUT_MS = 60 * 60_000
/** Concurrent language calls per account pool slot unless an administrator overrides it. */
export const DEFAULT_USER_MODEL_CONCURRENCY = 8
/** The most calls one connection or channel may be set to take at once. */
export const MAX_ENDPOINT_CONCURRENCY = 64
/** Allowlisted diagnostics only: no URLs, arbitrary headers or upstream error bodies. */
export const ModelCallDiagnosticsSchema = z.object({
  errorId: z.uuid().optional(),
  classificationStatus: z.enum(['classified', 'unclassified']).optional(),
  failureGroup: z.string().regex(/^failure_[a-f0-9]{16}$/).optional(),
  /** Version of shared failure classification; absent on historical observations. */
  classificationVersion: z.number().int().positive().optional(),
  protocolMode: z.enum(['schema', 'json', 'text']).optional(),
  /** Stable across compaction, protocol fallbacks, completion requests and transient retries. */
  logicalStepId: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/).optional(),
  toolProtocol: z.enum(['native', 'envelope', 'none']).optional(),
  callKind: z.enum(['creative', 'structured', 'auxiliary']).optional(),
  callAttempt: z.number().int().positive().optional(),
  requestCharacters: z.number().int().nonnegative().optional(),
  /** What the request was made of, in characters (media as a count): where input tokens come from. */
  requestComposition: z.object({
    system: z.number().int().nonnegative(),
    messages: z.number().int().nonnegative(),
    toolCalls: z.number().int().nonnegative(),
    toolResults: z.number().int().nonnegative(),
    tools: z.number().int().nonnegative(),
    media: z.number().int().nonnegative(),
  }).optional(),
  /** Optional hints sent with the call (an upstream that refuses one gets the call again without it). */
  promptCacheKeySent: z.boolean().optional(),
  reasoningEffort: z.enum(['low', 'medium', 'high']).optional(),
  estimatedInputTokens: z.number().int().nonnegative().optional(),
  /** Historical observations only; cumulative run quotas are no longer enforced. */
  runCallLimit: z.number().int().positive().optional(),
  runTokenLimit: z.number().int().positive().optional(),
  /** Input tokens the provider served from its prompt cache, when it reports them. */
  cacheReadTokens: z.number().int().nonnegative().optional(),
  /** Input tokens the provider wrote to its prompt cache, when it reports them. */
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  /** The usage field the cache figure was read from (upstreams name it differently); absent when none reports one. */
  cacheReportedBy: z.string().max(80).optional(),
  /** The field names of the upstream's own usage report, without values: shows what an upstream reports at all. */
  usageFields: z.array(z.string().max(80)).max(40).optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  providerRequestStarted: z.boolean().optional(),
  requestHash: z.string().length(64).optional(),
  resumeHash: z.string().length(64).optional(),
  receivedCharacters: z.number().int().nonnegative().optional(),
  totalTimeoutMs: milliseconds.optional(),
  firstChunkTimeoutMs: milliseconds.optional(),
  idleTimeoutMs: milliseconds.optional(),
  /** Which local connection/generation timer fired; unobservable upstream timeouts leave this absent. */
  timeoutPhase: z.enum(['connect', 'first_chunk', 'idle', 'total']).optional(),
  queueWaitMs: milliseconds.optional(),
  activeAtAdmission: z.number().int().positive().optional(),
  admissionCapacity: z.number().int().positive().optional(),
  /** Interval between the first and last meaningful deltas, within the call's duration. */
  outputMs: milliseconds.optional(),
  firstChunkMs: milliseconds.optional(),
  lastChunkMs: milliseconds.optional(),
  firstTextMs: milliseconds.optional(),
  firstReasoningMs: milliseconds.optional(),
  maxProgressGapMs: milliseconds.optional(),
  progressEvents: milliseconds.optional(),
  reasoningEvents: milliseconds.optional(),
  textEvents: milliseconds.optional(),
  reasoningTokens: milliseconds.optional(),
  responseHeadersMs: milliseconds.optional(),
  transportEvents: milliseconds.optional(),
  lastTransportMs: milliseconds.optional(),
  networkCode: z.string().max(64).optional(),
  failureSource: z.enum(['network', 'upstream', 'local_timeout']).optional(),
  requestOutcome: z.enum(['not_sent', 'rejected', 'unknown']).optional(),
  rawFinishReason: z.string().max(160).optional(),
  providerRequestId: z.string().max(200).optional(),
  httpStatus: z.number().int().min(100).max(599).optional(),
  /** The upstream's own error identifier, such as `context_length_exceeded`; never its message. */
  providerCode: z.string().max(64).optional(),
  /** The episode a creative call wrote. */
  targetEpisode: z.number().int().positive().optional(),
  /** The output limit the channel finally accepted after adapting to the model's rejections. */
  adaptedMaxOutputTokens: z.number().int().positive().optional(),
  usageKnown: z.boolean().optional(),
  failurePhase: z.enum(['preflight', 'queue', 'transport', 'completion', 'validation', 'persist']).optional(),
  /** The pool channel that served the call; absent for calls made before channel pools. */
  route: ModelCallRouteSchema.optional(),
  formatFallbacks: z.array(z.object({
    callId: z.string().max(200),
    mode: z.enum(['schema', 'json', 'text']),
    httpStatus: z.number().int().min(100).max(599).optional(),
    providerRequestId: z.string().max(200).optional(),
  })).max(3).optional(),
})
export type ModelCallDiagnostics = z.infer<typeof ModelCallDiagnosticsSchema>

/**
 * How long a language call is given, decided by what the call shows of its progress, not by what it
 * is for. A streaming call is judged by liveness: the first chunk and the gap between chunks decide
 * whether it is still alive, and its total is only a safety net against a stream that trickles
 * forever. A one-shot call shows nothing until it answers, so a total is all it can have. A caller
 * that has a fallback may give up sooner by its own deadline; that is its decision, not a limit.
 */
export const ModelExecutionLimitsSchema = z.object({
  firstChunkTimeoutMs: z.number().int().min(10_000).max(1_800_000),
  idleTimeoutMs: z.number().int().min(5_000).max(1_800_000),
  streamTimeoutMs: z.number().int().min(60_000).max(MAX_STREAM_SAFETY_MS),
  oneShotTimeoutMs: z.number().int().min(10_000).max(MAX_ONE_SHOT_TIMEOUT_MS),
})

export type ModelExecutionLimits = z.infer<typeof ModelExecutionLimitsSchema>
/** Generous on purpose: a slow model that is still answering must not be cut off by default. */
export function defaultModelExecutionLimits(): ModelExecutionLimits {
  return { firstChunkTimeoutMs: DEFAULT_FIRST_CHUNK_TIMEOUT_MS, idleTimeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
    streamTimeoutMs: DEFAULT_STREAM_SAFETY_MS, oneShotTimeoutMs: DEFAULT_ONE_SHOT_TIMEOUT_MS }
}

/**
 * The advisory text review is the final step of the active task, before its reply is saved.
 * Its budget is bounded by the task's remaining time. Actual reasoning/text progress counts;
 * heartbeats and empty events do not. A model that never starts or stalls is let go.
 */
export const QualityReviewSettingsSchema = z.object({
  enabled: z.boolean(),
  firstOutputTimeoutMs: z.number().int().min(10_000).max(600_000),
  idleTimeoutMs: z.number().int().min(5_000).max(300_000),
  totalTimeoutMs: z.number().int().min(30_000).max(900_000),
})

export type QualityReviewSettings = z.infer<typeof QualityReviewSettingsSchema>
export function defaultQualityReviewSettings(): QualityReviewSettings {
  return { enabled: true, firstOutputTimeoutMs: 180_000, idleTimeoutMs: 180_000, totalTimeoutMs: 600_000 }
}

/**
 * Platform-wide request limits. Every value is optional: an unset input or context limit leaves the
 * judgement to the upstream, whose rejection is classified for the author; an unset output limit
 * falls back to {@link DEFAULT_MAX_OUTPUT_TOKENS}, which each channel adapts down when its model
 * rejects it.
 */
export const ModelRequestLimitsSchema = z.object({
  maxInputCharacters: z.number().int().min(1000).max(10_000_000).optional(),
  maxOutputTokens: z.number().int().min(256).max(MAX_OUTPUT_TOKENS).optional(),
  contextWindowTokens: z.number().int().min(4096).max(MAX_CONTEXT_WINDOW_TOKENS).optional(),
})
export type ModelRequestLimits = z.infer<typeof ModelRequestLimitsSchema>
export const defaultModelRequestLimits: ModelRequestLimits = {}

/**
 * What one channel or connection knows about its model, set by whoever configured it. Everything
 * is optional: an empty object means "learn from the upstream".
 */
export const ModelEndpointLimitsSchema = z.object({
  maxOutputTokens: z.number().int().min(256).max(MAX_OUTPUT_TOKENS).optional(),
  contextWindowTokens: z.number().int().min(4096).max(MAX_CONTEXT_WINDOW_TOKENS).optional(),
  /** For relays that buffer the whole answer, or reasoning models that think silently. */
  firstChunkTimeoutMs: z.number().int().min(10_000).max(1_800_000).optional(),
  /** Calls this route takes at once. Absent: the platform's per-connection default. */
  concurrency: z.number().int().min(1).max(MAX_ENDPOINT_CONCURRENCY).optional(),
  /**
   * How an agent asks this route for tools. Absent: native calls once a probe proved the route
   * takes them, the text envelope until then. `text`: always the envelope, never probed — for a
   * relay whose native calls misbehave, or to test the envelope on purpose.
   */
  toolProtocol: z.enum(['text']).optional(),
})
export type ModelEndpointLimits = z.infer<typeof ModelEndpointLimitsSchema>

const count = z.number().int().nonnegative()
/**
 * How one route's model kept to the agent's tool protocol over the last week
 * (docs/design/agent-plaza/20 §7): its steps, the steps whose reply left the call out and were
 * asked for it alone, how many of those then called or said nothing was needed, and the replies
 * read only after a mechanical repair or with a part that could not be read.
 */
export const ProtocolComplianceSchema = z.object({
  steps: count, asked: count, completed: count, declined: count, repaired: count, problems: count,
})
export type ProtocolCompliance = z.infer<typeof ProtocolComplianceSchema>
export const PROTOCOL_COMPLIANCE_DAYS = 7

/** What a channel's upstream proved about one model by rejecting a request; never set by hand. */
export const DetectedModelCapabilitySchema = z.object({
  model: z.string().max(300),
  maxOutputTokens: z.number().int().positive().optional(),
  contextWindowTokens: z.number().int().positive().optional(),
  tokenParameter: z.enum(['max_tokens', 'max_completion_tokens']).optional(),
  /** Native tool protocol was confirmed for this route/model; absent means unproven. */
  toolCalling: z.boolean().optional(),
  /** False once the upstream refused a video input part for this model; absent means unknown. */
  videoInput: z.boolean().optional(),
  /** Agent steps over the last {@link PROTOCOL_COMPLIANCE_DAYS} days, by the protocol they used. */
  protocol: z.object({ native: ProtocolComplianceSchema.optional(), envelope: ProtocolComplianceSchema.optional() }).optional(),
  detectedAt: z.string().datetime(),
})
export type DetectedModelCapability = z.infer<typeof DetectedModelCapabilitySchema>


/**
 * What the author should do about a failed model call. The server keeps the stable code; every
 * surface derives the next step from it here, so a retry button never shows up for a failure a
 * retry cannot fix.
 */
export const AiFailureRecoverySchema = z.enum([
  /** Transient: network, provider outage, a stalled stream, an interrupted worker. */
  'retry',
  /** Rate limited: wait for `retryAfterMs`, then retry. */
  'retry_later',
  /** Key, access or model problem: open the connection settings or choose another model. */
  'fix_connection',
  /** Balance or allowance used up. */
  'billing',
  /** The input does not fit the model. */
  'reduce_input',
  /** The answer hit, or the model rejected, the output limit. */
  'output_limit',
  /** The upstream refused the content, or answered for the wrong target. */
  'change_request',
])
export type AiFailureRecovery = z.infer<typeof AiFailureRecoverySchema>

/** Bounded facts about a failure that help the author act; never an upstream message. */
export const AiFailureDetailsSchema = z.object({
  errorId: z.uuid().optional(),
  classificationStatus: z.enum(['classified', 'unclassified']).optional(),
  failureGroup: z.string().regex(/^failure_[a-f0-9]{16}$/).optional(),
  httpStatus: z.number().int().min(100).max(599).optional(),
  providerCode: z.string().max(64).optional(),
  retryAfterMs: z.number().int().nonnegative().optional(),
  /** Safe output facts used to distinguish a length stop from an interrupted stream. */
  finishReason: z.enum(['length', 'stop', 'content-filter', 'tool-calls', 'error', 'other']).optional(),
  receivedCharacters: z.number().int().nonnegative().optional(),
  maxCharacters: z.number().int().positive().optional(),
  /** Which liveness check ended a timed-out call. */
  phase: z.enum(['connect', 'first_chunk', 'idle', 'total', 'queue']).optional(),
  networkCode: z.string().max(64).optional(),
  failureSource: z.enum(['network', 'upstream', 'local_timeout']).optional(),
  requestOutcome: z.enum(['not_sent', 'rejected', 'unknown']).optional(),
  /**
   * Whose account the call ran on (`CredentialSource`): the platform's channel or the person's own
   * connection. An exhausted balance or a refused key is fixed by whoever owns that account.
   */
  credentialSource: z.enum(['system', 'user']).optional(),
})
export type AiFailureDetails = z.infer<typeof AiFailureDetailsSchema>

/** Some relays report a missing model as HTTP 503; also recognizes failures saved before classification was fixed. */
export const isModelUnavailableFailure = (code: string | undefined, details?: { providerCode?: unknown }): boolean =>
  code?.split(':')[0] === 'AI_MODEL_INVALID' || code?.split(':')[0] === 'LANGUAGE_MODEL_UNAVAILABLE'
  || (typeof details?.providerCode === 'string' && details.providerCode.toLowerCase() === 'model_not_found')

const recoveryByCode: Record<string, AiFailureRecovery> = {
  AI_PROVIDER_RATE_LIMITED: 'retry_later',
  LANGUAGE_MODEL_UNAVAILABLE: 'fix_connection',
  AI_PROVIDER_AUTH_FAILED: 'fix_connection', AI_PROVIDER_ACCESS_DENIED: 'fix_connection', AI_MODEL_INVALID: 'fix_connection',
  AI_PROVIDER_REQUEST_REJECTED: 'fix_connection', AI_CREDENTIAL_INVALID: 'fix_connection', AI_CREDENTIAL_REVOKED: 'fix_connection',
  AI_CREDENTIAL_RETIRED: 'fix_connection', AI_CREDENTIAL_MISSING: 'fix_connection', SCRIPT_AI_NOT_CONFIGURED: 'fix_connection',
  AI_SYSTEM_CREDENTIALS_DISABLED: 'fix_connection', AI_PROVIDER_ENDPOINT_INVALID: 'fix_connection',
  AI_PROVIDER_QUOTA_EXHAUSTED: 'billing', INSUFFICIENT_CREDITS: 'billing', QUOTA_TOKEN_EXHAUSTED: 'billing', MEMBERSHIP_REQUIRED: 'billing',
  AI_CONTEXT_TOO_LARGE: 'reduce_input', AI_REQUEST_TOO_LARGE: 'reduce_input',
  // INCOMPLETE is a `length` finish only; an empty or broken-off stream (EMPTY, INTERRUPTED) is retried.
  AI_OUTPUT_LIMIT: 'output_limit', AI_OUTPUT_INCOMPLETE: 'output_limit', AI_OUTPUT_LIMIT_REJECTED: 'output_limit',
  AI_OUTPUT_FILTERED: 'change_request', SCRIPT_EPISODE_OUTPUT_MISMATCH: 'change_request',
}

/** Unknown codes are treated as transient: retrying is the one action that cannot make things worse. */
export const aiFailureRecovery = (code: string | undefined): AiFailureRecovery =>
  recoveryByCode[code?.split(':')[0] ?? ''] ?? 'retry'
