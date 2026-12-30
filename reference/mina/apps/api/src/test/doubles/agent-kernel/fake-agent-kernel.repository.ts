import type {
  AgentKernelRepository, AgentObjectiveMetrics, GateRecord, ItemKind, ItemRecord, JobRecord, JobTargetRecord, NewItem, ObjectiveRecord, ObjectivePatch, ObjectiveStepRecord, OutboxRecord,
  SessionListRow, SessionPatch, SessionRecord, SessionRecordQuery, ToolCallRecord,
} from '../../../modules/agent-kernel/agent-kernel.repository'
import { recordTerminal } from '../../../modules/agent-kernel/terminal-settlement'
import { estimateTokens } from '../../../modules/agent-kernel/domain/tokens'
import type { MinaDbTransaction } from '../../../db/client'

const clone = <T>(value: T): T => structuredClone(value)
/** Newest first (later insertions win ties), then the query's id filter, cursor and limit. */
const pageRecords = <T extends { id: string }>(items: T[], at: (item: T) => string, query: SessionRecordQuery): T[] => {
  const ordered = items.map((item, index) => ({ item, index })).sort((a, b) => at(b.item).localeCompare(at(a.item)) || b.index - a.index).map(entry => entry.item)
  const after = query.after === undefined ? -1 : ordered.findIndex(item => item.id === query.after)
  if (query.after !== undefined && after < 0) return []
  return ordered.slice(after + 1).filter(item => !query.ids || query.ids.includes(item.id)).slice(0, query.limit)
}
const tx = {} as MinaDbTransaction
const emptyMetrics = (): AgentObjectiveMetrics => ({
  turnCount: 0, modelCallCount: 0, toolCallCount: 0, duplicateToolCallCount: 0, toolFailureCount: 0,
  unknownOutcomeCount: 0, progressCount: 0, noProgressCorrectionCount: 0, stalledCount: 0, resumeCount: 0,
  approvalRequestedCount: 0, approvalAcceptedCount: 0, approvalRejectedCount: 0, questionCount: 0,
  userCorrectionCount: 0, prerequisiteFailureCount: 0,
  objectiveRecoveryCount: 0, objectiveRecoveryLatencyMs: 0, inboxTurnCount: 0, inboxLatencyMs: 0,
  nativeStepCount: 0, envelopeStepCount: 0, envelopeRepairCount: 0, envelopeProblemCount: 0, envelopeCompletionCount: 0, coercedArgumentCount: 0,
  finishCheckCount: 0, turnMs: 0, jobMs: 0, personWaitMs: 0, reviewWakeSkippedCount: 0, reviewRoundCount: 0, finalCheckCount: 0, watchCount: 0, watchCacheHitCount: 0, watchVideoCount: 0, watchFrameCount: 0, watchFallbackCount: 0, watchTokens: 0, exportCount: 0, agentRegenerationCount: 0, personRegenerationCount: 0, editRepairCount: 0, windDownCount: 0,
})

/** In-memory kernel persistence with the same idempotency rules as the Drizzle one. */
export class FakeAgentKernelRepository implements AgentKernelRepository {
  readonly sessions = new Map<string, SessionRecord>()
  readonly items = new Map<string, ItemRecord[]>()
  readonly jobs = new Map<string, JobRecord>()
  readonly targets: JobTargetRecord[] = []
  readonly gates = new Map<string, GateRecord>()
  readonly objectives = new Map<string, ObjectiveRecord>()
  readonly toolCalls = new Map<string, ToolCallRecord>()
  readonly outbox = new Map<string, OutboxRecord>()
  #clock = 0

