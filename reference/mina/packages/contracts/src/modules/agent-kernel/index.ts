import { z } from 'zod'

import { CreateChatMessagePartSchema } from '../chat/chat.schemas'
import { ViewingDetailSchema } from '../media/viewing-detail'

/**
 * Agent sessions (docs/design/agent-plaza). Everything here is domain-neutral: a session knows
 * tools, gates, jobs and artifacts only as names and opaque payloads; what they mean belongs to
 * the capability pack that declared them.
 */
const isoDateTime = z.string().datetime()
const id = z.string().min(1).max(200)
const cursor = z.string().trim().min(1).max(2_000)

/** The reference namespace of agent cards in chat messages (`ChatRefPart.namespace`). */
export const AGENT_REF_NAMESPACE = 'agent'
export const AgentRefKindSchema = z.enum(['gate', 'job', 'artifact', 'notice'])

export const AgentAutonomySchema = z.enum(['auto', 'checkpoint', 'step'])
export const AgentSessionStatusSchema = z.enum(['idle', 'running', 'waiting_jobs', 'waiting_user', 'paused', 'failed'])
/** How much of the conversation is governed by the objective supervisor. */
export const AgentWorkModeSchema = z.enum(['conversation', 'task'])
/** Durable objective state; the chat session status remains a transport/UI fact. */
export const AgentWorkStatusSchema = z.enum(['idle', 'working', 'waiting_jobs', 'waiting_user', 'reconciling', 'paused', 'blocked', 'stalled', 'completed', 'failed'])
export const AgentObjectiveStatusSchema = z.enum(['active', 'waiting', 'reconciling', 'paused', 'blocked', 'stalled', 'completed', 'failed', 'cancelled'])
export const AgentToolSideEffectSchema = z.enum(['read', 'draft', 'spend'])

export const AgentPlanItemSchema = z.object({
  id: z.string().trim().min(1).max(60),
  title: z.string().trim().min(1).max(200),
  status: z.enum(['pending', 'active', 'done', 'skipped']),
})
export const AgentPlanSchema = z.array(AgentPlanItemSchema).max(24)

/** What the agent understood the person wants; visible and editable. */
export const AgentBriefItemSchema = z.object({
  label: z.string().trim().min(1).max(60), value: z.string().trim().max(600),
  /** The person's own words this fact rests on, as they wrote them. */
  quote: z.string().trim().min(1).max(300).optional(),
  /**
   * Whose this fact is, set by the platform, never by the agent: `person` when the quote is found in
   * what the person said (or the person wrote the brief), `reference` for what the agent recorded as
   * seen in the reference video, `agent` for the agent's own reading.
   */
  from: z.enum(['person', 'reference', 'agent']).optional(),
})

export const AgentBriefSchema = z.object({
  items: z.array(AgentBriefItemSchema).max(16).default([]),
  /** What the agent assumed where the person did not say. */
  assumptions: z.array(z.string().trim().min(1).max(300)).max(12).default([]),
})

export const AgentBudgetSchema = z.object({
  /** Credits this session may spend; absent: every spend asks first. */
  limit: z.number().nonnegative().optional(),
  spent: z.number().nonnegative(),
  /** Estimated cost of work still running. */
  reserved: z.number().nonnegative(),
})

