import type { MinaDbTransaction } from '../../../db/client'
import type { NewItem, SessionRecord } from '../agent-kernel.repository'
import { deriveSessionStatus } from '../domain/session-status'
import { decisionLines, renderState } from '../domain/state-message'
import { composeSystemPrompt } from '../domain/system-prompt'
import { clampText, estimateTokens } from '../domain/tokens'
import { danglingCalls, renderTranscript, type AssistantPayload, type NoticePayload, type SessionItem } from '../domain/transcript'
import { actionHistory, turnHasNewEvidence } from '../domain/progress'
import { automaticRunAllowed, runScopeMatches } from '../domain/run-scope'
import { handoffPrefix, handoffSource } from '../domain/handoff'
import type { ResolvedAgent } from '../public/manifest'
import type { KernelTurn, TurnAdvance, TurnEntry, TurnOpening, TurnStep } from '../public/ports'
import type { DispatchCard, Dispatcher } from './dispatcher'
import { addressOf, kernelLimits, localeOf, newId, nowIso, recordObjectiveMetrics, type KernelDeps } from './kernel-deps'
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

  /**
   * A message the person sends while a decision waits for them is their word on it: no card stays
   * open beside work the message already started (docs/design/agent-plaza/14 §3, 30 §E22).
   * An open review closes as a change request carrying the message, and the revised work is
   * reviewed again when it ends. A question that takes a free answer closes with the message as
   * the answer. An approval, or a question that only takes one of its choices, closes without a
   * decision: a sentence never approves a spend nor stands for a choice, so nothing runs, and the
   * agent asks again if the call or the choice is still needed after the message. (In a task the
   * message also moves the objective's control revision, after which the old approval could no
   * longer be approved anyway.)
   */
  private async decisionsClosedByMessage(session: SessionRecord, text: string, tx: MinaDbTransaction): Promise<void> {
    const repository = this.deps.repository
    const open = await repository.listOpenGates(session.id, tx)
    if (!open.length) return
    const note = text.trim().slice(0, 4_000)
    const timestamp = nowIso(this.deps)
    const notices: Array<{ kind: 'notice'; refId: string; payload: { text: string } }> = []
    const notice = (gate: { id: string }, body: string) => notices.push({ kind: 'notice', refId: `gate:${gate.id}:message`, payload: { text: body } })
    for (const gate of open) {
      if (gate.kind === 'question' && gate.payload.allowCustom !== false) {
        const answered = await repository.resolveGate(gate.id, { status: 'answered', userId: session.userId, timestamp,
          resolution: { ...(note ? { text: note } : {}), byMessage: true } }, tx)
        if (answered) notice(gate, `The person wrote while "${gate.payload.title}" (gate ${gate.id}) was open; the question is closed with their message. Where the message answers it, act on that answer; where it is about something else and the answer is still needed, ask again.`)
        continue
      }
      if (gate.kind === 'review') {
        const resolved = await repository.resolveGate(gate.id, { status: 'rejected', userId: session.userId, timestamp,
          resolution: { ...(note ? { note } : {}), byMessage: true } }, tx)
        if (resolved) notice(gate, `${gate.payload.title} (gate ${gate.id}) was waiting for the person's review; their message is their word on it, so the review is closed. Do what the message asks; the revised work is reviewed again when it ends.`)
        continue
      }
      const closed = await repository.resolveGate(gate.id, { status: 'superseded', userId: session.userId, timestamp,
        resolution: { ...(note ? { note } : {}), byMessage: true } }, tx)
      if (!closed) continue
      notice(gate, gate.kind === 'approval'
        ? `The person wrote instead of deciding on ${gate.tool ?? gate.payload.title} ("${gate.payload.title}", gate ${gate.id}). A message is not an approval: the request is closed and nothing ran. Act on their message; if that call is still right after it, make it again and they are asked anew.`
        : `The person wrote instead of choosing in "${gate.payload.title}" (gate ${gate.id}); the question is closed without a choice. Act on their message; if the choice is still needed after it, ask again.`)
    }
    if (notices.length) await repository.appendItems(session, notices, tx)
  }

  /** Inbox delivery is atomic with the accepted chat message and its queued run. */
  async receive(input: Pick<TurnOpening, 'threadId' | 'runId' | 'assistantMessageId'> & { trigger: NonNullable<TurnOpening['trigger']> }, tx: MinaDbTransaction): Promise<void> {
    const repository = this.deps.repository
    const found = await repository.findSessionByThread(input.threadId, tx)
    if (!found) throw new Error('The conversation has no agent session.')
    await repository.lockSession(found.id, async (session, transaction) => {
      const written = await repository.appendItems(session, [{ kind: 'user', refId: input.trigger.messageId, payload: {
        text: clampText(input.trigger.text), ...(input.trigger.attachments.length ? { attachments: input.trigger.attachments } : {}),
      } }], transaction)
      const active = session.activeRun
      if (!written.length) return { value: undefined }
      await this.decisionsClosedByMessage(session, input.trigger.text, transaction)
      const initialGoal = session.workGoal ?? input.trigger.text.trim().slice(0, 4_000)
      const objective = session.workMode === 'task' && initialGoal
        ? await repository.ensureObjective({ sessionId: session.id, accountId: session.accountId,
          goal: initialGoal, ...(session.budgetCredits !== undefined ? { budgetCredits: session.budgetCredits } : {}) }, transaction)
        : undefined
      const unknown = session.workMode === 'task' ? await repository.listUnknownToolCalls(session.id, transaction) : []
      const controlRevision = objective ? objective.controlRevision + 1 : undefined
      if (objective) await repository.updateObjective(objective.id, {
        controlRevision: controlRevision!, nextWakeAt: null,
        status: unknown.length ? 'reconciling' : 'active', stopReason: unknown.length ? RECONCILIATION_REASON : null,
      }, transaction)
      return { value: undefined, patch: {
        pendingUserTurn: { runId: input.runId, messageId: input.trigger.messageId, assistantMessageId: input.assistantMessageId,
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

  private async beforeStep(sessionId: string, runId: string): Promise<boolean> {
    const session = await this.deps.repository.findSessionById(sessionId)
    if (!session?.activeRun || session.activeRun.runId !== runId || session.activeRun.interruptedBy || session.paused) return false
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
          text: clampText(opening.trigger.text), ...(opening.trigger.attachments.length ? { attachments: opening.trigger.attachments } : {}) } }], tx)
        await this.decisionsClosedByMessage(current, opening.trigger.text, tx)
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
          runId: opening.runId, messageId: opening.assistantMessageId,
          openedAt: existingClaim?.runId === opening.runId && existingClaim.openedAt ? existingClaim.openedAt : nowIso(this.deps),
          ...(fromPerson && objective ? { objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision } : {}),
        }, wakePending: false, checkAt: new Date((this.deps.now ?? Date.now)() + RUN_RECOVERY_LEASE_MS).toISOString(), locale,
        agentVersion: agent.manifest.version, lastRunFailed: false, lastActivityAt: nowIso(this.deps),
        ...(current.workMode === 'task' ? { workStatus: 'working' as const, workStopReason: null } : {}),
        // Writing resumes a paused session and starts a fresh step allowance.
        ...(fromPerson ? { paused: false, turnSteps: 0 } : {}),
      } }
    })
    if (!locked?.value) return undefined
    let session = locked.session
    session = await this.noteOutsideChanges(session, agent)
    if (session.activeObjectiveId) await repository.updateObjective(session.activeObjectiveId, { lastHeartbeatAt: nowIso(this.deps) })
    // A segment that died between recording a step and its results: finish those calls first.
    const { items } = await repository.readContextItems(session.id, session.summaryThroughSeq, 'newest')
    const latestUserSeq = items.filter(item => item.kind === 'user').at(-1)?.seq ?? 0
    const lastAssistantSeq = items.filter(item => item.kind === 'assistant').at(-1)?.seq ?? 0
    for (const call of danglingCalls(items as SessionItem[])) {
      const result = latestUserSeq > lastAssistantSeq
        ? { payload: { callId: call.id, name: call.name, status: 'error', summary: 'Not executed: newer user input superseded this unstarted call.' } }
        : await this.dispatcher.dispatch(session.id, agent, call, { runId: opening.runId })
      await repository.appendItems(session, [{ kind: 'tool_result', refId: call.id, runId: opening.runId, payload: { ...result.payload } }])
    }
    this.deps.transcript.signal(addressOf(session), 'session')
    const limits = kernelLimits(this.deps)
    const stepsLeft = Math.max(1, limits.maxTurnSteps - session.turnSteps)
    return {
      system: composeSystemPrompt(agent, locale, session.settings),
      tools: this.dispatcher.specs(agent, locale, session.settings ?? {}),
      beforeStep: () => this.beforeStep(session.id, opening.runId),
      compaction: options => this.compaction(session.id, opening.runId, options?.budget),
      entries: options => this.entries(session.id, agent, options?.budget),
      advance: step => this.advance(session.id, agent, opening.runId, step),
      expectsActions: protocol => this.expectsActions(session.id, opening.runId, protocol),
      maxSteps: Math.min(limits.maxRunSteps, stepsLeft),
      report: { agent: agent.manifest.key, agentVersion: agent.manifest.version, autonomy: session.autonomy, tools: this.dispatcher.entries(agent).length },
    }
  }

  /** The transcript as the model reads it now, ending with the current state. */
  async entries(sessionId: string, agent: ResolvedAgent, contextBudget?: number): Promise<TurnEntry[]> {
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
      autonomy: session.autonomy, paused: session.paused, granted: session.granted, plan: session.plan, brief: session.brief, focus: session.focus,
      budget: { limit: session.budgetCredits, spent: session.spentCredits, reserved: session.reservedCredits },
      jobs: jobs.map(job => ({ id: job.id, tool: job.tool, title: job.title, done: job.settledTargets - job.failedTargets, failed: job.failedTargets, total: job.totalTargets })),
      gates: gates.map(gate => ({ id: gate.id, kind: gate.kind, title: gate.payload.title, tool: gate.tool })),
      decisions: decisionLines(settled),
      packs: packs.flatMap(pack => pack.facts ? [{ key: pack.key, text: pack.facts.text }] : []),
      actions: actionHistory(items as SessionItem[]),
      stepsLeft: Math.max(0, limits.maxTurnSteps - session.turnSteps),
    }, Math.max(128, Math.floor(budget * 0.45) - 16)) }
    const history = latestUser && !items.some(item => item.seq === latestUser.seq) ? [latestUser, ...items] : items
    const { entries } = renderTranscript(history.filter(item => item.kind !== 'summary' || !item.payload.throughSeq) as SessionItem[], {
      ...(session.summary ? { summary: session.summary } : {}), budget, reserveTokens: estimateTokens(state),
      ...(page.hasMore && items.length ? { omittedRange: { from: session.summaryThroughSeq + 1, through: items[0]!.seq - 1 } } : {}),
    })
    entries.push(state)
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

  async advance(sessionId: string, agent: ResolvedAgent, runId: string, step: TurnStep): Promise<TurnAdvance> {
    const repository = this.deps.repository
    const session = await repository.findSessionById(sessionId)
    if (!session) return { continue: false }
    if (!await this.beforeStep(sessionId, runId)) {
      // A model reply produced before an insertion/control change is retained for audit, but
      // its unstarted calls must be answered so crash recovery cannot replay stale actions.
      const calls = step.calls.map(call => ({ id: call.id?.trim() || newId('call'), name: call.name, args: call.args ?? {} }))
      await repository.appendItems(session, [
        { kind: 'assistant', runId, payload: { text: clampText(step.text), calls } },
        ...calls.map(call => ({ kind: 'tool_result' as const, refId: call.id, runId, payload: {
          callId: call.id, name: call.name, status: 'error', summary: 'Not executed: a newer user message or control superseded this reasoning segment.',
        } })),
      ])
      return { continue: false, calls: calls.map(call => ({ id: call.id, name: call.name, status: 'error', summary: 'Not executed: superseded by user input or control.' })) }
    }
    if (session.activeObjectiveId) await repository.updateObjective(session.activeObjectiveId, { lastHeartbeatAt: nowIso(this.deps) })
    const calls = step.calls.map(call => ({ id: call.id?.trim() || newId('call'), name: call.name, args: call.args ?? {} }))
    const asksForTools = calls.length > 0 || Boolean(step.problem)
    await recordObjectiveMetrics(this.deps, session, { modelCallCount: 1, ...(calls.length ? { toolCallCount: calls.length } : {}),
      ...(asksForTools ? step.native ? { nativeStepCount: 1 } : { envelopeStepCount: 1 } : {}),
      ...(step.repaired ? { envelopeRepairCount: 1 } : {}), ...(step.problem ? { envelopeProblemCount: 1 } : {}),
      ...(step.completion === 'completed' && calls.length ? { envelopeCompletionCount: 1 } : {}) })
    // How the calls were read stays on the step itself, so a conversation without an objective can be audited too.
    // The protocol is kept on every step: a reply in the envelope that asked for nothing is how the
    // kernel knows the model wrote no actions block at all.
    const items: NewItem[] = [{ kind: 'assistant', runId, payload: { text: clampText(step.text), calls,
      protocol: step.native ? 'native' : 'envelope', ...(step.repaired ? { repaired: true } : {}), ...(step.problem ? { problem: step.problem } : {}),
      ...(step.repeatCollapsed ? { repeatCollapsed: true } : {}), ...(step.completion ? { completion: step.completion } : {}) } }]
    if (step.problem) items.push({ kind: 'notice', runId, payload: { text: calls.length
      ? `Part of the actions in your last reply could not be read: ${step.problem} The readable actions ran; their results follow. Send the unreadable ones again if they are still needed.`
      : `The actions block of your last reply could not be read: ${step.problem} Nothing was executed. Reply again with a valid block, or without one if no tool is needed.` } })
    await repository.appendItems(session, items)
    const turnSteps = session.turnSteps + 1
    await repository.updateSession(session.id, { turnSteps })
    const hasSteps = turnSteps < kernelLimits(this.deps).maxTurnSteps
    if (!calls.length) {
      if (step.problem) return { continue: hasSteps }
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
    let reacts = false
    for (const [index, call] of calls.entries()) {
      const result = await this.dispatcher.dispatch(session.id, agent, call, { runId })
      // Each result lands as soon as it exists: a retried segment finds it and does not run the call again.
      await repository.appendItems(session, [{ kind: 'tool_result', refId: call.id, runId, payload: { ...result.payload } }])
      cards.push(...result.cards)
      rows.push({ id: call.id, name: call.name, status: result.payload.status, summary: result.payload.summary })
      // A finish turned into the one look back over the brief (completed: false) keeps the segment going.
      const lookBack = call.name === 'finish_work' && (result.payload.data as { completed?: unknown } | undefined)?.completed === false
      if (result.payload.status === 'ok' && !lookBack && (call.name === 'finish_work' || call.name === 'report_blocked')) {
        // Terminal control tools include the model's final delivery. Do not spend another
        // model call after the objective ended, or replay the rest of this batch on resume.
        for (const skipped of calls.slice(index + 1)) {
          const payload = { callId: skipped.id, name: skipped.name, status: 'error' as const,
            summary: 'This call was not executed because the objective already ended.' }
          await repository.appendItems(session, [{ kind: 'tool_result', refId: skipped.id, runId, payload }])
          rows.push({ id: skipped.id, name: skipped.name, status: payload.status, summary: payload.summary })
        }
        return { continue: false, cards, calls: rows, finalText: result.payload.summary }
      }
      if (result.payload.status === 'unknown_outcome') return { continue: false, cards, calls: rows }
      if (!result.suspends) reacts = true
    }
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
    const canEvaluateProgress = session.workMode === 'task' && !session.paused && !reconciling && input.status === 'succeeded' && !gates.length && !jobs.length && !terminalWorkStatus.includes(session.workStatus)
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
      : gates.length ? 'waiting_user' as const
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
    return await this.deps.repository.updateSession(session.id, { workspaces }) ?? session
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
