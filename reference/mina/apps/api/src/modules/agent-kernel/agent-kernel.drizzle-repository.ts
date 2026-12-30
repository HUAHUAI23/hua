/** Persists agent sessions, their item log, background jobs and gates with Drizzle. */
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { recordTerminal } from './terminal-settlement'
import { agentExecutionPlans, agentJobTargets, agentObjectives, agentObjectiveModelCalls, agentObjectiveSteps, agentOutbox, agentSessionGates, agentSessionItems, agentSessionJobs, agentSessions, agentToolCalls, chatAssistantRuns, chatThreads } from '../../db/schema'
import type {
  AgentKernelRepository, AgentObjectiveMetrics, GateRecord, ItemKind, ItemRecord, JobRecord, JobTargetRecord, NewItem, ObjectivePatch, ObjectiveRecord, OutboxRecord,
  ObjectiveStepRecord, SessionListRow, SessionPatch, SessionRecord, SessionRecordQuery, ToolCallRecord,
} from './agent-kernel.repository'
import { measureExecution, type ExecutionObserver } from './execution-observations'
import { ExecutionStore } from './execution-store'
import { estimateTokens } from './domain/tokens'
import type { JobTargetStatus } from './public/capability'

type SessionRow = typeof agentSessions.$inferSelect
type ObjectiveRow = typeof agentObjectives.$inferSelect
type ToolCallRow = typeof agentToolCalls.$inferSelect
type ObjectiveStepRow = typeof agentObjectiveSteps.$inferSelect
type OutboxRow = typeof agentOutbox.$inferSelect
type JobRow = typeof agentSessionJobs.$inferSelect
type GateRow = typeof agentSessionGates.$inferSelect
type ItemRow = typeof agentSessionItems.$inferSelect
type Executor = MinaDbClient | MinaDbTransaction

const iso = (value: Date): string => value.toISOString()
const amount = (value: string | null): number => value === null ? 0 : Number(value)
const numeric = (value: number): string => (Math.round(value * 1_000_000) / 1_000_000).toString()
const emptyObjectiveMetrics = (): AgentObjectiveMetrics => ({
  turnCount: 0, modelCallCount: 0, toolCallCount: 0, duplicateToolCallCount: 0, toolFailureCount: 0,
  unknownOutcomeCount: 0, progressCount: 0, noProgressCorrectionCount: 0, stalledCount: 0, resumeCount: 0,
  approvalRequestedCount: 0, approvalAcceptedCount: 0, approvalRejectedCount: 0, questionCount: 0,
  userCorrectionCount: 0, prerequisiteFailureCount: 0,
  objectiveRecoveryCount: 0, objectiveRecoveryLatencyMs: 0, inboxTurnCount: 0, inboxLatencyMs: 0,
  nativeStepCount: 0, envelopeStepCount: 0, envelopeRepairCount: 0, envelopeProblemCount: 0, envelopeCompletionCount: 0, coercedArgumentCount: 0,
  finishCheckCount: 0, turnMs: 0, jobMs: 0, personWaitMs: 0, reviewWakeSkippedCount: 0, reviewRoundCount: 0, finalCheckCount: 0, watchCount: 0, watchCacheHitCount: 0, watchVideoCount: 0, watchFrameCount: 0, watchFallbackCount: 0, watchTokens: 0, exportCount: 0, agentRegenerationCount: 0, personRegenerationCount: 0, editRepairCount: 0, windDownCount: 0,
})
const objectiveMetrics = (value: unknown): AgentObjectiveMetrics => ({
  ...emptyObjectiveMetrics(), ...(value && typeof value === 'object' ? value as Partial<AgentObjectiveMetrics> : {}),
})

const sessionFromRow = (row: SessionRow, title?: string | null): SessionRecord => ({
  id: row.id, revision: row.revision, permissionRevision: row.permissionRevision, accountId: row.accountId, userId: row.userId, threadId: row.threadId, ...(title ? { title } : {}),
  agentKey: row.agentKey, agentVersion: row.agentVersion, ...(row.activeObjectiveId ? { activeObjectiveId: row.activeObjectiveId } : {}), status: row.status, workMode: row.workMode, workStatus: row.workStatus,
  ...(row.workGoal ? { workGoal: row.workGoal } : {}), ...(row.workStopReason ? { workStopReason: row.workStopReason } : {}),
  noProgressCount: row.noProgressCount, ...(row.lastProgressAt ? { lastProgressAt: iso(row.lastProgressAt) } : {}),
  ...(row.lastHeartbeatAt ? { lastHeartbeatAt: iso(row.lastHeartbeatAt) } : {}),
  paused: row.paused, autonomy: row.autonomy, settings: row.settings, granted: row.granted,
  ...(row.budgetCredits !== null ? { budgetCredits: Number(row.budgetCredits) } : {}),
  spentCredits: amount(row.spentCredits), reservedCredits: amount(row.reservedCredits),
  ...(row.model ? { model: row.model } : {}), ...(row.locale ? { locale: row.locale } : {}),
  workspaces: row.workspaces, brief: row.brief, plan: row.plan, ...(row.focus ? { focus: row.focus } : {}),
  ...(row.summary ? { summary: row.summary } : {}), summaryThroughSeq: row.summaryThroughSeq, turnSteps: row.turnSteps,
  ...(row.activeRun ? { activeRun: row.activeRun } : {}), lastRunFailed: row.lastRunFailed, wakePending: row.wakePending,
  ...(row.pendingUserTurn ? { pendingUserTurn: row.pendingUserTurn } : {}),
  lastActivityAt: iso(row.lastActivityAt), ...(row.checkAt ? { checkAt: iso(row.checkAt) } : {}), ...(row.deletedAt ? { deletedAt: iso(row.deletedAt) } : {}), createdAt: iso(row.createdAt),
})

const jobFromRow = (row: JobRow): JobRecord => ({
  id: row.id, sessionId: row.sessionId, accountId: row.accountId, callId: row.callId, pack: row.pack, tool: row.tool, args: row.args, title: row.title,
  status: row.status, totalTargets: row.totalTargets, settledTargets: row.settledTargets, failedTargets: row.failedTargets,
  estimateCredits: amount(row.estimateCredits), ...(row.result ? { result: row.result } : {}),
  ...(row.deadlineAt ? { deadlineAt: iso(row.deadlineAt) } : {}), ...(row.checkAt ? { nextCheckAt: iso(row.checkAt) } : {}),
  startedAt: iso(row.startedAt), ...(row.settledAt ? { settledAt: iso(row.settledAt) } : {}),
})

const gateFromRow = (row: GateRow): GateRecord => ({
  ...(row.planId ? { planId: row.planId } : {}), ...(row.toolVersion ? { toolVersion: row.toolVersion } : {}),
  ...(row.permissionRevision ? { permissionRevision: row.permissionRevision } : {}),
  ...(row.resolvedByUserId ? { resolvedByUserId: row.resolvedByUserId } : {}),
  id: row.id, sessionId: row.sessionId, accountId: row.accountId, kind: row.kind, status: row.status,
  ...(row.pack ? { pack: row.pack } : {}), ...(row.tool ? { tool: row.tool } : {}), ...(row.callId ? { callId: row.callId } : {}),
  ...(row.args ? { args: row.args } : {}), ...(row.estimateCredits !== null ? { estimateCredits: Number(row.estimateCredits) } : {}),
  ...(row.objectiveId ? { objectiveId: row.objectiveId } : {}),
  ...(row.objectiveRevision !== null ? { objectiveRevision: row.objectiveRevision } : {}),
  ...(row.controlRevision !== null ? { controlRevision: row.controlRevision } : {}),
  payload: row.payload, ...(row.resolution ? { resolution: row.resolution } : {}),
  createdAt: iso(row.createdAt), ...(row.resolvedAt ? { resolvedAt: iso(row.resolvedAt) } : {}),
})

const itemFromRow = (row: ItemRow): ItemRecord => ({
  sessionId: row.sessionId, seq: row.seq, kind: row.kind, ...(row.runId ? { runId: row.runId } : {}), ...(row.refId ? { refId: row.refId } : {}),
  payload: row.payload, tokenEstimate: row.tokenEstimate,
})

const objectiveFromRow = (row: ObjectiveRow): ObjectiveRecord => ({
  id: row.id, sessionId: row.sessionId, accountId: row.accountId, goal: row.goal, revision: row.revision, status: row.status,
  ...(row.stopReason ? { stopReason: row.stopReason } : {}), ...(row.stopDetail ? { stopDetail: row.stopDetail } : {}),
  noProgressCount: row.noProgressCount, ...(row.lastProgressAt ? { lastProgressAt: iso(row.lastProgressAt) } : {}), lastHeartbeatAt: iso(row.lastHeartbeatAt),
  ...(row.nextWakeAt ? { nextWakeAt: iso(row.nextWakeAt) } : {}), controlRevision: row.controlRevision,
  ...(row.budgetCredits !== null ? { budgetCredits: Number(row.budgetCredits) } : {}), spentCredits: amount(row.spentCredits), reservedCredits: amount(row.reservedCredits),
  metrics: objectiveMetrics(row.metrics),
  ...(row.completedAt ? { completedAt: iso(row.completedAt) } : {}), createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt),
})

const toolCallFromRow = (row: ToolCallRow): ToolCallRecord => ({
  ...(row.planId ? { planId: row.planId } : {}), ...(row.toolVersion ? { toolVersion: row.toolVersion } : {}),
  ...(row.permissionRevision ? { permissionRevision: row.permissionRevision } : {}),
  ...(row.controlRevision ? { controlRevision: row.controlRevision } : {}),
  ...(row.actor ? { actor: row.actor } : {}), ...(row.decision ? { decision: row.decision } : {}),
  ...(row.reservedAt ? { reservedAt: iso(row.reservedAt) } : {}),
  id: row.id, sessionId: row.sessionId, ...(row.objectiveId ? { objectiveId: row.objectiveId } : {}), objectiveRevision: row.objectiveRevision,
  callId: row.callId, name: row.name, args: row.args as Record<string, unknown>, argsHash: row.argsHash, idempotencyKey: row.idempotencyKey, estimateCredits: amount(row.estimateCredits), status: row.status,
  intentAt: iso(row.intentAt), ...(row.startedAt ? { startedAt: iso(row.startedAt) } : {}), ...(row.finishedAt ? { finishedAt: iso(row.finishedAt) } : {}),
  ...(row.leaseUntil ? { leaseUntil: iso(row.leaseUntil) } : {}), ...(row.leasedBy ? { leasedBy: row.leasedBy } : {}),
  ...(row.receipt !== null ? { receipt: row.receipt } : {}), ...(row.result !== null ? { result: row.result } : {}),
  ...(row.errorCode ? { errorCode: row.errorCode } : {}), ...(row.errorMessage ? { errorMessage: row.errorMessage } : {}),
})