export const AgentObjectiveMetricsSchema = z.object({
  reviewRoundCount: z.number().int().nonnegative().default(0), finalCheckCount: z.number().int().nonnegative().default(0),
  watchCount: z.number().int().nonnegative().default(0), watchCacheHitCount: z.number().int().nonnegative().default(0),
  watchVideoCount: z.number().int().nonnegative().default(0), watchFrameCount: z.number().int().nonnegative().default(0),
  watchFallbackCount: z.number().int().nonnegative().default(0), watchTokens: z.number().int().nonnegative().default(0),
  exportCount: z.number().int().nonnegative().default(0), agentRegenerationCount: z.number().int().nonnegative().default(0),
  personRegenerationCount: z.number().int().nonnegative().default(0), editRepairCount: z.number().int().nonnegative().default(0),
  windDownCount: z.number().int().nonnegative().default(0),
  turnCount: z.number().int().nonnegative(), modelCallCount: z.number().int().nonnegative(), toolCallCount: z.number().int().nonnegative(),
  duplicateToolCallCount: z.number().int().nonnegative(), toolFailureCount: z.number().int().nonnegative(), unknownOutcomeCount: z.number().int().nonnegative(),
  progressCount: z.number().int().nonnegative(), noProgressCorrectionCount: z.number().int().nonnegative(), stalledCount: z.number().int().nonnegative(),
  resumeCount: z.number().int().nonnegative(), approvalRequestedCount: z.number().int().nonnegative(), approvalAcceptedCount: z.number().int().nonnegative(),
  approvalRejectedCount: z.number().int().nonnegative(), questionCount: z.number().int().nonnegative(), userCorrectionCount: z.number().int().nonnegative(),
  prerequisiteFailureCount: z.number().int().nonnegative(),
  objectiveRecoveryCount: z.number().int().nonnegative().default(0), objectiveRecoveryLatencyMs: z.number().int().nonnegative().default(0),
  inboxTurnCount: z.number().int().nonnegative().default(0), inboxLatencyMs: z.number().int().nonnegative().default(0),
  /** Model steps that asked for tools natively / in the text envelope; envelopes read after a mechanical repair / with an unreadable part;
   * envelope replies without a block whose calls came from asking for the block in the same step; calls whose arguments fit only
   * after a value of the wrong JSON type was read as the value it spells. */
  nativeStepCount: z.number().int().nonnegative().default(0), envelopeStepCount: z.number().int().nonnegative().default(0),
  envelopeRepairCount: z.number().int().nonnegative().default(0), envelopeProblemCount: z.number().int().nonnegative().default(0),
  envelopeCompletionCount: z.number().int().nonnegative().default(0), coercedArgumentCount: z.number().int().nonnegative().default(0),
  /** Times finishing was turned into one look back over the brief before the objective closed. */
  finishCheckCount: z.number().int().nonnegative().default(0),
  /** Where the objective's time went: the agent's own turns, its background jobs, waiting on the person. */
  turnMs: z.number().int().nonnegative().default(0), jobMs: z.number().int().nonnegative().default(0),
  personWaitMs: z.number().int().nonnegative().default(0),
  /** Job ends that opened a review only the person could answer, so no turn was spent saying so. */
  reviewWakeSkippedCount: z.number().int().nonnegative().default(0),
})

export const AgentCostEstimateSchema = z.object({
  credits: z.number().nonnegative().optional(),
  /** What will be produced, for accounts that pay their own provider. */
  units: z.array(z.object({ label: z.string().max(120), count: z.number().int().nonnegative() })).max(8).optional(),
})

/** A reference to something a capability pack produced; the pack's panel renders it. */
export const AgentArtifactRefSchema = z.object({
  pack: z.string().min(1).max(60),
  kind: z.string().min(1).max(60),
  id: z.string().max(200).optional(),
  version: z.number().int().nonnegative().optional(),
  /** Content digest used when a review must remain tied to one exact version. */
  hash: z.string().max(128).optional(),
  label: z.string().max(300).optional(),
  /** The parts of the artifact this work changed (asset state refs, shot ids), for a review to show. */
  refs: z.array(z.string().min(1).max(200)).max(30).optional(),
})

export const AgentArtifactSummarySchema = z.object({
  pack: z.string().min(1).max(60),
  kind: z.string().min(1).max(60),
  titleMessageKey: z.string().min(1).max(200),
  /** Key of the web panel that renders this artifact. */
  panel: z.string().min(1).max(60),
  /** Short live reading for the tab ("8", "5/8"); absent while nothing exists. */
  count: z.string().max(40).optional(),
  exists: z.boolean(),
  /** Something in it failed or needs the person. */
  attention: z.boolean().default(false),
})

export const AgentGateKindSchema = z.enum(['approval', 'review', 'question'])
export const AgentGateStatusSchema = z.enum(['open', 'approved', 'rejected', 'answered', 'superseded'])

export const AgentGatePayloadSchema = z.object({
  title: z.string().trim().min(1).max(300),
  summary: z.string().max(2_000).optional(),
  /** approval: what will be touched. */
  items: z.array(z.object({ label: z.string().max(200), detail: z.string().max(400).optional() })).max(60).optional(),
  estimate: AgentCostEstimateSchema.optional(),
  /** approval: credits beyond the session's budget; approving adds them. */
  overBudgetBy: z.number().nonnegative().optional(),
  /** What the tool call rests on: the person's words, or the plan item. */
  basis: z.string().max(600).optional(),
  /** review: what to look at. */
  artifact: AgentArtifactRefSchema.optional(),
  /** question */
  options: z.array(z.object({ id: z.string().min(1).max(60), label: z.string().min(1).max(200), detail: z.string().max(400).optional() })).max(6).optional(),
  allowCustom: z.boolean().optional(),
})

