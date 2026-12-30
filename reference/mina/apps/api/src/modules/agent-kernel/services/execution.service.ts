import { createHash } from 'node:crypto'
import type { AgentControlVersion, AgentExecutionSummary, AgentPlanRef } from '@mina/contracts/modules/agent-kernel'
import type { MinaDbTransaction as Tx } from '../../../db/client'
import { HttpError } from '../../../lib/http/http-error'
import type { GateRecord, GenerationSelection, ObjectiveRecord, SessionRecord, ToolCallRecord } from '../agent-kernel.repository'
import { actionScope, controlVersion, openObjective, sameControl } from '../domain/authority'
import { assertCandidate, batchIdentity, executionHash, generationChange, generationScope, increaseFor, micro, priceType, summaryOfPlan, total, unitsOf,
  type Decision, type ExecutionPlan } from '../domain/execution-plan'
import { gateKey, pendingReview, reviewInputs } from '../domain/reviews'
import { observationPendingLocked, waitingForObservation } from '../domain/observations'
import type { PackFacts } from '../public/capability'
import { decideCall } from '../domain/policy'
import type { ToolFailureCode, ToolResultPayload } from '../domain/transcript'
import { ExecutionRefusal, type ExecutionCandidate, type ExecutionIssue } from '../public/execution'
import { digest } from '../public/execution-identity'
import type { ResolvedAgent } from '../public/manifest'
import type { StepOffer } from '../public/runtime-state'
import type { DispatchResult, Dispatcher, ToolEntry } from './dispatcher'
import { addressOf, newId, nowIso, readPhase, type KernelDeps } from './kernel-deps'
import { measureExecution } from '../execution-observations'
import { AdmissionService } from './admission.service'

const PROPOSAL_MS = 15 * 60_000
type Blocked = { refusal: string; refusalCode: ToolFailureCode; gateId?: string; waiting?: boolean; assess?: true }
type Request = { session: SessionRecord; agent: ResolvedAgent; entry: ToolEntry; args: Record<string, unknown>; callId: string }
type Origin = { actor: 'model'; runId: string; offer?: StepOffer } | { actor: 'person'; requestKey: string; userId: string; expected?: AgentControlVersion; replaces?: ExecutionPlan }
type Approval = { userId: string; gate: GateRecord; grant: boolean }
const issue = (code: ExecutionIssue) => new ExecutionRefusal(code, {
  execution_unavailable: 'New submissions for this operation are temporarily unavailable. Do not retry automatically.',
  plan_required: 'Review the current execution plan before confirming.',
  plan_expired: 'The previous confirmation is no longer current.',
  plan_changed: 'The selected inputs or payment source changed. Review the current version.',
  price_unavailable: 'The price of an execution target could not be verified.',
  request_conflict: 'This request identity already belongs to a different operation.',
  control_changed: 'The objective or authorization changed. Do not execute this request.',
  paused: 'This session is paused.', receipt_pending: 'The receipt is still being reconciled.',
  already_running: 'The selected work is already running.',
  busy: 'Work on an input is still in progress.', nothing_to_do: 'No selected work remains.',
  budget_exceeded: 'The platform credits exceed the available budget. Only the person can adjust the budget.',
}[code])
export const executionError = (error: unknown): never => {
  if (!(error instanceof ExecutionRefusal)) throw error
  throw new HttpError(['price_unavailable', 'nothing_to_do'].includes(error.code) ? 422 : 409, `AGENT_${error.code.toUpperCase()}`,
    { fallbackMessage: issue(error.code).message })
}

export const directId = (sessionId: string, key: string) => {
  // Retain the pre-upgrade direct id encoding, including the exact byte sequence.
  return `direct_${createHash('sha256').update(`${sessionId}:${key}`).digest('hex').slice(0, 24)}`
}

const requireReference = (plan: ExecutionPlan | undefined, ref: AgentPlanRef | undefined): ExecutionPlan => {
  if (!ref) throw issue('plan_required')
  if (!plan || ref.planId !== plan.id || ref.planHash !== plan.planHash) throw issue('request_conflict')
  return plan
}
const verify = (plan: ExecutionPlan, request: Request) => {
  if (plan.accountId !== request.session.accountId || plan.sessionId !== request.session.id || plan.callId !== request.callId
    || plan.inputHash !== digest(request.args) || plan.tool !== request.entry.tool.name || plan.toolVersion !== (request.entry.tool.version ?? 1)) {
    throw issue('request_conflict')
  }
}

const current = (session: SessionRecord, objective: ObjectiveRecord | undefined, scope: AgentControlVersion, runId?: string) =>
  !session.deletedAt && !session.paused && sameControl(actionScope(session, objective), scope)
    && (!runId || session.activeRun?.runId === runId && !session.activeRun.interruptedBy)
    && (!scope.objectiveId || Boolean(objective && ['active', 'waiting'].includes(objective.status)))

