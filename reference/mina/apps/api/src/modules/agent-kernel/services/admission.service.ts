import type { MinaDbTransaction as Tx } from '../../../db/client'
import type { ExecutionRow } from '../execution-store'
import type { JobRecord, SessionRecord, ToolCallRecord } from '../agent-kernel.repository'
import { measureExecution } from '../execution-observations'
import { actionScope, sameControl } from '../domain/authority'
import { amount, assertCandidate, effectiveTarget, executionHash, micro, type ExecutionPlan } from '../domain/execution-plan'
import { ExecutionRefusal, type Admission, type ExecutionCandidate, type PreparedTarget } from '../public/execution'
import type { Dispatcher } from './dispatcher'
import { addressOf, newId, nowIso, type KernelDeps } from './kernel-deps'

/** T2 only admits durable, queryable local work. Provider traffic happens after commit. */
export class AdmissionService {
  onJob?: (job: JobRecord) => Promise<void>

  constructor(private readonly deps: KernelDeps, private readonly dispatcher: Dispatcher) {}
  private get store() { return this.deps.repository.execution! }
  private now() { return new Date(nowIso(this.deps)) }

  private async owner(session: SessionRecord, id: string, token: string, tx: Tx) {
    const plan = await this.store.find(session.id, id, tx)
    if (!plan || plan.leaseToken !== token || !plan.leaseUntil || plan.leaseUntil <= this.now() || plan.sealedAt) return undefined
    return plan
  }

  private async allowed(session: SessionRecord, plan: ExecutionPlan, tx: Tx): Promise<boolean> {
    const agent = this.deps.catalog.get(session.agentKey)
    const tool = agent && this.dispatcher.find(agent, plan.tool)?.tool
    const objective = session.activeObjectiveId ? await this.deps.repository.findObjective(session.activeObjectiveId, tx) : undefined
    return Boolean(!plan.reason && !session.deletedAt && !session.paused && session.accountId === plan.accountId
      && sameControl(actionScope(session, objective), plan.scope)
      && (!plan.scope.objectiveId || objective && ['active', 'waiting'].includes(objective.status))
      && agent?.manifest.version === plan.body.manifestVersion && tool?.planned && (tool.version ?? 1) === plan.toolVersion
      && (!tool.when || tool.when(session.settings ?? {})) && (plan.body.origin === 'model' ? !tool.personOnly : tool.direct)
      && this.deps.executionMode?.(plan.accountId, plan.tool) !== 'suspended')
  }

  private async candidate(session: SessionRecord, plan: ExecutionPlan, row: ExecutionRow) {
    const agent = this.deps.catalog.get(session.agentKey)
    const entry = agent && this.dispatcher.find(agent, plan.tool)
    if (!agent || !entry?.tool.planned || (entry.tool.version ?? 1) !== plan.toolVersion) {
      throw new ExecutionRefusal('plan_changed', 'The original handler is unavailable.')
    }
    const context = this.dispatcher.context(session, agent, entry, plan.callId)
    const fixed = [effectiveTarget(plan.body.targets[row.ordinal]!, plan.decision)]
    const candidate = await entry.tool.planned.prepare(context, plan.body.args, fixed)
    assertCandidate(fixed, candidate)
    return candidate.targets[0]!
  }

  async cancelRequested(sessionId?: string) {
    if (!this.deps.repository.execution) return
    for (const row of await this.store.claimCancellations(this.now(), sessionId)) {
      try {
        const session = await this.deps.repository.findSessionById(row.sessionId, undefined, 'settlement')
        const { agent, entry } = session && this.dispatcher.settlement(session, row.tool, row.toolVersion) || {}
        if (!session || !agent || !entry?.tool.cancel || !row.callId || !row.kind || !row.refId || row.toolVersion !== (entry.tool.version ?? 1)) {
          this.deps.logger?.error({ planId: row.planId, ordinal: row.ordinal, version: row.toolVersion }, 'No matching cancellation handler.')
          continue
        }
        await entry.tool.cancel(this.dispatcher.context(session, agent, entry, row.callId), row.body.args, [{ kind: row.kind, refId: row.refId }])
        await this.store.cancellationSent(row, this.now())
      } catch (error) {
        this.deps.logger?.warn({ planId: row.planId, ordinal: row.ordinal, attempt: row.attempt, error }, 'Cancellation needs another attempt.')
      }
    }
  }