export const AgentGateResolutionSchema = z.object({
  note: z.string().max(4_000).optional(),
  optionId: z.string().max(60).optional(),
  text: z.string().max(4_000).optional(),
  /** review: the person changed the artifact before passing it. */
  edited: z.boolean().optional(),
  /** approval: this tool no longer asks in this session. */
  granted: z.boolean().optional(),
  /** review: the person wrote what to change in a message while the review was open; `note` holds it. */
  byMessage: z.boolean().optional(),
})

export const AgentGateSchema = z.object({
  id,
  sessionId: id,
  kind: AgentGateKindSchema,
  status: AgentGateStatusSchema,
  tool: z.string().max(120).optional(),
  payload: AgentGatePayloadSchema,
  resolution: AgentGateResolutionSchema.optional(),
  createdAt: isoDateTime,
  resolvedAt: isoDateTime.optional(),
})

export const AgentJobStatusSchema = z.enum(['running', 'succeeded', 'partial', 'failed', 'cancelled'])
export const AgentJobSchema = z.object({
  id,
  sessionId: id,
  tool: z.string().max(120),
  title: z.string().max(300),
  status: AgentJobStatusSchema,
  progress: z.object({ done: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), total: z.number().int().nonnegative() }),
  summary: z.string().max(2_000).optional(),
  artifacts: z.array(AgentArtifactRefSchema).max(12).optional(),
  startedAt: isoDateTime,
  nextCheckAt: isoDateTime.optional(),
  settledAt: isoDateTime.optional(),
})

/** Live reasons an objective is waiting; projected from the authoritative gate/job records. */
export const AgentObjectiveWaitingForSchema = z.object({
  decisions: z.array(z.object({ id, kind: AgentGateKindSchema, title: z.string().max(300) })).max(200),
  jobs: z.array(z.object({
    id, title: z.string().max(300),
    progress: z.object({ done: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), total: z.number().int().nonnegative() }),
    nextCheckAt: isoDateTime.optional(),
  })).max(200),
  unknownOutcomes: z.array(z.object({ id, callId: id, tool: z.string().max(120), summary: z.string().max(500) })).max(200).optional(),
  modelUsage: z.object({ unknownCalls: z.number().int().nonnegative(), reservedCredits: z.number().nonnegative(), unpricedCalls: z.number().int().nonnegative() }).optional(),
  nextWakeAt: isoDateTime.optional(),
})

export const AgentSessionSummarySchema = z.object({
  id,
  agentKey: z.string().min(1).max(60),
  threadId: id,
  title: z.string().optional(),
  status: AgentSessionStatusSchema,
  workMode: AgentWorkModeSchema,
  workStatus: AgentWorkStatusSchema,
  workGoal: z.string().optional(),
  workStopReason: z.string().optional(),
  noProgressCount: z.number().int().nonnegative(),
  lastProgressAt: isoDateTime.optional(),
  autonomy: AgentAutonomySchema,
  plan: z.object({ done: z.number().int().nonnegative(), total: z.number().int().nonnegative() }),
  openGates: z.number().int().nonnegative(),
  activeJobs: z.number().int().nonnegative(),
  lastActivityAt: isoDateTime,
  createdAt: isoDateTime,
})

export const AgentSessionSettingsSchema = z.object({
  reviewRounds: z.number().int().min(0).max(100).optional(),
  editing: z.enum(['simple', 'advanced']).optional(),
  /** How much picture models see when they look at videos (reference analysis, watching, review). */
  viewing: ViewingDetailSchema.optional(),
})
export type AgentSessionSettings = z.infer<typeof AgentSessionSettingsSchema>

