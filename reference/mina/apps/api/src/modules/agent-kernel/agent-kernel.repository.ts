import type {
  AgentArtifactRef, AgentAutonomy, AgentBrief, AgentControlVersion, AgentFocus, AgentGateKind, AgentGatePayload, AgentGateResolution, AgentGateStatus, AgentJobStatus,
  AgentPlanItem, AgentSessionStatus, AgentWorkMode, AgentWorkStatus, AgentSessionSettings,
} from '@mina/contracts/modules/agent-kernel'
import type { MinaLocale } from '@mina/i18n'

import type { MinaDbTransaction } from '../../db/client'
import type { ReviewBatch } from './domain/review-batch'
import type { UnreadObservation } from './domain/observations'
import type { JobTargetStatus, ReviewPart } from './public/capability'
import type { ActiveRunRecord, PendingUserTurnRecord } from './public/runtime-state'

/** An explicit panel selection waiting for its last prerequisite. It carries no consent to run. */
export interface GenerationSelection {
  gateId: string
  workspace: string
  tool: string
  version: number
  args: Record<string, unknown>
  key: string
  expected: AgentControlVersion
}

export interface SessionRecord {
  id: string
  permissionRevision: number
  revision: number
  accountId: string
  userId: string
  threadId: string
  title?: string
  agentKey: string
  agentVersion: number
  activeObjectiveId?: string
  status: AgentSessionStatus
  workMode: AgentWorkMode
  workStatus: AgentWorkStatus
  workGoal?: string
  workStopReason?: string
  noProgressCount: number
  lastProgressAt?: string
  lastHeartbeatAt?: string
  paused: boolean
  autonomy: AgentAutonomy
  settings?: AgentSessionSettings
  granted: string[]
  budgetCredits?: number
  spentCredits: number
  reservedCredits: number
  model?: string
  locale?: MinaLocale
  workspaces: Record<string, { ref: unknown; fingerprint?: string
    state?: import('./public/capability').PackState
    acceptedParts?: Record<string, ReviewPart[]>; reviewBatch?: ReviewBatch; generationSelection?: GenerationSelection
    unreadObservation?: UnreadObservation }>
  brief: AgentBrief
  plan: AgentPlanItem[]
  focus?: AgentFocus
  summary?: string
  summaryThroughSeq: number
  turnSteps: number
  activeRun?: ActiveRunRecord
  pendingUserTurn?: PendingUserTurnRecord
  lastRunFailed: boolean
  wakePending: boolean
  lastActivityAt: string
  checkAt?: string
  deletedAt?: string
  createdAt: string
}

export type SessionPatch = Partial<Pick<SessionRecord,
  'permissionRevision' | 'status' | 'workMode' | 'workStatus' | 'noProgressCount'
  | 'paused' | 'autonomy' | 'settings' | 'granted' | 'spentCredits' | 'reservedCredits' | 'workspaces' | 'brief' | 'plan' | 'summary'
  | 'summaryThroughSeq' | 'turnSteps' | 'lastRunFailed' | 'wakePending' | 'lastActivityAt' | 'agentVersion' | 'locale'>> & {
  activeObjectiveId?: string | null
  budgetCredits?: number | null
  model?: string | null
  focus?: AgentFocus | null
  activeRun?: ActiveRunRecord | null
  pendingUserTurn?: PendingUserTurnRecord | null
  workGoal?: string | null
  workStopReason?: string | null
  lastProgressAt?: string | null
  checkAt?: string | null
}

export type ItemKind = 'user' | 'assistant' | 'tool_result' | 'notice' | 'summary'

export interface ItemRecord {
  sessionId: string
  seq: number
  kind: ItemKind
  runId?: string
  refId?: string
  payload: Record<string, unknown>
  tokenEstimate: number
}

export interface NewItem {
  kind: ItemKind
  runId?: string
  /** tool_result: the call id; user: the chat message id. A second insert with the same key is ignored. */
  refId?: string
  payload: Record<string, unknown>
}