/** Proposals and decisions use the same authority and price rules for the model, approvals and panel. */
export class ExecutionService {
  readonly admissions: AdmissionService
  constructor(private readonly deps: KernelDeps, private readonly dispatcher: Dispatcher) {
    this.admissions = new AdmissionService(deps, dispatcher)
  }

  private get store() {
    if (!this.deps.repository.execution) throw issue('plan_required')
    return this.deps.repository.execution
  }

  private async prepare(request: Request, previous?: ExecutionPlan, reads?: ReturnType<typeof readPhase>): Promise<ExecutionCandidate> {
    const { session, agent, entry, args, callId } = request
    if (!entry.tool.planned) throw issue('plan_changed')
    const mode = this.deps.executionMode?.(session.accountId, entry.tool.name) ?? 'active'
    if (mode === 'suspended' || !previous && mode === 'compatible') throw issue('execution_unavailable')
    const context = { ...this.dispatcher.context(session, agent, entry, callId), ...(reads ? { reads } : {}) }
    if (previous || mode !== 'compare') return entry.tool.planned.prepare(context, args, previous?.body.targets)

    // Comparisons stop before T1. Only inspect legacy estimates after read-only
    // preparation proves the workspace exists, so the legacy helper cannot provision one.
    const labels = { tool: entry.tool.name, version: entry.tool.version ?? 1 }
    const compare = (facts: Record<string, unknown>) => this.deps.logger?.warn({ ...labels, ...facts }, 'Agent read-only quote comparison.')
    try {
      const candidate = await entry.tool.planned.prepare(context, args)
      const targets = candidate.targets.filter(item => !item.skip).map(item => item.terms)
      const charges = targets.flatMap(target => target.charges)
      const proposed = total(targets)
      const prior = await entry.tool.estimate?.(context, args).catch(() => undefined)
      const legacy = prior?.credits ?? (!entry.tool.estimate && entry.tool.sideEffect !== 'spend' ? 0 : undefined)
      const legacyNodes = prior?.units?.reduce((sum, unit) => sum + unit.count, 0)
      compare({ targets: targets.length, nodes: charges.length, automatic: targets.filter(x => x.automatic).length,
        grouped: targets.filter(x => x.charges.length > 1).length, byok: charges.filter(x => x.pricing === 'byok').length,
        skipped: candidate.targets.length - targets.length, legacyNodes, proposed, legacy,
        difference: legacy === undefined ? 'unknown' : legacyNodes !== undefined && legacyNodes !== charges.length
          ? 'node_count' : micro(legacy) !== micro(proposed) ? 'amount' : 'same' })
    } catch (error) {
      compare({ difference: error instanceof ExecutionRefusal ? error.code : 'unavailable' })
      if (error instanceof ExecutionRefusal) throw error
      throw issue('price_unavailable')
    }
    throw issue('execution_unavailable')
  }

  private propose(request: Request, origin: Origin) {
    return measureExecution(this.deps.observe, {
      phase: 'quote', entry: origin.actor, tool: request.entry.tool.name, version: request.entry.tool.version ?? 1,
    }, () => this.quote(request, origin))
  }

