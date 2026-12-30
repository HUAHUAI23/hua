import {
  AGENT_SESSION_RECENT_SETTLED, AgentDeliverySchema,
  type AgentControlVersion, type AgentArtifactSummary, type AgentCard, type AgentGatePage, type AgentJob, type AgentJobPage, type AgentSession, type AgentSessionRecordsQuery,
  type AgentSessionSummary, type CreateAgentSession, type ListAgentSessionsQuery, type ResolveAgentUnknown, type SendAgentMessage, type UpdateAgentSession,
} from '@mina/contracts/modules/agent-kernel'
import type { MinaLocale } from '@mina/i18n'

import { HttpError } from '../../../lib/http/http-error'
import type { GateRecord, JobRecord, ObjectiveRecord, SessionListRow, SessionPatch, SessionRecord, SessionRecordQuery } from '../agent-kernel.repository'
import type { ResolvedAgent } from '../public/manifest'
import type { Dispatcher } from './dispatcher'
import { gateFromRecord } from './gates.service'
import { clampText } from '../domain/tokens'
import type { JobsService } from './jobs.service'
import { controlVersion, openObjective, sameControl, sessionCommand } from '../domain/authority'
import { addressOf, newId, nowIso, refOf, type KernelDeps } from './kernel-deps'
import type { WakeService } from './wake.service'

const changed = () => new HttpError(409, 'AGENT_CONTROL_CHANGED', { fallbackMessage: 'This task or its permissions changed. Refresh the session.' })
const notFound = () => new HttpError(404, 'AGENT_SESSION_NOT_FOUND', { fallbackMessage: 'This session does not exist.', messageKey: 'api_error_agent_session_not_found' })
const unknownAgent = (key: string) => new HttpError(404, 'AGENT_NOT_FOUND', { fallbackMessage: `Agent is not available: ${key}.`, messageKey: 'api_error_agent_not_found', params: { agentKey: key } })
const unknownCallNotFound = () => new HttpError(404, 'AGENT_UNKNOWN_OUTCOME_NOT_FOUND', { fallbackMessage: 'This unknown tool result no longer exists.' })
const unknownCallSettled = () => new HttpError(409, 'AGENT_UNKNOWN_OUTCOME_SETTLED', { fallbackMessage: 'This unknown tool result was already reconciled.' })
const jobFromRecord = (job: JobRecord): AgentJob => ({
  id: job.id, sessionId: job.sessionId, callId: job.callId, tool: job.tool, title: job.title, status: job.status,
  ...(job.result?.suggestion ? { suggestion: job.result.suggestion } : {}),
  progress: { done: job.settledTargets - job.failedTargets, failed: job.failedTargets, total: job.totalTargets },
  // The page shows the opening of the result (the contract's 2,000 characters); the agent reads all of it.
  ...(job.result?.summary ? { summary: clampText(job.result.summary, 1_960) } : {}), ...(job.result?.artifacts?.length ? { artifacts: job.result.artifacts } : {}),
  startedAt: job.startedAt, ...(job.nextCheckAt ? { nextCheckAt: job.nextCheckAt } : {}), ...(job.settledAt ? { settledAt: job.settledAt } : {}),
})

/** Open or running records are always carried; this many leaves room for the settled ones within the contract's 200. */
const LIVE_RECORD_LIMIT = 180
const byGateTime = (a: GateRecord, b: GateRecord) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
const byJobTime = (a: JobRecord, b: JobRecord) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id)
const recordQuery = (query: AgentSessionRecordsQuery): SessionRecordQuery => ({
  limit: query.ids ? Math.min(query.limit, query.ids.length) : query.limit + 1,
  ...(query.ids ? { ids: query.ids } : {}), ...(query.cursor && !query.ids ? { after: query.cursor } : {}),
})
/** A page read one past its limit: the extra record only says another page exists. */
const pageOf = <T extends { id: string }, R>(rows: T[], query: AgentSessionRecordsQuery, map: (row: T) => R): { items: R[]; nextCursor?: string } => {
  if (query.ids) return { items: rows.map(map) }
  const items = rows.slice(0, query.limit)
  return { items: items.map(map), ...(rows.length > query.limit && items.length ? { nextCursor: items.at(-1)!.id } : {}) }
}

