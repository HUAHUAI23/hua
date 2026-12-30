import { AGENT_GOAL_MAX_CHARS } from '@mina/contracts/modules/agent-kernel'
import type { MinaDbTransaction } from '../../../db/client'
import type { NewItem, SessionRecord } from '../agent-kernel.repository'
import { skippedAfterTerminal } from '../terminal-settlement'
import { deriveSessionStatus } from '../domain/session-status'
import { decisionLines, decisionTitle, renderState } from '../domain/state-message'
import { composeSystemPrompt } from '../domain/system-prompt'
import { initialTaskGoal, textBoundary } from '../domain/user-message'
import { clampText, estimateTokens } from '../domain/tokens'
import { danglingCalls, renderTranscript, type AssistantPayload, type NoticePayload, type SessionItem } from '../domain/transcript'
import { actionHistory, turnHasNewEvidence } from '../domain/progress'
import { controlVersion, openObjective } from '../domain/authority'
import { sameObservationScope } from '../domain/observations'
import { automaticRunAllowed, runScopeMatches } from '../domain/run-scope'
import { handoffPrefix, handoffSource } from '../domain/handoff'
import { measureExecution } from '../execution-observations'
import { digest, modelCallId } from '../public/execution-identity'
import type { StepOffer } from '../public/runtime-state'
import type { ResolvedAgent } from '../public/manifest'
import type { KernelTurn, TurnAdvance, TurnEntry, TurnOpening, TurnStep } from '../public/ports'
import type { DispatchCard, Dispatcher } from './dispatcher'
import { addressOf, kernelLimits, localeOf, newId, nowIso, objectiveKeyOf, recordObjectiveMetrics, type KernelDeps } from './kernel-deps'
import type { WakeService } from './wake.service'

/**
 * What a reply that ran nothing did, read from its structure. In the envelope a reply without a
 * block is the usual slip: saying "starting now" runs nothing, so the reminder names the block.
 */
const noCallText = (envelope: boolean, subject: string): string => envelope
  ? `${subject} had no <actions> block, so nothing in it ran.`
  : `${subject} called no tool, so nothing in it ran.`

const RECONCILIATION_REASON = 'unknown_outcome_reconciliation'
const RUN_RECOVERY_LEASE_MS = 30_000
/** Provider failures that say nothing about the request itself; worth one later retry. */
const PASSING_PROVIDER_FAILURES = new Set(['AI_PROVIDER_REQUEST_FAILED', 'AI_PROVIDER_NETWORK', 'AI_PROVIDER_TIMEOUT', 'AI_PROVIDER_UNAVAILABLE', 'AI_PROVIDER_RATE_LIMITED', 'AI_OUTPUT_INTERRUPTED'])
/**
 * A turn the service itself lost (a restart or an evicted instance stopped it before its answer was
 * saved). The person's goal has not changed, so the task goes on: the turn runs again from the
 * durable state, which holds every tool call already made (docs/design/agent-plaza/35 §E2).
 */
const INTERRUPTED_RUN_FAILURES = new Set(['CHAT_RUN_INTERRUPTED'])
const PROVIDER_RETRY_DELAY_MS = 60_000
const PROVIDER_RETRY_REASON = 'provider_retry'

/** Stable reason attached to an application failure. It keeps resource guards distinct from
 * credit accounting while retaining the historical error code for older clients. */
type TurnSettlement = {
  threadId: string
  runId: string
  status: 'succeeded' | 'failed' | 'cancelled'
  errorCode?: string
  errorReason?: string
}

/**
 * The inbound side of a reasoning segment (docs/design/agent-plaza/02 §3): hands the model-facing
 * layer the session's transcript and tools, records each model step and runs its calls, and
 * settles the session when the segment ends. Every write lands as it happens, so a segment that
 * is retried continues from the log instead of repeating work.
 */
export class TurnsService {
  readonly #pending = new Set<Promise<void>>()

  constructor(private readonly deps: KernelDeps, private readonly dispatcher: Dispatcher, private readonly wake: WakeService) {}

  /** A message closes every open decision card so stale prompts never linger beside
   * the conversation. No message implicitly approves a review, makes a choice or authorizes spend. */
  private async decisionsClosedByMessage(session: SessionRecord, text: string, messageId: string, tx: MinaDbTransaction): Promise<void> {
    const repository = this.deps.repository
    await repository.execution?.revoke(session.id, new Date(nowIso(this.deps)), tx)
    const open = await repository.listOpenGates(session.id, tx)
    if (!open.length) return
    const trimmed = text.trim()
    const note = trimmed.slice(0, textBoundary(trimmed, 4_000))
    const timestamp = nowIso(this.deps)
    const notices: Array<{ kind: 'notice'; refId: string; payload: { text: string } }> = []
    const notice = (gate: { id: string }, body: string) => notices.push({ kind: 'notice', refId: `gate:${gate.id}:message`, payload: { text: body } })
    for (const gate of open) {
      const closed = await repository.resolveGate(gate.id, { status: 'superseded', userId: session.userId, timestamp,
        resolution: { ...(note ? { note } : {}), byMessage: true, ...(gate.kind === 'question' && gate.args?.subject ? { replyId: messageId } : {}) } }, tx)
      if (!closed) continue
      notice(gate, gate.kind === 'approval'
        ? `The person wrote instead of deciding on ${gate.tool ?? gate.payload.title} ("${gate.payload.title}", gate ${gate.id}). A message is not an approval: the request is closed and nothing ran. Their latest message determines the current request. Discussion alone requests no new submission.`
        : gate.kind === 'review'
          ? `The person sent a message while ${gate.payload.title} (gate ${gate.id}) was awaiting review. The review card is closed without a decision; this version is neither accepted nor rejected. Downstream work that depends on ${gate.payload.title} still requires an accepted review of the current version.`
          : `The person wrote instead of choosing in "${gate.payload.title}" (gate ${gate.id}); the question is closed without a choice. Their latest message determines whether that choice is still relevant.`)
    }
    if (notices.length) await repository.appendItems(session, notices, tx)
  }