  private async quote(request: Request, origin: Origin, narrowed?: ExecutionCandidate): Promise<ExecutionPlan | Blocked> {
    const { session, entry: { tool, pack }, args, agent, callId } = request
    const actor = origin.actor === 'model' ? 'model' : `person:${origin.userId}`
    const requestKey = origin.actor === 'model' ? callId : origin.requestKey
    const repository = this.deps.repository
    const prior = await this.store.byRequest(session.id, actor, requestKey)
    if (prior) { verify(prior, request); return prior }
    const run = origin.actor === 'model' ? origin.runId : undefined
    const replaces = origin.actor === 'person' ? origin.replaces : undefined
    const initial = session.activeObjectiveId ? await repository.findObjective(session.activeObjectiveId) : undefined
    if (origin.actor === 'person' && origin.expected && !sameControl(origin.expected, controlVersion(session, initial))) throw issue('control_changed')
    const scope = origin.actor === 'model' && origin.offer
      ? { permissionRevision: origin.offer.permissionRevision, objectiveId: origin.offer.objectiveId,
        objectiveRevision: origin.offer.objectiveRevision, controlRevision: origin.offer.controlRevision }
      : actionScope(session, initial)
    if (replaces && !sameControl(scope, replaces.scope)) throw issue('control_changed')
    if (!current(session, initial, scope, run)) throw issue(session.paused ? 'paused' : 'control_changed')
    const reads = readPhase(session)
    const mode = this.deps.executionMode?.(session.accountId, tool.name) ?? 'active'
    // Inactive rollouts must never open a review or write a decision.
    if (mode !== 'active') {
      if (mode === 'compare') await this.prepare(request, undefined, reads)
      throw issue('execution_unavailable')
    }
    const facts = pack && tool.waitsForObservations ? await this.dispatcher.packFacts(session, pack, reads) : undefined
    const blocked = await this.dispatcher.blocked(session, request.entry, tool.name, args, { reads, scope, run, facts })
    if (blocked) return { refusal: blocked.summary, refusalCode: blocked.code,
      ...(blocked.assess ? { assess: true as const } : {}),
      ...(blocked.gateId ? { gateId: blocked.gateId } : {}), ...(blocked.waiting ? { waiting: true } : {}) }
    const candidate = narrowed ?? await this.prepare(request, undefined, reads)
    const targets = candidate.targets.filter(item => !item.skip).map(item => item.terms)
    if (!targets.length) throw issue('nothing_to_do')
    total(targets)
    if (new Set(targets.map(target => target.key)).size !== targets.length) throw issue('plan_changed')
    const locked = await repository.lockSession<ExecutionPlan | Blocked | { excluded: string[] }>(session.id, async (live, tx) => {
      const objective = live.activeObjectiveId ? openObjective(await repository.findObjective(live.activeObjectiveId, tx)) : undefined
      const duplicate = await this.store.byRequest(session.id, actor, requestKey, tx)
      if (duplicate) { verify(duplicate, request); return { value: duplicate } }
      if (!current(live, objective, scope, run)) throw issue('control_changed')
      if (pack && await observationPendingLocked(repository, live, { pack, tool, args, facts }, tx, scope)) {
        return { value: { refusal: waitingForObservation(live).summary, refusalCode: 'busy', waiting: true } }
      }
      if (await repository.findToolCall(session.id, callId, tx)) throw issue('request_conflict')
      let selected = targets
      if (tool.generation) {
        const { active, held } = await this.store.batches(session.id, tool.name, tx)
        const same = (plan: ExecutionPlan) => plan.accountId === live.accountId && (plan.actor === 'model' || plan.actor === `person:${live.userId}`)
          && sameControl(plan.scope, scope) && plan.toolVersion === (tool.version ?? 1) && plan.body.manifestVersion === agent.manifest.version
        if (held && same(held) && origin.actor === 'model') return { value: { refusal: 'The person deferred generation. Nothing was submitted. Wait for new input.',
          refusalCode: 'nothing_to_do', waiting: true } }
        const identity = batchIdentity(targets)
        const available = active.filter(plan => same(plan) && plan.body.generation)
        const match = available.find(plan => batchIdentity(plan.body.targets) === identity)
        if (match) return { value: match }
        // A node may belong to more than one selected group.
        const busy = new Set(active.filter(plan => plan.status === 'committed').flatMap(plan =>
          plan.body.targets.flatMap(t => t.charges.map(c => c.key))))
        // A workflow group is atomic. Never remove individual charges from
        // its terms. Rebuild that projection outside the transaction instead.
        if (targets.some(t => t.charges.some(c => busy.has(c.key)) && t.charges.some(c => !busy.has(c.key)))) {
          if (!candidate.withoutRunning || narrowed) return { value: { refusal: 'The group changed during selection.', refusalCode: 'busy', waiting: true } }
          return { value: { excluded: [...busy] } }
        }
        selected = targets.filter(target => !target.charges.some(c => busy.has(c.key)))
        if (!selected.length) return { value: { refusal: 'These targets are already running.', refusalCode: 'already_running', waiting: true } }
        const remaining = batchIdentity(selected)
        const existing = available.find(plan => batchIdentity(plan.body.targets) === remaining)
        if (existing) return { value: existing }
        // Preserve a person's pending selection when a late model reply describes a different batch.
        const keys = new Set(selected.flatMap(t => t.charges.map(c => c.key)))
        for (const pending of available.filter(plan => plan.status === 'proposed')) {
          if (!pending.body.targets.some(t => t.charges.some(c => keys.has(c.key)))) continue
          if (replaces || origin.actor === 'model' && pending.body.origin === 'person') return { value: pending }
          await this.dismiss(pending, 'plan_changed', tx, new Date(nowIso(this.deps)))
        }
      }
      const charges = selected.flatMap(item => item.charges)
      const credits = total(selected)
      const increase = increaseFor(live, objective, credits)
      const overBudgetBy = Math.max(increase.session, increase.objective)
      const needsApproval = Boolean(tool.generation) || origin.actor === 'model' && (overBudgetBy > 0 || decideCall({
        autonomy: live.autonomy, sideEffect: tool.sideEffect, granted: live.granted.some(name => tool.name === name || tool.formerNames?.includes(name)),
        budget: { spent: 0, reserved: 0 }, estimate: credits,
      }).action === 'approve')
      const gateId = needsApproval ? newId('agent_gate') : undefined
      const generation = tool.generation && gateId ? { ...generationScope(tool.generation, selected, args), gateId,
        ...(replaces ? { change: generationChange(replaces, selected) } : {}) } : undefined
      const trimmed = selected.length !== targets.length
      const now = new Date(nowIso(this.deps))
      const plan: ExecutionPlan = {
        id: newId('execution'), accountId: session.accountId, sessionId: session.id, actor, requestKey, callId,
        tool: tool.name, toolVersion: tool.version ?? 1, inputHash: digest(args), status: 'proposed', planHash: '', scope,
        createdAt: now, expiresAt: new Date(now.getTime() + PROPOSAL_MS),
        confirmationRequired: needsApproval || origin.actor === 'person' && tool.sideEffect === 'spend',
        quote: { pricing: priceType(charges), credits, overBudgetBy, increases: increase, units: unitsOf(charges),
          automatic: selected.filter(item => item.automatic).length, total: selected.length },
        body: { format: 1, args, increase, origin: origin.actor, pack: pack?.key ?? '', manifestVersion: agent.manifest.version,
          ...(gateId ? { gateId } : {}), ...(run ? { runId: run } : {}),
          ...(origin.actor === 'model' && origin.offer ? { stepId: origin.offer.stepId } : {}),
          ...(generation ? { generation } : {}),
          title: (trimmed ? candidate.title.split('×')[0]!.trim() : candidate.title).slice(0, 300),
          summary: trimmed ? (live.locale === 'zh-Hans' ? '在途任务已排除，仅提交下列项目。' : 'In-flight work excluded. Only the listed items will run.')
            : candidate.summary.slice(0, 2_000), targets: selected, timeoutMs: candidate.timeoutMs },
      }
      plan.planHash = executionHash(plan)
      await this.store.insert(plan, tx)
      if (gateId) {
        await repository.insertGate({
          id: gateId, accountId: live.accountId, sessionId: live.id, callId, kind: 'approval', planId: plan.id,
          tool: tool.name, toolVersion: plan.toolVersion, permissionRevision: live.permissionRevision,
          ...(pack ? { pack: pack.key } : {}), args, estimateCredits: credits,
          ...(objective ? { objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision } : {}),
          payload: { executionPlan: summaryOfPlan(plan), title: plan.body.title, estimate: { credits, units: plan.quote.units },
            items: selected.slice(0, 60).map(item => ({ label: item.label.slice(0, 200) })),
            ...(typeof args.basis === 'string' ? { basis: args.basis.slice(0, 600) } : {}), overBudgetBy },
        }, tx)
        if (objective) await repository.incrementObjectiveMetrics(objective.id, { approvalRequestedCount: 1 }, tx)
      }
      return { value: plan, ...(gateId ? { patch: { lastActivityAt: now.toISOString() } } : {}) }
    })
    if (!locked) throw issue('control_changed')
    if ('excluded' in locked.value) {
      const rest = await candidate.withoutRunning!(locked.value.excluded)
      return this.quote(request, origin, rest)
    }
    if (origin.actor === 'person' && ('refusal' in locked.value ? locked.value.gateId : locked.value.body.gateId)) {
      this.deps.transcript.signal(addressOf(session), 'gate')
    }
    return locked.value
  }