export interface JobRecord {
  /** The durable call that started a running job defines the input it belongs to. */
  scope?: AgentControlVersion
  id: string
  sessionId: string
  accountId: string
  callId: string
  pack: string
  tool: string
  args: Record<string, unknown>
  title: string
  status: AgentJobStatus
  totalTargets: number
  settledTargets: number
  failedTargets: number
  estimateCredits: number
  result?: { summary: string; suggestion?: import('@mina/contracts/modules/agent-kernel').AgentJobSuggestion; data?: unknown; artifacts?: AgentArtifactRef[]
    /** The whole result when summary/data were shortened for the working log; read with read_result. */
    full?: { summary: string; data?: unknown } }
  deadlineAt?: string
  nextCheckAt?: string
  startedAt: string
  settledAt?: string
}

export interface JobTargetRecord { kind: string; refId: string; jobId: string; sessionId: string; status: JobTargetStatus }

export interface GateRecord {
  planId?: string
  permissionRevision?: number
  toolVersion?: number
  resolvedByUserId?: string
  id: string
  sessionId: string
  accountId: string
  kind: AgentGateKind
  status: AgentGateStatus
  pack?: string
  tool?: string
  callId?: string
  objectiveId?: string
  objectiveRevision?: number
  controlRevision?: number
  args?: Record<string, unknown>
  estimateCredits?: number
  payload: AgentGatePayload
  resolution?: AgentGateResolution
  createdAt: string
  resolvedAt?: string
}

/**
 * A slice of a session's gates or jobs, newest first: only settled ones (`settled`), only the
 * given ids (`ids`), or the ones after the record `after` in that order.
 */
export interface SessionRecordQuery { limit: number; settled?: boolean; ids?: readonly string[]; after?: string }

export interface SessionListRow extends SessionRecord { openGates: number; activeJobs: number }

export type ObjectiveStatus = 'active' | 'waiting' | 'reconciling' | 'paused' | 'blocked' | 'stalled' | 'completed' | 'failed' | 'cancelled'

/** Durable, privacy-safe counters used to evaluate an objective without storing model reasoning. */
export interface AgentObjectiveMetrics {
  reviewRoundCount: number
  finalCheckCount: number
  watchCount: number
  watchCacheHitCount: number
  watchVideoCount: number
  watchFrameCount: number
  watchFallbackCount: number
  watchTokens: number
  exportCount: number
  agentRegenerationCount: number
  personRegenerationCount: number
  editRepairCount: number
  windDownCount: number

  turnCount: number
  modelCallCount: number
  toolCallCount: number
  duplicateToolCallCount: number
  toolFailureCount: number
  unknownOutcomeCount: number
  progressCount: number
  noProgressCorrectionCount: number
  stalledCount: number
  resumeCount: number
  approvalRequestedCount: number
  approvalAcceptedCount: number
  approvalRejectedCount: number
  questionCount: number
  userCorrectionCount: number
  prerequisiteFailureCount: number
  objectiveRecoveryCount: number
  /** Sum of milliseconds from last activity to a persisted orphan continuation. */
  objectiveRecoveryLatencyMs: number
  inboxTurnCount: number
  /** Sum of oldest pending-message wait times across consumed inbox batches. */
  inboxLatencyMs: number
  /** Model steps that asked for tools as native calls. */
  nativeStepCount: number
  /** Model steps that asked for tools in the text envelope. */
  envelopeStepCount: number
  /** Envelopes read only after a mechanical repair. */
  envelopeRepairCount: number
  /** Envelopes with a part that could not be read. */
  envelopeProblemCount: number
  /** Envelope replies without a block whose calls came from asking for the block in the same step. */
  envelopeCompletionCount: number
  /** Calls whose arguments fit only after a value of the wrong JSON type was read as the value it spells. */
  coercedArgumentCount: number
  /** Times finishing was turned into one look back over the brief before the objective closed. */
  finishCheckCount: number
  /** Where the objective's time went: the agent's own turns, its background jobs, waiting on the person. */
  turnMs: number
  jobMs: number
  personWaitMs: number
  /** Job ends that opened a review only the person could answer, so no turn was spent saying so. */
  reviewWakeSkippedCount: number
}