  /** Inbox delivery is atomic with the accepted chat message and its queued run. */
  async receive(input: Pick<TurnOpening, 'threadId' | 'runId' | 'assistantMessageId'> & { trigger: NonNullable<TurnOpening['trigger']> }, tx: MinaDbTransaction): Promise<void> {
    const repository = this.deps.repository
    const found = await repository.findSessionByThread(input.threadId, tx)
    if (!found) throw new Error('The conversation has no agent session.')
    await repository.lockSession(found.id, async (session, transaction) => {
      const written = await repository.appendItems(session, [{ kind: 'user', refId: input.trigger.messageId, runId: input.runId, payload: {
        objectiveKey: objectiveKeyOf(session),
        text: input.trigger.text, ...(input.trigger.attachments.length ? { attachments: input.trigger.attachments } : {}),
      } }], transaction)
      const active = session.activeRun
      if (!written.length) return { value: undefined }
      await this.decisionsClosedByMessage(session, input.trigger.text, input.trigger.messageId, transaction)
      const prior = session.activeObjectiveId ? await repository.findObjective(session.activeObjectiveId, transaction) : undefined
      const existing = openObjective(prior)
      const initialGoal = existing?.goal ?? initialTaskGoal(input.trigger.text, written[0]!.seq, localeOf(session))
      const objective = session.workMode === 'task' && initialGoal
        ? await repository.ensureObjective({ sessionId: session.id, accountId: session.accountId,
          goal: initialGoal, ...(session.budgetCredits !== undefined ? { budgetCredits: session.budgetCredits } : {}) }, transaction)
        : undefined
      if (objective) await repository.bindObjective?.(session.id, written[0]!.seq, objective.id, transaction)
      // A queued follow-up may supersede the first run before it gets to summarize.
      const owner = session.pendingUserTurn ?? active
      const goalSourceSeq = !existing
        ? input.trigger.text.trim().length > AGENT_GOAL_MAX_CHARS ? written[0]!.seq : undefined
        : owner?.objectiveId === existing.id && owner.objectiveRevision === existing.revision ? owner.goalSourceSeq : undefined
      const unknown = session.workMode === 'task' ? await repository.listUnknownToolCalls(session.id, transaction) : []
      const controlRevision = objective ? objective.controlRevision + 1 : undefined
      if (objective) await repository.updateObjective(objective.id, {
        controlRevision: controlRevision!, nextWakeAt: null,
        status: unknown.length ? 'reconciling' : 'active', stopReason: unknown.length ? RECONCILIATION_REASON : null,
      }, transaction)
      return { value: undefined, patch: {
        // Feedback retires old decisions. Unread evidence in this task still
        // belongs to the new response, never to a superseded writer.
        ...(Object.values(session.workspaces).some(item => item.reviewBatch || item.generationSelection || item.unreadObservation) ? { workspaces: Object.fromEntries(
          Object.entries(session.workspaces).map(([key, { reviewBatch: _closed, generationSelection: _selection, unreadObservation, ...stored }]) => [key,
            objective && unreadObservation && sameObservationScope(unreadObservation.scope, controlVersion(session, objective))
              ? { ...stored, unreadObservation } : stored])) } : {}),
        ...(!objective ? { permissionRevision: session.permissionRevision + 1 } : {}),
        pendingUserTurn: { ...(objective && goalSourceSeq ? { goalSourceSeq } : {}), runId: input.runId, messageId: input.trigger.messageId, assistantMessageId: input.assistantMessageId,
          submittedAt: nowIso(this.deps), firstSubmittedAt: session.pendingUserTurn?.firstSubmittedAt ?? session.pendingUserTurn?.submittedAt ?? nowIso(this.deps),
          ...(objective ? { objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: controlRevision! } : {}) },
        ...(active && active.runId !== input.runId ? { activeRun: { ...active, interruptedBy: input.trigger.messageId } } : {}),
        paused: false, wakePending: false, checkAt: new Date((this.deps.now ?? Date.now)() + RUN_RECOVERY_LEASE_MS).toISOString(),
        ...(session.workMode === 'task' ? { workStatus: unknown.length ? 'reconciling' as const : 'working' as const,
          workStopReason: unknown.length ? RECONCILIATION_REASON : null, noProgressCount: 0 } : {}),
      } }
    }, tx)
  }

  /** Abort a superseded generation only after the inbox transaction is committed. */
  async interruptCommitted(threadId: string, messageId: string, queuedRunId: string): Promise<void> {
    const session = await this.deps.repository.findSessionByThread(threadId)
    if (!session?.activeRun || session.activeRun.runId === queuedRunId || session.activeRun.interruptedBy !== messageId) return
    if (session.activeRun.messageId) await this.deps.runner.cancel(addressOf(session), session.activeRun.messageId).catch(error =>
      this.deps.logger?.warn({ error, sessionId: session.id }, 'Superseded agent run could not be cancelled immediately.'))
  }

  private async beforeStep(sessionId: string, runId: string, stepId?: string): Promise<boolean> {
    const session = await this.deps.repository.findSessionById(sessionId)
    if (!session?.activeRun || session.activeRun.runId !== runId || session.activeRun.interruptedBy || session.paused) return false
    const pending = session.activeRun.pendingStep
    if (stepId && (!pending || pending.stepId !== stepId || pending.permissionRevision !== session.permissionRevision)) return false
    const objective = session.activeObjectiveId ? await this.deps.repository.findObjective(session.activeObjectiveId) : undefined
    return runScopeMatches(session.activeRun, objective)
      && (session.workMode !== 'task' || Boolean(objective && ['active', 'waiting'].includes(objective.status)))
  }