  private async dismiss(plan: ExecutionPlan, reason: ExecutionIssue, tx: Tx, now: Date) {
    if (await this.store.dismiss(plan.id, reason === 'plan_expired' ? 'expired' : 'superseded', reason, now, tx)) {
      if (plan.body.gateId) await this.deps.repository.resolveGate(plan.body.gateId, { status: 'superseded', timestamp: now.toISOString() }, tx)
      await this.deps.repository.appendItems({ id: plan.sessionId, accountId: plan.accountId },
        [{ kind: 'notice', refId: `plan:${plan.id}:expired`, payload: { text: `${plan.tool}: ${issue(reason).message}`, reason } }], tx)
    }
  }

  async expire(plan: ExecutionPlan) {
    await this.deps.repository.lockSession(plan.sessionId, async (_current, tx) => {
      const now = new Date(nowIso(this.deps))
      if (!plan.body.generation && plan.expiresAt <= now) await this.dismiss(plan, 'plan_expired', tx, now)
      return { value: undefined }
    })
  }

  async reject(gate: GateRecord, userId: string, note?: string) {
    if (!gate.planId) throw issue('plan_required')
    await this.deps.repository.lockSession(gate.sessionId, async (session, tx) => {
      const now = new Date(nowIso(this.deps))
      const defer = Boolean(gate.payload.executionPlan?.generation)
      const dismissed = await this.store.dismiss(gate.planId!, 'rejected', defer ? 'deferred' : 'rejected', now, tx)
      if (!dismissed || dismissed.sessionId !== session.id || dismissed.body.gateId !== gate.id) throw issue('request_conflict')
      const resolved = await this.deps.repository.resolveGate(gate.id, { status: 'rejected', userId,
        resolution: note ? { note } : {}, timestamp: now.toISOString() }, tx)
      if (!resolved) throw issue('request_conflict')
      if (gate.objectiveId) await this.deps.repository.incrementObjectiveMetrics(gate.objectiveId, {
        approvalRejectedCount: 1, personWaitMs: Math.max(0, now.getTime() - Date.parse(gate.createdAt)),
      }, tx)
      await this.deps.repository.appendItems(session, [{ kind: 'notice', refId: `gate:${gate.id}`, payload: {
        text: defer ? `The person deferred this batch of ${gate.tool}. Nothing was submitted. Wait for new input.` : `The person declined ${gate.tool}${note ? `: ${note}` : ''}. Do not repeat it unchanged.`,
      } }], tx)
      return { value: undefined, ...(defer && session.workMode === 'task' && !session.paused && !(await this.deps.repository.listOpenGates(session.id, tx)).length
        && !(await this.deps.repository.listRunningJobs(session.id, tx)).length
        ? { patch: { workStatus: 'waiting_user' as const, workStopReason: 'generation_deferred', wakePending: false, checkAt: null } } : {}) }
    })
  }