const summaryOf = (session: SessionRecord, counts: { openGates: number; activeJobs: number }): AgentSessionSummary => ({
  id: session.id, agentKey: session.agentKey, threadId: session.threadId, ...(session.title ? { title: session.title } : {}),
  status: session.status, workMode: session.workMode, workStatus: session.workStatus,
  ...(session.workGoal ? { workGoal: session.workGoal } : {}), ...(session.workStopReason ? { workStopReason: session.workStopReason } : {}),
  noProgressCount: session.noProgressCount, ...(session.lastProgressAt ? { lastProgressAt: session.lastProgressAt } : {}), autonomy: session.autonomy,
  plan: { done: session.plan.filter(item => item.status === 'done' || item.status === 'skipped').length, total: session.plan.length },
  openGates: counts.openGates, activeJobs: counts.activeJobs, lastActivityAt: session.lastActivityAt, createdAt: session.createdAt,
})

const objectiveWorkStatus = (session: SessionRecord, objective: ObjectiveRecord | undefined): SessionRecord['workStatus'] => {
  if (!objective || session.workMode !== 'task') return session.workStatus
  if (objective.status === 'reconciling') return 'reconciling'
  if (objective.status === 'cancelled') return 'paused'
  if (objective.status === 'waiting') return session.workStatus === 'waiting_user' || session.workStatus === 'waiting_jobs' ? session.workStatus : 'working'
  if (objective.status === 'active') return session.activeRun ? 'working' : session.workStatus
  return objective.status
}

const withObjectiveProjection = (session: SessionRecord, objective: ObjectiveRecord | undefined): SessionRecord => objective && session.workMode === 'task'
  ? { ...session, workStatus: objectiveWorkStatus(session, objective), ...(objective.stopReason ? { workStopReason: objective.stopReason } : {}), noProgressCount: objective.noProgressCount,
      ...(objective.lastProgressAt ? { lastProgressAt: objective.lastProgressAt } : {}) }
  : session

const objectivePayload = (objective: ObjectiveRecord | undefined, waitingFor?: {
  decisions: Array<{ id: string; kind: 'approval' | 'review' | 'question'; title: string }>
  jobs: Array<{ id: string; title: string; progress: { done: number; failed: number; total: number }; nextCheckAt?: string }>
  unknownOutcomes: Array<{ id: string; callId: string; tool: string; summary: string }>
  modelUsage: { unknownCalls: number; reservedCredits: number; unpricedCalls: number }
}) => objective ? {
  id: objective.id, goal: objective.goal, revision: objective.revision, status: objective.status,
  ...(objective.stopReason ? { stopReason: objective.stopReason } : {}), noProgressCount: objective.noProgressCount,
  ...(objective.lastProgressAt ? { lastProgressAt: objective.lastProgressAt } : {}), ...(objective.nextWakeAt ? { nextWakeAt: objective.nextWakeAt } : {}),
  lastHeartbeatAt: objective.lastHeartbeatAt ?? objective.updatedAt,
  ...(objective.status === 'waiting' || objective.status === 'reconciling' || waitingFor?.decisions.length || waitingFor?.jobs.length || waitingFor?.unknownOutcomes.length || waitingFor?.modelUsage.unknownCalls ? {
    waitingFor: { decisions: waitingFor?.decisions ?? [], jobs: waitingFor?.jobs ?? [], ...(waitingFor?.unknownOutcomes.length ? { unknownOutcomes: waitingFor.unknownOutcomes } : {}),
      ...(waitingFor?.modelUsage.unknownCalls ? { modelUsage: waitingFor.modelUsage } : {}), ...(objective.nextWakeAt ? { nextWakeAt: objective.nextWakeAt } : {}) },
  } : {}),
  controlRevision: objective.controlRevision,
  metrics: objective.metrics,
  budget: { ...(objective.budgetCredits !== undefined ? { limit: objective.budgetCredits } : {}), spent: objective.spentCredits, reserved: objective.reservedCredits },
} : undefined

export const cardOf = (agent: ResolvedAgent): AgentCard => ({
  key: agent.manifest.key, titleMessageKey: agent.manifest.titleMessageKey, descriptionMessageKey: agent.manifest.descriptionMessageKey,
  highlights: [...agent.manifest.highlights], starters: agent.manifest.starters.map(starter => ({ ...starter })),
  defaults: { autonomy: agent.manifest.defaults.autonomy, ...(agent.manifest.defaults.model ? { model: agent.manifest.defaults.model } : {}) },
  packs: agent.packs.map(pack => pack.key),
})