  async open(opening: TurnOpening): Promise<KernelTurn | undefined> {
    const repository = this.deps.repository
    const found = await repository.findSessionByThread(opening.threadId)
    if (!found) return undefined
    const agent = this.deps.catalog.get(found.agentKey)
    if (!agent) throw new Error(`Agent ${found.agentKey} is not available.`)
    const locale = opening.locale ?? localeOf(found)
    const fromPerson = opening.trigger?.role === 'user'
    const locked = await repository.lockSession(found.id, async (current, tx) => {
      const objective = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId, tx) : undefined
      const existingClaim = current.activeRun
      if (existingClaim?.runId === opening.runId && objective && ['completed', 'blocked', 'cancelled'].includes(objective.status)) return { value: false }
      if (fromPerson && opening.trigger && !current.pendingUserTurn && existingClaim?.runId !== opening.runId) {
        const received = await repository.findItemByRef(current.id, 'user', opening.trigger.messageId, tx)
        // A committed inbox message with neither its queue reservation nor an active owner was revoked.
        if (current.paused || received?.runId) return { value: false }
      }
      if (fromPerson && current.pendingUserTurn) {
        const pending = current.pendingUserTurn
        if (pending.runId !== opening.runId) return { value: false }
        if (current.paused || !runScopeMatches(pending, objective)) return { value: false, patch: { pendingUserTurn: null } }
      }
      if (existingClaim && !existingClaim.runId.startsWith('pending:') && existingClaim.runId !== opening.runId) return { value: false }
      if (opening.trigger?.role === 'system') {
        const unknown = current.workMode === 'task' ? await repository.listUnknownToolCalls(current.id, tx) : []
        if (unknown.length) {
          if (objective && ['active', 'waiting', 'reconciling'].includes(objective.status)) await repository.updateObjective(objective.id, {
            status: 'reconciling', stopReason: RECONCILIATION_REASON, nextWakeAt: null,
          }, tx)
          return { value: false, patch: {
            activeRun: null, checkAt: null, wakePending: false, status: 'idle' as const,
            workStatus: 'reconciling' as const, workStopReason: RECONCILIATION_REASON,
          } }
        }
        if (current.paused || !runScopeMatches(existingClaim, objective)) {
          const recoverable = automaticRunAllowed(current, objective)
          return { value: false, patch: {
            activeRun: null, checkAt: null, wakePending: recoverable && current.workMode === 'task',
            status: deriveSessionStatus({ running: false, paused: current.paused, openGates: 0, activeJobs: 0, lastRunFailed: current.lastRunFailed }),
            ...(current.paused ? { workStatus: 'paused' as const } : {}),
          } }
        }
        const expectedClientId = existingClaim?.clientMessageId ?? (existingClaim?.runId.startsWith('pending:') ? `${current.id}:wake:${existingClaim.runId.slice(8)}` : undefined)
        if (!existingClaim || !automaticRunAllowed(current, objective)
          || existingClaim.runId !== opening.runId && expectedClientId !== opening.trigger.clientMessageId) return { value: false }
      }
      if (!fromPerson && (current.paused || !runScopeMatches(existingClaim, objective))) return { value: false }
      if (opening.trigger && fromPerson && !await repository.findItemByRef(current.id, 'user', opening.trigger.messageId, tx)) {
        await repository.appendItems(current, [{ kind: 'user', refId: opening.trigger.messageId, payload: {
          objectiveKey: objectiveKeyOf(current), ...(objective ? { objectiveId: objective.id } : {}),
          text: opening.trigger.text, ...(opening.trigger.attachments.length ? { attachments: opening.trigger.attachments } : {}) } }], tx)
        await this.decisionsClosedByMessage(current, opening.trigger.text, opening.trigger.messageId, tx)
      }
      if (objective) {
        const firstOpening = existingClaim?.runId !== opening.runId || !existingClaim.openedAt
        const receivedAt = fromPerson && current.pendingUserTurn ? Date.parse(current.pendingUserTurn.firstSubmittedAt ?? current.pendingUserTurn.submittedAt) : undefined
        if (firstOpening) await repository.incrementObjectiveMetrics(objective.id, { turnCount: 1,
          ...(receivedAt !== undefined ? { inboxTurnCount: 1, inboxLatencyMs: Math.max(0, (this.deps.now ?? Date.now)() - receivedAt) } : {}),
        }, tx)
      }
      return { value: true, patch: {
        ...(fromPerson ? { pendingUserTurn: null } : {}),
        status: 'running' as const, activeRun: {
          ...((!fromPerson || existingClaim?.runId === opening.runId) && existingClaim ? existingClaim : {}),
          ...(fromPerson && current.pendingUserTurn?.goalSourceSeq ? { goalSourceSeq: current.pendingUserTurn.goalSourceSeq } : {}),
          runId: opening.runId, messageId: opening.assistantMessageId,
          openedAt: existingClaim?.runId === opening.runId && existingClaim.openedAt ? existingClaim.openedAt : nowIso(this.deps),
          ...(objective ? { objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision } : {}),
        }, wakePending: false, checkAt: new Date((this.deps.now ?? Date.now)() + RUN_RECOVERY_LEASE_MS).toISOString(), locale,
        agentVersion: agent.manifest.version, lastRunFailed: false, lastActivityAt: nowIso(this.deps),
        ...(current.workMode === 'task' ? { workStatus: 'working' as const, workStopReason: null } : {}),
        // Writing resumes a paused session and starts a fresh step allowance.
        ...(fromPerson && existingClaim?.runId !== opening.runId ? { paused: false, turnSteps: 0 } : {}),
      } }
    })
    if (!locked?.value) return undefined
    let session = locked.session
    session = await this.noteOutsideChanges(session, agent)
    if (session.activeObjectiveId) await repository.updateObjective(session.activeObjectiveId, { lastHeartbeatAt: nowIso(this.deps) })
    // A segment that died between recording a step and its results: finish those calls first.
    const { items } = await repository.readContextItems(session.id, session.summaryThroughSeq, 'newest')
    const latestUserSeq = items.filter(item => item.kind === 'user').at(-1)?.seq ?? 0
    const last = items.filter(item => item.kind === 'assistant').at(-1)
    const lastReply = last?.payload as unknown as AssistantPayload | undefined
    const prior = lastReply?.offer
    const recover = prior && last && last.seq > latestUserSeq
      && prior.permissionRevision === session.permissionRevision && prior.version === agent.manifest.version
      && prior.objectiveId === session.activeObjectiveId && prior.controlRevision === session.activeRun?.controlRevision
      && prior.objectiveRevision === session.activeRun?.objectiveRevision && await this.beforeStep(session.id, opening.runId)
    const pendingCalls = danglingCalls(items as SessionItem[])
    for (const [index, call] of pendingCalls.entries()) {
      const result = recover && prior
        ? await this.dispatcher.dispatch(session.id, agent, call, { runId: opening.runId, offer: prior, batch: lastReply?.calls, tail: pendingCalls.slice(index + 1) })
        : { payload: { callId: call.id, name: call.name, status: 'error', code: 'control_changed', summary: 'Not executed: the original tool offer or authority is no longer current.' } }
      if ('persisted' in result && result.persisted) return undefined
      await repository.appendItems(session, [{ kind: 'tool_result', refId: call.id, runId: opening.runId, payload: { ...result.payload } }])
    }
    this.deps.transcript.signal(addressOf(session), 'session')
    const limits = kernelLimits(this.deps)
    const stepsLeft = Math.max(1, limits.maxTurnSteps - session.turnSteps)
    const declare = (current: SessionRecord) => {
      const available = this.dispatcher.available(agent, current.accountId)
      const system = composeSystemPrompt(available, locale, current.settings)
      const tools = this.dispatcher.specs(available, locale, current.settings)
      const run = current.activeRun
      const offer: StepOffer = {
        stepId: newId('step'), version: agent.manifest.version, permissionRevision: current.permissionRevision,
        tools: this.dispatcher.offered(available, current.settings).map(({ tool }) => ({ name: tool.name, version: tool.version ?? 1 })),
        toolHash: digest(tools), systemHash: digest(system), guideHash: digest(agent.manifest.guides.map(g => [g.key, g.content(locale)])),
        throughSeq: current.summaryThroughSeq, ...(run?.objectiveId ? { objectiveId: run.objectiveId } : {}),
        ...(run?.controlRevision !== undefined ? { controlRevision: run.controlRevision } : {}),
        ...(run?.objectiveRevision !== undefined ? { objectiveRevision: run.objectiveRevision } : {}),
      }
      return { offer, system, tools }
    }
    const initial = declare(session)
    const seq = session.activeRun?.goalSourceSeq
    const source = seq ? items.find(item => item.seq === seq)
      ?? (await repository.readItemPage(session.id, { afterSeq: seq - 1, throughSeq: seq, limit: 1 }))[0] : undefined
    let pending: StepOffer | undefined
    return {
      system: initial.system, tools: initial.tools, sourceScope:session.activeObjectiveId ?? session.id,
      ...(source?.kind === 'user' && typeof source.payload.text === 'string' ? { goalSummary: {
        seq: source.seq, text: source.payload.text,
        save: (goal: string) => this.saveGoalSummary(session, opening.runId, source.seq, goal),
      } } : {}),
      beforeStep: stepId => this.beforeStep(session.id, opening.runId, stepId),
      prepareStep: async () => {
        const claim = await repository.lockSession(session.id, async (current, tx) => {
          const run = current.activeRun
          const objective = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId, tx) : undefined
          if (!run || run.runId !== opening.runId || run.interruptedBy || !automaticRunAllowed(current, objective)
            || !runScopeMatches(run, objective)) return { value: undefined }
          // A gate and its answer are already represented by the user interface.
          // A fresh segment starts from the decision, never from the pending question.
          if ((await repository.listOpenGates(session.id, tx)).length) return { value: undefined }
          const declaration = declare(current)
          declaration.offer.decisionCursor = (await repository.listGates(session.id, 1, tx))[0]?.id ?? ''
          const previous = run.pendingStep
          const { offer } = declaration
          if (previous && previous.version === offer.version && previous.toolHash === offer.toolHash
            && previous.permissionRevision === offer.permissionRevision && previous.systemHash === offer.systemHash
            && previous.guideHash === offer.guideHash && previous.controlRevision === offer.controlRevision && previous.decisionCursor === offer.decisionCursor) {
            return { value: { ...declaration, offer: previous } }
          }
          return { value: declaration, patch: { activeRun: { ...run, pendingStep: offer } } }
        })
        pending = claim?.value?.offer
        if (!pending || !claim?.value) return undefined
        return { stepId: pending.stepId, tools: claim.value.tools, system: claim.value.system }
      },
      compaction: options => this.compaction(session.id, opening.runId, options?.budget),
      entries: options => measureExecution(this.deps.observe, { phase: 'step_read', entry: 'model' },
        () => this.entries(session.id, agent, options?.budget, pending)),
      advance: step => this.advance(session.id, agent, opening.runId, step, pending ?? initial.offer),
      expectsActions: protocol => this.expectsActions(session.id, opening.runId, protocol),
      maxSteps: Math.min(limits.maxRunSteps, stepsLeft),
      report: { agent: agent.manifest.key, agentVersion: agent.manifest.version, autonomy: session.autonomy, tools: initial.tools.length, registeredTools: this.dispatcher.entries(agent).length },
    }
  }

  /** A summary describes the same request. It cannot change authorization or reopen a task. */
  private async saveGoalSummary(session: SessionRecord, runId: string, seq: number, summary: string): Promise<boolean> {
    const goal = summary.trim()
    if (!goal || goal.length > AGENT_GOAL_MAX_CHARS) return false
    const repository = this.deps.repository
    const saved = await repository.lockSession(session.id, async (current, tx) => {
      const run = current.activeRun
      if (!run || run.runId !== runId || run.goalSourceSeq !== seq || run.interruptedBy || current.paused
        || current.workMode !== 'task' || !run.objectiveId || run.objectiveId !== current.activeObjectiveId
        || current.workGoal !== session.workGoal || current.permissionRevision !== session.permissionRevision) return { value: false }
      const objective = await repository.findObjective(run.objectiveId, tx)
      if (!objective || objective.goal !== current.workGoal || !runScopeMatches(session.activeRun, objective)
        || !runScopeMatches(run, objective) || !automaticRunAllowed(current, objective)) return { value: false }
      if (!await repository.updateObjective(objective.id, { goal }, tx)) return { value: false }
      await repository.appendItems(current,[{kind:'notice',refId:'summary:'+objective.id+':'+seq,
        payload:{text:'Working interpretation of message '+seq+': '+goal,objectiveId:objective.id,
          revision:objective.revision,goal,sourceSeq:seq,by:'agent'}}],tx)
      const { goalSourceSeq: _done, ...activeRun } = run
      return { value: true, patch: { workGoal: goal, activeRun } }
    })
    if (saved?.value) this.deps.transcript.signal(addressOf(session), 'session')
    return saved?.value ?? false
  }

  /** The transcript as the model reads it now, ending with the current state. */
  async entries(sessionId: string, agent: ResolvedAgent, contextBudget?: number, pending?: StepOffer): Promise<TurnEntry[]> {
    const repository = this.deps.repository
    const session = await repository.findSessionById(sessionId)
    if (!session) return []
    const [page, jobs, gates, settled, packs, latestUser] = await Promise.all([
      repository.readContextItems(session.id, session.summaryThroughSeq, 'newest'),
      repository.listRunningJobs(session.id),
      repository.listOpenGates(session.id),
      repository.listGates(session.id, 60),
      Promise.all(agent.packs.map(async pack => ({ key: pack.key, facts: await this.dispatcher.packFacts(session, pack) }))),
      repository.findLatestUserItem(session.id),
    ])
    const limits = kernelLimits(this.deps)
    const items = page.items
    const budget = Math.min(limits.contextTokenBudget, contextBudget ?? Infinity)
    const state: TurnEntry = { role: 'context', text: renderState({
      workMode: session.workMode, workStatus: session.workStatus, ...(session.workGoal ? { workGoal: session.workGoal } : {}), noProgressCount: session.noProgressCount,
      toolPolicy: this.dispatcher.policy(agent, session),
      autonomy: session.autonomy, paused: session.paused, granted: session.granted, plan: session.plan, brief: session.brief, focus: session.focus,
      budget: { limit: session.budgetCredits, spent: session.spentCredits, reserved: session.reservedCredits },
      jobs: jobs.map(job => ({ id: job.id, tool: job.tool, title: job.title, done: job.settledTargets - job.failedTargets, failed: job.failedTargets, total: job.totalTargets })),
      gates: gates.map(gate => ({ id: gate.id, kind: gate.kind, title: decisionTitle(gate.payload), tool: gate.tool })),
      decisions: decisionLines(settled),
      packs: packs.flatMap(pack => pack.facts ? [{ key: pack.key, text: pack.facts.text }] : []),
      actions: actionHistory(items as SessionItem[]),
      stepsLeft: Math.max(0, limits.maxTurnSteps - session.turnSteps),
    }, Math.max(128, Math.floor(budget * 0.45) - 16)) }
    const history = items.filter(item => item.kind !== 'summary' || !item.payload.throughSeq)
    if (latestUser && !items.some(item => item.seq === latestUser.seq)) history.unshift(latestUser)
    // A handoff summary or a page boundary can hide the notice even though the
    // session cursor has passed it. Read back only missing, still-pending facts.
    const observations = agent.packs.flatMap(pack => {
      const unread = session.workspaces[pack.key]?.unreadObservation
      return unread && (!pending || sameObservationScope(unread.scope, pending)) ? [unread] : []
    })
    // Bound read-back queries per step without dropping older unseen evidence.
    const priorityNotices = new Set(observations.flatMap(item => [...item.notices.slice(0, 12), item.through]))
    const outside = [...priorityNotices].filter(seq => !history.some(item => item.seq === seq))
    if (outside.length) {
      const restored = await Promise.all(outside.map(seq =>
        repository.readItemPage(session.id, { afterSeq: seq - 1, throughSeq: seq, limit: 1 })))
      for (const [index, page] of restored.entries()) {
        const seq = outside[index]!
        // Retention can remove the underlying item. Surface that absence just
        // like a failed observation, never silently infer a usable result.
        history.push(page[0]?.kind === 'notice' ? page[0] : { sessionId, seq, kind: 'notice', tokenEstimate: 30,
          payload: { text: `The observation result at seq ${seq} is unavailable. It supplies no visual evidence.` } })
      }
      history.sort((a, b) => a.seq - b.seq)
    }
    const { entries, shownNotices } = renderTranscript(history, {
      priorityNotices,
      ...(session.summary ? { summary: session.summary } : {}), budget, reserveTokens: estimateTokens(state),
      ...(page.hasMore && items.length ? { omittedRange: { from: session.summaryThroughSeq + 1, through: items[0]!.seq - 1 } } : {}),
    })
    entries.push(state)
    if (pending) {
      const cursor = { throughSeq: items.at(-1)?.seq ?? session.summaryThroughSeq, summaryThroughSeq: session.summaryThroughSeq,
        ...(shownNotices.length ? { observationCursors: shownNotices } : {}),
        entriesHash: digest(entries), stateHash: digest(state), factsHash: digest(packs.map(p => [p.key, p.facts?.fingerprint])) }
      const saved = await repository.lockSession(session.id, async current => {
        const run = current.activeRun
        const offer = run?.pendingStep
        if (!run || !offer || offer.stepId !== pending.stepId || current.permissionRevision !== offer.permissionRevision
          || current.paused || run.interruptedBy || current.summaryThroughSeq !== session.summaryThroughSeq) return { value: false }
        if (offer.entriesHash && offer.entriesHash !== cursor.entriesHash) {
          const { pendingStep: _superseded, ...released } = run
          return { value: false, patch: { activeRun: released } }
        }
        return { value: true, patch: { activeRun: { ...run, pendingStep: { ...offer, ...cursor } } } }
      })
      if (saved?.value) Object.assign(pending, cursor)
    }
    return entries
  }

  private async compaction(sessionId: string, runId: string, contextBudget?: number): Promise<Awaited<ReturnType<NonNullable<KernelTurn['compaction']>>>> {
    const repository = this.deps.repository
    const session = await repository.findSessionById(sessionId)
    if (!session || !await this.beforeStep(sessionId, runId)) return undefined
    const page = await repository.readContextItems(sessionId, session.summaryThroughSeq, 'oldest')
    const prefix = handoffPrefix(page.items.filter(item => item.kind !== 'summary' || !item.payload.throughSeq),
      Math.min(kernelLimits(this.deps).contextTokenBudget, contextBudget ?? Infinity), page.hasMore)
    const throughSeq = prefix.at(-1)?.seq
    if (!throughSeq) return undefined
    const claim = session.activeRun!
    return { throughSeq, ...(session.summary ? { previousSummary: session.summary } : {}), source: handoffSource(prefix),
      save: async summary => {
        const text = summary.trim()
        if (!text || text.length > 16_000) return false
        const saved = await repository.lockSession(sessionId, async (current, tx) => {
          const objective = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId, tx) : undefined
          const sameScope = claim.objectiveId ? runScopeMatches(claim, objective) : current.activeObjectiveId === session.activeObjectiveId
          if (current.paused || current.activeRun?.runId !== runId || current.activeRun.interruptedBy || !sameScope
            || current.summaryThroughSeq !== session.summaryThroughSeq) return { value: false }
          await repository.appendItems(current, [{ kind: 'summary', refId: `handoff:${throughSeq}`, runId, payload: {
            text, throughSeq, ...(objective ? { objectiveId: objective.id, objectiveRevision: objective.revision } : {}),
          } }], tx)
          return { value: true, patch: { summary: text, summaryThroughSeq: throughSeq } }
        })
        if (!saved?.value) return false
        await recordObjectiveMetrics(this.deps, session, { modelCallCount: 1 })
        return true
      },
    }
  }

  private async advance(sessionId: string, agent: ResolvedAgent, runId: string, step: TurnStep, offered: StepOffer): Promise<TurnAdvance> {
    const repository = this.deps.repository
    const stepId = step.stepId ?? newId('step')
    const calls = step.calls.map((call, index) => ({ id: modelCallId(sessionId, stepId, index),
      ...(call.id !== undefined ? { providerCallId: call.id } : {}), name: call.name, args: call.args ?? {} }))
    const asksForTools = calls.length > 0 || Boolean(step.problem)
    const actions = calls.map(({ name, args }) => this.dispatcher.identity(agent, name, args))
    const identity = digest(actions)
    type Acceptance = { offer: StepOffer; moreObservations: boolean } | { reply: TurnAdvance }
    const accepted = await repository.lockSession<Acceptance>(sessionId, async (current, tx) => {
      const prior = await repository.findItemByRef(sessionId, 'assistant', stepId, tx)
      if (prior) {
        const conflict = prior.payload.identity !== identity || prior.runId !== runId
        const rows = await Promise.all(calls.map(async ({ id, name }) => {
          const result = !conflict && await repository.findItemByRef(sessionId, 'tool_result', id, tx)
          return { id, name, status: result ? String(result.payload.status) : conflict ? 'error' : 'pending',
            summary: result ? String(result.payload.summary) : conflict ? 'Conflicting content for an accepted step.' : 'Step already accepted.' }
        }))
        return { value: { reply: { continue: false, calls: rows, ...(conflict || prior.payload.superseded ? { superseded: true } : {}) } } }
      }
      const active = current.activeRun
      const snapshot = active?.pendingStep
      const offer = snapshot?.stepId === stepId ? snapshot : { ...offered, stepId }
      const objective = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId, tx) : undefined
      const changed = offer.decisionCursor !== undefined &&
        ((await repository.listGates(sessionId, 1, tx))[0]?.id ?? '') !== offer.decisionCursor
      const valid = !changed && active?.runId === runId && !active.interruptedBy && !current.paused
        && (!step.stepId ? !snapshot : snapshot?.stepId === stepId && offered.stepId === stepId)
        && current.permissionRevision === offer.permissionRevision && agent.manifest.version === offer.version
        && runScopeMatches(active, objective) && (current.workMode !== 'task' || Boolean(objective && ['active', 'waiting'].includes(objective.status)))
      const items: NewItem[] = [{ kind: 'assistant', runId, refId: stepId, payload: { text: valid ? clampText(step.text) : '', calls, identity,
        ...(valid ? { offer } : { superseded: true }), protocol: step.native ? 'native' : 'envelope',
        ...(step.repaired ? { repaired: true } : {}), ...(step.problem ? { problem: step.problem } : {}),
        ...(step.repeatCollapsed ? { repeatCollapsed: true } : {}), ...(step.completion ? { completion: step.completion } : {}) } }]
      if (!valid) {
        const rows = calls.map(({ id, name }) => ({ id, name, status: 'error', summary: 'Not executed: superseded by user input or control.' }))
        await repository.appendItems(current, [...items, ...rows.map(({ id, ...result }) => ({
          kind: 'tool_result' as const, refId: id, runId, payload: { ...result, callId: id, code: 'control_changed' },
        }))], tx)
        return { value: { reply: { continue: false, calls: rows, superseded: true } } }
      }
      if (step.problem) items.push({ kind: 'notice', runId, payload: { text: calls.length
        ? `Part of the actions in your last reply could not be read: ${step.problem} The readable actions ran; their results follow. Send the unreadable ones again if they are still needed.`
        : `The actions block of your last reply could not be read: ${step.problem} Nothing was executed. Reply again with a valid block, or without one if no tool is needed.` } })
      await repository.appendItems(current, items, tx)
      const { pendingStep: _consumed, ...rest } = active
      // Neither loading the transcript nor a late reply constitutes a decision
      // about an observation. A valid response must cover the completed notice.
      let workspaces: SessionRecord['workspaces'] | undefined
      let moreObservations = false
      if (offer.entriesHash && !step.problem) for (const pack of agent.packs) {
        const stored = current.workspaces[pack.key]
        const unread = stored?.unreadObservation
        if (!unread || !sameObservationScope(unread.scope, offer) || unread.through > offer.throughSeq) continue
        const unseen = unread.notices.filter(seq => !offer.observationCursors?.includes(seq))
        if (unseen.length || !offer.observationCursors?.includes(unread.through)) {
          // A very small model window may only fit some results. Page forward
          // on an accepted response, keeping dependent work blocked throughout.
          if (unseen.length < unread.notices.length) {
            moreObservations = true
            workspaces = { ...(workspaces ?? current.workspaces), [pack.key]: {
              ...stored, unreadObservation: { ...unread, notices: unseen },
            } }
          }
          continue
        }
        // Asking for more evidence (including read_result) is an intermediate
        // step. A dependent action or the end of the response is a decision.
        if (actions.length && !actions.some(action => action.name === 'finish_work' || action.name === 'report_blocked'
          || pack.tools.some(tool => tool.name === action.name && tool.waitsForObservations === unread.kind))) continue
        // If the writer started first, a reply before it finishes cannot have
        // assessed its draft. Completion will wake the agent with both results.
        const corrections = pack.tools.filter(tool => tool.produces.includes(unread.kind))
        // The response can itself initiate a correction. Keep the decision pending
        // through the edit, including the gap before the new job is registered.
        if (corrections.some(tool => actions.some(action => action.name === tool.name))) continue
        const writers = pack.tools.filter(tool => tool.kind === 'job' && (corrections.includes(tool)
          || tool.waitsForObservations === unread.kind && !tool.generation))
        if ((await repository.listActiveToolInputs(current.id, writers.map(tool => tool.name), tx)).length) continue
        const rewriting = actions.flatMap((action, index) => writers.some(tool => action.name === tool.name) ? [calls[index]!.id] : [])
        const { unreadObservation: _read, ...keep } = stored
        workspaces = { ...(workspaces ?? current.workspaces), [pack.key]: rewriting.length
          ? { ...keep, unreadObservation: { ...unread, writers: rewriting } } : keep }
      }
      if (objective) {
        await repository.updateObjective(objective.id, { lastHeartbeatAt: nowIso(this.deps) }, tx)
        await repository.incrementObjectiveMetrics(objective.id, { modelCallCount: 1, ...(calls.length ? { toolCallCount: calls.length } : {}),
          ...(asksForTools ? step.native ? { nativeStepCount: 1 } : { envelopeStepCount: 1 } : {}),
          ...(step.repaired ? { envelopeRepairCount: 1 } : {}), ...(step.problem ? { envelopeProblemCount: 1 } : {}),
          ...(step.completion === 'completed' && calls.length ? { envelopeCompletionCount: 1 } : {}) }, tx)
      }
      return { value: { offer, moreObservations }, patch: { activeRun: rest, turnSteps: current.turnSteps + 1, ...(workspaces ? { workspaces } : {}) } }
    })
    if (!accepted) return { continue: false, superseded: true }
    if ('reply' in accepted.value) return accepted.value.reply
    const { session } = accepted
    const { offer, moreObservations } = accepted.value
    const turnSteps = session.turnSteps
    const hasSteps = turnSteps < kernelLimits(this.deps).maxTurnSteps
    if (!calls.length) {
      if (step.problem || moreObservations) return { continue: hasSteps }
      const review = await this.dispatcher.deliverReview(session, agent, offer)
      if (review) return { continue: false, cards: [review] }
      // Asked for the block in this same step, the model answered that nothing should run now: a
      // reminder would only ask the same question again.
      if (step.completion === 'declined') return { continue: false }
      const reminder = hasSteps ? await this.idleReminder(session, runId, { envelope: !step.native }) : undefined
      if (!reminder) return { continue: false }
      await repository.appendItems(session, [{ kind: 'notice', runId, payload: { text: reminder, reason: 'idle_with_open_plan' } }])
      return { continue: true, holdText: true }
    }
    const cards: DispatchCard[] = []
    const rows: NonNullable<TurnAdvance['calls']> = []
    let reacts = moreObservations
    for (const [index, call] of calls.entries()) {
      const result = await this.dispatcher.dispatch(session.id, agent, call, { runId, offer, batch: calls, tail: calls.slice(index + 1) })
      // Each result lands as soon as it exists: a retried segment finds it and does not run the call again.
      if (!result.persisted) await repository.appendItems(session, [{ kind: 'tool_result', refId: call.id, runId, payload: { ...result.payload } }])
      cards.push(...result.cards)
      rows.push({ id: call.id, name: call.name, status: result.payload.status, summary: result.payload.summary })
      // A finish turned into the one look back over the brief (completed: false) keeps the segment going.
      const lookBack = call.name === 'finish_work' && (result.payload.data as { completed?: unknown } | undefined)?.completed === false
      if (result.payload.status === 'ok' && !lookBack && (call.name === 'finish_work' || call.name === 'report_blocked')) {
        // Terminal control tools include the model's final delivery. Do not spend another
        // model call after the objective ended, or replay the rest of this batch on resume.
        for (const skipped of calls.slice(index + 1)) {
          const payload = skippedAfterTerminal(skipped)
          if (!result.persisted) await repository.appendItems(session, [{ kind: 'tool_result', refId: skipped.id, runId, payload }])
          rows.push({ id: skipped.id, name: skipped.name, status: payload.status, summary: payload.summary })
        }
        return { continue: false, cards, calls: rows, finalText: result.payload.summary }
      }
      if (result.payload.status === 'unknown_outcome') return { continue: false, cards, calls: rows }
      if (!result.suspends) reacts = true
    }
    // An earlier read in the same step cannot trigger another model request over an unanswered card.
    if (cards.some(card => card.kind === 'gate')) return { continue: false, cards, calls: rows }
    // An unreadable call gets the model another step to send it again, even when the rest suspended.
    return { continue: (reacts || Boolean(step.problem)) && hasSteps, cards, calls: rows }
  }

  /**
   * When a run is about to end without having called any tool while the plan the model wrote still
   * has unfinished items and nothing waits on the person or on background work, the model is
   * reminded once in the same run. In a conversation the end-of-turn progress check does not apply;
   * in a task it does, but not to a run answering the person, which is exactly where "I will do it"
   * without a call leaves them waiting (docs/design/agent-plaza/14 §3). Structural only: what the
   * reply says is never read. Its answer is shown only if it calls a tool (`holdText`), so a plain
   * answer to a question leaves no trace in the conversation.
   */
  private async idleReminder(session: SessionRecord, runId: string, step: { envelope: boolean }): Promise<string | undefined> {
    if (session.paused || session.pendingUserTurn) return undefined
    const open = session.plan.filter(item => item.status === 'pending' || item.status === 'active')
    // A task is unfinished work by itself, plan or no plan (its first turn has none yet).
    if (!open.length && session.workMode !== 'task') return undefined
    const repository = this.deps.repository
    const [gates, jobs, items] = await Promise.all([repository.listOpenGates(session.id), repository.listRunningJobs(session.id),
      repository.readContextItems(session.id, session.summaryThroughSeq, 'newest').then(page => page.items)])
    if (gates.length || jobs.length) return undefined
    if (session.workMode === 'task') {
      // Only a run answering the person: their message, or their asking the task to continue, is
      // the latest thing before this run.
      const before = (items as SessionItem[]).filter(item => item.runId !== runId)
      const last = before.findLast(item => item.kind === 'user' || item.kind === 'assistant'
        || item.kind === 'notice' && (item.payload as unknown as NoticePayload).reason === 'person_resumed')
      if (last?.kind === 'assistant' || !last) return undefined
    }
    const thisRun = (items as SessionItem[]).filter(item => item.runId === runId)
    if (thisRun.some(item => item.kind === 'tool_result'
      || item.kind === 'notice' && (item.payload as unknown as NoticePayload).reason === 'idle_with_open_plan')) return undefined
    return noCallText(step.envelope, 'This reply')
      + (open.length ? ` The plan still lists unfinished items: ${open.map(item => `${item.id} ${item.title}`).join('; ')}.` : '')
      + ' A reply alone runs nothing. If the person asked for work that has not been started, call its tool now. '
      + (session.workMode === 'task'
        ? 'If the next step is a decision only the person can make, ask it with ask_user.'
        : 'If they only asked a question, or the next step is theirs to decide, reply with nothing.')
  }

  /**
   * A reply came without a call. Whether the work expects it to act, read from structure only: a
   * task still in progress with nothing waiting on the person or on background work (`mustAct`:
   * its next step is a tool, ask_user, finish_work or report_blocked), or a conversation whose
   * reply the in-run reminder would question. Then the model is asked, in the same step, for the
   * call alone; its answer joins the reply as one step, so neither the reply without a call nor a
   * reminder enters the transcript (docs/design/agent-plaza/20). Undefined when stopping there is fine.
   */
  async expectsActions(sessionId: string, runId: string, protocol: 'native' | 'envelope'): Promise<{ request: string; mustAct: boolean } | undefined> {
    const repository = this.deps.repository
    const session = await repository.findSessionById(sessionId)
    if (!session || session.paused || session.pendingUserTurn) return undefined
    const envelope = protocol === 'envelope'
    const ran = envelope ? 'Your reply above has no <actions> block, so nothing in it ran' : 'Your reply above called no tool, so nothing in it ran'
    const tail = envelope ? ' If nothing should run now, answer <actions>[]</actions>. Write nothing outside the block: the person has already read your reply.'
      : ' Write no text: the person has already read your reply.'
    if (session.workMode === 'task') {
      if (session.workStatus !== 'working') return undefined
      const [gates, jobs] = await Promise.all([repository.listOpenGates(session.id), repository.listRunningJobs(session.id)])
      if (gates.length || jobs.length) return undefined
      return { mustAct: true, request: `${ran}, and the task is still in progress. ${envelope ? 'Answer with only the <actions> block for the next step' : 'Call the tool for the next step now'}: `
        + 'the action your reply describes, or the next useful one. A decision only the person can make is asked with ask_user; finished work is delivered with finish_work; work that cannot go on is reported with report_blocked.' + tail }
    }
    const open = session.plan.filter(item => item.status === 'pending' || item.status === 'active')
    if (!await this.idleReminder(session, runId, { envelope })) return undefined
    return { mustAct: false, request: `${ran}${open.length ? `, and the plan still lists unfinished items: ${open.map(item => `${item.id} ${item.title}`).join('; ')}` : ''}. `
      + `${envelope ? 'Answer with only the <actions> block that does' : 'Call the tool for'} what your reply says will happen now. If the person only asked a question, or the next step is theirs to decide, nothing should run.` + tail }
  }

  /** The segment ended. With `tx` this runs inside the transaction that completes it. */
  async settle(input: TurnSettlement, tx?: MinaDbTransaction): Promise<void> {
    const repository = this.deps.repository
    const session = await repository.findSessionByThread(input.threadId, tx)
    if (!session) return
    const factsChanged = await this.workspaceMoved(session)
    const settled = await repository.lockSession(session.id, async (current, transaction) => {
      if (current.pendingUserTurn?.runId === input.runId) {
        const pending = current.pendingUserTurn
        await repository.updateSession(current.id, { pendingUserTurn: null }, transaction)
        if (!current.activeRun) {
          const { pendingUserTurn: _consumed, ...withoutPending } = current
          return { value: await this.settleLocked({ ...withoutPending, activeRun: {
            ...pending, messageId: pending.assistantMessageId,
          } }, input, transaction, factsChanged) }
        }
      }
      return { value: await this.settleLocked(current, input, transaction, factsChanged) }
    }, tx)
    if (settled?.value) this.defer(() => this.afterSettle(session.id, input.runId))
  }

  /**
   * Whether a capability's workspace facts differ from the fingerprint stored when the segment
   * opened: the work itself moved. Read outside the settle lock; a facts outage reads as "no".
   */
  private async workspaceMoved(session: SessionRecord): Promise<boolean> {
    if (session.workMode !== 'task') return false
    const agent = this.deps.catalog.get(session.agentKey)
    if (!agent) return false
    for (const pack of agent.packs) {
      const stored = session.workspaces[pack.key]
      if (!stored?.fingerprint || !pack.facts) continue
      const facts = await this.dispatcher.packFacts(session, pack).catch(() => undefined)
      if (facts && facts.fingerprint !== stored.fingerprint) return true
    }
    return false
  }

  private async settleLocked(session: SessionRecord, input: TurnSettlement, tx: MinaDbTransaction, factsChanged = false): Promise<boolean> {
    const repository = this.deps.repository
    // A late or duplicate report from a segment that is no longer active changes nothing.
    if (!session.activeRun || session.activeRun.runId !== input.runId) return false
    const [gates, jobs, unknown] = await Promise.all([repository.listOpenGates(session.id, tx), repository.listRunningJobs(session.id, tx), repository.listUnknownToolCalls(session.id, tx)])
    const objective = session.activeObjectiveId ? await repository.findObjective(session.activeObjectiveId, tx) : await repository.findOpenObjective(session.id, tx)
    const claim = session.activeRun
    const sameScope = runScopeMatches(claim, objective)
    if (claim.interruptedBy || !sameScope) {
      // The previous attempt only releases its run reference. A late failure or budget result
      // cannot fail a revised objective or undo a pause/completion chosen after it started.
      const shouldWake = !session.pendingUserTurn && !claim.interruptedBy && !session.paused && !unknown.length && !gates.length && !jobs.length
        && (session.workMode === 'task' ? session.workStatus === 'working' && objective?.status === 'active' : session.wakePending)
      await repository.updateSession(session.id, {
        activeRun: null, checkAt: null,
        status: deriveSessionStatus({ running: false, paused: session.paused, openGates: gates.length, activeJobs: jobs.length, lastRunFailed: session.lastRunFailed }),
        wakePending: shouldWake, ...(shouldWake ? { turnSteps: 0 } : {}),
      }, tx)
      if (shouldWake) {
        if (objective) await repository.updateObjective(objective.id, { nextWakeAt: nowIso(this.deps) }, tx)
        await repository.enqueueOutbox({ id: newId('agent_outbox'), sessionId: session.id, ...(objective ? { objectiveId: objective.id } : {}),
          eventKey: `${objective?.id ?? session.id}:wake:${input.runId}`, kind: 'session.wake',
          payload: { cards: [], key: `settled:${input.runId}`, ...(objective ? { controlRevision: objective.controlRevision } : {}) } }, tx)
      }
      return true
    }
    const reconciling = session.workMode === 'task' && unknown.length > 0
    if (objective && claim.openedAt) await repository.incrementObjectiveMetrics(objective.id, { turnMs: Math.max(0, (this.deps.now ?? Date.now)() - Date.parse(claim.openedAt)) }, tx)
    const lastRunFailed = input.status === 'failed'
    const terminalWorkStatus: readonly SessionRecord['workStatus'][] = ['completed', 'blocked', 'stalled', 'failed', 'paused', 'reconciling']
    // Something arrived while the run was going (a decision, a job's end): the turn simply had not seen
    // it yet, so it is neither judged for progress nor reminded; the next turn reads it.
    const deferred = session.workStopReason === 'generation_deferred'
    const canEvaluateProgress = !deferred && session.workMode === 'task' && !session.paused && !reconciling && input.status === 'succeeded' && !gates.length && !jobs.length && !terminalWorkStatus.includes(session.workStatus)
      && !session.wakePending
    const progressed = canEvaluateProgress && turnHasNewEvidence(await repository.listItems(session.id, 0, tx) as SessionItem[], input.runId, { factsChanged })
    const noProgressCount = canEvaluateProgress ? progressed ? 0 : session.noProgressCount + 1 : session.noProgressCount
    const needsCorrection = canEvaluateProgress && !progressed && noProgressCount <= 1
    const stalledForNoProgress = canEvaluateProgress && !progressed && noProgressCount > 1
    const stalledReason = 'The model ended a task turn without making progress.'
    const budgetStop = input.errorCode === 'AGENT_BUDGET_EXCEEDED' || input.errorCode === 'AGENT_BUDGET_UNAVAILABLE'
    const budgetStopReason = input.errorCode === 'AGENT_BUDGET_UNAVAILABLE'
      ? 'model_budget_unpriced'
      : input.errorReason === 'credit_budget'
        ? 'credit_budget_exceeded'
        : input.errorReason === 'objective_call_limit'
          ? 'objective_call_limit'
          : input.errorReason === 'objective_time_limit'
            ? 'objective_time_limit'
            : 'model_budget_exceeded'
    // A provider that failed before answering (network, timeout, an unclassified upstream error)
    // is usually passing: the task tries the turn once more after a pause instead of failing. A
    // second failure in a row is the result.
    const retryLater = input.status === 'failed' && session.workMode === 'task' && !session.paused && !reconciling && !budgetStop
      && (PASSING_PROVIDER_FAILURES.has(input.errorCode ?? '') || INTERRUPTED_RUN_FAILURES.has(input.errorCode ?? '')) && Boolean(objective) && objective?.stopReason !== PROVIDER_RETRY_REASON
    const failedReason = input.status === 'failed' && !retryLater ? input.errorCode ?? 'assistant_run_failed' : undefined
    const cancelled = session.workMode === 'task' && input.status === 'cancelled' && !session.paused
    const workStatus = session.paused ? 'paused' as const
      : reconciling ? 'reconciling' as const
      : session.workMode === 'task' && terminalWorkStatus.includes(session.workStatus) ? session.workStatus
      : budgetStop ? 'blocked' as const
      : retryLater ? 'working' as const
      : input.status === 'failed' ? 'failed' as const
      : cancelled ? 'paused' as const
      : gates.length || deferred ? 'waiting_user' as const
      : jobs.length ? 'waiting_jobs' as const
      : stalledForNoProgress ? 'stalled' as const
      : session.workMode === 'task'
        ? terminalWorkStatus.includes(session.workStatus)
          ? session.workStatus
          : 'working' as const
        : 'idle' as const
    const shouldWake = !retryLater && !session.pendingUserTurn && session.workMode === 'task' && !session.paused && !gates.length && !jobs.length && workStatus === 'working'
    await repository.updateSession(session.id, {
      status: deriveSessionStatus({ running: false, paused: session.paused || cancelled, openGates: gates.length, activeJobs: jobs.length, lastRunFailed, retrying: retryLater }),
      // An automatic continuation starts a fresh scheduling segment while preserving the durable
      // objective, billing authorization and attempt fencing. Carrying the previous segment counter
      // forward would degrade every long task to one model call after the first 40 steps.
      activeRun: null, checkAt: retryLater ? new Date((this.deps.now ?? Date.now)() + PROVIDER_RETRY_DELAY_MS).toISOString() : null, lastRunFailed, workStatus, noProgressCount, ...(progressed ? { lastProgressAt: nowIso(this.deps) } : {}),
      ...(cancelled ? { paused: true, wakePending: false } : {}),
      ...(reconciling ? { workStopReason: RECONCILIATION_REASON } : budgetStop ? { workStopReason: budgetStopReason } : cancelled ? { workStopReason: 'user_cancelled' }
        : failedReason ? { workStopReason: failedReason } : stalledForNoProgress ? { workStopReason: stalledReason } : needsCorrection ? { workStopReason: null } : {}),
      lastActivityAt: nowIso(this.deps), ...(shouldWake ? { wakePending: true, turnSteps: 0 } : { ...(stalledForNoProgress || reconciling ? { wakePending: false } : {}) }),
    }, tx)
    if (objective && !['completed', 'blocked', 'stalled', 'failed', 'cancelled'].includes(objective.status)) {
      const status = session.paused ? 'paused' as const : reconciling ? 'reconciling' as const : budgetStop ? 'blocked' as const : retryLater ? 'active' as const : input.status === 'failed' ? 'failed' as const : cancelled ? 'paused' as const : gates.length ? 'waiting' as const : jobs.length ? 'waiting' as const : stalledForNoProgress ? 'stalled' as const : 'active' as const
      await repository.updateObjective(objective.id, {
        status, noProgressCount,
        ...(reconciling ? { stopReason: RECONCILIATION_REASON, nextWakeAt: null } : budgetStop ? {
          stopReason: budgetStopReason,
          stopDetail: { code: input.errorCode, ...(input.errorReason ? { reason: input.errorReason } : {}) },
        } : {}),
        ...(!reconciling && !budgetStop && failedReason ? { stopReason: failedReason, nextWakeAt: null } : {}),
        // Remembered until a turn gets through, so the retry happens once per outage.
        ...(retryLater ? { stopReason: PROVIDER_RETRY_REASON } : input.status === 'succeeded' && objective.stopReason === PROVIDER_RETRY_REASON ? { stopReason: null } : {}),
        ...(cancelled ? { stopReason: 'user_cancelled', nextWakeAt: null, controlRevision: objective.controlRevision + 1 } : {}),
        ...(stalledForNoProgress ? { stopReason: stalledReason, nextWakeAt: null, controlRevision: objective.controlRevision + 1 } :
          shouldWake ? { nextWakeAt: nowIso(this.deps) } : budgetStop ? { nextWakeAt: null } : {}),
        ...(progressed ? { lastProgressAt: nowIso(this.deps), stopReason: null } : {}),
      }, tx)
      if (retryLater) await repository.appendItems(session, [{ kind: 'notice', refId: `provider-retry:${input.runId}`, payload: {
        text: INTERRUPTED_RUN_FAILURES.has(input.errorCode ?? '')
          ? `The service running this turn stopped (a restart) before the turn finished (${input.errorCode}). The task tries this turn again in a minute from the saved state; the tool calls already made are kept.`
          : `The model provider failed before answering (${input.errorCode}). The task tries this turn again in a minute; nothing was lost.`,
      } }], tx)
      if (progressed) await repository.incrementObjectiveMetrics(objective.id, { progressCount: 1 }, tx)
      if (needsCorrection) await repository.incrementObjectiveMetrics(objective.id, { noProgressCorrectionCount: 1 }, tx)
      if (stalledForNoProgress) await repository.incrementObjectiveMetrics(objective.id, { stalledCount: 1 }, tx)
      if (stalledForNoProgress) await repository.enqueueOutbox({ id: newId('agent_outbox'), sessionId: session.id, objectiveId: objective.id,
        eventKey: `${objective.id}:stalled:${objective.revision}:${input.runId}`, kind: 'objective.stalled',
        payload: { reason: stalledReason, controlRevision: objective.controlRevision + 1 } }, tx)
    }
    if (shouldWake) await repository.enqueueOutbox({ id: newId('agent_outbox'), sessionId: session.id, ...(objective ? { objectiveId: objective.id } : {}),
      eventKey: `${objective?.id ?? session.id}:wake:${input.runId}`, kind: 'session.wake', payload: { cards: [], key: `settled:${input.runId}`, ...(objective ? { controlRevision: objective.controlRevision } : {}) } }, tx)
    if (needsCorrection) {
      const lastReply = (await repository.readContextItems(session.id, session.summaryThroughSeq, 'newest', tx)).items
        .findLast(item => item.kind === 'assistant' && item.runId === input.runId)?.payload as unknown as AssistantPayload | undefined
      const silentEnvelope = lastReply !== undefined && !lastReply.calls.length && lastReply.protocol === 'envelope'
      await repository.appendItems(session, [{ kind: 'notice', payload: {
        text: `The task is still in progress but the last turn made no tool changes.${silentEnvelope ? ` ${noCallText(true, 'Your last reply')}` : ''} `
          + 'Continue with the next useful action; do not stop at a progress summary. If the work needs a decision only the person can make, ask it with ask_user.',
        reason: 'no_progress',
      } }], tx)
    }
    return true
  }

  private async afterSettle(sessionId: string, runId: string): Promise<void> {
    const repository = this.deps.repository
    const session = await repository.findSessionById(sessionId)
    if (!session) return
    const agent = this.deps.catalog.get(session.agentKey)
    // The model has now seen what its own calls changed; only later changes count as outside ones.
    if (agent) await this.rememberFingerprints(session, agent)
    this.deps.transcript.signal(addressOf(session), 'session')
    const current = await repository.findSessionById(session.id)
    if (current?.wakePending && !current.activeRun && !current.paused) {
      const objective = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId) : await repository.findOpenObjective(current.id)
      const eventKey = `${objective?.id ?? current.id}:wake:${runId}`
      const event = await repository.claimOutboxEvent(eventKey, `agent-fast-wake:${process.pid}`, nowIso(this.deps), 60_000)
      if (event) {
        const result = await this.wake.wake(current.id, [], `settled:${runId}`)
        await repository.settleOutbox(event.id, { status: result === 'skipped' ? 'failed' : 'sent', timestamp: nowIso(this.deps),
          claim: { workerId: event.claimedBy!, attempt: event.attempts } })
      } else if (current.workMode === 'conversation') await this.wake.wake(current.id, [], `settled:${runId}`)
    }
  }

  private async noteOutsideChanges(session: SessionRecord, agent: ResolvedAgent): Promise<SessionRecord> {
    const notes: string[] = []
    const workspaces = { ...session.workspaces }
    for (const pack of agent.packs) {
      const stored = workspaces[pack.key]
      if (!stored || !pack.facts) continue
      const facts = await this.dispatcher.packFacts(session, pack).catch(() => undefined)
      if (!facts || facts.fingerprint === stored.fingerprint) continue
      const change = stored.fingerprint ? facts.describeChange(stored.fingerprint) : undefined
      if (change) notes.push(change)
      workspaces[pack.key] = { ...stored, fingerprint: facts.fingerprint }
    }
    if (notes.length) await this.deps.repository.appendItems(session, [{ kind: 'notice', payload: {
      text: `Since your last step the workspace changed outside your own tool calls (the person edited it, or earlier work finished):\n${notes.join('\n')}\nThe current versions are authoritative; never overwrite the person's edits with an older draft.` } }])
    // Never overwrite a concurrent job's delivery or the person's accepted baseline.
    return (await this.deps.repository.lockSession(session.id, async current => ({ value: true, patch: {
      workspaces: Object.fromEntries(Object.entries(current.workspaces).map(([key, value]) => [key,
        { ...value, ...(workspaces[key]?.fingerprint ? { fingerprint: workspaces[key]!.fingerprint } : {}) }])),
    } })))?.session ?? session
  }

  private async rememberFingerprints(session: SessionRecord, agent: ResolvedAgent): Promise<void> {
    const workspaces = { ...session.workspaces }
    let changed = false
    for (const pack of agent.packs) {
      const stored = workspaces[pack.key]
      if (!stored || !pack.facts) continue
      const facts = await this.dispatcher.packFacts(session, pack).catch(() => undefined)
      if (!facts || facts.fingerprint === stored.fingerprint) continue
      workspaces[pack.key] = { ...stored, fingerprint: facts.fingerprint }
      changed = true
    }
    if (changed) await this.deps.repository.lockSession(session.id, async current => ({ value: undefined, patch: {
      workspaces: Object.fromEntries(Object.entries(current.workspaces).map(([key, value]) => [key, { ...value, ...(workspaces[key]?.fingerprint ? { fingerprint: workspaces[key]!.fingerprint } : {}) }])),
    } }))
  }

  private defer(work: () => Promise<void>): void {
    if (this.deps.defer) { this.deps.defer(work); return }
    const task: Promise<void> = new Promise<void>(resolve => setTimeout(resolve, 50)).then(work)
      .catch(error => { this.deps.logger?.error({ error }, 'Agent post-settle work failed.') })
      .finally(() => { this.#pending.delete(task) })
    this.#pending.add(task)
  }

  drain(): Promise<void> { return Promise.allSettled([...this.#pending]).then(() => undefined) }
}