const objectiveStepFromRow = (row: ObjectiveStepRow): ObjectiveStepRecord => ({
  id: row.id, objectiveId: row.objectiveId, stepKey: row.stepKey, title: row.title, status: row.status,
  artifactRefs: row.artifactRefs, revision: row.revision, createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt),
})

const outboxFromRow = (row: OutboxRow): OutboxRecord => ({
  id: row.id, sessionId: row.sessionId, ...(row.objectiveId ? { objectiveId: row.objectiveId } : {}), eventKey: row.eventKey, kind: row.kind,
  payload: row.payload as Record<string, unknown>, status: row.status, availableAt: iso(row.availableAt), attempts: row.attempts,
  ...(row.claimedBy ? { claimedBy: row.claimedBy } : {}), ...(row.leaseUntil ? { leaseUntil: iso(row.leaseUntil) } : {}),
  createdAt: iso(row.createdAt), ...(row.sentAt ? { sentAt: iso(row.sentAt) } : {}),
})

const patchColumns = (patch: SessionPatch): Partial<typeof agentSessions.$inferInsert> => ({
  ...(patch.permissionRevision !== undefined ? { permissionRevision: patch.permissionRevision } : {}),
  ...(patch.activeObjectiveId !== undefined ? { activeObjectiveId: patch.activeObjectiveId ?? null } : {}),
  ...(patch.status !== undefined ? { status: patch.status } : {}),
  ...(patch.workMode !== undefined ? { workMode: patch.workMode } : {}),
  ...(patch.workStatus !== undefined ? { workStatus: patch.workStatus } : {}),
  ...(patch.workGoal !== undefined ? { workGoal: patch.workGoal } : {}),
  ...(patch.workStopReason !== undefined ? { workStopReason: patch.workStopReason } : {}),
  ...(patch.noProgressCount !== undefined ? { noProgressCount: patch.noProgressCount } : {}),
  ...(patch.lastProgressAt !== undefined ? { lastProgressAt: patch.lastProgressAt ? new Date(patch.lastProgressAt) : null } : {}),
  ...(patch.paused !== undefined ? { paused: patch.paused } : {}),
  ...(patch.autonomy !== undefined ? { autonomy: patch.autonomy } : {}),
  ...(patch.settings !== undefined ? { settings: patch.settings } : {}),
  ...(patch.granted !== undefined ? { granted: patch.granted } : {}),
  ...(patch.budgetCredits !== undefined ? { budgetCredits: patch.budgetCredits === null ? null : numeric(patch.budgetCredits) } : {}),
  ...(patch.spentCredits !== undefined ? { spentCredits: numeric(patch.spentCredits) } : {}),
  ...(patch.reservedCredits !== undefined ? { reservedCredits: numeric(Math.max(0, patch.reservedCredits)) } : {}),
  ...(patch.model !== undefined ? { model: patch.model } : {}),
  ...(patch.locale !== undefined ? { locale: patch.locale } : {}),
  ...(patch.workspaces !== undefined ? { workspaces: patch.workspaces } : {}),
  ...(patch.brief !== undefined ? { brief: patch.brief } : {}),
  ...(patch.plan !== undefined ? { plan: patch.plan } : {}),
  ...(patch.focus !== undefined ? { focus: patch.focus } : {}),
  ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
  ...(patch.summaryThroughSeq !== undefined ? { summaryThroughSeq: patch.summaryThroughSeq } : {}),
  ...(patch.turnSteps !== undefined ? { turnSteps: patch.turnSteps } : {}),
  ...(patch.activeRun !== undefined ? { activeRun: patch.activeRun } : {}),
  ...(patch.pendingUserTurn !== undefined ? { pendingUserTurn: patch.pendingUserTurn } : {}),
  ...(patch.lastRunFailed !== undefined ? { lastRunFailed: patch.lastRunFailed } : {}),
  ...(patch.wakePending !== undefined ? { wakePending: patch.wakePending } : {}),
  ...(patch.agentVersion !== undefined ? { agentVersion: patch.agentVersion } : {}),
  ...(patch.lastActivityAt !== undefined ? { lastActivityAt: new Date(patch.lastActivityAt) } : {}),
  ...(patch.checkAt !== undefined ? { checkAt: patch.checkAt ? new Date(patch.checkAt) : null } : {}),
})

export class DrizzleAgentKernelRepository implements AgentKernelRepository {
  readonly execution: ExecutionStore
  constructor(private readonly db: MinaDbClient, private readonly observe?: ExecutionObserver) { this.execution = new ExecutionStore(db) }

  async createSession(input: Parameters<AgentKernelRepository['createSession']>[0]): Promise<SessionRecord> {
    const [row] = await this.db.insert(agentSessions).values({
      id: input.id, accountId: input.accountId, userId: input.userId, threadId: input.threadId, agentKey: input.agentKey,
      agentVersion: input.agentVersion, autonomy: input.autonomy, settings: input.settings ?? {}, ...(input.workMode ? { workMode: input.workMode } : {}),
      ...(input.workGoal ? { workGoal: input.workGoal } : {}),
      ...(input.budgetCredits !== undefined ? { budgetCredits: numeric(input.budgetCredits) } : {}),
      ...(input.model ? { model: input.model } : {}), ...(input.locale ? { locale: input.locale } : {}),
    }).returning()
    if (!row) throw new Error('Failed to create the agent session.')
    if (input.workMode === 'task' && input.workGoal) {
      await this.ensureObjective({ sessionId: row.id, accountId: row.accountId, goal: input.workGoal, ...(input.budgetCredits !== undefined ? { budgetCredits: input.budgetCredits } : {}) })
    }
    return (await this.findSessionById(row.id)) ?? sessionFromRow(row)
  }

  async findSession(accountId: string, sessionId: string): Promise<SessionRecord | undefined> {
    const [row] = await this.db.select({ session: agentSessions, title: chatThreads.title }).from(agentSessions)
      .innerJoin(chatThreads, eq(chatThreads.id, agentSessions.threadId))
      .where(and(eq(agentSessions.id, sessionId), eq(agentSessions.accountId, accountId), isNull(agentSessions.deletedAt))).limit(1)
    return row ? sessionFromRow(row.session, row.title) : undefined
  }

  async findSessionById(sessionId: string, tx?: MinaDbTransaction, mode?: 'settlement'): Promise<SessionRecord | undefined> {
    const [row] = await (tx ?? this.db).select().from(agentSessions).where(and(eq(agentSessions.id, sessionId), mode === 'settlement' ? undefined : isNull(agentSessions.deletedAt))).limit(1)
    return row ? sessionFromRow(row) : undefined
  }

  async findSessionByThread(threadId: string, tx?: MinaDbTransaction): Promise<SessionRecord | undefined> {
    const [row] = await (tx ?? this.db).select().from(agentSessions).where(and(eq(agentSessions.threadId, threadId), isNull(agentSessions.deletedAt))).limit(1)
    return row ? sessionFromRow(row) : undefined
  }

  async listSessions(accountId: string, input: { cursor?: string; limit: number; agentKey?: string }): Promise<{ items: SessionListRow[]; nextCursor?: string }> {
    const [cursorAt, cursorId] = input.cursor ? input.cursor.split('|') : []
    const cursorDate = cursorAt ? new Date(cursorAt) : undefined
    const rows = await this.db.select({
      session: agentSessions, title: chatThreads.title,
      // Outer columns are written qualified: Drizzle may print them bare inside a subquery.
      openGates: sql<number>`(select count(*)::int from agent_session_gates g where g.session_id = agent_sessions.id and g.status = 'open')`,
      activeJobs: sql<number>`(select count(*)::int from agent_session_jobs j where j.session_id = agent_sessions.id and j.status = 'running')`,
    }).from(agentSessions).innerJoin(chatThreads, eq(chatThreads.id, agentSessions.threadId))
      // A session opened only to attach files and never sent to is not something to come back to.
      .where(and(eq(agentSessions.accountId, accountId), isNull(agentSessions.deletedAt), or(gt(agentSessions.nextSeq, 1), sql`${agentSessions.status} <> 'idle'`),
        input.agentKey ? eq(agentSessions.agentKey, input.agentKey) : undefined,
        cursorDate && cursorId && Number.isFinite(cursorDate.getTime())
          ? or(lt(agentSessions.lastActivityAt, cursorDate), and(eq(agentSessions.lastActivityAt, cursorDate), lt(agentSessions.id, cursorId))) : undefined))
      .orderBy(desc(agentSessions.lastActivityAt), desc(agentSessions.id)).limit(input.limit + 1)
    const page = rows.slice(0, input.limit)
    const last = page.at(-1)
    return {
      items: page.map(row => ({ ...sessionFromRow(row.session, row.title), openGates: row.openGates, activeJobs: row.activeJobs })),
      ...(rows.length > input.limit && last ? { nextCursor: `${iso(last.session.lastActivityAt)}|${last.session.id}` } : {}),
    }
  }

  async updateSession(sessionId: string, patch: SessionPatch, tx?: MinaDbTransaction): Promise<SessionRecord | undefined> {
    const [row] = await (tx ?? this.db).update(agentSessions).set({ ...patchColumns(patch), revision: sql`${agentSessions.revision} + 1`, updatedAt: new Date() })
      .where(eq(agentSessions.id, sessionId)).returning()
    return row ? sessionFromRow(row) : undefined
  }

  async lockSession<T>(sessionId: string, change: (session: SessionRecord, tx: MinaDbTransaction) => Promise<{ patch?: SessionPatch; value: T }>, transaction?: MinaDbTransaction, mode?: 'settlement'): Promise<{ session: SessionRecord; value: T } | undefined> {
    const apply = async (tx: MinaDbTransaction) => {
      const [row] = await measureExecution(this.observe, { phase: 'session_lock', entry: 'system' }, async () =>
        tx.select().from(agentSessions).where(and(eq(agentSessions.id, sessionId),
          mode === 'settlement' ? undefined : isNull(agentSessions.deletedAt))).limit(1).for('update'))
      if (!row) return undefined
      const current = sessionFromRow(row)
      const { patch, value } = await change(current, tx)
      if (!patch || Object.keys(patch).length === 0) return { session: current, value }
      const updated = await this.updateSession(sessionId, patch, tx)
      return { session: updated ?? current, value }
    }
    return transaction ? apply(transaction) : this.db.transaction(apply)
  }