  drive(input: ExecutionPlan, batch?: ExecutionCandidate) {
    return measureExecution(this.deps.observe, {
      phase: batch ? 'admission' : 'recovery', entry: input.body.origin, tool: input.tool, version: input.toolVersion,
    }, () => this.admit(input, batch))
  }

  private async admit(input: ExecutionPlan, batch?: ExecutionCandidate) {
    const { repository } = this.deps
    const token = newId('lease')
    const claimed = await repository.lockSession(input.sessionId, async (_session, tx) =>
      ({ value: await this.store.claim(input, this.now(), token, tx) }), undefined, 'settlement')
    const plan = claimed?.value
    if (!claimed || !plan) return
    if (plan.planHash !== executionHash(plan)) throw new Error('Inconsistent plan digest.')
    const rows = await this.store.rows(plan.id)
    const accepted = new Set(rows.filter(row => row.status === 'accepted' || row.status === 'skipped' && ['already_running', 'already_satisfied'].includes(row.reason ?? '')).map(row => row.targetKey))
    let stop: string | undefined = plan.reason ?? undefined
    for (const row of rows) {
      if (row.status !== 'pending') continue
      const fixed = plan.body.targets[row.ordinal]!
      let reason = stop
      if (!reason && fixed.dependsOn.some(key => !accepted.has(key))) reason = 'dependency_unavailable'
      let candidate: PreparedTarget | undefined
      try {
        if (!reason) candidate = batch?.targets[row.ordinal] ?? await this.candidate(claimed.session, plan, row)
      } catch (error) {
        if (!(error instanceof ExecutionRefusal)) throw error
        reason = stop = error.code
      }
      const submit = (prepared: PreparedTarget | undefined) => repository.lockSession<Admission | false | undefined>(plan.sessionId, async (session, tx) => {
        const live = await this.owner(session, plan.id, token, tx)
        if (!live) return { value: false }
        if (!await this.allowed(session, live, tx)) reason = stop = 'control_changed'
        if (reason || prepared?.skip || !prepared?.accept) {
          await this.store.record(plan.id, row.ordinal, {
            status: prepared?.skip && !reason ? 'skipped' : 'declined', reason: reason ?? prepared?.skip ?? 'plan_changed',
            settledAt: this.now(), spent: '0',
          }, tx)
          return { value: undefined }
        }
        const admitted = await prepared.accept(tx, row.admissionKey)
        if (!live.leaseUntil || live.leaseUntil <= this.now()) throw new Error('Admission lease expired while writing the local run.')
        await this.store.record(plan.id, row.ordinal, { status: 'accepted', kind: admitted.kind, refId: admitted.refId,
          settlement: 'pending', admittedAt: this.now() }, tx)
        return { value: admitted }
      }, undefined, 'settlement')
      let result: Awaited<ReturnType<typeof submit>>
      try { result = await submit(candidate) }
      catch (error) {
        // A fresh graph can be used only if it proves exactly the same billed inputs.
        if (!(error instanceof ExecutionRefusal)) throw error
        try {
          candidate = await this.candidate(claimed.session, plan, row)
          result = await submit(candidate)
        } catch (retry) {
          if (!(retry instanceof ExecutionRefusal)) throw retry
          reason = stop = retry.code
          result = await submit(undefined)
        }
      }
      if (!result || result.value === false) return
      if (result.value) {
        accepted.add(row.targetKey)
        await result.value.publish?.().catch(error => this.deps.logger?.warn({ error, planId: plan.id }, 'Run persisted before notification failed.'))
      } else if (candidate?.skip === 'already_running' || candidate?.skip === 'already_satisfied') accepted.add(row.targetKey)
    }
    await this.seal(plan, token)
  }