export const AgentSessionSchema = AgentSessionSummarySchema.extend({
  settings: AgentSessionSettingsSchema.optional(),
  /** Durable objective state. Session work fields are a compatibility projection. */
  objective: z.object({
    id, goal: z.string().max(4_000), revision: z.number().int().positive(), status: AgentObjectiveStatusSchema,
    stopReason: z.string().optional(),
    /** What stopped it, when a code says more than the reason (a missing provider key, a refused queue). */
    stopDetail: z.object({ code: z.string().max(120).optional() }).optional(),
    /** A passing provider fault: the task tries again then, once. */
    retryAt: isoDateTime.optional(),
    /** The model calls the task has made and the tokens they used, for reporting. */
    usage: z.object({ calls: z.number().int().nonnegative(), inputTokens: z.number().int().nonnegative(), cacheReadTokens: z.number().int().nonnegative().optional(), outputTokens: z.number().int().nonnegative() }).optional(),
    noProgressCount: z.number().int().nonnegative(),
    lastProgressAt: isoDateTime.optional(), lastHeartbeatAt: isoDateTime, nextWakeAt: isoDateTime.optional(), controlRevision: z.number().int().positive(),
    waitingFor: AgentObjectiveWaitingForSchema.optional(),
    metrics: AgentObjectiveMetricsSchema,
    budget: AgentBudgetSchema,
  }).optional(),
  model: z.string().optional(),
  budget: AgentBudgetSchema,
  planItems: AgentPlanSchema,
  brief: AgentBriefSchema,
  /** Tools the person stopped being asked about in this session. */
  granted: z.array(z.string().max(120)).max(60),
  artifacts: z.array(AgentArtifactSummarySchema).max(24),
  /** Opaque per-pack workspace references for the pack's own panels. */
  workspaces: z.record(z.string(), z.unknown()),
  /**
   * Every open gate and running job, plus the most recent settled ones (`AGENT_SESSION_RECENT_SETTLED`
   * of each). Older ones are read by id or page from the session's gates and jobs routes.
   */
  gates: z.array(AgentGateSchema).max(200),
  jobs: z.array(AgentJobSchema).max(200),
  /** How many gates and jobs the session has in all, whether or not they are carried here. */
  records: z.object({ gates: z.number().int().nonnegative(), jobs: z.number().int().nonnegative() }),
})

/** Settled gates and jobs a session read carries beside the open and running ones. */
export const AGENT_SESSION_RECENT_SETTLED = 20
export const AGENT_SESSION_RECORD_PAGE = 50

/** A card on the plaza. */
export const AgentCardSchema = z.object({
  key: z.string().min(1).max(60),
  titleMessageKey: z.string().min(1).max(200),
  descriptionMessageKey: z.string().min(1).max(200),
  highlights: z.array(z.string().min(1).max(200)).max(6),
  starters: z.array(z.object({ labelMessageKey: z.string().min(1).max(200), textMessageKey: z.string().min(1).max(200) })).max(6),
  defaults: z.object({ autonomy: AgentAutonomySchema, model: z.string().optional() }),
  /** The capability packs the agent works with, so a client knows which setup it can offer. */
  packs: z.array(z.string().min(1).max(60)).max(20).default([]),
})
export const AgentCatalogResponseSchema = z.object({ items: z.array(AgentCardSchema) })

/** What the person is looking at when they send a message; a fact for the agent, never an instruction. */
export const AgentFocusSchema = z.object({
  panel: z.string().max(60).optional(),
  selection: z.array(z.object({ kind: z.string().min(1).max(60), id: z.string().min(1).max(200), label: z.string().max(200).optional() })).max(12).optional(),
})

const AgentMessageInputSchema = z.object({
  clientMessageId: z.string().trim().min(1).max(120).optional(),
  parts: z.array(CreateChatMessagePartSchema).min(1).max(32),
  focus: AgentFocusSchema.optional(),
})

export const CreateAgentSessionSchema = z.object({
  settings: AgentSessionSettingsSchema.optional(),
  agentKey: z.string().min(1).max(60),
  mode: AgentWorkModeSchema.optional(),
  workGoal: z.string().trim().min(1).max(4_000).optional(),
  autonomy: AgentAutonomySchema.optional(),
  budgetCredits: z.number().nonnegative().max(1_000_000).optional(),
  model: z.string().min(1).max(300).optional(),
  /** Absent: the session is opened empty, so files can be attached to its conversation before the first message. */
  message: AgentMessageInputSchema.optional(),
  /** What each capability's workspace starts from, by pack (production: generation settings). Opaque here; the pack validates it. */
  setup: z.record(z.string().min(1).max(60), z.unknown()).optional(),
})