  private stamp(): string { this.#clock += 1; return new Date(Date.UTC(2026, 0, 1) + this.#clock * 1000).toISOString() }

  async createSession(input: Parameters<AgentKernelRepository['createSession']>[0]): Promise<SessionRecord> {
    const timestamp = this.stamp()
    const session: SessionRecord = {
      id: input.id, revision: 1, permissionRevision: 1, accountId: input.accountId, userId: input.userId, threadId: input.threadId, agentKey: input.agentKey, agentVersion: input.agentVersion,
      status: 'idle', workMode: input.workMode ?? 'conversation', workStatus: 'idle', noProgressCount: 0,
      ...(input.workGoal ? { workGoal: input.workGoal } : {}),
      paused: false, autonomy: input.autonomy, granted: [], spentCredits: 0, reservedCredits: 0,
      ...(input.budgetCredits !== undefined ? { budgetCredits: input.budgetCredits } : {}), ...(input.model ? { model: input.model } : {}),
      ...(input.locale ? { locale: input.locale } : {}), workspaces: {}, brief: { items: [], assumptions: [] }, plan: [], summaryThroughSeq: 0,
      turnSteps: 0, lastRunFailed: false, wakePending: false, lastActivityAt: timestamp, createdAt: timestamp,
    }
    this.sessions.set(session.id, session)
    this.items.set(session.id, [])
    if (input.workMode === 'task' && input.workGoal) await this.ensureObjective({ sessionId: session.id, accountId: session.accountId, goal: input.workGoal, ...(input.budgetCredits !== undefined ? { budgetCredits: input.budgetCredits } : {}) })
    return clone(session)
  }

  private live(sessionId: string): SessionRecord | undefined {
    const session = this.sessions.get(sessionId)
    return session && !session.deletedAt ? session : undefined
  }

  async findSession(accountId: string, sessionId: string) { const s = this.live(sessionId); return s && s.accountId === accountId ? clone(s) : undefined }
  async findSessionById(sessionId: string) { const s = this.live(sessionId); return s ? clone(s) : undefined }
  async findSessionByThread(threadId: string) { const s = [...this.sessions.values()].find(e => e.threadId === threadId && !e.deletedAt); return s ? clone(s) : undefined }

  async listSessions(accountId: string, input: { cursor?: string; limit: number; agentKey?: string }) {
    const rows = [...this.sessions.values()].filter(s => s.accountId === accountId && !s.deletedAt && (!input.agentKey || s.agentKey === input.agentKey)
      && (Boolean(this.items.get(s.id)?.length) || s.status !== 'idle'))
      .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt) || b.id.localeCompare(a.id))
    const items: SessionListRow[] = rows.slice(0, input.limit).map(s => ({ ...clone(s),
      openGates: [...this.gates.values()].filter(g => g.sessionId === s.id && g.status === 'open').length,
      activeJobs: [...this.jobs.values()].filter(j => j.sessionId === s.id && j.status === 'running').length }))
    return { items }
  }

  async updateSession(sessionId: string, patch: SessionPatch) {
    const session = this.sessions.get(sessionId)
    if (!session) return undefined
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete (session as unknown as Record<string, unknown>)[key]
      else if (value !== undefined) (session as unknown as Record<string, unknown>)[key] = clone(value)
    }
    session.revision += 1
    return clone(session)
  }

  async lockSession<T>(sessionId: string, change: (session: SessionRecord, tx: MinaDbTransaction) => Promise<{ patch?: SessionPatch; value: T }>) {
    const current = this.live(sessionId)
    if (!current) return undefined
    const { patch, value } = await change(clone(current), tx)
    const session = patch ? (await this.updateSession(sessionId, patch))! : clone(current)
    return { session, value }
  }

  async softDeleteSession(accountId: string, sessionId: string, timestamp: string) {
    const session = this.live(sessionId)
    if (!session || session.accountId !== accountId) return undefined
    session.deletedAt = timestamp
    return clone(session)
  }

  async listPurgeableSessions(deletedBefore: string, limit: number) {
    return [...this.sessions.values()].filter(s => s.deletedAt && s.deletedAt < deletedBefore).slice(0, limit).map(clone)
  }

  async softDeleteEmptySessions(createdBefore: string, timestamp: string) {
    const empty = [...this.sessions.values()].filter(s => !s.deletedAt && s.status === 'idle' && !s.activeRun && !(this.items.get(s.id)?.length) && s.createdAt < createdBefore)
    for (const session of empty) session.deletedAt = timestamp
    return empty.length
  }

  async listSessionsWithPendingWake(limit: number) {
    return [...this.sessions.values()].filter(s => s.wakePending && !s.deletedAt && !s.activeRun && !s.paused).slice(0, limit).map(clone)
  }

  async listSessionsNeedingRunRecovery(timestamp: string, limit: number) {
    return [...this.sessions.values()]
      .filter(s => !s.deletedAt && (s.activeRun || s.pendingUserTurn) && (!s.checkAt || s.checkAt <= timestamp))
      .sort((a, b) => (a.checkAt ?? '').localeCompare(b.checkAt ?? '') || a.lastActivityAt.localeCompare(b.lastActivityAt) || a.id.localeCompare(b.id))
      .slice(0, limit).map(clone)
  }

  async listSessionsNeedingObjectiveRecovery(timestamp: string, limit: number) {
    const candidates: SessionRecord[] = []
    for (const session of this.sessions.values()) {
      const objective = session.activeObjectiveId ? this.objectives.get(session.activeObjectiveId) : undefined
      if (session.deletedAt || session.workMode !== 'task' || session.paused || session.activeRun || session.pendingUserTurn || session.wakePending
        || !['working', 'waiting_jobs', 'waiting_user'].includes(session.workStatus) || !objective || !['active', 'waiting'].includes(objective.status)
        || Date.parse(session.lastActivityAt) > Date.parse(timestamp) - 30_000 || session.checkAt && session.checkAt > timestamp
        || (await this.listRunningJobs(session.id)).length || (await this.listOpenGates(session.id)).length || await this.hasUnsettledCalls(session.id)) continue
      candidates.push(session)
    }
    return candidates.sort((a, b) => a.lastActivityAt.localeCompare(b.lastActivityAt) || a.id.localeCompare(b.id)).slice(0, limit).map(clone)
  }

  async hasUnsettledCalls(sessionId: string) {
    return [...this.toolCalls.values()].some(call => call.sessionId === sessionId && ['intent', 'running', 'unknown_outcome'].includes(call.status))
  }

  async createObjective(input: { id: string; sessionId: string; accountId: string; goal: string; budgetCredits?: number }) {
    const timestamp = this.stamp()
    const objective: ObjectiveRecord = { id: input.id, sessionId: input.sessionId, accountId: input.accountId, goal: input.goal, revision: 1, status: 'active', noProgressCount: 0, controlRevision: 1,
    ...(input.budgetCredits !== undefined ? { budgetCredits: input.budgetCredits } : {}), spentCredits: 0, reservedCredits: 0, metrics: emptyMetrics(), lastHeartbeatAt: timestamp, createdAt: timestamp, updatedAt: timestamp }
    this.objectives.set(objective.id, objective)
    return clone(objective)
  }

  async ensureObjective(input: { sessionId: string; accountId: string; goal: string; budgetCredits?: number }) {
    const existing = [...this.objectives.values()].find(item => item.sessionId === input.sessionId && ['active', 'waiting', 'reconciling', 'paused', 'blocked', 'stalled'].includes(item.status))
    if (existing) {
      if (existing.goal !== input.goal) Object.assign(existing, { goal: input.goal, revision: existing.revision + 1, controlRevision: existing.controlRevision + 1, updatedAt: this.stamp() })
      if (input.budgetCredits !== undefined) existing.budgetCredits = input.budgetCredits
      const session = this.sessions.get(input.sessionId)
      if (session) { session.activeObjectiveId = existing.id; session.workGoal = existing.goal }
      return clone(existing)
    }
    const objective = await this.createObjective({ id: `agent_objective_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`, ...input })
    const session = this.sessions.get(input.sessionId)
    if (session) { session.activeObjectiveId = objective.id; session.workGoal = objective.goal }
    return clone(objective)
  }

  async findObjective(objectiveId: string) { const item = this.objectives.get(objectiveId); return item ? clone(item) : undefined }
  async findOpenObjective(sessionId: string) { const item = [...this.objectives.values()].find(value => value.sessionId === sessionId && ['active', 'waiting', 'reconciling', 'paused', 'blocked', 'stalled'].includes(value.status)); return item ? clone(item) : undefined }
  async listActiveToolInputs(sessionId: string, names: string[]) {
    return [...this.toolCalls.values()].filter(call => {
      if (call.sessionId !== sessionId || !names.includes(call.name)) return false
      const job = [...this.jobs.values()].find(item => item.sessionId === sessionId && item.callId === call.callId)
      return job ? job.status === 'running' : ['running', 'unknown_outcome'].includes(call.status)
    }).map(({ name, args }) => ({ name, args: clone(args) }))
  }
  async listUnknownToolCalls(sessionId: string) { return [...this.toolCalls.values()].filter(call => call.sessionId === sessionId && call.status === 'unknown_outcome').map(clone) }
  async updateObjective(objectiveId: string, patch: ObjectivePatch) {
    const item = this.objectives.get(objectiveId)
    if (!item) return undefined
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete (item as unknown as Record<string, unknown>)[key]
      else if (value !== undefined) (item as unknown as Record<string, unknown>)[key] = clone(value)
    }
    item.updatedAt = this.stamp()
    return clone(item)
  }
  async incrementObjectiveMetrics(objectiveId: string, patch: Partial<AgentObjectiveMetrics>) {
    const item = this.objectives.get(objectiveId)
    if (!item) return undefined
    for (const [key, value] of Object.entries(patch)) item.metrics[key as keyof AgentObjectiveMetrics] += Math.max(0, Math.floor(value ?? 0))
    item.updatedAt = this.stamp()
    return clone(item)
  }
  async lockObjective<T>(objectiveId: string, change: (objective: ObjectiveRecord, tx: MinaDbTransaction) => Promise<{ patch?: ObjectivePatch; value: T }>) {
    const current = this.objectives.get(objectiveId)
    if (!current) return undefined
    const { patch, value } = await change(clone(current), tx)
    const objective = patch ? (await this.updateObjective(objectiveId, patch))! : clone(current)
    return { objective, value }
  }
  async settleObjective(objectiveId: string, input: Parameters<AgentKernelRepository['settleObjective']>[1]) {
    const objective = this.objectives.get(objectiveId)
    const session = objective ? this.sessions.get(objective.sessionId) : undefined
    if (!objective || !session || session.deletedAt || session.paused || session.activeObjectiveId !== objective.id || session.workMode !== 'task' || ['completed', 'blocked', 'stalled', 'failed', 'paused'].includes(session.workStatus) ||
      ['completed', 'blocked', 'failed', 'cancelled'].includes(objective.status) ||
      session.workGoal !== objective.goal ||
      (input.requireNoPendingWork && (
        [...this.gates.values()].some(gate => gate.sessionId === session.id && gate.status === 'open') ||
        [...this.jobs.values()].some(job => job.sessionId === session.id && job.status === 'running') ||
        [...this.toolCalls.values()].some(call => call.objectiveId === objective.id && ['intent', 'running'].includes(call.status) && call.callId !== input.excludeToolCallId)
      )) ||
      (input.requireNoUnknownOutcomes && [...this.toolCalls.values()].some(call => call.objectiveId === objective.id && call.status === 'unknown_outcome')) ||
      (input.expectedRevision !== undefined && objective.revision !== input.expectedRevision) ||
      (input.expectedControlRevision !== undefined && objective.controlRevision !== input.expectedControlRevision) ||
      (input.expectedSessionRevision !== undefined && session.revision !== input.expectedSessionRevision)) return undefined
    if (!await recordTerminal(this, session, input, {} as MinaDbTransaction)) return undefined
    Object.assign(objective, { status: input.status, stopReason: input.stopReason, ...(input.stopDetail ? { stopDetail: clone(input.stopDetail) } : {}), ...(input.completedAt ? { completedAt: input.completedAt } : {}), nextWakeAt: undefined, controlRevision: objective.controlRevision + 1, updatedAt: this.stamp() })
    if (input.sessionPatch) await this.updateSession(session.id, input.sessionPatch)
    await this.enqueueOutbox({ id: `agent_outbox_${objectiveId}_${input.eventKey}`, sessionId: objective.sessionId, objectiveId, eventKey: input.eventKey, kind: input.eventKind, payload: input.eventPayload })
    return clone(objective)
  }

  async recordToolIntent(input: Parameters<AgentKernelRepository['recordToolIntent']>[0]) {
    const existing = [...this.toolCalls.values()].find(call => call.sessionId === input.sessionId && call.callId === input.callId)
    if (existing) return { call: clone(existing), created: false }
    const call: ToolCallRecord = { id: input.id, sessionId: input.sessionId, ...(input.objectiveId ? { objectiveId: input.objectiveId } : {}), objectiveRevision: input.objectiveRevision,
      callId: input.callId, name: input.name, args: clone(input.args), argsHash: input.argsHash, idempotencyKey: input.idempotencyKey, estimateCredits: Math.max(0, input.estimateCredits ?? 0), status: 'intent', intentAt: input.timestamp }
    this.toolCalls.set(call.id, call)
    return { call: clone(call), created: true }
  }
  async findToolCall(sessionId: string, callId: string) { const item = [...this.toolCalls.values()].find(call => call.sessionId === sessionId && call.callId === callId); return item ? clone(item) : undefined }
  async startToolCall(sessionId: string, callId: string, input: Parameters<AgentKernelRepository['startToolCall']>[2]) {
    const item = [...this.toolCalls.values()].find(call => call.sessionId === sessionId && call.callId === callId)
    if (!item) return undefined
    const session = this.sessions.get(sessionId)
    if (!session || session.paused) return undefined
    if (input.runId && (session.activeRun?.runId !== input.runId || session.activeRun.interruptedBy)) return undefined
    if ((await this.listUnknownToolCalls(sessionId)).length) return undefined
    if (input.objectiveId) {
      const objective = this.objectives.get(input.objectiveId)
      if (!objective || !['active', 'waiting'].includes(objective.status) || objective.revision !== input.objectiveRevision || objective.controlRevision !== input.controlRevision) return undefined
      if (objective.status === 'waiting') Object.assign(objective, { status: 'active', nextWakeAt: undefined, updatedAt: this.stamp() })
    }
    if (item.status === 'intent') { Object.assign(item, { status: 'running', startedAt: input.timestamp, leaseUntil: new Date(new Date(input.timestamp).getTime() + input.leaseMs).toISOString(), leasedBy: input.workerId }); return { call: clone(item), claimed: true } }
    return { call: clone(item), claimed: false }
  }
  async renewToolCallLease(sessionId: string, callId: string, input: Parameters<AgentKernelRepository['renewToolCallLease']>[2]) {
    const item = [...this.toolCalls.values()].find(call => call.sessionId === sessionId && call.callId === callId)
    if (!item || item.status !== 'running' || item.leasedBy !== input.workerId || !item.leaseUntil || item.leaseUntil <= input.timestamp) return false
    item.leaseUntil = new Date(new Date(input.timestamp).getTime() + input.leaseMs).toISOString()
    return true
  }
  async settleToolCall(sessionId: string, callId: string, input: Parameters<AgentKernelRepository['settleToolCall']>[2]) {
    const item = [...this.toolCalls.values()].find(call => call.sessionId === sessionId && call.callId === callId)
    if (!item || (input.workerId && (item.status !== 'running' || item.leasedBy !== input.workerId || !item.leaseUntil || item.leaseUntil <= input.timestamp)) || (input.expectedStatus && item.status !== input.expectedStatus)) return undefined
    const { workerId: _workerId, expectedStatus: _expectedStatus, creditSettlement, ...settlement } = input
    Object.assign(item, settlement, { finishedAt: input.timestamp, leaseUntil: undefined })
    if (creditSettlement) await this.settleCredits({ sessionId, ...creditSettlement })
    if (input.expectedStatus === 'unknown_outcome' && input.status !== 'unknown_outcome') {
      await this.appendItems({ id: sessionId }, [
        ...(input.toolResult ? [{ kind: 'tool_result' as const, refId: item.callId, payload: input.toolResult }] : []),
        { kind: 'notice', refId: `tool-reconciled:${item.callId}`, payload: {
        text: `Tool call ${item.name} (${item.callId}) was reconciled from the downstream provider without being submitted again.${input.result !== undefined ? `\n${JSON.stringify(input.result)}` : ''}`,
        result: input.result ?? null, receipt: input.receipt ?? null,
        } },
      ])
      await this.projectToolReconciliation(sessionId, input.timestamp, item.id)
    }
    return clone(item)
  }
  async listStaleToolCalls(now: string, intentStaleBefore: string, limit: number) {
    return [...this.toolCalls.values()].filter(call =>
      (call.status === 'intent' && call.intentAt < intentStaleBefore) ||
      (call.status === 'running' && (!call.leaseUntil || call.leaseUntil <= now)) ||
      (call.status === 'unknown_outcome' && Boolean(call.finishedAt) && call.finishedAt! < intentStaleBefore),
    ).slice(0, limit).map(clone)
  }
  async markToolCallUnknown(sessionId: string, callId: string, input: Parameters<AgentKernelRepository['markToolCallUnknown']>[2]) {
    const call = [...this.toolCalls.values()].find(item => item.sessionId === sessionId && item.callId === callId && (
      (item.status === 'intent' && item.intentAt < input.intentStaleBefore) ||
      (item.status === 'running' && (input.workerId ? item.leasedBy === input.workerId : (!item.leaseUntil || item.leaseUntil <= input.timestamp)))
    ))
    if (!call) return undefined
    Object.assign(call, { status: 'unknown_outcome', errorCode: 'unknown_outcome', errorMessage: 'The process ended before the downstream result was recorded.', finishedAt: input.timestamp, leaseUntil: undefined })
    await this.projectToolReconciliation(sessionId, input.timestamp)
    return clone(call)
  }

  private async projectToolReconciliation(sessionId: string, timestamp: string, resolvedId?: string): Promise<void> {
    const session = await this.findSessionById(sessionId)
    if (!session || session.workMode !== 'task' || session.paused) return
    const objective = session.activeObjectiveId ? await this.findObjective(session.activeObjectiveId) : await this.findOpenObjective(sessionId)
    if (!objective || ['completed', 'blocked', 'stalled', 'failed', 'cancelled', 'paused'].includes(objective.status)) return
    if ((await this.listUnknownToolCalls(sessionId)).length) {
      await this.updateSession(sessionId, { workStatus: 'reconciling', workStopReason: 'unknown_outcome_reconciliation', wakePending: false })
      await this.updateObjective(objective.id, { status: 'reconciling', stopReason: 'unknown_outcome_reconciliation', nextWakeAt: null,
        ...(objective.status !== 'reconciling' ? { controlRevision: objective.controlRevision + 1 } : {}),
      })
      return
    }
    if (objective.status !== 'reconciling') return
    const [gates, jobs] = await Promise.all([this.listOpenGates(sessionId), this.listRunningJobs(sessionId)])
    const shouldWake = !gates.length && !jobs.length
    await this.updateObjective(objective.id, { status: shouldWake ? 'active' : 'waiting', stopReason: null,
      nextWakeAt: shouldWake ? timestamp : null, controlRevision: objective.controlRevision + 1,
    })
    await this.updateSession(sessionId, { workStatus: gates.length ? 'waiting_user' : jobs.length ? 'waiting_jobs' : 'working', workStopReason: null, wakePending: shouldWake, turnSteps: 0 })
    if (shouldWake && resolvedId) await this.enqueueOutbox({ id: `agent_outbox_reconciled_${resolvedId}`, sessionId, objectiveId: objective.id,
      eventKey: `${sessionId}:reconciled:${resolvedId}`, kind: 'session.wake', payload: { cards: [], key: `reconciled:${resolvedId}`, controlRevision: objective.controlRevision + 1 },
    })
  }
  async enqueueOutbox(input: Parameters<AgentKernelRepository['enqueueOutbox']>[0]) {
    const existing = [...this.outbox.values()].find(event => event.eventKey === input.eventKey)
    if (existing) return { event: clone(existing), created: false }
    const event: OutboxRecord = { id: input.id, sessionId: input.sessionId, ...(input.objectiveId ? { objectiveId: input.objectiveId } : {}), eventKey: input.eventKey, kind: input.kind,
      payload: clone(input.payload), status: 'pending', availableAt: input.availableAt ?? this.stamp(), attempts: 0, createdAt: this.stamp() }
    this.outbox.set(event.id, event)
    return { event: clone(event), created: true }
  }
  async claimOutbox(workerId: string, timestamp: string, leaseMs: number, limit: number) {
    const due = [...this.outbox.values()].filter(event => (event.status === 'pending' || event.status === 'failed' || (event.status === 'claimed' && (!event.leaseUntil || event.leaseUntil <= timestamp))) && event.availableAt <= timestamp).slice(0, limit)
    for (const event of due) Object.assign(event, { status: 'claimed', claimedBy: workerId, leaseUntil: new Date(new Date(timestamp).getTime() + leaseMs).toISOString(), attempts: event.attempts + 1 })
    return due.map(clone)
  }
  async claimOutboxEvent(eventKey: string, workerId: string, timestamp: string, leaseMs: number) {
    const event = [...this.outbox.values()].find(item => item.eventKey === eventKey && item.availableAt <= timestamp &&
      (item.status === 'pending' || item.status === 'failed' || (item.status === 'claimed' && (!item.leaseUntil || item.leaseUntil <= timestamp))))
    if (!event) return undefined
    Object.assign(event, { status: 'claimed', claimedBy: workerId, leaseUntil: new Date(new Date(timestamp).getTime() + leaseMs).toISOString(), attempts: event.attempts + 1 })
    return clone(event)
  }
  async settleOutbox(id: string, input: Parameters<AgentKernelRepository['settleOutbox']>[1]) {
    const event = this.outbox.get(id)
    if (!event || event.status !== 'claimed' || event.claimedBy !== input.claim.workerId || event.attempts !== input.claim.attempt
      || !event.leaseUntil || event.leaseUntil <= input.timestamp) return undefined
    Object.assign(event, { status: input.status, sentAt: input.status === 'sent' ? input.timestamp : undefined, leaseUntil: undefined, availableAt: input.status === 'failed' ? new Date(new Date(input.timestamp).getTime() + 5_000).toISOString() : event.availableAt })
    return clone(event)
  }

  readonly objectiveSteps = new Map<string, ObjectiveStepRecord[]>()
  async listObjectiveSteps(objectiveId: string) { return (this.objectiveSteps.get(objectiveId) ?? []).map(clone) }
  async replaceObjectiveSteps(objectiveId: string, steps: ReadonlyArray<Pick<ObjectiveStepRecord, 'stepKey' | 'title' | 'status' | 'artifactRefs'>>, revision: number) {
    const now = this.stamp()
    const current = this.objectiveSteps.get(objectiveId) ?? []
    const keys = new Set(steps.map(step => step.stepKey))
    for (const row of current) if (!keys.has(row.stepKey)) Object.assign(row, { status: 'skipped', revision, updatedAt: now })
    for (const step of steps) {
      const existing = current.find(row => row.stepKey === step.stepKey)
      if (existing) Object.assign(existing, clone(step), { revision, updatedAt: now })
      else current.push({ id: `agent_step_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`, objectiveId, ...clone(step), revision, createdAt: now, updatedAt: now })
    }
    this.objectiveSteps.set(objectiveId, current)
    return current.map(clone)
  }
  async reserveCredits(input: { sessionId: string; objectiveId?: string; amount: number }) {
    if (input.amount <= 0) return true
    const session = this.sessions.get(input.sessionId)
    const objective = input.objectiveId ? this.objectives.get(input.objectiveId) : undefined
    const budget = objective?.budgetCredits ?? session?.budgetCredits
    const spent = objective?.spentCredits ?? session?.spentCredits ?? 0
    const reserved = objective?.reservedCredits ?? session?.reservedCredits ?? 0
    if (!session || (budget !== undefined && spent + reserved + input.amount > budget + 1e-9) || (session.budgetCredits !== undefined && session.spentCredits + session.reservedCredits + input.amount > session.budgetCredits + 1e-9)) return false
    session.reservedCredits += input.amount
    if (objective) objective.reservedCredits += input.amount
    return true
  }
  async settleCredits(input: { sessionId: string; objectiveId?: string; reserved: number; spent: number }) {
    const session = this.sessions.get(input.sessionId)
    if (session) { session.reservedCredits = Math.max(0, session.reservedCredits - input.reserved); session.spentCredits += input.spent }
    const objective = input.objectiveId ? this.objectives.get(input.objectiveId) : undefined
    if (objective) { objective.reservedCredits = Math.max(0, objective.reservedCredits - input.reserved); objective.spentCredits += input.spent }
  }

  async appendItems(session: { id: string }, items: readonly NewItem[]) {
    const log = this.items.get(session.id) ?? []
    this.items.set(session.id, log)
    const written: ItemRecord[] = []
    for (const item of items) {
      if (item.refId && log.some(e => e.kind === item.kind && e.refId === item.refId)) continue
      const record: ItemRecord = { sessionId: session.id, seq: (log.at(-1)?.seq ?? 0) + 1, kind: item.kind, ...(item.runId ? { runId: item.runId } : {}),
        ...(item.refId ? { refId: item.refId } : {}), payload: clone(item.payload), tokenEstimate: estimateTokens(item.payload) }
      log.push(record)
      written.push(clone(record))
    }
    return written
  }

  async listItems(sessionId: string, afterSeq: number) { return (this.items.get(sessionId) ?? []).filter(i => i.seq > afterSeq).map(clone) }
  async readContextItems(sessionId: string, afterSeq: number, edge: 'oldest' | 'newest') {
    const items = (this.items.get(sessionId) ?? []).filter(item => item.seq > afterSeq)
    return { items: (edge === 'oldest' ? items.slice(0, 512) : items.slice(-512)).map(clone), hasMore: items.length > 512 }
  }
  async findLatestUserItem(sessionId: string) { const item = (this.items.get(sessionId) ?? []).findLast(item => item.kind === 'user'); return item ? clone(item) : undefined }
  async readItemPage(sessionId: string, input: { afterSeq: number; throughSeq?: number; limit: number }) {
    return (await this.listItems(sessionId, input.afterSeq)).filter(item => input.throughSeq === undefined || item.seq <= input.throughSeq)
      .slice(0, Math.max(1, Math.min(20, input.limit)))
  }
  async findItemByRef(sessionId: string, kind: ItemKind, refId: string) {
    const item = (this.items.get(sessionId) ?? []).find(i => i.kind === kind && i.refId === refId)
    return item ? clone(item) : undefined
  }

  async insertJob(job: Parameters<AgentKernelRepository['insertJob']>[0], targets: ReadonlyArray<{ kind: string; refId: string }>) {
    const existing = [...this.jobs.values()].find(j => j.sessionId === job.sessionId && j.callId === job.callId)
    if (existing) return { job: clone(existing), created: false }
    const record: JobRecord = { ...clone(job), status: 'running', settledTargets: 0, failedTargets: 0, totalTargets: targets.length, startedAt: this.stamp() }
    this.jobs.set(record.id, record)
    for (const target of targets) this.targets.push({ ...target, jobId: record.id, sessionId: record.sessionId, status: 'pending' })
    return { job: clone(record), created: true }
  }

  async findJob(jobId: string) { const j = this.jobs.get(jobId); return j ? clone(j) : undefined }
  async findJobByCall(sessionId: string, callId: string) { const j = [...this.jobs.values()].find(job => job.sessionId === sessionId && job.callId === callId); return j ? clone(j) : undefined }
  async listJobs(sessionId: string, limit: number) { return [...this.jobs.values()].filter(j => j.sessionId === sessionId).slice(-limit).map(clone) }
  async pageJobs(sessionId: string, query: SessionRecordQuery) {
    return pageRecords([...this.jobs.values()].filter(j => j.sessionId === sessionId && (!query.settled || j.status !== 'running')), job => job.startedAt, query).map(clone)
  }
  async listRunningJobs(sessionId: string) { return [...this.jobs.values()].filter(j => j.sessionId === sessionId && j.status === 'running').map(clone) }
  async listTargets(jobId: string) { return this.targets.filter(t => t.jobId === jobId).map(clone) }

  async findPendingTarget(kind: string, refId: string) {
    const target = this.targets.find(t => t.kind === kind && t.refId === refId && t.status === 'pending')
    return target ? clone(target) : undefined
  }

  async replaceTarget(kind: string, refId: string, replacementRefId: string) {
    const target = this.targets.find(t => t.kind === kind && t.refId === refId && t.status === 'pending')
    if (!target || this.targets.some(t => t.kind === kind && t.refId === replacementRefId)) return false
    target.refId = replacementRefId
    return true
  }

  async settleTarget(kind: string, refId: string, status: 'succeeded' | 'failed' | 'cancelled') {
    const target = this.targets.find(t => t.kind === kind && t.refId === refId && t.status === 'pending')
    if (!target) return undefined
    target.status = status
    const job = this.jobs.get(target.jobId)
    if (!job || job.status !== 'running') return undefined
    job.settledTargets += 1
    if (status !== 'succeeded') job.failedTargets += 1
    return { job: clone(job), allSettled: job.settledTargets >= job.totalTargets }
  }

  async extendJob(jobId: string, targets: ReadonlyArray<{ kind: string; refId: string }>, deadlineAt: string | undefined): Promise<boolean> {
    const job = this.jobs.get(jobId)
    if (!job || job.status !== 'running' || job.settledTargets < job.totalTargets || !targets.length) return false
    job.totalTargets += targets.length
    if (deadlineAt) job.deadlineAt = deadlineAt
    for (const target of targets) this.targets.push({ jobId, sessionId: job.sessionId, kind: target.kind, refId: target.refId, status: 'pending' })
    return true
  }

  async completeJob(jobId: string, input: { status: JobRecord['status']; result: NonNullable<JobRecord['result']>; timestamp: string }) {
    const job = this.jobs.get(jobId)
    if (!job || job.status !== 'running') return undefined
    Object.assign(job, { status: input.status, result: clone(input.result), settledAt: input.timestamp })
    for (let index = this.targets.length - 1; index >= 0; index -= 1) if (this.targets[index]!.jobId === jobId) this.targets.splice(index, 1)
    return clone(job)
  }

  async claimDueJobs() { return [...this.jobs.values()].filter(j => j.status === 'running').map(clone) }

  async insertGate(gate: Parameters<AgentKernelRepository['insertGate']>[0]) {
    const existing = gate.callId ? [...this.gates.values()].find(g => g.sessionId === gate.sessionId && g.callId === gate.callId) : undefined
    if (existing) return { gate: clone(existing), created: false }
    const record: GateRecord = { ...clone(gate), status: 'open', createdAt: this.stamp() }
    this.gates.set(record.id, record)
    return { gate: clone(record), created: true }
  }

  async findGate(sessionId: string, gateId: string) { const g = this.gates.get(gateId); return g && g.sessionId === sessionId ? clone(g) : undefined }
  async latestReviews(sessionId: string, pack: string) {
    const latest = new Map<string, GateRecord>()
    for (const gate of this.gates.values()) {
      if (gate.sessionId === sessionId && gate.kind === 'review' && gate.pack === pack) {
        latest.set(gate.payload.reviewKey ?? gate.payload.artifact?.kind ?? '', clone(gate))
      }
    }
    return [...latest.values()]
  }
  async listGates(sessionId: string, limit: number) { return [...this.gates.values()].filter(g => g.sessionId === sessionId).slice(-limit).map(clone) }
  async pageGates(sessionId: string, query: SessionRecordQuery) {
    return pageRecords([...this.gates.values()].filter(g => g.sessionId === sessionId && (!query.settled || g.status !== 'open')), gate => gate.createdAt, query).map(clone)
  }
  async countRecords(sessionId: string) {
    return { gates: [...this.gates.values()].filter(g => g.sessionId === sessionId).length, jobs: [...this.jobs.values()].filter(j => j.sessionId === sessionId).length }
  }
  async listOpenGates(sessionId: string) { return [...this.gates.values()].filter(g => g.sessionId === sessionId && g.status === 'open').map(clone) }

  async bindDecision(gate: GateRecord, callId: string) {
    const saved = this.gates.get(gate.id)
    if (!saved || saved.args?.beneficiary && saved.args.beneficiary !== callId) return false
    saved.args = { ...saved.args, beneficiary: callId }
    return true
  }
  async resolveGate(gateId: string, input: Parameters<AgentKernelRepository['resolveGate']>[1]) {
    const gate = this.gates.get(gateId)
    if (!gate || gate.status !== 'open') return undefined
    if (input.expectedScope) {
      const scope = input.expectedScope
      const session = this.sessions.get(gate.sessionId)
      const objective = this.objectives.get(scope.objectiveId)
      if (!session || session.paused || session.workMode !== 'task' || session.activeObjectiveId !== scope.objectiveId
        || !objective || !['active', 'waiting'].includes(objective.status) || objective.revision !== scope.objectiveRevision || objective.controlRevision !== scope.controlRevision) return undefined
    }
    Object.assign(gate, { status: input.status, resolvedAt: input.timestamp, ...(input.resolution ? { resolution: clone(input.resolution) } : {}) })
    return clone(gate)
  }
}