  private async seal(plan: ExecutionPlan, token: string) {
    const repository = this.deps.repository
    const result = await repository.lockSession<JobRecord | undefined>(plan.sessionId, async (session, tx) => {
      if (!await this.owner(session, plan.id, token, tx)) return { value: undefined }
      const rows = await this.store.rows(plan.id, tx)
      if (rows.some(row => row.status === 'pending')) throw new Error('Cannot seal unfinished admissions.')
      const accepted = rows.filter(row => row.status === 'accepted')
      const reserved = (list: ExecutionRow[]) => amount(list.reduce((sum, row) => sum + micro(Number(row.reserved)), 0))
      const released = reserved(rows.filter(row => row.status !== 'accepted'))
      const timestamp = nowIso(this.deps)
      const { callId, tool: name, body } = plan
      const job = accepted.length ? (await repository.insertJob({
        id: newId('agent_job'), sessionId: session.id, accountId: session.accountId, callId, pack: body.pack,
        tool: name, args: body.args, title: body.title, totalTargets: accepted.length, deadlineAt: new Date(Date.parse(timestamp) + body.timeoutMs).toISOString(),
        estimateCredits: reserved(accepted),
      }, accepted.map(row => ({ kind: row.kind!, refId: row.refId! })), tx)).job : undefined
      const summary = `${accepted.length} of ${rows.length} targets accepted. ${body.summary}`
      const payload = { name, callId, summary, ...(job ? { jobId: job.id, status: 'started' }
        : { status: 'error', code: rows.some(row => row.reason === 'control_changed') ? 'control_changed' : 'nothing_to_do' }) }
      const settled = await repository.settleToolCall(session.id, callId, { timestamp, workerId: token,
        status: job ? 'succeeded' : 'cancelled', result: payload, receipt: { planId: plan.id, accepted: accepted.length },
        ...(released ? { creditSettlement: { ...(plan.scope.objectiveId ? { objectiveId: plan.scope.objectiveId } : {}),
          reserved: released, spent: 0 } } : {}),
      }, tx)
      if (!settled) throw new Error('Execution lease expired before sealing.')
      await this.store.seal(plan.id, token, new Date(timestamp), !job, tx)
      await repository.appendItems(session, [
        ...(body.origin === 'model' && !body.gateId ? [{ kind: 'tool_result' as const, refId: callId, payload,
          ...(body.runId ? { runId: body.runId } : {}) }] : []),
        { kind: 'notice', refId: `plan:${plan.id}:sealed`, payload: { text: `${name}: ${summary}`, callId, planId: plan.id } },
      ], tx)
      return { value: job }
    }, undefined, 'settlement')
    if (result?.value) {
      if (!result.session.deletedAt) this.deps.transcript.signal(addressOf(result.session), 'job')
      await this.onJob?.(result.value).catch(error => this.deps.logger?.warn({ error, planId: plan.id }, 'Initial job probe failed.'))
    }
  }

  /** Independent, conditional settlements. Missing receipts keep only their own reservation. */
  async account(session: SessionRecord, call: ToolCallRecord, outcomes: Array<{ kind: string; refId: string; status: string }>) {
    if (!call.planId) return true
    const { agent, entry } = this.dispatcher.settlement(session, call.name, call.toolVersion) ?? {}
    if (!agent || !entry?.tool.planned || (entry.tool.version ?? 1) !== call.toolVersion) {
      this.deps.logger?.error({ planId: call.planId, tool: call.name, version: call.toolVersion }, 'No matching settlement handler.')
      return false
    }
    const context = this.dispatcher.context(session, agent, entry, call.callId)
    const rows = await this.store.rows(call.planId)
    const unsettled = rows.filter(row => row.status === 'accepted' && row.spent === null)
    const resolved = await Promise.all(unsettled.map(async row => {
      const outcome = outcomes.find(item => item.kind === row.kind && item.refId === row.refId)
      if (!outcome || outcome.status === 'pending') return
      const receipt = await entry.tool.planned!.receipt(context, outcome).catch(() => undefined)
      if (!receipt || !Number.isFinite(receipt.spent) || receipt.spent < 0 || micro(receipt.spent) > micro(Number(row.reserved))) return
      return { row, receipt, status: outcome.status === 'succeeded' ? 'succeeded' as const :
        outcome.status === 'cancelled' ? 'cancelled' as const : 'failed' as const }
    }))
    const result = await this.deps.repository.lockSession(session.id, async (_live, tx) => {
      for (const found of resolved) {
        if (!found) continue
        const { row, receipt, status } = found
        if (!await this.store.settle(row, { settlement: status, spent: receipt.spent.toFixed(6),
          settledAt: this.now(), receipt: receipt.evidence }, tx)) continue
        await this.deps.repository.settleCredits({ sessionId: session.id, ...(call.objectiveId ? { objectiveId: call.objectiveId } : {}),
          reserved: Number(row.reserved), spent: receipt.spent }, tx)
      }
      const remaining = (await this.store.rows(call.planId!, tx)).some(row => row.spent === null)
      if (!remaining) await this.store.close(call.planId!, this.now(), tx)
      return { value: !remaining }
    }, undefined, 'settlement')
    return result?.value === true
  }
}