export const SendAgentMessageSchema = AgentMessageInputSchema

export const UpdateAgentSessionSchema = z.object({
  settings: AgentSessionSettingsSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  /** Explicitly switches the objective supervisor on or off for an existing session. */
  mode: AgentWorkModeSchema.optional(),
  /** Reopens a stalled or blocked task after the person has reviewed it. */
  resume: z.literal(true).optional(),
  workGoal: z.string().trim().min(1).max(4_000).nullable().optional(),
  autonomy: AgentAutonomySchema.optional(),
  budgetCredits: z.number().nonnegative().max(1_000_000).nullable().optional(),
  model: z.string().min(1).max(300).nullable().optional(),
  /** Setup for a pack whose workspace does not exist yet (a session opened early to attach files); ignored once it does. */
  setup: z.record(z.string().min(1).max(60), z.unknown()).optional(),
  paused: z.boolean().optional(),
  brief: AgentBriefSchema.optional(),
  /** Tools whose "stop asking" grant the person withdraws; they ask before every spend again. */
  revokeGrants: z.array(z.string().min(1).max(120)).min(1).max(60).optional(),
}).superRefine((input, context) => {
  if (input.resume && (input.paused === true || input.mode === 'conversation')) context.addIssue({
    code: 'custom', path: ['resume'], message: 'A resumed task cannot also be paused or switched to conversation mode.' })
})

export const ResolveAgentGateSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approve'), grant: z.boolean().optional(), addBudget: z.number().nonnegative().max(1_000_000).optional() }),
  z.object({ decision: z.literal('reject'), note: z.string().trim().max(4_000).optional() }),
  z.object({ decision: z.literal('pass') }),
  z.object({ decision: z.literal('answer'), optionId: z.string().min(1).max(60).optional(), text: z.string().trim().min(1).max(4_000).optional() })
    .refine(input => Boolean(input.optionId || input.text), { message: 'Choose an option or write an answer.' }),
])

/** A tool the person runs themselves from a workspace panel: the exact call, with no model step. */
export const AgentDirectActionSchema = z.object({
  tool: z.string().min(1).max(80),
  args: z.record(z.string(), z.unknown()).default({}),
  /** The same request sent twice is one call. */
  clientRequestId: z.string().min(8).max(120),
})
export const AgentDirectEstimateSchema = AgentDirectActionSchema.omit({ clientRequestId: true })
/**
 * Why a direct action did not run or failed, for the person: `summary`/`refusal` are written for
 * the model (English, technical); the code is what a client translates.
 */
export const AgentActionFailureCodeSchema = z.enum(['session_missing', 'control_changed', 'objective_changed', 'already_running', 'unknown_tool', 'invalid_arguments',
  'paused', 'prerequisite_missing', 'busy', 'estimate_failed', 'budget_exceeded', 'tool_rejected', 'tool_failed', 'nothing_to_do'])
export const AgentDirectEstimateResponseSchema = z.object({ estimate: AgentCostEstimateSchema.optional(), refusal: z.string().max(4_000).optional(), refusalCode: AgentActionFailureCodeSchema.optional() })

export const StopAgentSessionSchema = z.object({ cancelJobs: z.boolean().default(false) })

/** A person may resolve an unknown downstream side effect only after checking the provider or workspace. */
export const ResolveAgentUnknownSchema = z.object({
  outcome: z.enum(['succeeded', 'not_executed']),
  note: z.string().trim().min(3).max(4_000),
})

export const ListAgentSessionsQuerySchema = z.object({
  cursor: cursor.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  agentKey: z.string().min(1).max(60).optional(),
})
export const AgentSessionListResponseSchema = z.object({ items: z.array(AgentSessionSummarySchema), nextCursor: z.string().optional() })
export const AgentSessionParamsSchema = z.object({ sessionId: id })
/**
 * A session's gates or jobs beyond what the session read carries: by id (`ids`, comma-separated),
 * or newest first in pages, each page continuing after the last id of the one before.
 */