  async softDeleteSession(accountId: string, sessionId: string, timestamp: string, tx?: MinaDbTransaction): Promise<SessionRecord | undefined> {
    const [row] = await (tx ?? this.db).update(agentSessions).set({ deletedAt: new Date(timestamp), updatedAt: new Date(timestamp) })
      .where(and(eq(agentSessions.id, sessionId), eq(agentSessions.accountId, accountId), isNull(agentSessions.deletedAt))).returning()
    return row ? sessionFromRow(row) : undefined
  }

  async listPurgeableSessions(deletedBefore: string, limit: number): Promise<SessionRecord[]> {
    const rows = await this.db.select().from(agentSessions)
      .where(and(isNotNull(agentSessions.deletedAt), lt(agentSessions.deletedAt, new Date(deletedBefore)),
        sql`not exists (select 1 from ${agentExecutionPlans} where ${agentExecutionPlans.sessionId} = ${agentSessions.id} and ${agentExecutionPlans.closedAt} is null)`,
        sql`not exists (select 1 from ${agentSessionJobs} where ${agentSessionJobs.sessionId} = ${agentSessions.id} and (${agentSessionJobs.status} = 'running' or ${agentSessionJobs.roomSyncAt} is not null))`,
        sql`not exists (select 1 from ${agentToolCalls} where ${agentToolCalls.sessionId} = ${agentSessions.id} and ${agentToolCalls.status} in ('intent','running','unknown_outcome'))`,
        sql`not exists (select 1 from ${agentObjectiveModelCalls} where ${agentObjectiveModelCalls.sessionId} = ${agentSessions.id}
          and ${agentObjectiveModelCalls.status} in ('held', 'unknown'))`,
        sql`not exists (select 1 from ${agentOutbox} where ${agentOutbox.sessionId} = ${agentSessions.id} and ${agentOutbox.status} <> 'sent')`,
        sql`${agentSessions.reservedCredits} = 0`)).orderBy(asc(agentSessions.deletedAt)).limit(limit)
    return rows.map(row => sessionFromRow(row))
  }

  async softDeleteEmptySessions(createdBefore: string, timestamp: string): Promise<number> {
    const rows = await this.db.update(agentSessions).set({ deletedAt: new Date(timestamp) })
      .where(and(isNull(agentSessions.deletedAt), eq(agentSessions.nextSeq, 1), eq(agentSessions.status, 'idle' as const), isNull(agentSessions.activeRun),
        lt(agentSessions.createdAt, new Date(createdBefore)))).returning({ id: agentSessions.id })
    return rows.length
  }

  async listSessionsWithPendingWake(limit: number): Promise<SessionRecord[]> {
    const rows = await this.db.select().from(agentSessions)
      .where(and(eq(agentSessions.wakePending, true), isNull(agentSessions.deletedAt), isNull(agentSessions.activeRun), eq(agentSessions.paused, false)))
      .orderBy(asc(agentSessions.updatedAt)).limit(limit)
    return rows.map(row => sessionFromRow(row))
  }

  async listSessionsNeedingRunRecovery(timestamp: string, limit: number): Promise<SessionRecord[]> {
    const now = new Date(timestamp)
    const rows = await this.db.select().from(agentSessions)
      .where(and(
        isNull(agentSessions.deletedAt),
        or(isNotNull(agentSessions.activeRun), isNotNull(agentSessions.pendingUserTurn)),
        or(isNull(agentSessions.checkAt), lte(agentSessions.checkAt, now)),
      ))
      .orderBy(sql`${agentSessions.checkAt} asc nulls first`, asc(agentSessions.updatedAt), asc(agentSessions.id)).limit(limit)
    return rows.map(row => sessionFromRow(row))
  }

  async listSessionsNeedingObjectiveRecovery(timestamp: string, limit: number): Promise<SessionRecord[]> {
    const rows = await this.db.select({ session: agentSessions }).from(agentSessions)
      .innerJoin(agentObjectives, eq(agentObjectives.id, agentSessions.activeObjectiveId))
      .where(and(
        isNull(agentSessions.deletedAt), eq(agentSessions.workMode, 'task'), eq(agentSessions.paused, false),
        isNull(agentSessions.activeRun), isNull(agentSessions.pendingUserTurn), eq(agentSessions.wakePending, false),
        sql`${agentSessions.workStatus} in ('working', 'waiting_jobs', 'waiting_user')`,
        sql`${agentObjectives.status} in ('active', 'waiting')`,
        lte(agentSessions.lastActivityAt, new Date(Date.parse(timestamp) - 30_000)),
        or(isNull(agentSessions.checkAt), lte(agentSessions.checkAt, new Date(timestamp))),
        sql`not exists (select 1 from ${agentSessionJobs} where ${agentSessionJobs.sessionId} = ${agentSessions.id} and ${agentSessionJobs.status} = 'running')`,
        sql`not exists (select 1 from ${agentSessionGates} where ${agentSessionGates.sessionId} = ${agentSessions.id} and ${agentSessionGates.status} = 'open')`,
        sql`not exists (select 1 from ${agentToolCalls} where ${agentToolCalls.sessionId} = ${agentSessions.id} and ${agentToolCalls.status} in ('intent', 'running', 'unknown_outcome'))`,
        // A model call still in flight holds the session; one whose usage is unknown only holds its reservation.
        sql`not exists (select 1 from ${agentObjectiveModelCalls} where ${agentObjectiveModelCalls.sessionId} = ${agentSessions.id} and ${agentObjectiveModelCalls.status} = 'held')`,
        sql`not exists (select 1 from ${chatAssistantRuns} where ${chatAssistantRuns.threadId} = ${agentSessions.threadId} and ${chatAssistantRuns.status} in ('queued', 'running'))`,
      ))
      .orderBy(asc(agentSessions.lastActivityAt), asc(agentSessions.id)).limit(limit)
    return rows.map(row => sessionFromRow(row.session))
  }

  async hasUnsettledCalls(sessionId: string, tx?: MinaDbTransaction): Promise<boolean> {
    const executor = tx ?? this.db
    const [tools, models, runs] = await Promise.all([
      executor.select({ id: agentToolCalls.id }).from(agentToolCalls).where(and(eq(agentToolCalls.sessionId, sessionId),
        sql`${agentToolCalls.status} in ('intent', 'running', 'unknown_outcome')`)).limit(1),
      executor.select({ id: agentObjectiveModelCalls.callId }).from(agentObjectiveModelCalls).where(and(eq(agentObjectiveModelCalls.sessionId, sessionId),
        // In flight only: a call whose usage is unknown holds its reservation, not the task.
        eq(agentObjectiveModelCalls.status, 'held'))).limit(1),
      executor.select({ id: chatAssistantRuns.id }).from(chatAssistantRuns).innerJoin(agentSessions, eq(agentSessions.threadId, chatAssistantRuns.threadId))
        .where(and(eq(agentSessions.id, sessionId), sql`${chatAssistantRuns.status} in ('queued', 'running')`)).limit(1),
    ])
    return Boolean(tools.length || models.length || runs.length)
  }

  async createObjective(input: { id: string; sessionId: string; accountId: string; goal: string; budgetCredits?: number }): Promise<ObjectiveRecord> {
    const [row] = await this.db.insert(agentObjectives).values({
      id: input.id, sessionId: input.sessionId, accountId: input.accountId, goal: input.goal,
      metrics: { ...emptyObjectiveMetrics() },
      ...(input.budgetCredits !== undefined ? { budgetCredits: numeric(input.budgetCredits) } : {}),
    }).returning()
    if (!row) throw new Error('Failed to create the agent objective.')
    return objectiveFromRow(row)
  }

  async ensureObjective(input: { sessionId: string; accountId: string; goal: string; budgetCredits?: number }, transaction?: MinaDbTransaction): Promise<ObjectiveRecord> {
    const ensure = async (tx: MinaDbTransaction) => {
      const [session] = await tx.select().from(agentSessions).where(and(eq(agentSessions.id, input.sessionId), eq(agentSessions.accountId, input.accountId), isNull(agentSessions.deletedAt))).limit(1).for('update')
      if (!session) throw new Error('The session is unavailable for this objective.')
      const [existing] = await tx.select().from(agentObjectives)
        .where(and(eq(agentObjectives.sessionId, input.sessionId), sql`${agentObjectives.status} in ('active', 'waiting', 'reconciling', 'paused', 'blocked', 'stalled')`))
        .orderBy(desc(agentObjectives.updatedAt)).limit(1).for('update')
      if (existing) {
        if (existing.goal !== input.goal) {
          const [updated] = await tx.update(agentObjectives).set({ goal: input.goal, revision: sql`${agentObjectives.revision} + 1`,
            metrics: sql`${agentObjectives.metrics} - 'reviewStopped' - 'reviewRoundCount' - 'finalCheckCount' - 'finishCheckCount'`, controlRevision: sql`${agentObjectives.controlRevision} + 1`, updatedAt: new Date() })
            .where(eq(agentObjectives.id, existing.id)).returning()
          if (updated) {
            await tx.update(agentSessions).set({ activeObjectiveId: updated.id, workGoal: updated.goal, revision: sql`${agentSessions.revision} + 1`, updatedAt: new Date() }).where(eq(agentSessions.id, input.sessionId))
            return objectiveFromRow(updated)
          }
        }
        if (input.budgetCredits !== undefined && (existing.budgetCredits === null || Number(existing.budgetCredits) !== input.budgetCredits)) {
          const [updated] = await tx.update(agentObjectives).set({ budgetCredits: numeric(input.budgetCredits), updatedAt: new Date() }).where(eq(agentObjectives.id, existing.id)).returning()
          if (updated) return objectiveFromRow(updated)
        }
        return objectiveFromRow(existing)
      }
      const id = `agent_objective_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`
      const [created] = await tx.insert(agentObjectives).values({
        id, sessionId: input.sessionId, accountId: input.accountId, goal: input.goal,
        metrics: { ...emptyObjectiveMetrics() },
        ...(input.budgetCredits !== undefined ? { budgetCredits: numeric(input.budgetCredits) } : {}),
      }).returning()
      if (!created) throw new Error('Failed to create the agent objective.')
      await tx.update(agentSessions).set({ activeObjectiveId: id, workGoal: input.goal, revision: sql`${agentSessions.revision} + 1`, updatedAt: new Date() }).where(eq(agentSessions.id, input.sessionId))
      return objectiveFromRow(created)
    }
    return transaction ? ensure(transaction) : this.db.transaction(ensure)
  }

  async findObjective(objectiveId: string, tx?: MinaDbTransaction): Promise<ObjectiveRecord | undefined> {
    const [row] = await (tx ?? this.db).select().from(agentObjectives).where(eq(agentObjectives.id, objectiveId)).limit(1)
    return row ? objectiveFromRow(row) : undefined
  }