  /** T1. All callers hold the same lock from the authority check through the reservation. */
  private commitDecision(request: Request, proposed: ExecutionPlan, approval?: Approval) {
    return measureExecution(this.deps.observe, {
      phase: 'submit', entry: approval ? 'approval' : proposed.body.origin, tool: proposed.tool, version: proposed.toolVersion,
    }, () => this.submit(request, proposed, approval))
  }

  private async submit(request: Request, proposed: ExecutionPlan, approval?: Approval): Promise<DispatchResult> {
    const { session, entry, callId, args } = request
    const repository = this.deps.repository
    verify(proposed, request)
    if (proposed.status === 'expired') throw issue('plan_expired')
    const origin = proposed.body.origin
    const source = approval ? 'approval' : origin === 'person' ? 'panel' : 'automatic'
    if (Boolean(approval) !== Boolean(proposed.body.gateId)
      || approval && (proposed.body.gateId !== approval.gate.id || approval.gate.planId !== proposed.id)) throw issue('request_conflict')
    const replay = async (plan: ExecutionPlan): Promise<DispatchResult> => {
      if (plan.decision?.source !== source || approval && (plan.decision.userId !== approval.userId || plan.decision.grant !== approval.grant)) {
        throw issue('request_conflict')
      }
      return this.receipt(plan, await repository.findToolCall(plan.sessionId, callId))
    }
    if (proposed.status === 'committed') return replay(proposed)
    if (entry.tool.generation && (!proposed.body.generation || !approval)) throw issue('plan_required')
    if (proposed.status !== 'proposed') throw issue('plan_changed')
    let invalid: ExecutionIssue | undefined
    let prepared: ExecutionCandidate | undefined
    let reviews: ReturnType<typeof reviewInputs> = []
    let facts: PackFacts | undefined
    if (!proposed.body.generation && proposed.expiresAt.getTime() <= (this.deps.now ?? Date.now)()) invalid = 'plan_expired'
    else if (proposed.planHash !== executionHash(proposed)) invalid = 'plan_changed'
    else {
      try {
        const reads = readPhase(session)
        if (entry.pack && (entry.tool.waitsForObservations || entry.tool.reviewInputs?.length && session.autonomy !== 'auto')) {
          facts = await this.dispatcher.packFacts(session, entry.pack, reads)
          reviews = reviewInputs(session.autonomy, entry.tool, entry.pack, facts)
        }
        prepared = await this.prepare(request, proposed, reads)
        assertCandidate(proposed.body.targets, prepared)
      } catch (error) {
        if (!(error instanceof ExecutionRefusal)) throw error
        invalid = error.code
      }
    }
    type CommitResult = { plan: ExecutionPlan; repeated: boolean } | { failure: ExecutionIssue }
    const result = await repository.lockSession<CommitResult>(session.id, async (live, tx) => {
      const objective = live.activeObjectiveId ? openObjective(await repository.findObjective(live.activeObjectiveId, tx)) : undefined
      const plan = await this.store.find(live.id, proposed.id, tx)
      if (!plan || plan.planHash !== proposed.planHash) throw issue('request_conflict')
      if (plan.status === 'committed') return { value: { plan, repeated: true } }
      if (plan.status !== 'proposed') throw issue(plan.status === 'expired' ? 'plan_expired' : 'plan_changed')
      const now = new Date(nowIso(this.deps))
      const timestamp = now.toISOString()
      const fail = async (failure: ExecutionIssue) => {
        await this.dismiss(plan, failure, tx, now)
        return { value: { failure }, patch: { lastActivityAt: timestamp } }
      }
      if (invalid === 'price_unavailable' && plan.body.generation) throw issue(invalid)
      if (invalid) return fail(invalid)
      if (!plan.body.generation && plan.expiresAt <= now) return fail('plan_expired')
      const agent = this.deps.catalog.get(live.agentKey)
      const tool = agent && this.dispatcher.find(agent, plan.tool)?.tool
      if (!current(live, objective, plan.scope, source === 'automatic' ? plan.body.runId : undefined)
        || !agent || !tool?.planned || agent.manifest.version !== plan.body.manifestVersion || (tool.version ?? 1) !== plan.toolVersion
        || (origin === 'model' ? tool.personOnly : !tool.direct) || tool.when && !tool.when(live.settings ?? {})) return fail('control_changed')
      if (this.deps.executionMode?.(session.accountId, tool.name) === 'suspended') return fail('execution_unavailable')
      if ((await repository.listUnknownToolCalls(live.id, tx)).length) return fail('receipt_pending')
      if (entry.pack && reviews.length && pendingReview(reviews, await repository.latestReviews(live.id, entry.pack.key, tx))) return fail('plan_changed')
      if (await this.dispatcher.blocked(live, entry, tool.name, args, { tx, facts, scope: plan.scope })) return fail('busy')
      if (source === 'automatic' && decideCall({ sideEffect: tool.sideEffect, autonomy: live.autonomy,
        granted: live.granted.some(name => tool.name === name || tool.formerNames?.includes(name)),
        budget: { spent: 0, reserved: 0 }, estimate: plan.quote.credits ?? 0 }).action !== 'run') return fail('control_changed')
      // Keep the authenticated upper bound for replay, but reserve at the current
      // price and never let admission recovery go above that lower reservation.
      const observed = prepared!.targets.map(item => item.terms)
      const credits = total(observed)
      const original = new Map(plan.body.targets.flatMap(item => item.charges.map(charge => [charge.key, charge.credits] as const)))
      const reducedCredits = observed.flatMap(item => item.charges.flatMap(({ key, credits }) =>
        micro(credits) < micro(original.get(key)!) ? [{ key, credits }] : []))
      const increase = increaseFor(live, objective, credits)
      if (increase.session > 0 || increase.objective > 0) throw issue('budget_exceeded')
      const decision: Decision = { timestamp, source, increase,
        ...(reducedCredits.length ? { reducedCredits } : {}),
        ...(approval ? { userId: approval.userId, grant: approval.grant } : origin === 'person' ? { userId: live.userId } : {}) }
      if (approval) {
        const gate = await repository.findGate(live.id, approval.gate.id, tx)
        if (!gate || gate.status !== 'open' || gate.planId !== plan.id || gate.callId !== callId
          || gate.payload.executionPlan?.planHash !== plan.planHash) return fail('control_changed')
        const resolved = await repository.resolveGate(gate.id, { status: 'approved', timestamp, userId: approval.userId,
          resolution: { granted: approval.grant } }, tx)
        if (!resolved) throw issue('request_conflict')
        if (objective) await repository.incrementObjectiveMetrics(objective.id, {
          approvalAcceptedCount: 1, personWaitMs: Math.max(0, now.getTime() - Date.parse(gate.createdAt)),
        }, tx)
      }
      await repository.updateSession(live.id, { lastActivityAt: timestamp,
        ...(approval?.grant && !tool.generation && !live.granted.includes(tool.name) ? { granted: [...live.granted, tool.name] } : {}),
      }, tx)
      const intent = await repository.recordToolIntent({
        id: newId('agent_tool_call'), sessionId: live.id, name: tool.name, toolVersion: plan.toolVersion, actor: plan.actor,
        ...(objective ? { objectiveId: objective.id, controlRevision: objective.controlRevision } : {}),
        objectiveRevision: objective?.revision ?? 1, permissionRevision: live.permissionRevision,
        args, argsHash: plan.inputHash, callId, planId: plan.id, decision, idempotencyKey: `${live.id}:${callId}`,
        timestamp, reservedAt: timestamp, estimateCredits: credits,
      }, tx)
      if (!intent.created) throw issue('request_conflict')
      if (credits > 0 && !await repository.reserveCredits({ sessionId: live.id, ...(objective ? { objectiveId: objective.id } : {}), amount: credits }, tx)) {
        throw issue('budget_exceeded')
      }
      const saved = await this.store.commit(plan, decision, tx)
      await repository.appendItems(live, [{ kind: 'notice', refId: `plan:${plan.id}:decision`, payload: {
        text: `${source === 'automatic' ? 'The current policy authorized' : 'The person approved'} ${tool.name} for ${plan.quote.total} targets${credits > 0 ? `, up to ${credits} platform credits` : ''}. Submission is pending.`,
        reason: origin === 'person' ? 'direct_action' : 'execution_decision', planId: plan.id, callId,
      } }], tx)
      return { value: { plan: saved, repeated: false }, ...(live.workStopReason === 'generation_deferred' && plan.body.generation
        ? { patch: { workStopReason: null, workStatus: 'waiting_jobs' as const } } : {}) }
    })
    if (!result) throw issue('control_changed')
    if ('failure' in result.value) {
      // Only the request that retired this exact card can offer a replacement. Re-read
      // the dependencies and keep the old scope as a fence against new user input.
      if (result.value.failure === 'plan_changed' && proposed.body.generation && approval && entry.tool.direct) {
        const requestKey = 'refresh_' + proposed.id
        await this.propose({ ...request, session: result.session, callId: directId(session.id, requestKey) },
          { actor: 'person', userId: approval.userId, requestKey, replaces: proposed }).catch(error => {
          if (!(error instanceof ExecutionRefusal)) this.deps.logger?.warn({ error, planId: proposed.id }, 'Generation review refresh failed.')
        })
      }
      this.deps.transcript.signal(addressOf(session), 'gate')
      throw issue(result.value.failure)
    }
    if (result.value.repeated) return replay(result.value.plan)
    const saved = result.value.plan
    try {
      await this.admissions.drive(saved, prepared)
    } catch (error) {
      // T1 owns the intent and budget. A worker fault is never a refusal to accept it.
      this.deps.logger?.warn({ planId: saved.id, error }, 'Committed plan awaits admission recovery.')
    }
    const outcome = this.receipt(saved, await repository.findToolCall(saved.sessionId, callId))
    this.deps.transcript.signal(addressOf(session), 'job')
    return outcome
  }