/** Session lifecycle as the person drives it (docs/design/agent-plaza/01). */
export class SessionsService {
  constructor(private readonly deps: KernelDeps, private readonly dispatcher: Dispatcher, private readonly jobs: JobsService, private readonly wake: WakeService) {}

  catalog(): AgentCard[] { return this.deps.catalog.list().map(cardOf) }

  async create(actor: { accountId: string; userId: string }, input: CreateAgentSession, locale: MinaLocale): Promise<{ session: AgentSession; messageId?: string }> {
    const agent = this.deps.catalog.get(input.agentKey)
    if (!agent || !this.deps.catalog.list().some(item => item.manifest.key === input.agentKey)) throw unknownAgent(input.agentKey)
    const model = input.model ?? agent.manifest.defaults.model
    const { threadId } = await this.deps.runner.createConversation({ ...actor, ...(model ? { model } : {}) })
    const record = await this.deps.repository.createSession({
      id: newId('agent_session'), ...actor, threadId, agentKey: agent.manifest.key, agentVersion: agent.manifest.version,
      autonomy: input.autonomy ?? agent.manifest.defaults.autonomy, locale,
      settings: input.settings ?? {},
      workMode: input.mode ?? 'conversation',
      ...(input.workGoal ? { workGoal: input.workGoal } : {}),
      ...(input.budgetCredits !== undefined ? { budgetCredits: input.budgetCredits } : {}), ...(model ? { model } : {}),
    })
    // What the person set up for a pack's workspace is applied now, so the session starts from it
    // (the generation settings the first video is made with), not when a tool first needs it.
    await this.applySetup(record, input.setup)
    return input.message ? this.send(actor.accountId, record.id, input.message, locale) : { session: await this.get(actor.accountId, record.id) }
  }