export interface ObjectiveRecord {
  id: string
  sessionId: string
  accountId: string
  goal: string
  revision: number
  status: ObjectiveStatus
  stopReason?: string
  stopDetail?: Record<string, unknown>
  noProgressCount: number
  lastProgressAt?: string
  lastHeartbeatAt?: string
  nextWakeAt?: string
  controlRevision: number
  budgetCredits?: number
  spentCredits: number
  reservedCredits: number
  metrics: AgentObjectiveMetrics
  completedAt?: string
  createdAt: string
  updatedAt: string
}

export interface ObjectiveStepRecord {
  id: string
  objectiveId: string
  stepKey: string
  title: string
  status: 'pending' | 'active' | 'done' | 'skipped'
  artifactRefs: string[]
  revision: number
  createdAt: string
  updatedAt: string
}

export type ObjectivePatch = Partial<Pick<ObjectiveRecord,
  'goal' | 'revision' | 'status' | 'noProgressCount' | 'controlRevision'
  | 'spentCredits' | 'reservedCredits'>> & {
    budgetCredits?: number | null
    stopReason?: string | null
    stopDetail?: Record<string, unknown> | null
    lastProgressAt?: string | null
    lastHeartbeatAt?: string | null
    nextWakeAt?: string | null
    completedAt?: string | null
  }

export interface ToolCallRecord {
  planId?: string
  toolVersion?: number
  controlRevision?: number
  permissionRevision?: number
  reservedAt?: string
  actor?: string
  decision?: unknown
  id: string
  sessionId: string
  objectiveId?: string
  objectiveRevision: number
  callId: string
  name: string
  args: Record<string, unknown>
  argsHash: string
  idempotencyKey: string
  estimateCredits: number
  status: 'intent' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown_outcome'
  intentAt: string
  startedAt?: string
  finishedAt?: string
  leaseUntil?: string
  leasedBy?: string
  receipt?: unknown
  result?: unknown
  errorCode?: string
  errorMessage?: string
}

export interface OutboxRecord {
  id: string
  sessionId: string
  objectiveId?: string
  eventKey: string
  kind: string
  payload: Record<string, unknown>
  status: 'pending' | 'claimed' | 'sent' | 'failed'
  availableAt: string
  attempts: number
  claimedBy?: string
  leaseUntil?: string
  createdAt: string
  sentAt?: string
}

export type ToolCallSettlement = {
  status: ToolCallRecord['status']
  timestamp: string
  creditSettlement?: { objectiveId?: string; reserved: number; spent: number }
  receipt?: unknown
  result?: unknown
  /** Appended atomically with resolving an unknown outcome, before its wake can be consumed. */
  toolResult?: Record<string, unknown>
  errorCode?: string
  errorMessage?: string
} & (
  | { workerId: string; expectedStatus?: never }
  | { workerId?: never; expectedStatus: 'intent' | 'unknown_outcome' }
)

export interface TerminalSettlement {
  callId: string
  workerId: string
  runId?: string
  timestamp: string
  result: import('./domain/transcript').ToolResultPayload
  skipped: ReadonlyArray<{ id: string; name: string }>
  validate?(tx: MinaDbTransaction): Promise<boolean>
}