  private receipt(plan: ExecutionPlan, call?: ToolCallRecord): DispatchResult {
    if (call && (call.planId !== plan.id || call.argsHash !== plan.inputHash || call.actor !== plan.actor || call.name !== plan.tool)) {
      throw issue('request_conflict')
    }
    const payload = (call?.result as ToolResultPayload | undefined) ?? {
      callId: plan.callId, name: plan.tool, status: 'pending', summary: 'The submission was accepted. The final receipt is pending.',
      code: 'receipt_pending' as const,
    }
    return { payload, cards: payload.jobId ? [{ namespace: 'agent', kind: 'job', id: payload.jobId, label: plan.body.title }] : [],
      suspends: ['started', 'pending', 'unknown_outcome'].includes(payload.status) }
  }

  async model(request: Request, expected?: { runId: string; offer?: StepOffer }): Promise<DispatchResult> {
    try {
      if (!expected?.offer) throw issue('control_changed')
      const plan = await this.propose(request, { actor: 'model', ...expected })
      if ('refusal' in plan) return this.dispatcher.deferred({ id: request.callId, name: request.entry.tool.name },
        { summary: plan.refusal, code: plan.refusalCode, ...(plan.assess ? { assess: true } : {}),
          ...(plan.gateId ? { gateId: plan.gateId } : {}), ...(plan.waiting ? { waiting: true } : {}) })
      if (plan.status === 'committed') {
        const prior = this.receipt(plan, await this.deps.repository.findToolCall(plan.sessionId, plan.callId))
        return { ...prior, payload: { ...prior.payload, callId: request.callId } }
      }
      if (plan.status !== 'proposed') throw issue('plan_changed')
      if (plan.body.gateId) return {
        payload: { callId: request.callId, name: plan.tool, status: 'awaiting_approval', gateId: plan.body.gateId,
          summary: `Waiting for the person to confirm this batch. Nothing has been submitted. ${plan.body.summary}`,
          data: { planId: plan.id, ...(plan.body.generation ? { generation: plan.body.generation } : {}), ...(plan.quote.credits ? { platformCredits: plan.quote.credits } : {}) } },
        cards: [{ namespace: 'agent', kind: 'gate', id: plan.body.gateId, label: plan.body.title }], suspends: true,
      }
      return await this.commitDecision(request, plan)
    } catch (error) {
      if (!(error instanceof ExecutionRefusal)) throw error
      if (error.code === 'already_running') return { payload: { callId: request.callId, name: request.entry.tool.name,
        status: 'waiting_dependency', code: error.code, summary: error.message }, cards: [], suspends: true }
      return { payload: { callId: request.callId, name: request.entry.tool.name, status: 'error',
        code: error.code, summary: error.message }, cards: [], suspends: false }
    }
  }