export const AgentSessionRecordsQuerySchema = z.object({
  ids: z.string().max(AGENT_SESSION_RECORD_PAGE * 80).optional()
    .transform(value => value ? [...new Set(value.split(',').map(item => item.trim()).filter(Boolean))] : undefined)
    .pipe(z.array(id).max(AGENT_SESSION_RECORD_PAGE).optional()),
  cursor: id.optional(),
  limit: z.coerce.number().int().min(1).max(AGENT_SESSION_RECORD_PAGE).default(AGENT_SESSION_RECORD_PAGE),
})
export const AgentGatePageSchema = z.object({ items: z.array(AgentGateSchema).max(AGENT_SESSION_RECORD_PAGE), nextCursor: id.optional() })
export const AgentJobPageSchema = z.object({ items: z.array(AgentJobSchema).max(AGENT_SESSION_RECORD_PAGE), nextCursor: id.optional() })
export const AgentWorkspaceParamsSchema = z.object({ sessionId: id, pack: z.string().min(1).max(60) })
/** A pack's view of its workspace; its shape belongs to the pack and its panels. */
export const AgentWorkspaceViewResponseSchema = z.object({ view: z.unknown() })
export const AgentGateParamsSchema = z.object({ sessionId: id, gateId: id })
export const AgentUnknownCallParamsSchema = z.object({ sessionId: id, callId: id })
export const AgentSessionResponseSchema = z.object({ session: AgentSessionSchema })
export const AgentSendResponseSchema = z.object({ session: AgentSessionSchema, messageId: id })
export const AgentCreateResponseSchema = z.object({ session: AgentSessionSchema, messageId: id.optional() })
export const AgentDirectActionResponseSchema = z.object({ session: AgentSessionSchema, result: z.object({ status: z.string().max(40), summary: z.string(), code: AgentActionFailureCodeSchema.optional() }) })
export type AgentActionFailureCode = z.infer<typeof AgentActionFailureCodeSchema>

export type AgentAutonomy = z.infer<typeof AgentAutonomySchema>
export type AgentSessionStatus = z.infer<typeof AgentSessionStatusSchema>
export type AgentWorkMode = z.infer<typeof AgentWorkModeSchema>
export type AgentWorkStatus = z.infer<typeof AgentWorkStatusSchema>
export type AgentObjectiveStatus = z.infer<typeof AgentObjectiveStatusSchema>
export type AgentToolSideEffect = z.infer<typeof AgentToolSideEffectSchema>
export type AgentPlanItem = z.infer<typeof AgentPlanItemSchema>
export type AgentBrief = z.infer<typeof AgentBriefSchema>
export type AgentBudget = z.infer<typeof AgentBudgetSchema>
export type AgentObjectiveMetrics = z.infer<typeof AgentObjectiveMetricsSchema>
export type AgentCostEstimate = z.infer<typeof AgentCostEstimateSchema>
export type AgentArtifactRef = z.infer<typeof AgentArtifactRefSchema>
export type AgentArtifactSummary = z.infer<typeof AgentArtifactSummarySchema>
export type AgentGateKind = z.infer<typeof AgentGateKindSchema>
export type AgentGateStatus = z.infer<typeof AgentGateStatusSchema>
export type AgentGatePayload = z.infer<typeof AgentGatePayloadSchema>
export type AgentGateResolution = z.infer<typeof AgentGateResolutionSchema>
export type AgentGate = z.infer<typeof AgentGateSchema>
export type AgentJobStatus = z.infer<typeof AgentJobStatusSchema>
export type AgentJob = z.infer<typeof AgentJobSchema>
export type AgentSessionSummary = z.infer<typeof AgentSessionSummarySchema>
export type AgentSession = z.infer<typeof AgentSessionSchema>
export type AgentCard = z.infer<typeof AgentCardSchema>
export type AgentFocus = z.infer<typeof AgentFocusSchema>
export type CreateAgentSession = z.infer<typeof CreateAgentSessionSchema>
export type SendAgentMessage = z.infer<typeof SendAgentMessageSchema>
export type UpdateAgentSession = z.infer<typeof UpdateAgentSessionSchema>
export type ResolveAgentGate = z.infer<typeof ResolveAgentGateSchema>
export type AgentDirectAction = z.infer<typeof AgentDirectActionSchema>
export type ResolveAgentUnknown = z.infer<typeof ResolveAgentUnknownSchema>
export type ListAgentSessionsQuery = z.infer<typeof ListAgentSessionsQuerySchema>
export type AgentSessionRecordsQuery = z.infer<typeof AgentSessionRecordsQuerySchema>
export type AgentGatePage = z.infer<typeof AgentGatePageSchema>
export type AgentJobPage = z.infer<typeof AgentJobPageSchema>