  async findOpenObjective(sessionId: string, tx?: MinaDbTransaction): Promise<ObjectiveRecord | undefined> {
    const [row] = await (tx ?? this.db).select().from(agentObjectives)
      .where(and(eq(agentObjectives.sessionId, sessionId), sql`${agentObjectives.status} in ('active', 'waiting', 'reconciling', 'paused', 'blocked', 'stalled')`))
      .orderBy(desc(agentObjectives.updatedAt)).limit(1)
    return row ? objectiveFromRow(row) : undefined
  }

  async listToolCallsSince(sessionId: string, name: string, since: string): Promise<ToolCallRecord[]> {
    const rows = await this.db.select().from(agentToolCalls)
      .where(and(eq(agentToolCalls.sessionId, sessionId), eq(agentToolCalls.name, name), gt(agentToolCalls.intentAt, new Date(since))))
      .orderBy(asc(agentToolCalls.intentAt))
    return rows.map(toolCallFromRow)
  }

  async listActiveToolInputs(sessionId: string, names: string[], tx: MinaDbTransaction) {
    if (!names.length) return []
    const call = agentToolCalls, job = agentSessionJobs
    // One statement spans the transition from an external call to a registered job.
    // A completed job can precede the tool receipt, so the job wins when present.
    const rows = await tx.select({ name: call.name, args: call.args, permission: call.permissionRevision,
      objective: call.objectiveId, revision: call.objectiveRevision, control: call.controlRevision })
      .from(call).leftJoin(job, and(eq(job.sessionId, call.sessionId), eq(job.callId, call.callId)))
      .where(and(eq(call.sessionId, sessionId), inArray(call.name, names), or(eq(job.status, 'running' as const),
        and(isNull(job.id), inArray(call.status, ['running', 'unknown_outcome'])))))
    return rows.map(({ name, args, permission, objective, revision, control }) => ({ name, args: args as Record<string, unknown>,
      ...(permission && (!objective || revision && control) ? { scope: { permissionRevision: permission,
        ...(objective ? { objectiveId: objective, objectiveRevision: revision!, controlRevision: control! } : {}) } } : {}),
    }))
  }

  async listUnknownToolCalls(sessionId: string, tx?: MinaDbTransaction): Promise<ToolCallRecord[]> {
    const rows = await (tx ?? this.db).select().from(agentToolCalls)
      .where(and(eq(agentToolCalls.sessionId, sessionId), eq(agentToolCalls.status, 'unknown_outcome' as const)))
      .orderBy(asc(agentToolCalls.intentAt))
    return rows.map(toolCallFromRow)
  }