  /** Opening a panel may inspect existing, eligible material without creating a decision. */
  async preview(request: Request) {
    const { tool } = request.entry
    if (!tool.generation || !tool.planned) throw issue('plan_required')
    if (this.deps.executionMode && this.deps.executionMode(request.session.accountId, tool.name) !== 'active') throw issue('execution_unavailable')
    const candidate = await this.prepare(request, undefined, readPhase(request.session))
    const targets = candidate.targets.filter(t => !t.skip).map(t => t.terms)
    if (!targets.length) throw issue('nothing_to_do')
    const scope = generationScope(tool.generation, targets, request.args)
    return { ...scope, summary: candidate.summary.slice(0, 2_000), ...(scope.platformItems ? { credits: total(targets) } : {}) }
  }

  async estimate(request: Request, requestKey: string, expected?: AgentControlVersion): Promise<AgentExecutionSummary | Blocked> {
    const plan = await this.propose(request, { actor: 'person', requestKey, userId: request.session.userId, ...(expected ? { expected } : {}) })
    if ('refusal' in plan) {
      const { entry: { pack, tool }, session } = request
      const gateId = plan.gateId
      if (gateId && expected && plan.refusalCode === 'review_required' && pack && tool.generation) {
        // The person already selected what to render. Only the last prerequisite
        // may lead to showing that selection, and never to submitting it.
        const repository = this.deps.repository
        await repository.lockSession(session.id, async (current, tx) => {
          const gate = await repository.findGate(current.id, gateId, tx)
          const stored = current.workspaces[pack.key]
          if (!stored || current.paused || current.pendingUserTurn || current.activeRun?.interruptedBy ||
            !gate || gate.status !== 'open' || gate.kind !== 'review' || gate.pack !== pack.key ||
            gateKey(gate) !== tool.reviewInputs?.at(-1)) return { value: undefined }
          const objective = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId, tx) : undefined
          if (!sameControl(controlVersion(current, objective), expected)) return { value: undefined }
          const generationSelection: GenerationSelection = { gateId, workspace: digest(stored.ref),
            tool: tool.name, version: tool.version ?? 1, args: request.args, key: requestKey, expected }
          return { value: undefined, patch: { workspaces: { ...current.workspaces, [pack.key]: { ...stored, generationSelection } } } }
        })
      }
      return plan
    }
    if (!plan.body.generation && plan.status === 'proposed' && plan.expiresAt.getTime() <= (this.deps.now ?? Date.now)()) {
      await this.expire(plan)
      throw issue('plan_expired')
    }
    return summaryOfPlan(plan, await this.store.rows(plan.id))
  }

  /** Re-evaluate the selected scope after a person reviewed the work. This path only opens a gate. */
  async showSelection(sessionId: string, selection: GenerationSelection) {
    const session = await this.deps.repository.findSessionById(sessionId)
    const agent = session && this.deps.catalog.get(session.agentKey)
    if (!agent || !session || session.paused || session.pendingUserTurn || session.activeRun?.interruptedBy) return
    const found = this.dispatcher.direct(session, agent, selection.tool, selection.args)
    if (!('entry' in found) || !found.entry.pack || !found.entry.tool.generation ||
        (found.entry.tool.version ?? 1) !== selection.version ||
        digest(session.workspaces[found.entry.pack.key]?.ref) !== selection.workspace) return
    await this.propose({ session, agent, ...found, callId: directId(session.id, selection.key) },
      { actor: 'person', requestKey: selection.key, expected: selection.expected, userId: session.userId })
  }

  async direct(request: Request, key: string, ref?: AgentPlanRef, generationGateId?: string): Promise<DispatchResult> {
    const plan = requireReference(await this.store.byRequest(request.session.id, `person:${request.session.userId}`, key), ref)
    if (request.entry.tool.generation && plan.body.generation) {
      if (!generationGateId || generationGateId !== plan.body.generation.gateId) throw issue('plan_required')
      const gate = await this.deps.repository.findGate(request.session.id, generationGateId)
      if (!gate) throw issue('plan_required')
      return this.commitDecision(request, plan, { userId: request.session.userId, gate, grant: false })
    }
    return this.commitDecision(request, plan)
  }

  async approve(session: SessionRecord, agent: ResolvedAgent, approval: Approval, ref?: AgentPlanRef): Promise<DispatchResult> {
    const { gate } = approval
    const plan = requireReference(gate.planId ? await this.store.find(session.id, gate.planId) : undefined, ref)
    const entry = this.dispatcher.find(agent, plan.tool)
    if (!entry || !gate.args || !gate.callId || gate.tool !== plan.tool) throw issue('plan_changed')
    return this.commitDecision({ session, agent, entry, args: gate.args, callId: gate.callId }, plan, entry.tool.generation ? { ...approval, grant: false } : approval)
  }

  async advance() {
    const store = this.deps.repository.execution
    if (!store) return
    await this.admissions.cancelRequested()
    for (const item of await store.due(new Date(nowIso(this.deps)), 30)) {
      try {
        const plan = await store.find(item.sessionId, item.id)
        if (plan?.status === 'proposed') await this.expire(plan)
        else if (plan?.status === 'committed') await this.admissions.drive(plan)
      } catch (error) {
        this.deps.logger?.warn({ planId: item.id, error }, 'Pending execution will be retried after its lease expires.')
      }
    }
  }
}