/** Persistence of sessions, their item log, background jobs and gates. */
export interface AgentKernelRepository {
  readonly execution?: import('./execution-store').ExecutionStore
  createSession(input: Pick<SessionRecord, 'id' | 'accountId' | 'userId' | 'threadId' | 'agentKey' | 'agentVersion' | 'autonomy'>
  & { budgetCredits?: number; model?: string; locale?: MinaLocale; workMode?: AgentWorkMode; workGoal?: string; settings?: AgentSessionSettings }): Promise<SessionRecord>
  findSession(accountId: string, sessionId: string): Promise<SessionRecord | undefined>
  findSessionById(sessionId: string, tx?: MinaDbTransaction, mode?: 'settlement'): Promise<SessionRecord | undefined>
  findSessionByThread(threadId: string, tx?: MinaDbTransaction): Promise<SessionRecord | undefined>
  listSessions(accountId: string, input: { cursor?: string; limit: number; agentKey?: string }): Promise<{ items: SessionListRow[]; nextCursor?: string }>
  updateSession(sessionId: string, patch: SessionPatch, tx?: MinaDbTransaction): Promise<SessionRecord | undefined>
  /** Runs `change` on the row while it is locked; returns the row after the change. */
  lockSession<T>(sessionId: string, change: (session: SessionRecord, tx: MinaDbTransaction) => Promise<{ patch?: SessionPatch; value: T }>, tx?: MinaDbTransaction, mode?: 'settlement'): Promise<{ session: SessionRecord; value: T } | undefined>
  softDeleteSession(accountId: string, sessionId: string, timestamp: string, tx?: MinaDbTransaction): Promise<SessionRecord | undefined>
  listPurgeableSessions(deletedBefore: string, limit: number): Promise<SessionRecord[]>
  listSessionsWithPendingWake(limit: number): Promise<SessionRecord[]>
  /** Fair, bounded candidates whose chat run may need rebinding after a process exit. */
  listSessionsNeedingRunRecovery(timestamp: string, limit: number): Promise<SessionRecord[]>
  /** Started task objectives with no run, queued inbox, waiting object or unsettled execution. */
  listSessionsNeedingObjectiveRecovery(timestamp: string, limit: number): Promise<SessionRecord[]>
  hasUnsettledCalls(sessionId: string, tx?: MinaDbTransaction): Promise<boolean>
  /** Removes sessions that were opened and never used; returns how many. */
  softDeleteEmptySessions(createdBefore: string, timestamp: string): Promise<number>

  createObjective(input: { id: string; sessionId: string; accountId: string; goal: string; budgetCredits?: number }): Promise<ObjectiveRecord>
  ensureObjective(input: { sessionId: string; accountId: string; goal: string; budgetCredits?: number }, tx?: MinaDbTransaction): Promise<ObjectiveRecord>
  findObjective(objectiveId: string, tx?: MinaDbTransaction): Promise<ObjectiveRecord | undefined>
  findOpenObjective(sessionId: string, tx?: MinaDbTransaction): Promise<ObjectiveRecord | undefined>
  listUnknownToolCalls(sessionId: string, tx?: MinaDbTransaction): Promise<ToolCallRecord[]>
  /** Claimed calls, including the interval before their background job is registered. */
  listActiveToolInputs(sessionId: string, names: string[], tx: MinaDbTransaction): Promise<Array<{
    name: string; args: Record<string, unknown>; scope?: AgentControlVersion }>>
  /** Calls of one tool in a session that began after a moment, oldest first. */
  listToolCallsSince?(sessionId: string, name: string, since: string): Promise<ToolCallRecord[]>
  updateObjective(objectiveId: string, patch: ObjectivePatch, tx?: MinaDbTransaction): Promise<ObjectiveRecord | undefined>
  incrementObjectiveMetrics(objectiveId: string, patch: Partial<AgentObjectiveMetrics>, tx?: MinaDbTransaction): Promise<ObjectiveRecord | undefined>
  lockObjective<T>(objectiveId: string, change: (objective: ObjectiveRecord, tx: MinaDbTransaction) => Promise<{ patch?: ObjectivePatch; value: T }>): Promise<{ objective: ObjectiveRecord; value: T } | undefined>
  settleObjective(objectiveId: string, input: { status: Extract<ObjectiveStatus, 'completed' | 'blocked' | 'failed' | 'cancelled'>; stopReason: string; stopDetail?: Record<string, unknown>; completedAt?: string; expectedRevision?: number; expectedControlRevision?: number; expectedSessionRevision?: number; requireNoPendingWork?: boolean; requireNoUnknownOutcomes?: boolean; excludeToolCallId?: string; terminal?: TerminalSettlement; sessionPatch?: SessionPatch; eventKey: string; eventKind: string; eventPayload: Record<string, unknown> }): Promise<ObjectiveRecord | undefined>