  async updateObjective(objectiveId: string, patch: ObjectivePatch, tx?: MinaDbTransaction): Promise<ObjectiveRecord | undefined> {
    const [row] = await (tx ?? this.db).update(agentObjectives).set({
      ...(patch.goal !== undefined ? { goal: patch.goal } : {}), ...(patch.revision !== undefined ? { revision: patch.revision } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}), ...(patch.stopReason !== undefined ? { stopReason: patch.stopReason ?? null } : {}),
      ...(patch.stopDetail !== undefined ? { stopDetail: patch.stopDetail ?? null } : {}), ...(patch.noProgressCount !== undefined ? { noProgressCount: patch.noProgressCount } : {}),
      ...(patch.controlRevision !== undefined ? { controlRevision: patch.controlRevision } : {}), ...(patch.budgetCredits !== undefined ? { budgetCredits: patch.budgetCredits === null ? null : numeric(patch.budgetCredits) } : {}),
      ...(patch.spentCredits !== undefined ? { spentCredits: numeric(patch.spentCredits) } : {}), ...(patch.reservedCredits !== undefined ? { reservedCredits: numeric(Math.max(0, patch.reservedCredits)) } : {}),
      ...(patch.lastProgressAt !== undefined ? { lastProgressAt: patch.lastProgressAt ? new Date(patch.lastProgressAt) : null } : {}),
      ...(patch.lastHeartbeatAt !== undefined ? { lastHeartbeatAt: patch.lastHeartbeatAt ? new Date(patch.lastHeartbeatAt) : new Date() } : {}),
      ...(patch.nextWakeAt !== undefined ? { nextWakeAt: patch.nextWakeAt ? new Date(patch.nextWakeAt) : null } : {}),
      ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt ? new Date(patch.completedAt) : null } : {}),
      updatedAt: new Date(),
    }).where(eq(agentObjectives.id, objectiveId)).returning()
    return row ? objectiveFromRow(row) : undefined
  }

  async incrementObjectiveMetrics(objectiveId: string, patch: Partial<ObjectiveRecord['metrics']>, tx?: MinaDbTransaction): Promise<ObjectiveRecord | undefined> {
    const increment = async (executor: MinaDbTransaction): Promise<ObjectiveRecord | undefined> => {
      const [row] = await executor.select().from(agentObjectives).where(eq(agentObjectives.id, objectiveId)).limit(1).for('update')
      if (!row) return undefined
      const metrics: Record<string, number> = { ...objectiveMetrics(row.metrics) }
      for (const [key, value] of Object.entries(patch)) metrics[key] = (metrics[key] ?? 0) + Math.max(0, Math.floor(value ?? 0))
      const [updated] = await executor.update(agentObjectives).set({ metrics, updatedAt: new Date() }).where(eq(agentObjectives.id, objectiveId)).returning()
      return updated ? objectiveFromRow(updated) : undefined
    }
    return tx ? increment(tx) : this.db.transaction(increment)
  }

  async lockObjective<T>(objectiveId: string, change: (objective: ObjectiveRecord, tx: MinaDbTransaction) => Promise<{ patch?: ObjectivePatch; value: T }>): Promise<{ objective: ObjectiveRecord; value: T } | undefined> {
    return this.db.transaction(async tx => {
      const [row] = await tx.select().from(agentObjectives).where(eq(agentObjectives.id, objectiveId)).limit(1).for('update')
      if (!row) return undefined
      const current = objectiveFromRow(row)
      const { patch, value } = await change(current, tx)
      if (!patch || Object.keys(patch).length === 0) return { objective: current, value }
      const updated = await this.updateObjective(objectiveId, patch, tx)
      return { objective: updated ?? current, value }
    })
  }

  async settleObjective(objectiveId: string, input: Parameters<AgentKernelRepository['settleObjective']>[1]): Promise<ObjectiveRecord | undefined> {
    return this.db.transaction(async tx => {
      const [candidate] = await tx.select({ sessionId: agentObjectives.sessionId }).from(agentObjectives).where(eq(agentObjectives.id, objectiveId)).limit(1)
      if (!candidate) return undefined
      const [session] = await tx.select().from(agentSessions).where(eq(agentSessions.id, candidate.sessionId)).limit(1).for('update')
      const [current] = await tx.select().from(agentObjectives).where(eq(agentObjectives.id, objectiveId)).limit(1).for('update')
      if (!current || ['completed', 'blocked', 'failed', 'cancelled'].includes(current.status)) return undefined
      if (!session || session.id !== current.sessionId || session.deletedAt || session.paused || session.activeObjectiveId !== current.id || session.workMode !== 'task' || ['completed', 'blocked', 'stalled', 'failed', 'paused'].includes(session.workStatus)) return undefined
      if ((input.expectedRevision !== undefined && current.revision !== input.expectedRevision) ||
        (input.expectedControlRevision !== undefined && current.controlRevision !== input.expectedControlRevision) ||
        (input.expectedSessionRevision !== undefined && session.revision !== input.expectedSessionRevision) || session.workGoal !== current.goal) return undefined
      if (input.requireNoPendingWork) {
        const [gate] = await tx.select({ id: agentSessionGates.id }).from(agentSessionGates)
          .where(and(eq(agentSessionGates.sessionId, session.id), eq(agentSessionGates.status, 'open'))).limit(1)
        const [job] = await tx.select({ id: agentSessionJobs.id }).from(agentSessionJobs)
          .where(and(eq(agentSessionJobs.sessionId, session.id), eq(agentSessionJobs.status, 'running'))).limit(1)
        const [call] = await tx.select({ id: agentToolCalls.id }).from(agentToolCalls)
          .where(and(eq(agentToolCalls.objectiveId, current.id), sql`${agentToolCalls.status} in ('intent', 'running')`, input.excludeToolCallId ? sql`${agentToolCalls.callId} <> ${input.excludeToolCallId}` : undefined)).limit(1)
        const [pending] = await tx.select({ id: agentExecutionPlans.id }).from(agentExecutionPlans)
          .where(and(eq(agentExecutionPlans.sessionId, session.id), eq(agentExecutionPlans.status, 'committed'), isNull(agentExecutionPlans.closedAt))).limit(1)
        if (gate || job || call || pending) return undefined
      }
      if (input.requireNoUnknownOutcomes) {
        const [unknown] = await tx.select({ id: agentToolCalls.id }).from(agentToolCalls)
          .where(and(eq(agentToolCalls.objectiveId, current.id), eq(agentToolCalls.status, 'unknown_outcome'))).limit(1)
        if (unknown) return undefined
      }
      if (!await recordTerminal(this, sessionFromRow(session), input, tx)) return undefined
      const [updated] = await tx.update(agentObjectives).set({
        status: input.status, stopReason: input.stopReason, stopDetail: input.stopDetail ?? null,
        completedAt: input.completedAt ? new Date(input.completedAt) : null, nextWakeAt: null,
        controlRevision: sql`${agentObjectives.controlRevision} + 1`, updatedAt: new Date(),
      }).where(eq(agentObjectives.id, objectiveId)).returning()
      if (!updated) throw new Error('The locked objective disappeared.')
      const [updatedSession] = await tx.update(agentSessions).set({
        ...patchColumns(input.sessionPatch ?? {}), revision: sql`${agentSessions.revision} + 1`, updatedAt: new Date(),
      }).where(and(eq(agentSessions.id, session.id), eq(agentSessions.revision, session.revision), eq(agentSessions.activeObjectiveId, objectiveId), eq(agentSessions.paused, false))).returning()
      if (!updatedSession) throw new Error('The objective session changed while settling the objective.')
      await this.enqueueOutbox({ id: `agent_outbox_${objectiveId}_${input.eventKey}`, sessionId: updated.sessionId, objectiveId, eventKey: input.eventKey, kind: input.eventKind, payload: input.eventPayload }, tx)
      return objectiveFromRow(updated)
    })
  }

  async recordToolIntent(input: Parameters<AgentKernelRepository['recordToolIntent']>[0], tx?: MinaDbTransaction): Promise<{ call: ToolCallRecord; created: boolean }> {
    const [row] = await (tx ?? this.db).insert(agentToolCalls).values({
      planId: input.planId ?? null, actor: input.actor ?? null, toolVersion: input.toolVersion ?? null,
      permissionRevision: input.permissionRevision ?? null, controlRevision: input.controlRevision ?? null,
      decision: input.decision ?? null, reservedAt: input.reservedAt ? new Date(input.reservedAt) : null,
      id: input.id, sessionId: input.sessionId, objectiveId: input.objectiveId ?? null, objectiveRevision: input.objectiveRevision,
      callId: input.callId, name: input.name, args: input.args, argsHash: input.argsHash, idempotencyKey: input.idempotencyKey,
      estimateCredits: String(Math.max(0, input.estimateCredits ?? 0)),
      intentAt: new Date(input.timestamp),
    }).onConflictDoNothing({ target: [agentToolCalls.sessionId, agentToolCalls.callId] }).returning()
    if (!row) {
      const [existing] = await (tx ?? this.db).select().from(agentToolCalls).where(and(eq(agentToolCalls.sessionId, input.sessionId), eq(agentToolCalls.callId, input.callId))).limit(1)
      if (!existing) throw new Error('Failed to record tool intent.')
      return { call: toolCallFromRow(existing), created: false }
    }
    return { call: toolCallFromRow(row), created: true }
  }

  async findToolCall(sessionId: string, callId: string, tx?: MinaDbTransaction): Promise<ToolCallRecord | undefined> {
    const [row] = await (tx ?? this.db).select().from(agentToolCalls).where(and(eq(agentToolCalls.sessionId, sessionId), eq(agentToolCalls.callId, callId))).limit(1)
    return row ? toolCallFromRow(row) : undefined
  }

  async startToolCall(sessionId: string, callId: string, input: Parameters<AgentKernelRepository['startToolCall']>[2], transaction?: MinaDbTransaction): Promise<{ call: ToolCallRecord; claimed: boolean } | undefined> {
    const now = new Date(input.timestamp)
    const leaseUntil = new Date(now.getTime() + input.leaseMs)
    const apply = async (tx: MinaDbTransaction) => {
      const [session] = await tx.select().from(agentSessions).where(eq(agentSessions.id, sessionId)).limit(1).for('update')
      if (!session || session.deletedAt || session.paused || input.permissionRevision !== undefined && input.permissionRevision !== session.permissionRevision
        || input.objectiveId && session.activeObjectiveId !== input.objectiveId) return undefined
      if (input.runId && (session.activeRun?.runId !== input.runId || session.activeRun.interruptedBy)) return undefined
      if ((await this.listUnknownToolCalls(sessionId, tx)).length) return undefined
      if (input.objectiveId) {
        const [objective] = await tx.select({ revision: agentObjectives.revision, controlRevision: agentObjectives.controlRevision, status: agentObjectives.status }).from(agentObjectives).where(eq(agentObjectives.id, input.objectiveId)).limit(1).for('update')
        if (!objective || !['active', 'waiting'].includes(objective.status) || objective.revision !== input.objectiveRevision || objective.controlRevision !== input.controlRevision) return undefined
        if (objective.status === 'waiting') await tx.update(agentObjectives).set({ status: 'active', nextWakeAt: null, updatedAt: now }).where(eq(agentObjectives.id, input.objectiveId))
      }
      const [claimed] = await tx.update(agentToolCalls).set({ status: 'running', startedAt: now, leaseUntil, leasedBy: input.workerId })
        .where(and(eq(agentToolCalls.sessionId, sessionId), eq(agentToolCalls.callId, callId), eq(agentToolCalls.status, 'intent' as const))).returning()
      if (claimed) return { call: toolCallFromRow(claimed), claimed: true }
      const [existing] = await tx.select().from(agentToolCalls).where(and(eq(agentToolCalls.sessionId, sessionId), eq(agentToolCalls.callId, callId))).limit(1)
      return existing ? { call: toolCallFromRow(existing), claimed: false } : undefined
    }
    return transaction ? apply(transaction) : this.db.transaction(apply)
  }

  async renewToolCallLease(sessionId: string, callId: string, input: Parameters<AgentKernelRepository['renewToolCallLease']>[2]): Promise<boolean> {
    const timestamp = new Date(input.timestamp)
    const [row] = await this.db.update(agentToolCalls).set({ leaseUntil: new Date(timestamp.getTime() + input.leaseMs) })
      .where(and(eq(agentToolCalls.sessionId, sessionId), eq(agentToolCalls.callId, callId), eq(agentToolCalls.status, 'running' as const),
        eq(agentToolCalls.leasedBy, input.workerId), gt(agentToolCalls.leaseUntil, timestamp))).returning({ id: agentToolCalls.id })
    return Boolean(row)
  }

  async settleToolCall(sessionId: string, callId: string, input: Parameters<AgentKernelRepository['settleToolCall']>[2], transaction?: MinaDbTransaction): Promise<ToolCallRecord | undefined> {
    const apply = async (tx: MinaDbTransaction) => {
      // Match the claim/control lock order: session before objective or tool ledger.
      const [session] = await tx.select({ id: agentSessions.id, accountId: agentSessions.accountId }).from(agentSessions).where(eq(agentSessions.id, sessionId)).limit(1).for('update')
      if (!session) return undefined
      const [row] = await tx.update(agentToolCalls).set({
        status: input.status, ...(input.receipt !== undefined ? { receipt: input.receipt } : {}), ...(input.result !== undefined ? { result: input.result } : {}),
        ...(input.errorCode !== undefined ? { errorCode: input.errorCode } : {}), ...(input.errorMessage !== undefined ? { errorMessage: input.errorMessage } : {}), finishedAt: new Date(input.timestamp), leaseUntil: null,
      }).where(and(eq(agentToolCalls.sessionId, sessionId), eq(agentToolCalls.callId, callId),
        ...(input.workerId ? [eq(agentToolCalls.status, 'running' as const), eq(agentToolCalls.leasedBy, input.workerId), gt(agentToolCalls.leaseUntil, new Date(input.timestamp))] : [eq(agentToolCalls.status, input.expectedStatus!)]))).returning()
      if (!row) return undefined
      if (input.creditSettlement) await this.settleCredits({ sessionId, ...input.creditSettlement }, tx)
      if (input.expectedStatus === 'unknown_outcome' && input.status !== 'unknown_outcome') {
        await this.appendItems(session, [
          ...(input.toolResult ? [{ kind: 'tool_result' as const, refId: row.callId, payload: input.toolResult }] : []),
          { kind: 'notice', refId: `tool-reconciled:${row.callId}`, payload: {
          text: `Tool call ${row.name} (${row.callId}) was reconciled from the downstream provider without being submitted again.${input.result !== undefined ? `\n${JSON.stringify(input.result)}` : ''}`,
          result: input.result ?? null, receipt: input.receipt ?? null,
          } },
        ], tx)
        await this.projectToolReconciliation(sessionId, input.timestamp, tx, row.id)
      }
      return toolCallFromRow(row)
    }
    return transaction ? apply(transaction) : this.db.transaction(apply)
  }

  async listStaleToolCalls(now: string, intentStaleBefore: string, limit: number): Promise<ToolCallRecord[]> {
    const current = new Date(now)
    const intentCutoff = new Date(intentStaleBefore)
    const rows = await this.db.select().from(agentToolCalls)
      .where(and(isNull(agentToolCalls.planId), or(
        and(eq(agentToolCalls.status, 'intent' as const), lt(agentToolCalls.intentAt, intentCutoff)),
        and(eq(agentToolCalls.status, 'running' as const), or(lte(agentToolCalls.leaseUntil, current), and(isNull(agentToolCalls.leaseUntil), lt(agentToolCalls.startedAt, intentCutoff)))),
        and(eq(agentToolCalls.status, 'unknown_outcome' as const), lt(agentToolCalls.finishedAt, intentCutoff)),
      )))
      .orderBy(asc(agentToolCalls.intentAt)).limit(limit)
    return rows.map(toolCallFromRow)
  }

  async markToolCallUnknown(sessionId: string, callId: string, input: Parameters<AgentKernelRepository['markToolCallUnknown']>[2]): Promise<ToolCallRecord | undefined> {
    const timestamp = new Date(input.timestamp)
    return this.db.transaction(async tx => {
      await tx.select({ id: agentSessions.id }).from(agentSessions).where(eq(agentSessions.id, sessionId)).limit(1).for('update')
      const [row] = await tx.update(agentToolCalls).set({ status: 'unknown_outcome', errorCode: 'unknown_outcome', errorMessage: 'The process ended before the downstream result was recorded.', finishedAt: new Date(timestamp), leaseUntil: null })
        .where(and(eq(agentToolCalls.sessionId, sessionId), eq(agentToolCalls.callId, callId), or(
          and(eq(agentToolCalls.status, 'intent' as const), lt(agentToolCalls.intentAt, new Date(input.intentStaleBefore))),
          and(eq(agentToolCalls.status, 'running' as const), input.workerId
            ? eq(agentToolCalls.leasedBy, input.workerId)
            : or(lte(agentToolCalls.leaseUntil, timestamp), and(isNull(agentToolCalls.leaseUntil), lt(agentToolCalls.startedAt, new Date(input.intentStaleBefore))))),
        ))).returning()
      if (!row) return undefined
      await this.projectToolReconciliation(sessionId, input.timestamp, tx)
      return toolCallFromRow(row)
    })
  }

  /** Called with the session lock held, in the transaction recording an unknown/result. */
  private async projectToolReconciliation(sessionId: string, timestamp: string, tx: MinaDbTransaction, resolvedId?: string): Promise<void> {
    const session = await this.findSessionById(sessionId, tx)
    if (!session || session.workMode !== 'task' || session.paused) return
    const objective = session.activeObjectiveId ? await this.findObjective(session.activeObjectiveId, tx) : await this.findOpenObjective(sessionId, tx)
    if (!objective || ['completed', 'blocked', 'stalled', 'failed', 'cancelled', 'paused'].includes(objective.status)) return
    const unknown = await this.listUnknownToolCalls(sessionId, tx)
    if (unknown.length) {
      await this.updateSession(sessionId, { workStatus: 'reconciling', workStopReason: 'unknown_outcome_reconciliation', wakePending: false }, tx)
      await this.updateObjective(objective.id, { status: 'reconciling', stopReason: 'unknown_outcome_reconciliation', nextWakeAt: null,
        ...(objective.status !== 'reconciling' ? { controlRevision: objective.controlRevision + 1 } : {}),
      }, tx)
      return
    }
    if (objective.status !== 'reconciling') return
    const [gates, jobs] = await Promise.all([this.listOpenGates(sessionId, tx), this.listRunningJobs(sessionId, tx)])
    const shouldWake = !gates.length && !jobs.length
    await this.updateObjective(objective.id, { status: shouldWake ? 'active' : 'waiting', stopReason: null,
      nextWakeAt: shouldWake ? timestamp : null, controlRevision: objective.controlRevision + 1,
    }, tx)
    await this.updateSession(sessionId, { workStatus: gates.length ? 'waiting_user' : jobs.length ? 'waiting_jobs' : 'working',
      workStopReason: null, wakePending: shouldWake, turnSteps: 0,
    }, tx)
    if (shouldWake && resolvedId) await this.enqueueOutbox({ id: `agent_outbox_reconciled_${resolvedId}`, sessionId, objectiveId: objective.id,
      eventKey: `${sessionId}:reconciled:${resolvedId}`, kind: 'session.wake',
      payload: { cards: [], key: `reconciled:${resolvedId}`, controlRevision: objective.controlRevision + 1 },
    }, tx)
  }

  async enqueueOutbox(input: Parameters<AgentKernelRepository['enqueueOutbox']>[0], tx?: MinaDbTransaction): Promise<{ event: OutboxRecord; created: boolean }> {
    const executor = tx ?? this.db
    const [row] = await executor.insert(agentOutbox).values({
      id: input.id, sessionId: input.sessionId, objectiveId: input.objectiveId ?? null, eventKey: input.eventKey, kind: input.kind, payload: input.payload,
      ...(input.availableAt ? { availableAt: new Date(input.availableAt) } : {}),
    }).onConflictDoNothing({ target: agentOutbox.eventKey }).returning()
    if (!row) {
      const [existing] = await executor.select().from(agentOutbox).where(eq(agentOutbox.eventKey, input.eventKey)).limit(1)
      if (!existing) throw new Error('Failed to enqueue agent outbox event.')
      return { event: outboxFromRow(existing), created: false }
    }
    return { event: outboxFromRow(row), created: true }
  }

  async listObjectiveSteps(objectiveId: string): Promise<ObjectiveStepRecord[]> {
    const rows = await this.db.select().from(agentObjectiveSteps).where(eq(agentObjectiveSteps.objectiveId, objectiveId)).orderBy(asc(agentObjectiveSteps.createdAt))
    return rows.map(objectiveStepFromRow)
  }

  async replaceObjectiveSteps(objectiveId: string, steps: ReadonlyArray<Pick<ObjectiveStepRecord, 'stepKey' | 'title' | 'status' | 'artifactRefs'>>, revision: number, transaction?: MinaDbTransaction): Promise<ObjectiveStepRecord[]> {
    const replace = async (tx: MinaDbTransaction) => {
      const now = new Date()
      const existing = await tx.select().from(agentObjectiveSteps).where(eq(agentObjectiveSteps.objectiveId, objectiveId))
      const incomingKeys = new Set(steps.map(step => step.stepKey))
      if (existing.length) {
        const missing = incomingKeys.size
          ? and(eq(agentObjectiveSteps.objectiveId, objectiveId), sql`${agentObjectiveSteps.stepKey} not in (${sql.join([...incomingKeys].map(key => sql`${key}`), sql`, `)})`)
          : eq(agentObjectiveSteps.objectiveId, objectiveId)
        await tx.update(agentObjectiveSteps).set({ status: 'skipped', revision, updatedAt: now }).where(missing)
      }
      if (steps.length) await tx.insert(agentObjectiveSteps).values(steps.map(step => ({
        id: `agent_step_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`, objectiveId, stepKey: step.stepKey, title: step.title,
        status: step.status, artifactRefs: step.artifactRefs, revision,
      }))).onConflictDoUpdate({ target: [agentObjectiveSteps.objectiveId, agentObjectiveSteps.stepKey], set: { title: sql`excluded.title`, status: sql`excluded.status`, artifactRefs: sql`excluded.artifact_refs`, revision, updatedAt: now } })
      const rows = await tx.select().from(agentObjectiveSteps).where(eq(agentObjectiveSteps.objectiveId, objectiveId)).orderBy(asc(agentObjectiveSteps.createdAt))
      return rows.map(objectiveStepFromRow)
    }
    return transaction ? replace(transaction) : this.db.transaction(replace)
  }

  async reserveCredits(input: { sessionId: string; objectiveId?: string; amount: number }, transaction?: MinaDbTransaction): Promise<boolean> {
    if (input.amount <= 0) return true
    const apply = async (tx: MinaDbTransaction) => {
      const [current] = await tx.select().from(agentSessions).where(eq(agentSessions.id, input.sessionId)).limit(1).for('update')
      if (!current) return false
      const sessionBudget = current.budgetCredits === null ? undefined : Number(current.budgetCredits)
      if (sessionBudget !== undefined && Number(current.spentCredits) + Number(current.reservedCredits) + input.amount > sessionBudget + 1e-9) return false
      if (input.objectiveId) {
        const [objective] = await tx.select().from(agentObjectives).where(eq(agentObjectives.id, input.objectiveId)).limit(1).for('update')
        if (!objective) return false
        const budget = objective.budgetCredits === null ? undefined : Number(objective.budgetCredits)
        if (budget !== undefined && Number(objective.spentCredits) + Number(objective.reservedCredits) + input.amount > budget + 1e-9) return false
        await tx.update(agentObjectives).set({ reservedCredits: sql`${agentObjectives.reservedCredits} + ${numeric(input.amount)}`, updatedAt: new Date() }).where(eq(agentObjectives.id, input.objectiveId))
      }
      await tx.update(agentSessions).set({ reservedCredits: sql`${agentSessions.reservedCredits} + ${numeric(input.amount)}` }).where(eq(agentSessions.id, input.sessionId))
      return true
    }
    return transaction ? apply(transaction) : this.db.transaction(apply)
  }

  async settleCredits(input: { sessionId: string; objectiveId?: string; reserved: number; spent: number }, tx?: MinaDbTransaction): Promise<void> {
    const settle = async (executor: MinaDbTransaction) => {
      await executor.update(agentSessions).set({ reservedCredits: sql`greatest(0, ${agentSessions.reservedCredits} - ${numeric(input.reserved)})`, spentCredits: sql`${agentSessions.spentCredits} + ${numeric(input.spent)}` }).where(eq(agentSessions.id, input.sessionId))
      if (input.objectiveId) await executor.update(agentObjectives).set({ reservedCredits: sql`greatest(0, ${agentObjectives.reservedCredits} - ${numeric(input.reserved)})`, spentCredits: sql`${agentObjectives.spentCredits} + ${numeric(input.spent)}`, updatedAt: new Date() }).where(eq(agentObjectives.id, input.objectiveId))
    }
    if (tx) await settle(tx)
    else await this.db.transaction(settle)
  }

  async claimOutbox(workerId: string, timestamp: string, leaseMs: number, limit: number): Promise<OutboxRecord[]> {
    const now = new Date(timestamp)
    return this.db.transaction(async tx => {
      const rows = await tx.select().from(agentOutbox).where(and(
        or(eq(agentOutbox.status, 'pending'), eq(agentOutbox.status, 'failed'), and(eq(agentOutbox.status, 'claimed'), lte(agentOutbox.leaseUntil, now))),
        lte(agentOutbox.availableAt, now),
      )).orderBy(asc(agentOutbox.createdAt)).limit(limit).for('update', { skipLocked: true })
      const result: OutboxRecord[] = []
      for (const row of rows) {
        const [claimed] = await tx.update(agentOutbox).set({ status: 'claimed', claimedBy: workerId, leaseUntil: new Date(now.getTime() + leaseMs), attempts: sql`${agentOutbox.attempts} + 1` })
          .where(eq(agentOutbox.id, row.id)).returning()
        if (claimed) result.push(outboxFromRow(claimed))
      }
      return result
    })
  }

  async claimOutboxEvent(eventKey: string, workerId: string, timestamp: string, leaseMs: number): Promise<OutboxRecord | undefined> {
    const now = new Date(timestamp)
    return this.db.transaction(async tx => {
      const [event] = await tx.select().from(agentOutbox).where(and(eq(agentOutbox.eventKey, eventKey), lte(agentOutbox.availableAt, now), or(
        eq(agentOutbox.status, 'pending'), eq(agentOutbox.status, 'failed'), and(eq(agentOutbox.status, 'claimed'), lte(agentOutbox.leaseUntil, now)),
      ))).limit(1).for('update', { skipLocked: true })
      if (!event) return undefined
      const [claimed] = await tx.update(agentOutbox).set({ status: 'claimed', claimedBy: workerId, leaseUntil: new Date(now.getTime() + leaseMs), attempts: sql`${agentOutbox.attempts} + 1` })
        .where(eq(agentOutbox.id, event.id)).returning()
      return claimed ? outboxFromRow(claimed) : undefined
    })
  }

  async settleOutbox(id: string, input: Parameters<AgentKernelRepository['settleOutbox']>[1]): Promise<OutboxRecord | undefined> {
    const [row] = await this.db.update(agentOutbox).set({ status: input.status, sentAt: input.status === 'sent' ? new Date(input.timestamp) : null, leaseUntil: null, availableAt: input.status === 'failed' ? new Date(new Date(input.timestamp).getTime() + 5_000) : undefined })
      .where(and(eq(agentOutbox.id, id), eq(agentOutbox.status, 'claimed'), eq(agentOutbox.claimedBy, input.claim.workerId),
        eq(agentOutbox.attempts, input.claim.attempt), gt(agentOutbox.leaseUntil, new Date(input.timestamp)))).returning()
    return row ? outboxFromRow(row) : undefined
  }

  async bindObjective(sessionId: string, seq: number, objectiveId: string, tx: MinaDbTransaction) {
    await tx.update(agentSessionItems).set({
      payload: sql`${agentSessionItems.payload} || jsonb_build_object('objectiveId', ${objectiveId}::text)`,
    }).where(and(eq(agentSessionItems.sessionId, sessionId), eq(agentSessionItems.seq, seq), eq(agentSessionItems.kind, 'user')))
  }

  async appendItems(session: { id: string; accountId: string }, items: readonly NewItem[], tx?: MinaDbTransaction): Promise<ItemRecord[]> {
    if (items.length === 0) return []
    const write = async (executor: Executor): Promise<ItemRecord[]> => {
      // The sequence is allocated on the session row, so writers from a run, a job event and a
      // gate decision get one order without a gap or a clash.
      const [allocated] = await executor.update(agentSessions).set({ nextSeq: sql`${agentSessions.nextSeq} + ${items.length}` })
        .where(eq(agentSessions.id, session.id)).returning({ nextSeq: agentSessions.nextSeq })
      if (!allocated) return []
      const first = allocated.nextSeq - items.length
      const rows = await executor.insert(agentSessionItems).values(items.map((item, index) => ({
        sessionId: session.id, accountId: session.accountId, seq: first + index, kind: item.kind,
        runId: item.runId ?? null, refId: item.refId ?? null, payload: item.payload, tokenEstimate: estimateTokens(item.payload),
      }))).onConflictDoNothing().returning()
      return rows.map(itemFromRow)
    }
    return tx ? write(tx) : this.db.transaction(write)
  }

  async userItems(sessionId: string, scope?: { objectiveId: string | undefined; seq?: number; handle?: string }): Promise<ItemRecord[]> {
    const i = agentSessionItems
    const rows = await this.db.select().from(i).where(and(eq(i.sessionId, sessionId), eq(i.kind, 'user'),
      scope ? sql`${i.payload}->>'objectiveId' IS NOT DISTINCT FROM ${scope.objectiveId ?? null}::text` : undefined,
      scope?.seq !== undefined ? eq(i.seq, scope.seq) : undefined,
      scope?.handle ? sql`${i.payload}->'attachments' @> ${JSON.stringify([{ handle: scope.handle }])}::jsonb` : undefined,
    )).orderBy(asc(i.seq))
    return rows.map(itemFromRow)
  }

  async listItems(sessionId: string, afterSeq: number, tx?: MinaDbTransaction): Promise<ItemRecord[]> {
    const rows = await (tx ?? this.db).select().from(agentSessionItems)
      .where(and(eq(agentSessionItems.sessionId, sessionId), gt(agentSessionItems.seq, afterSeq))).orderBy(asc(agentSessionItems.seq))
    return rows.map(itemFromRow)
  }

  async findLatestUserItem(sessionId: string): Promise<ItemRecord | undefined> {
    const [row] = await this.db.select().from(agentSessionItems)
      .where(and(eq(agentSessionItems.sessionId, sessionId), eq(agentSessionItems.kind, 'user')))
      .orderBy(desc(agentSessionItems.seq)).limit(1)
    return row ? itemFromRow(row) : undefined
  }

  async readContextItems(sessionId: string, afterSeq: number, edge: 'oldest' | 'newest', tx?: MinaDbTransaction): Promise<{ items: ItemRecord[]; hasMore: boolean }> {
    const limit = 512
    const rows = await (tx ?? this.db).select().from(agentSessionItems)
      .where(and(eq(agentSessionItems.sessionId, sessionId), gt(agentSessionItems.seq, afterSeq)))
      .orderBy(edge === 'oldest' ? asc(agentSessionItems.seq) : desc(agentSessionItems.seq)).limit(limit + 1)
    const items = rows.slice(0, limit).map(itemFromRow)
    return { items: edge === 'oldest' ? items : items.reverse(), hasMore: rows.length > limit }
  }

  async readItemPage(sessionId: string, input: { afterSeq: number; throughSeq?: number; limit: number }): Promise<ItemRecord[]> {
    const rows = await this.db.select().from(agentSessionItems)
      .where(and(eq(agentSessionItems.sessionId, sessionId), gt(agentSessionItems.seq, input.afterSeq),
        input.throughSeq !== undefined ? lte(agentSessionItems.seq, input.throughSeq) : undefined))
      .orderBy(asc(agentSessionItems.seq)).limit(Math.max(1, Math.min(20, input.limit)))
    return rows.map(itemFromRow)
  }

  async findItemByRef(sessionId: string, kind: ItemKind, refId: string, tx?: MinaDbTransaction): Promise<ItemRecord | undefined> {
    const [row] = await (tx ?? this.db).select().from(agentSessionItems)
      .where(and(eq(agentSessionItems.sessionId, sessionId), eq(agentSessionItems.kind, kind), eq(agentSessionItems.refId, refId))).limit(1)
    return row ? itemFromRow(row) : undefined
  }

  async insertJob(job: Parameters<AgentKernelRepository['insertJob']>[0], targets: ReadonlyArray<{ kind: string; refId: string }>, transaction?: MinaDbTransaction): Promise<{ job: JobRecord; created: boolean }> {
    const apply = async (tx: MinaDbTransaction) => {
      const [row] = await tx.insert(agentSessionJobs).values({
        id: job.id, sessionId: job.sessionId, accountId: job.accountId, callId: job.callId, pack: job.pack, tool: job.tool, args: job.args, title: job.title,
        totalTargets: targets.length, estimateCredits: numeric(job.estimateCredits),
        deadlineAt: job.deadlineAt ? new Date(job.deadlineAt) : null, checkAt: new Date(Date.now() + 30_000),
      }).onConflictDoNothing({ target: [agentSessionJobs.sessionId, agentSessionJobs.callId] }).returning()
      if (!row) {
        const [existing] = await tx.select().from(agentSessionJobs).where(and(eq(agentSessionJobs.sessionId, job.sessionId), eq(agentSessionJobs.callId, job.callId))).limit(1)
        if (!existing) throw new Error('Failed to create the agent job.')
        return { job: jobFromRow(existing), created: false }
      }
      if (targets.length) await tx.insert(agentJobTargets).values(targets.map(target => ({ kind: target.kind, refId: target.refId, jobId: row.id, sessionId: row.sessionId })))
        .onConflictDoNothing()
      return { job: jobFromRow(row), created: true }
    }
    return transaction ? apply(transaction) : this.db.transaction(apply)
  }

  async findJob(jobId: string): Promise<JobRecord | undefined> {
    const [row] = await this.db.select().from(agentSessionJobs).where(eq(agentSessionJobs.id, jobId)).limit(1)
    return row ? jobFromRow(row) : undefined
  }

  async findJobByCall(sessionId: string, callId: string): Promise<JobRecord | undefined> {
    const [row] = await this.db.select().from(agentSessionJobs).where(and(eq(agentSessionJobs.sessionId, sessionId), eq(agentSessionJobs.callId, callId))).limit(1)
    return row ? jobFromRow(row) : undefined
  }

  async listJobs(sessionId: string, limit: number): Promise<JobRecord[]> {
    const rows = await this.db.select().from(agentSessionJobs).where(eq(agentSessionJobs.sessionId, sessionId)).orderBy(desc(agentSessionJobs.startedAt)).limit(limit)
    return rows.map(jobFromRow).reverse()
  }

  async pageJobs(sessionId: string, query: SessionRecordQuery): Promise<JobRecord[]> {
    if (query.ids && !query.ids.length) return []
    const t = agentSessionJobs
    const rows = await this.db.select().from(t).where(and(eq(t.sessionId, sessionId),
      query.settled ? ne(t.status, 'running' as const) : undefined,
      query.ids ? inArray(t.id, [...query.ids]) : undefined,
      // Row comparison against the cursor's own stored values: exact at any timestamp precision.
      query.after ? sql`(${t.startedAt}, ${t.id}) < (select j.started_at, j.id from agent_session_jobs j where j.id = ${query.after} and j.session_id = ${sessionId})` : undefined,
    )).orderBy(desc(t.startedAt), desc(t.id)).limit(query.limit)
    return rows.map(jobFromRow)
  }

  async listRunningJobs(sessionId: string, tx?: MinaDbTransaction): Promise<JobRecord[]> {
    const rows = await (tx ?? this.db).select({
      job: agentSessionJobs, permission: agentToolCalls.permissionRevision, objective: agentToolCalls.objectiveId,
      revision: agentToolCalls.objectiveRevision, control: agentToolCalls.controlRevision,
    }).from(agentSessionJobs).leftJoin(agentToolCalls, and(eq(agentToolCalls.sessionId, agentSessionJobs.sessionId),
      eq(agentToolCalls.callId, agentSessionJobs.callId)))
      .where(and(eq(agentSessionJobs.sessionId, sessionId), eq(agentSessionJobs.status, 'running' as const))).orderBy(asc(agentSessionJobs.startedAt))
    return rows.map(({ job, permission, objective, revision, control }) => ({
      ...jobFromRow(job),
      ...(permission && (!objective || revision && control) ? { scope: { permissionRevision: permission,
        ...(objective ? { objectiveId: objective, objectiveRevision: revision!, controlRevision: control! } : {}) } } : {}),
    }))
  }

  async listTargets(jobId: string): Promise<JobTargetRecord[]> {
    return this.db.select().from(agentJobTargets).where(eq(agentJobTargets.jobId, jobId))
  }

  async findPendingTarget(kind: string, refId: string): Promise<JobTargetRecord | undefined> {
    const [row] = await this.db.select().from(agentJobTargets)
      .where(and(eq(agentJobTargets.kind, kind), eq(agentJobTargets.refId, refId), eq(agentJobTargets.status, 'pending' as const))).limit(1)
    return row
  }

  async replaceTarget(kind: string, refId: string, replacementRefId: string): Promise<boolean> {
    // A replacement some job already waits on is not taken over twice (the key is kind + ref).
    const rows = await this.db.update(agentJobTargets).set({ refId: replacementRefId })
      .where(and(eq(agentJobTargets.kind, kind), eq(agentJobTargets.refId, refId), eq(agentJobTargets.status, 'pending' as const)))
      .returning({ jobId: agentJobTargets.jobId })
      .catch(() => [])
    return rows.length > 0
  }

  async settleTarget(kind: string, refId: string, status: Exclude<JobTargetStatus, 'pending'>): Promise<{ job: JobRecord; allSettled: boolean } | undefined> {
    return this.db.transaction(async tx => {
      const [candidate] = await tx.select({ sessionId: agentJobTargets.sessionId }).from(agentJobTargets)
        .where(and(eq(agentJobTargets.kind, kind), eq(agentJobTargets.refId, refId))).limit(1)
      if (!candidate) return undefined
      // Completion locks the session before the job and its targets. Use the same order here
      // so a target receipt cannot deadlock with completion deleting the target index.
      await tx.select({ id: agentSessions.id }).from(agentSessions).where(eq(agentSessions.id, candidate.sessionId)).limit(1).for('update')
      const [target] = await tx.update(agentJobTargets).set({ status })
        .where(and(eq(agentJobTargets.kind, kind), eq(agentJobTargets.refId, refId), eq(agentJobTargets.status, 'pending' as const))).returning()
      if (!target) return undefined
      const [job] = await tx.update(agentSessionJobs).set({
        settledTargets: sql`${agentSessionJobs.settledTargets} + 1`,
        ...(status === 'succeeded' ? {} : { failedTargets: sql`${agentSessionJobs.failedTargets} + 1` }),
      }).where(and(eq(agentSessionJobs.id, target.jobId), eq(agentSessionJobs.status, 'running' as const))).returning()
      return job ? { job: jobFromRow(job), allSettled: job.settledTargets >= job.totalTargets } : undefined
    })
  }

  async extendJob(jobId: string, targets: ReadonlyArray<{ kind: string; refId: string }>, deadlineAt: string | undefined): Promise<boolean> {
    if (!targets.length) return false
    return this.db.transaction(async tx => {
      const [row] = await tx.update(agentSessionJobs).set({ totalTargets: sql`${agentSessionJobs.totalTargets} + ${targets.length}`,
        ...(deadlineAt ? { deadlineAt: new Date(deadlineAt) } : {}), checkAt: new Date(Date.now() + 30_000) })
        .where(and(eq(agentSessionJobs.id, jobId), eq(agentSessionJobs.status, 'running' as const), sql`${agentSessionJobs.settledTargets} >= ${agentSessionJobs.totalTargets}`)).returning()
      if (!row) return false
      await tx.insert(agentJobTargets).values(targets.map(target => ({ kind: target.kind, refId: target.refId, jobId: row.id, sessionId: row.sessionId }))).onConflictDoNothing()
      return true
    })
  }

  async completeJob(jobId: string, input: { status: JobRecord['status']; result: NonNullable<JobRecord['result']>; timestamp: string }, transaction?: MinaDbTransaction): Promise<JobRecord | undefined> {
    const complete = async (tx: MinaDbTransaction) => {
      const [candidate] = await tx.select({ sessionId: agentSessionJobs.sessionId }).from(agentSessionJobs).where(eq(agentSessionJobs.id, jobId)).limit(1)
      if (!candidate) return undefined
      await tx.select({ id: agentSessions.id }).from(agentSessions).where(eq(agentSessions.id, candidate.sessionId)).limit(1).for('update')
      // Preserve provenance before removing the in-flight target index. Replayed observers
      // use this immutable receipt after completion, including cancellation and partial success.
      const targets = await tx.select({kind:agentJobTargets.kind,refId:agentJobTargets.refId,status:agentJobTargets.status})
        .from(agentJobTargets).where(eq(agentJobTargets.jobId,jobId))
      const [row] = await tx.update(agentSessionJobs).set({ status: input.status, result: {...input.result,targets}, settledAt: new Date(input.timestamp), checkAt: null,
        roomSyncAt: sql`case when ${agentSessionJobs.tool} in ('generate_shot_videos','render_final_cut') then now() end` })
        .where(and(eq(agentSessionJobs.id, jobId), eq(agentSessionJobs.status, 'running' as const))).returning()
      if (!row) return undefined
      // The index of what is in flight holds nothing once the job is over.
      await tx.delete(agentJobTargets).where(eq(agentJobTargets.jobId, jobId))
      return jobFromRow(row)
    }
    return transaction ? complete(transaction) : this.db.transaction(complete)
  }

  async claimDueJobs(timestamp: string, intervalMs: number, limit: number): Promise<JobRecord[]> {
    const now = new Date(timestamp)
    return this.db.transaction(async tx => {
      const due = await tx.select({ id: agentSessionJobs.id }).from(agentSessionJobs)
        .where(and(eq(agentSessionJobs.status, 'running' as const), lte(agentSessionJobs.checkAt, now)))
        .orderBy(asc(agentSessionJobs.checkAt)).limit(limit).for('update', { skipLocked: true })
      const jobs: JobRecord[] = []
      for (const { id } of due) {
        const [row] = await tx.update(agentSessionJobs).set({ checkAt: new Date(now.getTime() + intervalMs) }).where(eq(agentSessionJobs.id, id)).returning()
        if (row) jobs.push(jobFromRow(row))
      }
      return jobs
    })
  }

  async insertGate(gate: Parameters<AgentKernelRepository['insertGate']>[0], tx?: MinaDbTransaction): Promise<{ gate: GateRecord; created: boolean }> {
    const executor = tx ?? this.db
    if (gate.callId) {
      const [existing] = await executor.select().from(agentSessionGates)
        .where(and(eq(agentSessionGates.sessionId, gate.sessionId), eq(agentSessionGates.callId, gate.callId))).limit(1)
      if (existing) return { gate: gateFromRow(existing), created: false }
    }
    const [row] = await executor.insert(agentSessionGates).values({
      id: gate.id, sessionId: gate.sessionId, accountId: gate.accountId, kind: gate.kind, pack: gate.pack ?? null, tool: gate.tool ?? null,
      planId: gate.planId ?? null, toolVersion: gate.toolVersion ?? null, permissionRevision: gate.permissionRevision ?? null,
      callId: gate.callId ?? null, args: gate.args ?? null,
      objectiveId: gate.objectiveId ?? null, objectiveRevision: gate.objectiveRevision ?? null, controlRevision: gate.controlRevision ?? null,
      estimateCredits: gate.estimateCredits !== undefined ? numeric(gate.estimateCredits) : null, payload: gate.payload,
    }).returning()
    if (!row) throw new Error('Failed to create the agent gate.')
    return { gate: gateFromRow(row), created: true }
  }

  async findGate(sessionId: string, gateId: string, tx?: MinaDbTransaction): Promise<GateRecord | undefined> {
    const [row] = await (tx ?? this.db).select().from(agentSessionGates).where(and(eq(agentSessionGates.id, gateId), eq(agentSessionGates.sessionId, sessionId))).limit(1)
    return row ? gateFromRow(row) : undefined
  }

  async latestReviews(sessionId: string, pack: string, tx?: MinaDbTransaction): Promise<GateRecord[]> {
    const t = agentSessionGates
    const key = sql`coalesce(${t.payload}->>'reviewKey', ${t.payload}->'artifact'->>'kind')`
    const rows = await (tx ?? this.db).selectDistinctOn([key]).from(t)
      .where(and(eq(t.sessionId, sessionId), eq(t.pack, pack), eq(t.kind, 'review')))
      .orderBy(key, desc(t.createdAt), desc(t.id))
    return rows.map(gateFromRow)
  }

  async listGates(sessionId: string, limit: number, tx?: MinaDbTransaction): Promise<GateRecord[]> {
    const rows = await (tx ?? this.db).select().from(agentSessionGates).where(eq(agentSessionGates.sessionId, sessionId)).orderBy(desc(agentSessionGates.createdAt), desc(agentSessionGates.id)).limit(limit)
    return rows.map(gateFromRow).reverse()
  }

  async pageGates(sessionId: string, query: SessionRecordQuery): Promise<GateRecord[]> {
    if (query.ids && !query.ids.length) return []
    const t = agentSessionGates
    const rows = await this.db.select().from(t).where(and(eq(t.sessionId, sessionId),
      query.settled ? ne(t.status, 'open' as const) : undefined,
      query.ids ? inArray(t.id, [...query.ids]) : undefined,
      query.after ? sql`(${t.createdAt}, ${t.id}) < (select g.created_at, g.id from agent_session_gates g where g.id = ${query.after} and g.session_id = ${sessionId})` : undefined,
    )).orderBy(desc(t.createdAt), desc(t.id)).limit(query.limit)
    return rows.map(gateFromRow)
  }

  async countRecords(sessionId: string): Promise<{ gates: number; jobs: number }> {
    const [row] = await this.db.select({
      gates: sql<number>`(select count(*)::int from agent_session_gates g where g.session_id = ${sessionId})`,
      jobs: sql<number>`(select count(*)::int from agent_session_jobs j where j.session_id = ${sessionId})`,
    }).from(sql`(select 1) as one`)
    return { gates: Number(row?.gates ?? 0), jobs: Number(row?.jobs ?? 0) }
  }

  async listOpenGates(sessionId: string, tx?: MinaDbTransaction): Promise<GateRecord[]> {
    const rows = await (tx ?? this.db).select().from(agentSessionGates)
      .where(and(eq(agentSessionGates.sessionId, sessionId), eq(agentSessionGates.status, 'open' as const))).orderBy(asc(agentSessionGates.createdAt))
    return rows.map(gateFromRow)
  }

  async bindDecision(gate: GateRecord, callId: string, tx: MinaDbTransaction): Promise<boolean> {
    const [bound] = await tx.update(agentSessionGates).set({ args: { ...gate.args, beneficiary: callId } })
      .where(and(eq(agentSessionGates.id, gate.id), eq(agentSessionGates.sessionId, gate.sessionId), eq(agentSessionGates.status, 'answered'),
        sql`(${agentSessionGates.args}->>'beneficiary' is null or ${agentSessionGates.args}->>'beneficiary'=${callId})`)).returning()
    if (!bound) return false
    const [saved] = await tx.update(agentToolCalls).set({ decision: { kind: 'answer', gateId: gate.id, subject: gate.args?.subject,
      userId: gate.resolvedByUserId, at: gate.resolvedAt, option: gate.resolution?.optionId } })
      .where(and(eq(agentToolCalls.sessionId, gate.sessionId), eq(agentToolCalls.callId, callId), eq(agentToolCalls.status, 'running'))).returning()
    if (!saved) throw new Error('The confirmed action lost its claim.')
    return true
  }

  async resolveGate(gateId: string, input: Parameters<AgentKernelRepository['resolveGate']>[1], transaction?: MinaDbTransaction): Promise<GateRecord | undefined> {
    const resolve = async (tx: MinaDbTransaction) => {
      if (input.expectedScope) {
        const scope = input.expectedScope
        const [gate] = await tx.select({ sessionId: agentSessionGates.sessionId }).from(agentSessionGates).where(eq(agentSessionGates.id, gateId)).limit(1)
        if (!gate) return undefined
        // Use the execution lock order: session, objective, then the decision row.
        const [session] = await tx.select().from(agentSessions).where(eq(agentSessions.id, gate.sessionId)).limit(1).for('update')
        if (!session || session.paused || session.workMode !== 'task' || session.activeObjectiveId !== scope.objectiveId) return undefined
        const [objective] = await tx.select().from(agentObjectives).where(eq(agentObjectives.id, scope.objectiveId)).limit(1).for('update')
        if (!objective || !['active', 'waiting'].includes(objective.status) || objective.revision !== scope.objectiveRevision || objective.controlRevision !== scope.controlRevision) return undefined
      }
      const [row] = await tx.update(agentSessionGates).set({
        status: input.status, resolution: input.resolution ?? null, resolvedByUserId: input.userId ?? null, resolvedAt: new Date(input.timestamp),
      }).where(and(eq(agentSessionGates.id, gateId), eq(agentSessionGates.status, 'open' as const))).returning()
      return row ? gateFromRow(row) : undefined
    }
    return transaction ? resolve(transaction) : this.db.transaction(resolve)
  }
}