  async send(accountId: string, sessionId: string, input: SendAgentMessage, locale: MinaLocale): Promise<{ session: AgentSession; messageId: string }> {
    const session = await this.require(accountId, sessionId)
    if (input.focus) await this.deps.repository.updateSession(session.id, { focus: input.focus })
    const { messageId } = await this.deps.runner.userTurn(addressOf(session), {
      parts: input.parts, locale, ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}), ...(session.model ? { model: session.model } : {}),
    })
    return { session: await this.get(accountId, sessionId), messageId }
  }

  async list(accountId: string, query: ListAgentSessionsQuery): Promise<{ items: AgentSessionSummary[]; nextCursor?: string }> {
    const page = await this.deps.repository.listSessions(accountId, { limit: query.limit, ...(query.cursor ? { cursor: query.cursor } : {}), ...(query.agentKey ? { agentKey: query.agentKey } : {}) })
    const items = await Promise.all(page.items.map(async (row: SessionListRow) => {
      const objective = row.activeObjectiveId ? await this.deps.repository.findObjective(row.activeObjectiveId) : await this.deps.repository.findOpenObjective(row.id)
      return summaryOf(withObjectiveProjection(row, objective), row)
    }))
    return { items, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) }
  }

  /** Workspace endpoints need authorization and open reviews, not a dashboard refresh. */
  async workspaceScope(accountId: string, sessionId: string, includeReviews: boolean) {
    const session = await this.require(accountId, sessionId)
    const gates = includeReviews ? await this.deps.repository.listOpenGates(session.id) : []
    return { settings: session.settings ?? {}, autonomy: session.autonomy, workspaces: session.workspaces,
      gates: gates.filter(gate => gate.kind === 'review').map(gateFromRecord) }
  }

  async get(accountId: string, sessionId: string): Promise<AgentSession> {
    const session = await this.require(accountId, sessionId)
    const repository = this.deps.repository
    const agent = this.deps.catalog.get(session.agentKey)
    // Open gates and running jobs in full, settled ones only recently: a long session's history is
    // read by id or page (`gatePage`, `jobPage` below), not resent on every refresh.
    const [openGates, settledGates, runningJobs, endedJobs, records, artifacts, objective, unknownOutcomes, modelUsage, executionPlans] = await Promise.all([
      repository.listOpenGates(session.id), repository.pageGates(session.id, { settled: true, limit: AGENT_SESSION_RECENT_SETTLED }),
      repository.listRunningJobs(session.id), repository.pageJobs(session.id, { settled: true, limit: AGENT_SESSION_RECENT_SETTLED }),
      repository.countRecords(session.id), agent ? this.artifacts(session, agent) : Promise.resolve([]),
      session.activeObjectiveId ? repository.findObjective(session.activeObjectiveId) : repository.findOpenObjective(session.id),
      repository.listUnknownToolCalls(session.id),
      this.deps.modelBudget?.unknownUsage?.(session.id) ?? Promise.resolve({ count: 0, reservedCredits: 0, unpricedCount: 0 }),
      repository.execution?.recent(session.id, session.userId) ?? [],
    ])
    const usage = objective ? await this.deps.modelBudget?.objectiveUsage?.(objective.id).catch(() => undefined) : undefined
    const gates = [...openGates.slice(-LIVE_RECORD_LIMIT), ...settledGates].sort(byGateTime)
    const jobs = [...runningJobs.slice(-LIVE_RECORD_LIMIT), ...endedJobs].sort(byJobTime)
    const projected = withObjectiveProjection(session, objective)
    const waitingFor = objective ? {
      decisions: gates.filter(gate => gate.status === 'open').map(gate => ({ id: gate.id, kind: gate.kind, title: gate.payload.title })),
      jobs: jobs.filter(job => job.status === 'running').map(job => ({
        id: job.id, title: job.title,
        progress: { done: job.settledTargets - job.failedTargets, failed: job.failedTargets, total: job.totalTargets },
        ...(job.nextCheckAt ? { nextCheckAt: job.nextCheckAt } : {}),
      })),
      unknownOutcomes: unknownOutcomes.map(call => ({
        id: call.id, callId: call.callId, tool: call.name,
        summary: typeof (call.result as { summary?: unknown } | undefined)?.summary === 'string'
          ? (call.result as { summary: string }).summary.slice(0, 500)
          : 'The downstream provider result has not been reconciled.',
      })),
      modelUsage: { unknownCalls: modelUsage.count, reservedCredits: modelUsage.reservedCredits, unpricedCalls: modelUsage.unpricedCount },
    } : undefined
    const delivery = AgentDeliverySchema.safeParse(objective?.stopDetail?.delivery)
    const needs = objective?.stopDetail?.needs
    return {
      ...summaryOf(projected, { openGates: openGates.length, activeJobs: runningJobs.length }),
      revision: session.revision, control: controlVersion(session, objective), executionPlans, settings: session.settings ?? {},
      ...(agent ? { toolPolicy: this.dispatcher.policy(agent, session) } : {}),
      ...(objective ? { objective: {
        ...objectivePayload(objective, waitingFor)!,
        ...(objective.status === 'completed' && delivery.success ? { delivery: delivery.data } : {}),
        ...(objective.status === 'blocked' && Array.isArray(needs) ? { needs: needs.filter(value => typeof value === 'string').slice(0, 20) } : {}),
        ...(typeof objective.stopDetail?.code === 'string' ? { stopDetail: { code: objective.stopDetail.code.slice(0, 120) } } : {}),
        // The one retry after a passing provider fault happens when the session is next checked.
        ...(objective.stopReason === 'provider_retry' && objective.status === 'active' && session.checkAt ? { retryAt: session.checkAt } : {}),
        ...(usage ? { usage } : {}),
      } } : {}),
      ...(session.model ? { model: session.model } : {}),
      budget: { ...(session.budgetCredits !== undefined ? { limit: session.budgetCredits } : {}), spent: session.spentCredits, reserved: session.reservedCredits },
      planItems: session.plan, brief: session.brief, granted: session.granted, artifacts,
      workspaces: Object.fromEntries(Object.entries(session.workspaces).map(([key, value]) => [key, value.ref])),
      gates: gates.map(gateFromRecord), jobs: jobs.map(jobFromRecord), records,
    }
  }

  /** A session's gates beyond what its read carries: by id, or newest first a page at a time. */
  async gatePage(accountId: string, sessionId: string, query: AgentSessionRecordsQuery): Promise<AgentGatePage> {
    const session = await this.require(accountId, sessionId)
    return pageOf(await this.deps.repository.pageGates(session.id, recordQuery(query)), query, gateFromRecord)
  }

  /** A session's jobs beyond what its read carries: by id, or newest first a page at a time. */
  async jobPage(accountId: string, sessionId: string, query: AgentSessionRecordsQuery): Promise<AgentJobPage> {
    const session = await this.require(accountId, sessionId)
    return pageOf(await this.deps.repository.pageJobs(session.id, recordQuery(query)), query, jobFromRecord)
  }

  /**
   * Provisions each pack's workspace from what the person set up for it. A workspace that already
   * exists keeps its own settings, which the pack's panels edit from then on.
   */
  private async applySetup(session: SessionRecord, setup: Record<string, unknown> | undefined): Promise<void> {
    const agent = setup ? this.deps.catalog.get(session.agentKey) : undefined
    for (const pack of agent?.packs ?? []) {
      const chosen = setup?.[pack.key]
      if (chosen === undefined || !pack.workspace) continue
      const provisioned = await pack.workspace.provision(refOf(session), chosen)
      await this.deps.repository.lockSession(session.id, async current => current.workspaces[pack.key]?.ref !== undefined
        ? { value: undefined }
        : { value: undefined, patch: { workspaces: { ...current.workspaces, [pack.key]: { ref: provisioned } } } })
    }
  }

  async update(accountId: string, sessionId: string, input: UpdateAgentSession): Promise<AgentSession> {
    const session = await this.require(accountId, sessionId)
    const repository = this.deps.repository
    if (input.resume && (input.workGoal === null || input.mode === 'conversation' || input.paused)) {
      throw new HttpError(422, 'AGENT_CONTROL_INVALID', { fallbackMessage: 'Cannot resume a cleared or paused task.' })
    }
    if (input.expected && (input.title || input.model !== undefined || input.setup)) {
      const target = session.activeObjectiveId ? await repository.findObjective(session.activeObjectiveId) : undefined
      if (!sameControl(input.expected, controlVersion(session, target))) throw changed()
    }
    if (input.setup) await this.applySetup(session, Object.fromEntries(Object.entries(input.setup).filter(([pack]) => session.workspaces[pack]?.ref === undefined)))
    if (input.title) await this.deps.runner.rename(addressOf(session), input.title)
    // Checked and stored with the conversation first: a model the person cannot use changes nothing here.
    if (input.model !== undefined && (input.model ?? undefined) !== session.model) await this.deps.runner.chooseModel(addressOf(session), input.model)
    const result = await repository.lockSession(sessionId, async (current, tx) => {
      if (current.accountId !== accountId) throw notFound()
      const target = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId, tx) : undefined
      if (input.expected && !sameControl(input.expected, controlVersion(current, target))) throw changed()
      const command = sessionCommand(current, target, input)
      const { active, clear, mode, paused, goal, resume, wake, budget, revoked, revoke, permissionChange } = command
      if (resume && mode === 'task' && !goal && !active) {
        if (target?.status === 'completed') throw new HttpError(409, 'AGENT_OBJECTIVE_COMPLETED', { fallbackMessage: 'This task is complete. Set a new goal to start another task.' })
        if (target?.status === 'cancelled') throw new HttpError(409, 'AGENT_OBJECTIVE_CANCELLED', { fallbackMessage: 'This task was cancelled. Set a new goal to start another task.' })
        throw new HttpError(409, 'AGENT_CONTROL_INVALID', { fallbackMessage: 'There is no task to resume. Set a goal first.' })
      }
      const patch: SessionPatch = {}
      const notes: string[] = []
      if (mode !== current.workMode) patch.workMode = mode
      if (command.entering) notes.push('The person started task mode. Continue the stated goal until it is complete, blocked, or waiting for the person.')
      if (command.leaving) notes.push('The person switched this session back to conversation mode.')
      if (command.autonomy !== current.autonomy) {
        patch.autonomy = command.autonomy
        notes.push(`The person changed autonomy to "${command.autonomy}".`)
      }
      if (command.settingsChanged) {
        patch.settings = command.settings
        notes.push(`The person changed session settings to ${JSON.stringify(command.settings)}. Refresh the tools and use the selected editing mode. Existing edits and media are preserved.`)
      }
      if (budget !== current.budgetCredits) {
        patch.budgetCredits = budget ?? null
        notes.push(budget === undefined ? 'The person removed the task credit ceiling; the selected autonomy and standing approvals still apply.' : `The person set the budget to ${budget} credits.`)
      }
      if (input.model !== undefined && (input.model ?? undefined) !== current.model) patch.model = input.model
      if (input.brief || input.confirmBrief?.length) {
        const brief = input.brief ?? current.brief
        if (input.confirmBrief?.some(confirm => !current.brief.items.some(item => item.label === confirm.label && item.value === confirm.value))) throw changed()
        const at = nowIso(this.deps)
        patch.brief = { assumptions: brief.assumptions, items: brief.items.map(({ label, value }) => {
          const original = current.brief.items.find(item => item.label === label && item.value === value)
          // Saving another row is not a decision on every unchanged inference.
          if (original && (original.confirmedBy || !input.confirmBrief?.some(item => item.label === label && item.value === value))) return original
          return { label, value, from: 'person' as const, author: original?.author ?? 'person' as const,
            ...(original?.quoteSource ? { quoteSource: original.quoteSource, quote: original.quote } : {}),
            confirmedBy: { userId: current.userId, at } }
        }) }
        notes.push('The person edited the brief; the brief in the state is the one they want.')
      }
      if (revoked.length) {
        patch.granted = current.granted.filter(tool => !revoked.includes(tool))
        notes.push(`The person withdrew the standing approval for ${revoked.join(', ')}. Each spend asks first again.`)
      }
      if (command.bumpPermission) patch.permissionRevision = current.permissionRevision + 1
      if (paused !== current.paused) patch.paused = paused
      if (revoke || permissionChange) {
        await this.revoke(current, tx, !permissionChange || Boolean(clear || goal || command.leaving))
        if (revoke) {
          // Record the wake in the same transaction. The scheduler can recover it
          // if this process stops between commit and queueing the new turn.
          patch.wakePending = wake
          patch.pendingUserTurn = null
          if (current.activeRun && (!active || clear || paused || current.activeRun.runId.startsWith('pending:'))) {
            patch.activeRun = current.activeRun.runId.startsWith('pending:') ? null : { ...current.activeRun, interruptedBy: newId('control') }
          }
        }
      }
      if (clear) {
        if (active) await repository.updateObjective(active.id, { status: 'cancelled', nextWakeAt: null,
          stopReason: command.leaving ? 'conversation_mode' : 'goal_cleared', controlRevision: active.controlRevision + 1 }, tx)
        Object.assign(patch, { activeObjectiveId: null, workGoal: null, workStatus: 'idle', workStopReason: null, noProgressCount: 0 })
        if (input.workGoal === null) notes.push('The person cleared the task goal. Do not continue it.')
      } else {
        if (mode === 'conversation' && input.workGoal) patch.workGoal = input.workGoal
        const objective = goal ? await repository.ensureObjective({ sessionId, accountId, goal,
          ...(budget !== undefined ? { budgetCredits: budget } : {}) }, tx) : active
        if (goal && objective) {
          patch.workGoal = goal
          patch.activeObjectiveId = objective.id
          await repository.appendItems(current,[{kind:'notice',refId:'goal:'+objective.id+':'+objective.revision,
            payload:{text:'Current goal v'+objective.revision+': '+goal,objectiveId:objective.id,
              revision:objective.revision,goal,previousGoal:active?.goal,by:'person'}}],tx)
          notes.push('The person set the task goal. Re-evaluate the next useful action.')
        }
        if (objective && (goal || resume || command.pause || budget !== current.budgetCredits)) {
          await repository.updateObjective(objective.id, {
            ...(budget !== current.budgetCredits ? { budgetCredits: budget ?? null } : {}),
            ...(goal || resume || command.pause ? {
              status: paused ? 'paused' as const : 'active' as const, stopReason: paused ? 'user_paused' : null,
              stopDetail: null, nextWakeAt: null, noProgressCount: 0,
              // ensureObjective already changes both revisions for a correction.
              ...(!goal ? { controlRevision: objective.controlRevision + 1 } : {}),
            } : {}),
          }, tx)
          if (resume || goal) await repository.incrementObjectiveMetrics(objective.id, {
            ...(resume ? { resumeCount: 1 } : {}), ...(goal && active ? { userCorrectionCount: 1 } : {}),
          }, tx)
        } else if (target?.status === 'failed' && budget !== current.budgetCredits) {
          // The person can change the ceiling before retrying. Keep both limits
          // in sync without reopening the goal or changing its accounting.
          await repository.updateObjective(target.id, { budgetCredits: budget ?? null }, tx)
        }
        if (goal || resume || command.pause) Object.assign(patch, {
          workStatus: paused ? 'paused' : mode === 'task' ? 'working' : 'idle', workStopReason: paused ? 'user_paused' : null, noProgressCount: 0,
        })
        if (command.pause) notes.push('The person paused the session.')
        if (wake) {
          patch.turnSteps = 0
          patch.lastRunFailed = false
          if (current.status === 'failed') patch.status = 'idle'
        }
      }
      if (notes.length) await repository.appendItems(current, [{ kind: 'notice', payload: { text: notes.join(' ') } }], tx)
      if (wake) {
        const code = active?.status === 'failed' ? active.stopDetail?.code ?? active.stopReason : undefined
        const previous = typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,119}$/.test(code) ? `The previous run failed (${code}). ` : ''
        await repository.appendItems(current, [{ kind: 'notice', payload: {
          text: previous + 'The person asked you to continue from the current durable state.', reason: 'person_resumed',
        } }], tx)
      }
      return { value: { wake, refresh: revoke || permissionChange }, patch }
    })
    if (!result) throw notFound()
    if (result.value.wake) await this.wake.wake(sessionId, [], `resume:${result.session.revision}`, { onlyIfPending: true })
    else if (result.value.refresh) await this.wake.release(sessionId)
    else this.deps.transcript.signal(addressOf(result.session), 'session')
    return this.get(accountId, sessionId)
  }

  private async revoke(session: SessionRecord, tx: import('../../../db/client').MinaDbTransaction, all: boolean) {
    const repository = this.deps.repository
    await repository.execution?.revoke(session.id, new Date(nowIso(this.deps)), tx)
    for (const gate of await repository.listOpenGates(session.id, tx)) {
      if (all || gate.kind === 'approval') await repository.resolveGate(gate.id, {
        status: 'superseded', userId: session.userId, timestamp: nowIso(this.deps), resolution: {},
      }, tx)
    }
  }

  /** A pack's view of its workspace in this session, for that pack's panels. */
  async workspaceView(accountId: string, sessionId: string, packKey: string): Promise<unknown> {
    const session = await this.require(accountId, sessionId)
    const pack = this.deps.catalog.get(session.agentKey)?.packs.find(candidate => candidate.key === packKey)
    const reference = session.workspaces[packKey]?.ref
    if (!pack?.view || reference === undefined) return null
    return pack.view(reference, refOf(session))
  }

  /** Stops the reasoning segment running now and, when asked, the background work with it. */
  async stop(accountId: string, sessionId: string, input: { cancelJobs: boolean; expected?: AgentControlVersion | undefined }): Promise<AgentSession> {
    const repository = this.deps.repository
    const locked = await repository.lockSession(sessionId, async (session, tx) => {
      if (session.accountId !== accountId) throw notFound()
      const current = session.activeObjectiveId ? await repository.findObjective(session.activeObjectiveId, tx) : undefined
      if (input.expected && !sameControl(input.expected, controlVersion(session, current))) throw changed()
      const objective = openObjective(current)
      if (objective) await repository.updateObjective(objective.id, { status: 'paused', stopReason: 'user_stopped',
        nextWakeAt: null, controlRevision: objective.controlRevision + 1 }, tx)
      await this.revoke(session, tx, true)
      if (input.cancelJobs) await repository.execution?.requestCancellation(session.id, tx)
      return { value: session, patch: {
        paused: true, wakePending: false, pendingUserTurn: null, activeRun: null, checkAt: null,
        ...(objective ? { workStatus: 'paused' as const, workStopReason: 'user_stopped' }
          : { permissionRevision: session.permissionRevision + 1 }),
      } }
    })
    if (!locked) throw notFound()
    const session = locked.value
    if (session.activeRun?.messageId) await this.deps.runner.cancel(addressOf(session), session.activeRun.messageId)
      .catch(error => this.deps.logger?.warn({ error, sessionId }, 'Agent segment cancel failed.'))
    if (input.cancelJobs) {
      const cancelled = await this.jobs.cancelRunning(session)
      if (cancelled) await this.deps.repository.appendItems(session, [{ kind: 'notice', payload: {
        text: `The person stopped the session and requested cancellation of ${cancelled} background job${cancelled === 1 ? '' : 's'}. Do not restart them unless asked.` } }])
    }
    await this.wake.release(session.id)
    return this.get(accountId, sessionId)
  }

  /** Resolves an unknown downstream side effect with an explicit person decision. */
  async reconcileUnknown(accountId: string, userId: string, sessionId: string, callId: string, input: ResolveAgentUnknown): Promise<AgentSession> {
    const session = await this.require(accountId, sessionId)
    const call = await this.deps.repository.findToolCall(session.id, callId)
    if (!call) throw unknownCallNotFound()
    if (session.userId !== userId) throw notFound()
    if (call.status !== 'unknown_outcome' || call.planId) throw unknownCallSettled()
    const succeeded = input.outcome === 'succeeded'
    const note = input.note?.trim()
    const payload = {
      callId: call.callId, name: call.name, status: succeeded ? 'ok' as const : 'error' as const,
      summary: succeeded ? 'The person confirmed that the downstream action completed.' : 'The person confirmed that the downstream action was not executed.',
      data: { manuallyReconciled: true, outcome: input.outcome, ...(note ? { note } : {}), userId },
    }
    const settled = await this.deps.repository.settleToolCall(session.id, call.callId, {
      expectedStatus: 'unknown_outcome', status: succeeded ? 'succeeded' : 'failed', timestamp: nowIso(this.deps),
      receipt: { source: 'person_confirmation', outcome: input.outcome, ...(note ? { note } : {}) }, result: payload, toolResult: payload,
      creditSettlement: { ...(call.objectiveId ? { objectiveId: call.objectiveId } : {}), reserved: call.estimateCredits, spent: succeeded ? call.estimateCredits : 0 },
      ...(succeeded ? {} : { errorCode: 'person_confirmed_not_executed', errorMessage: note ?? 'The person confirmed that the downstream action was not executed.' }),
    })
    if (!settled) throw unknownCallSettled()
    this.deps.transcript.signal(addressOf(session), 'session')
    return this.get(accountId, sessionId)
  }

  async remove(accountId: string, sessionId: string): Promise<void> {
    const repository = this.deps.repository
    const locked = await repository.lockSession(sessionId, async (current, tx) => {
      if (current.accountId !== accountId) throw notFound()
      const goal = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId, tx) : undefined
      if (goal && openObjective(goal)) await repository.updateObjective(goal.id, {
        status: 'cancelled', stopReason: 'session_deleted', controlRevision: goal.controlRevision + 1, nextWakeAt: null,
      }, tx)
      await this.revoke(current, tx, true)
      await repository.execution?.requestCancellation(current.id, tx)
      await repository.updateSession(current.id, { paused: true, wakePending: false, permissionRevision: current.permissionRevision + 1,
        activeRun: null, pendingUserTurn: null, checkAt: null }, tx)
      await repository.softDeleteSession(accountId, sessionId, nowIso(this.deps), tx)
      return { value: current }
    })
    if (!locked) throw notFound()
    const session = locked.value
    if (session.activeRun?.messageId) await this.deps.runner.cancel(addressOf(session), session.activeRun.messageId).catch(() => undefined)
    await this.jobs.cancelRunning(session)
  }

  private async artifacts(session: SessionRecord, agent: ResolvedAgent): Promise<AgentArtifactSummary[]> {
    const lists = await Promise.all(agent.packs.map(async pack => {
      const facts = await this.dispatcher.packFacts(session, pack).catch(() => undefined)
      return pack.artifacts.map((descriptor): AgentArtifactSummary => {
        const fact = facts?.artifacts.find(entry => entry.kind === descriptor.kind)
        return { pack: pack.key, kind: descriptor.kind, titleMessageKey: descriptor.titleMessageKey, panel: descriptor.panel,
          exists: Boolean(fact?.exists), attention: Boolean(fact?.attention), ...(fact?.count ? { count: fact.count } : {}) }
      })
    }))
    return lists.flat()
  }

  private async require(accountId: string, sessionId: string): Promise<SessionRecord> {
    const session = await this.deps.repository.findSession(accountId, sessionId)
    if (!session) throw notFound()
    return session
  }
}