  recordToolIntent(input: {
    planId?: string; toolVersion?: number; controlRevision?: number; permissionRevision?: number; actor?: string; decision?: unknown; reservedAt?: string
    id: string; sessionId: string; objectiveId?: string; objectiveRevision: number; callId: string; name: string;
    args: Record<string, unknown>; argsHash: string; idempotencyKey: string; estimateCredits?: number; timestamp: string
  }, tx?: MinaDbTransaction): Promise<{ call: ToolCallRecord; created: boolean }>
  findToolCall(sessionId: string, callId: string, tx?: MinaDbTransaction): Promise<ToolCallRecord | undefined>
  /** Claims an intent for one worker. A false claim must never execute the side effect again. */
  startToolCall(sessionId: string, callId: string, input: { workerId: string; timestamp: string; leaseMs: number; runId?: string; objectiveId?: string; objectiveRevision?: number; controlRevision?: number; permissionRevision?: number }, tx?: MinaDbTransaction): Promise<{ call: ToolCallRecord; claimed: boolean } | undefined>
  renewToolCallLease(sessionId: string, callId: string, input: { workerId: string; timestamp: string; leaseMs: number }): Promise<boolean>
  settleToolCall(sessionId: string, callId: string, input: ToolCallSettlement, tx?: MinaDbTransaction): Promise<ToolCallRecord | undefined>
  listStaleToolCalls(now: string, intentStaleBefore: string, limit: number): Promise<ToolCallRecord[]>
  markToolCallUnknown(sessionId: string, callId: string, input: { timestamp: string; intentStaleBefore: string; workerId?: string }): Promise<ToolCallRecord | undefined>
  enqueueOutbox(input: { id: string; sessionId: string; objectiveId?: string; eventKey: string; kind: string; payload: Record<string, unknown>; availableAt?: string }, tx?: MinaDbTransaction): Promise<{ event: OutboxRecord; created: boolean }>
  claimOutbox(workerId: string, timestamp: string, leaseMs: number, limit: number): Promise<OutboxRecord[]>
  settleOutbox(id: string, input: { status: 'sent' | 'failed'; timestamp: string; claim: { workerId: string; attempt: number } }): Promise<OutboxRecord | undefined>
  claimOutboxEvent(eventKey: string, workerId: string, timestamp: string, leaseMs: number): Promise<OutboxRecord | undefined>

  listObjectiveSteps(objectiveId: string): Promise<ObjectiveStepRecord[]>
  replaceObjectiveSteps(objectiveId: string, steps: ReadonlyArray<Pick<ObjectiveStepRecord, 'stepKey' | 'title' | 'status' | 'artifactRefs'>>, revision: number, tx?: MinaDbTransaction): Promise<ObjectiveStepRecord[]>
  reserveCredits(input: { sessionId: string; objectiveId?: string; amount: number }, tx?: MinaDbTransaction): Promise<boolean>
  settleCredits(input: { sessionId: string; objectiveId?: string; reserved: number; spent: number }, tx?: MinaDbTransaction): Promise<void>

  bindObjective?(sessionId: string, seq: number, objectiveId: string, tx: MinaDbTransaction): Promise<void>
  appendItems(session: { id: string; accountId: string }, items: readonly NewItem[], tx?: MinaDbTransaction): Promise<ItemRecord[]>
  userItems?(sessionId: string, scope?: { objectiveId: string | undefined; seq?: number; handle?: string }): Promise<ItemRecord[]>
  listItems(sessionId: string, afterSeq: number, tx?: MinaDbTransaction): Promise<ItemRecord[]>
  /** Bounded working pages; complete history remains available through readItemPage. */
  readContextItems(sessionId: string, afterSeq: number, edge: 'oldest' | 'newest', tx?: MinaDbTransaction): Promise<{ items: ItemRecord[]; hasMore: boolean }>
  findLatestUserItem(sessionId: string): Promise<ItemRecord | undefined>
  readItemPage(sessionId: string, input: { afterSeq: number; throughSeq?: number; limit: number }): Promise<ItemRecord[]>
  findItemByRef(sessionId: string, kind: ItemKind, refId: string, tx?: MinaDbTransaction): Promise<ItemRecord | undefined>

  /** Idempotent per (session, call): a second insert returns the existing job untouched. */
  insertJob(job: Omit<JobRecord, 'settledTargets' | 'failedTargets' | 'status' | 'startedAt' | 'result' | 'settledAt'>,
    targets: ReadonlyArray<{ kind: string; refId: string }>, tx?: MinaDbTransaction): Promise<{ job: JobRecord; created: boolean }>
  findJob(jobId: string): Promise<JobRecord | undefined>
  /** The job a tool call started, if it started one. */
  findJobByCall(sessionId: string, callId: string): Promise<JobRecord | undefined>
  listJobs(sessionId: string, limit: number): Promise<JobRecord[]>
  listRunningJobs(sessionId: string, tx?: MinaDbTransaction): Promise<JobRecord[]>
  /** Newest first by start; see `SessionRecordQuery`. */
  pageJobs(sessionId: string, query: SessionRecordQuery): Promise<JobRecord[]>
  listTargets(jobId: string): Promise<JobTargetRecord[]>
  /** The pending target waiting on an entity, if any. */
  findPendingTarget(kind: string, refId: string): Promise<JobTargetRecord | undefined>
  /** Points a pending target at the entity that replaces it (a retry); false when it is no longer pending. */
  replaceTarget(kind: string, refId: string, replacementRefId: string): Promise<boolean>
  /** Marks one target; `job` is absent when nothing waits on that entity or it was already settled. */
  settleTarget(kind: string, refId: string, status: Exclude<JobTargetStatus, 'pending'>): Promise<{ job: JobRecord; allSettled: boolean } | undefined>
  /** Finishes a running job once; a second caller gets `undefined`. */
  completeJob(jobId: string, input: { status: AgentJobStatus; result: NonNullable<JobRecord['result']>; timestamp: string }, tx?: MinaDbTransaction): Promise<JobRecord | undefined>
  /** Adds targets to a running job whose targets have all settled; false when it is not (another caller extended or finished it). */
  extendJob(jobId: string, targets: ReadonlyArray<{ kind: string; refId: string }>, deadlineAt: string | undefined): Promise<boolean>
  /** Running jobs due for a look at their targets; each is pushed `intervalMs` ahead so replicas do not repeat it. */
  claimDueJobs(timestamp: string, intervalMs: number, limit: number): Promise<JobRecord[]>

  /** Idempotent per (session, call) when the gate has a call. */
  insertGate(gate: Omit<GateRecord, 'status' | 'createdAt' | 'resolution' | 'resolvedAt'>, tx?: MinaDbTransaction): Promise<{ gate: GateRecord; created: boolean }>
  findGate(sessionId: string, gateId: string, tx?: MinaDbTransaction): Promise<GateRecord | undefined>
  /** Latest review for each producing tool; not bounded by the transcript or history window. */
  latestReviews(sessionId: string, pack: string, tx?: MinaDbTransaction): Promise<GateRecord[]>
  listGates(sessionId: string, limit: number, tx?: MinaDbTransaction): Promise<GateRecord[]>
  listOpenGates(sessionId: string, tx?: MinaDbTransaction): Promise<GateRecord[]>
  /** Newest first by creation; see `SessionRecordQuery`. */
  pageGates(sessionId: string, query: SessionRecordQuery): Promise<GateRecord[]>
  countRecords(sessionId: string): Promise<{ gates: number; jobs: number }>
  /** Resolves an open gate once; a second caller gets `undefined`. */
  bindDecision(gate: GateRecord, callId: string, tx: MinaDbTransaction): Promise<boolean>
  resolveGate(gateId: string, input: { status: Exclude<AgentGateStatus, 'open'>; resolution?: AgentGateResolution; userId?: string; timestamp: string; expectedScope?: { objectiveId: string; objectiveRevision: number; controlRevision: number } }, tx?: MinaDbTransaction): Promise<GateRecord | undefined>
}
