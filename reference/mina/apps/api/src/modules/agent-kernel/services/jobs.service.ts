import type { JobRecord, SessionRecord } from '../agent-kernel.repository'
import { actionScope, sameControl } from '../domain/authority'
import { relevantJob, reviewDiff, type ReviewBatch } from '../domain/review-batch'
import { observationPendingLocked, observedRefs, recordObservation, sameObservationScope } from '../domain/observations'
import { digest } from '../public/execution-identity'
import { gateKey, reviewKey, sameReview } from '../domain/reviews'
import { reviewsCheckpoint } from '../domain/policy'
import { deriveSessionStatus } from '../domain/session-status'
import { readResultNote, shapeResult } from '../domain/tokens'
import type { JobOutcome, JobResult, JobTargetStatus, PackFacts } from '../public/capability'
import { agentCard, artifactCards, type DispatchCard, type Dispatcher } from './dispatcher'
import { addressOf, kernelLimits, nowIso, recordObjectiveMetrics, refOf, type KernelDeps } from './kernel-deps'
import type { WakeService } from './wake.service'
import type { TurnsService } from './turns.service'

const CHECK_INTERVAL_MS = 30_000
const DAY_MS = 86_400_000

/**
 * Background work (docs/design/agent-plaza/02 §6). Events about platform entities settle a job's
 * targets as they happen; the scheduler asks the entities directly for whatever an event missed.
 * A finished job is read once, recorded as a notice for the model, and wakes the session when
 * nothing else is running or something failed.
 */
export class JobsService {
  constructor(private readonly deps: KernelDeps, private readonly dispatcher: Dispatcher, private readonly wake: WakeService, private readonly turns?: TurnsService) {
    dispatcher.plans.admissions.onJob = job => this.probe(job, (deps.now ?? Date.now)())
  }

  private async handler(session: SessionRecord, job: JobRecord) {
    const ledger = await this.deps.repository.findToolCall(session.id, job.callId)
    return { ledger, ...this.dispatcher.settlement(session, job.tool, ledger?.toolVersion) }
  }

  /** An entity some job may wait on reached its end. Unknown entities are ignored. */
  async targetSettled(kind: string, refId: string, status: Exclude<JobTargetStatus, 'pending'>): Promise<void> {
    if (status === 'failed' && await this.followSuccessor(kind, refId)) return
    const settled = await this.deps.repository.settleTarget(kind, refId, status)
    if (!settled) return
    const session = await this.deps.repository.findSessionById(settled.job.sessionId, undefined, 'settlement')
    if (session && !session.deletedAt) this.deps.transcript.signal(addressOf(session), 'job')
    if (session && !settled.allSettled) {
      const ledger = await this.deps.repository.findToolCall(session.id, settled.job.callId)
      if (ledger?.planId) await this.dispatcher.plans.admissions.account(session, ledger, [{ kind, refId, status }])
    }
    if (settled.allSettled) await this.finish(settled.job)
  }

  /**
   * A failed target its pack sends once more (a retry after a passing fault): the job waits on the
   * replacement instead of ending on the first failure. True when the job now follows it.
   */
  private async followSuccessor(kind: string, refId: string): Promise<boolean> {
    const repository = this.deps.repository
    const target = await repository.findPendingTarget(kind, refId)
    if (!target) return false
    const [job, session] = await Promise.all([repository.findJob(target.jobId), repository.findSessionById(target.sessionId)])
    const pack = job && session ? (await this.handler(session, job)).entry?.pack : undefined
    const successor = pack?.successors?.[kind]
    if (!session || !successor) return false
    const replacement = await successor(refId, refOf(session)).catch(error => {
      this.deps.logger?.warn({ error, kind, refId }, 'Agent job target retry failed.')
      return undefined
    })
    if (!replacement || replacement === refId || !await repository.replaceTarget(kind, refId, replacement)) return false
    this.deps.transcript.signal(addressOf(session), 'job')
    // The replacement may already have ended before the job pointed at it.
    const status = await pack.probes[kind]?.(replacement, refOf(session)).catch(() => 'pending' as const)
    if (status && status !== 'pending') await this.targetSettled(kind, replacement, status)
    return true
  }

  /** Reads what a job produced and tells the session. Safe to call twice: only one caller completes it. */
  async finish(job: JobRecord): Promise<void> {
    const repository = this.deps.repository
    const session = await repository.findSessionById(job.sessionId, undefined, 'settlement')
    if (!session) return
    const { agent, entry, ledger } = await this.handler(session, job)
    if (ledger?.toolVersion && !entry) return
    const targets = await repository.listTargets(job.id)
    const outcome: JobOutcome = { targets: targets.map(target => ({ kind: target.kind, refId: target.refId, status: target.status === 'pending' ? 'failed' : target.status })) }
    const failed = outcome.targets.filter(target => target.status !== 'succeeded').length
    let result: JobResult = {
      status: failed === 0 ? 'succeeded' : failed === outcome.targets.length ? 'failed' : 'partial',
      summary: `${outcome.targets.length - failed} of ${outcome.targets.length} finished successfully.`,
    }
    if (!session.deletedAt && agent && entry?.tool.complete) {
      try { result = await entry.tool.complete(this.dispatcher.context(session, agent, entry, job.callId), job.args, outcome) }
      catch (error) {
        this.deps.logger?.error({ error, jobId: job.id }, 'Agent job result could not be read.')
        result = { ...result, summary: `${result.summary} Its details could not be read (${error instanceof Error ? error.message.slice(0, 300) : 'unknown error'}); read the workspace for the current state.` }
      }
    }
    if (failed && job.deadlineAt && Date.parse(job.deadlineAt) <= (this.deps.now ?? Date.now)()) {
      result = { ...result, summary: `It ran past its time limit and what was still running was stopped. ${result.summary}` }
    }
    // Only already-issued observation handles may extend a planned job.
    const spec = entry?.tool.execution
    if (ledger?.planId && result.continueWith?.targets.some(target =>
      spec?.kind !== 'external' || !spec.observations?.includes(target.kind))) {
      this.deps.logger?.error({ jobId: job.id }, 'Refused an undeclared job extension.')
      result = { status: 'partial', summary: 'The original work finished. Follow-up work needs a new execution decision.' }
    }
    if (result.continueWith?.targets.length && result.status !== 'failed') {
      const deadlineAt = new Date((this.deps.now ?? Date.now)() + (result.continueWith.timeoutMs ?? 2 * 60 * 60_000)).toISOString()
      if (await repository.extendJob(job.id, result.continueWith.targets, deadlineAt)) {
        this.deps.transcript.signal(addressOf(session), 'job')
        return
      }
    }
    // Another replica read the same first half and extended the job: its second half is still to come.
    const latest = await repository.findJob(job.id)
    if (latest?.status === 'running' && latest.settledTargets < latest.totalTargets) return
    if (ledger?.planId && !await this.dispatcher.plans.admissions.account(session, ledger, outcome.targets)) return
    const succeededShare = outcome.targets.length ? (outcome.targets.length - failed) / outcome.targets.length : 0
    const cost = result.costCredits ?? job.estimateCredits * succeededShare
    const timestamp = nowIso(this.deps)
    const key = entry && reviewKey(entry.tool)
    // Documents already carry the exact version returned by their writer. For
    // aggregate work, pin what the person can inspect when the job completes.
    const artifact = result.artifacts?.find(item => item.kind === entry?.tool.checkpoint)
    let parts: import('../public/capability').ReviewPart[] | undefined
    let facts: PackFacts | undefined
    let reviewable = true
    if (key && artifact?.version === undefined && !artifact?.hash && entry?.pack
      && !session.deletedAt && result.status !== 'failed') {
      facts = await this.dispatcher.packFacts(session, entry.pack)
      const subjects = facts?.reviewSubjects
      parts = facts?.reviewParts?.[key]
      if (subjects && Object.hasOwn(subjects, key)) {
        const subject = subjects[key]
        // An empty catalogue or an unattached render leaves nothing to approve.
        if (artifact && subject && !facts?.reviewedInputs?.includes(key)) Object.assign(artifact, subject)
        else reviewable = false
      }
    }
    const shaped = shapeResult(result.summary, result.data)
    const committed = await repository.lockSession(session.id, async (current, tx) => {
      const completed = await repository.completeJob(job.id, {
        status: result.status, timestamp,
        // The working log keeps a shaped result; the whole one stays on the job for read_result.
        result: { summary: shaped.summary, ...(result.suggestion ? { suggestion: result.suggestion } : {}), ...(shaped.data !== undefined ? { data: shaped.data } : {}), ...(result.artifacts?.length ? { artifacts: result.artifacts.slice(0, 12) } : {}), ...(shaped.full ? { full: shaped.full } : {}) },
      }, tx)
      if (!completed) return { value: false }
      // A job belongs to the objective that reserved its call, even if the person has since
      // replaced that objective. Never charge the newly active objective for old work.
      const call = await repository.findToolCall(current.id, job.callId, tx)
      if (!call?.planId) await repository.settleCredits({ sessionId: current.id, ...(call?.objectiveId ? { objectiveId: call.objectiveId } : {}), reserved: job.estimateCredits, spent: cost }, tx)
      const objective = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId, tx) : undefined
      const observed = entry ? observedRefs(entry.tool, job.args) : []
      const sameGoal = !current.deletedAt && !current.paused && (!call?.permissionRevision || call.permissionRevision === current.permissionRevision)
        && (call?.objectiveId ? objective?.id === call.objectiveId && objective.revision === call.objectiveRevision
          && (!call.controlRevision || call.controlRevision === objective.controlRevision || observed.length > 0)
          && ['active', 'waiting'].includes(objective.status) : current.workMode !== 'task')
      const cards: DispatchCard[] = artifactCards(result.artifacts)
      const lines = [`Background work finished: ${job.tool} (${job.id}) — ${result.status}. ${completed.result?.summary ?? ''}`]
      if (completed.result?.data !== undefined) lines.push(JSON.stringify(completed.result.data))
      if (shaped.full) lines.push(readResultNote(job.callId, shaped.characters))
      let openedReview = false
      const stored = current.workspaces[job.pack]
      const scope = actionScope(current, objective)
      const prior = stored?.reviewBatch
      let deferred: ReviewBatch | undefined
      let restoredBaseline = false
      let awaitingObservation = false
      if (sameGoal && entry?.pack && stored && prior && sameControl(prior.scope, scope) &&
        prior.workspace === digest(stored.ref) && relevantJob(entry.pack, prior.subject.kind, job, scope)) {
        deferred = result.reviewContinuation ? { ...prior, continuation: result.reviewContinuation } : prior
      }
      const panelWork = !current.deletedAt && !current.paused && !call?.objectiveId && call?.actor?.startsWith('person')
      if (reviewable && (sameGoal || panelWork) && agent && entry?.pack && result.status !== 'failed' && reviewsCheckpoint(current.autonomy, entry.tool.checkpoint, entry.tool.keyCheckpoint === true)) {
        const previous = key && artifact && (artifact.hash || artifact.version !== undefined)
          ? (await repository.latestReviews(current.id, entry.pack.key, tx)).find(gate => gateKey(gate) === key) : undefined
        if (previous?.status === 'approved' && artifact && sameReview(previous, artifact)) {
          lines.push(`The person already accepted this version of ${key}.`)
          if (deferred?.key === key && entry.tool.reviewAtDelivery) {
            restoredBaseline = true
            deferred = undefined
          }
        } else if (!entry.tool.generation && await observationPendingLocked(repository, current,
          { pack: entry.pack, tool: entry.tool, args: job.args, facts, review: true }, tx, scope)) {
          // The writer started first. Save its output without putting an actionable
          // card in front of a result the agent has not seen yet.
          awaitingObservation = true
          if (key && artifact && stored && (!prior || prior.key === key || !sameControl(prior.scope, scope))) {
            deferred = { key, tool: job.tool, scope, workspace: digest(stored.ref), subject: artifact, through: 0 }
          }
          lines.push(`The ${key} draft is saved. Its review is pending an observation of its inputs and your assessment of the result.`)
        } else if (entry.tool.reviewAtDelivery && (entry.tool.reviewAtDelivery === true || previous || deferred)
            && stored && key && artifact && sameGoal) {
          const baseline = stored.acceptedParts?.[key]
          const diff = baseline && parts ? reviewDiff(baseline, parts) : undefined
          const changed = new Set([...(deferred?.subject.refs ?? []), ...(artifact.refs ?? [])])
          const refs = diff?.refs.length ? diff.refs.filter(ref => !changed.size || changed.has(ref)) : [...changed]
          const affected = refs.length ? refs : diff?.refs ?? []
          const continuation = result.reviewContinuation ?? deferred?.continuation
          deferred = { key, ...(continuation ? { continuation } : {}), tool: job.tool, workspace: digest(stored.ref), scope, through: 0,
            subject: { ...artifact, ...(affected.length ? { refs: affected.slice(0, 30) } : {}) },
            ...(diff ? { changes: diff.changes } : {}) }
          lines.push(`The current ${key} draft is saved. No review has been requested for this input yet. One review covers the changes when the response ends or a dependent action needs it.`)
        } else {
          openedReview = true
          const gate = previous?.status === 'open' && artifact && sameReview(previous, artifact)
            ? previous : await this.dispatcher.openReview(current, entry.pack.key, entry.tool, result.summary, result.artifacts, tx)
          cards.push(agentCard('gate', gate.id, { label: gate.payload.title }))
          lines.push(`The person now reviews ${key} (gate ${gate.id}). Their decision, or a message from them, arrives as a notice.`)
        }
      }
      const [notice] = await repository.appendItems(current, [{ kind: 'notice', refId: `job:${job.id}`, payload: { text: lines.join('\n'), callId: job.callId } }], tx)
      let workspaces: typeof current.workspaces | undefined
      if (stored && (restoredBaseline || deferred) && notice) {
        const { reviewBatch: _prior, ...keep } = stored
        workspaces = { ...current.workspaces, [job.pack]: { ...keep,
          ...(deferred ? { reviewBatch: { ...deferred, through: notice.seq } } : {}) } }
      }
      if (stored && sameGoal && observed.length && entry?.tool.observes && notice) {
        const unreadObservation = recordObservation(stored.unreadObservation, entry.tool.observes, observed, notice.seq, scope)
        workspaces = { ...(workspaces ?? current.workspaces), [job.pack]: { ...(workspaces?.[job.pack] ?? stored), unreadObservation } }
      } else if (stored?.unreadObservation && notice && sameGoal && sameObservationScope(scope, stored.unreadObservation.scope)
        && (entry?.tool.produces.includes(stored.unreadObservation.kind)
          || entry?.tool.waitsForObservations === stored.unreadObservation.kind && !entry.tool.generation)) {
        // A response assembled before the corrective write or held draft finished
        // is too early, including in modes where the draft has no review gate.
        const { writers: _expired, ...unread } = stored.unreadObservation
        workspaces = { ...(workspaces ?? current.workspaces), [job.pack]: { ...(workspaces?.[job.pack] ?? stored),
          unreadObservation: { ...unread, through: notice.seq } } }
      }
      const [running, gates, unknown] = await Promise.all([
        repository.listRunningJobs(current.id, tx), repository.listOpenGates(current.id, tx), repository.listUnknownToolCalls(current.id, tx),
      ])
      const controlled = current.paused || current.workMode === 'task' && (!objective || !['active', 'waiting', 'reconciling'].includes(objective.status))
      const reconciling = unknown.length > 0
      // A pending decision already has a visible owner. Preserve partial results in the notice.
      const awaitingPerson = gates.length > 0
      const ready = deferred && !awaitingObservation && entry?.pack && !running.some(item => relevantJob(entry.pack!, deferred!.subject.kind, item, scope))
      const shouldWake = !controlled && !reconciling && sameGoal && !awaitingPerson && Boolean(ready || entry?.tool.notifyOnResult || !running.length || result.status !== 'succeeded')
      if (call?.objectiveId && sameGoal) await repository.incrementObjectiveMetrics(call.objectiveId, {
        progressCount: 1, ...(result.status === 'failed' || result.status === 'partial' ? { toolFailureCount: 1 } : {}),
        jobMs: Math.max(0, Date.parse(timestamp) - Date.parse(job.startedAt)), ...(openedReview && awaitingPerson && !controlled ? { reviewWakeSkippedCount: 1 } : {}) }, tx)
      if (objective && !controlled && sameGoal) await repository.updateObjective(objective.id, {
        status: reconciling ? 'reconciling' : running.length || gates.length ? 'waiting' : 'active',
        nextWakeAt: shouldWake ? timestamp : null,
        ...(!reconciling && sameGoal ? { noProgressCount: 0, lastProgressAt: timestamp } : {}),
      }, tx)
      // Persist the wake for conversation mode too. Process-local callbacks only accelerate it.
      await repository.enqueueOutbox({
        id: `agent_outbox_${job.id}`, sessionId: current.id, ...(objective ? { objectiveId: objective.id } : {}),
        eventKey: `${current.id}:job:${job.id}`, kind: shouldWake ? 'session.wake' : 'job.completed',
        payload: { cards, key: `job:${job.id}`, ...(objective ? { controlRevision: objective.controlRevision } : {}) },
      }, tx)
      return { value: true, patch: {
        ...(workspaces ? { workspaces } : {}),
        status: deriveSessionStatus({ running: Boolean(current.activeRun), paused: current.paused, openGates: gates.length, activeJobs: running.length, lastRunFailed: current.lastRunFailed }),
        ...(!controlled && sameGoal && current.workMode === 'task' ? {
          workStatus: reconciling ? 'reconciling' as const : gates.length ? 'waiting_user' as const : running.length ? 'waiting_jobs' as const : 'working' as const,
          workStopReason: reconciling ? 'unknown_outcome_reconciliation' : null,
          ...(sameGoal && !reconciling ? { noProgressCount: 0, lastProgressAt: timestamp } : {}),
        } : {}),
        wakePending: controlled || reconciling ? false : current.wakePending || shouldWake,
      } }
    }, undefined, 'settlement')
    if (!committed?.value || committed.session.deletedAt) return
    this.deps.transcript.signal(addressOf(committed.session), 'job')
    await this.consumeOutbox((this.deps.now ?? Date.now)())
  }

  /** Stops a session's running jobs at the person's request. */
  async cancelRunning(session: SessionRecord): Promise<number> {
    const repository = this.deps.repository
    const running = await repository.listRunningJobs(session.id)
    await this.dispatcher.plans.admissions.cancelRequested(session.id)
    for (const job of running) {
      const { agent, entry, ledger } = await this.handler(session, job)
      if (ledger?.planId || ledger?.toolVersion && !entry) continue
      const targets = (await repository.listTargets(job.id)).filter(target => target.status === 'pending')
      if (agent && entry?.tool.cancel && targets.length) {
        await entry.tool.cancel(this.dispatcher.context(session, agent, entry, job.callId), job.args, targets.map(target => ({ kind: target.kind, refId: target.refId })))
          .catch(error => this.deps.logger?.warn({ error, jobId: job.id }, 'Agent job cancel failed.'))
      }
      await repository.lockSession(session.id, async (current, tx) => {
        const completed = await repository.completeJob(job.id, { status: 'cancelled', timestamp: nowIso(this.deps), result: { summary: 'Cancelled by the person.' } }, tx)
        if (completed) {
          const call = await repository.findToolCall(current.id, job.callId, tx)
          await repository.settleCredits({ sessionId: current.id, ...(call?.objectiveId ? { objectiveId: call.objectiveId } : {}), reserved: job.estimateCredits, spent: 0 }, tx)
        }
        return { value: undefined }
      }, undefined, 'settlement')
    }
    return running.length
  }

  /** Scheduler phase: catches missed events, enforces deadlines, retries deferred wakes, removes expired sessions. */
  async advance(): Promise<void> {
    const repository = this.deps.repository
    const now = (this.deps.now ?? Date.now)()
    await this.dispatcher.plans.advance()
    await this.deps.modelBudget?.markStaleUnknown?.({ before: new Date(now), limit: 100 }).catch(error =>
      this.deps.logger?.warn({ error }, 'Stale agent model call reservations could not be reconciled.'))
    await this.deps.modelBudget?.reconcileSettledTraces?.({ limit: 100 }).catch(error =>
      this.deps.logger?.warn({ error }, 'Completed model usage traces could not settle objective budgets.'))
    await this.consumeOutbox(now)
    for (const session of await repository.listSessionsNeedingRunRecovery(new Date(now).toISOString(), 20)) {
      const recovered = await this.wake.recover(session.id).catch(error => {
        this.deps.logger?.error({ error, sessionId: session.id }, 'Agent chat run recovery failed.')
        return undefined
      })
      if (recovered && this.turns) await this.turns.settle({ threadId: session.threadId, runId: recovered.runId, status: recovered.status,
        ...(recovered.errorCode ? { errorCode: recovered.errorCode } : {}),
        ...(typeof recovered.errorParams?.reason === 'string' ? { errorReason: recovered.errorParams.reason } : {}) })
    }
    const timestamp = new Date(now).toISOString()
    const intentStaleBefore = new Date(now - 120_000).toISOString()
    const stale = await repository.listStaleToolCalls(timestamp, intentStaleBefore, 20)
    for (const call of stale) {
      const session = await repository.findSessionById(call.sessionId, undefined, 'settlement')
      if (!session) continue
      const alreadyUnknown = call.status === 'unknown_outcome'
      const fenced = alreadyUnknown ? call : await repository.markToolCallUnknown(session.id, call.callId, { timestamp, intentStaleBefore })
      if (!fenced) continue
      const { agent, entry } = this.dispatcher.settlement(session, call.name, call.toolVersion) ?? {}
      const reconciled = agent ? await this.dispatcher.reconcileUnknown(session, agent, { callId: call.callId, name: call.name, args: call.args }) : undefined
      if (reconciled) {
        const recovered = reconciled.result
        let payload: { callId: string; name: string; status: 'ok' | 'started' | 'error'; summary: string; jobId?: string; data?: unknown }
        if (reconciled.status === 'succeeded' && recovered?.status === 'started' && recovered.job?.targets.length) {
          const deadlineAt = new Date(now + (recovered.job.timeoutMs ?? 2 * 60 * 60_000)).toISOString()
          const inserted = await repository.insertJob({
            id: `agent_job_reconciled_${call.id}`,
            sessionId: session.id, accountId: session.accountId, callId: call.callId,
            pack: entry?.pack?.key ?? '', tool: call.name, args: call.args, title: recovered.job.title.slice(0, 300), totalTargets: recovered.job.targets.length,
            estimateCredits: call.estimateCredits, deadlineAt,
          }, recovered.job.targets)
          payload = { callId: call.callId, name: call.name, status: 'started', jobId: inserted.job.id,
            summary: `${recovered.summary} Running in the background as ${inserted.job.id}; its end arrives as a notice.` }
        } else if (recovered) {
          payload = { callId: call.callId, name: call.name, status: recovered.status, summary: recovered.summary,
            ...(recovered.data !== undefined ? { data: recovered.data } : {}) }
        } else {
          payload = { callId: call.callId, name: call.name, status: reconciled.status === 'succeeded' ? 'ok' : 'error',
            summary: reconciled.status === 'succeeded' ? 'The provider receipt confirms that the call completed.' : 'The provider receipt confirms that the call failed.' }
        }
        const settledCall = await repository.settleToolCall(session.id, call.callId, {
          status: reconciled.status, timestamp, expectedStatus: 'unknown_outcome',
          ...(payload.status === 'started' ? {} : { creditSettlement: { ...(call.objectiveId ? { objectiveId: call.objectiveId } : {}), reserved: call.estimateCredits, spent: reconciled.status === 'succeeded' ? call.estimateCredits : 0 } }),
          ...(reconciled.receipt !== undefined ? { receipt: reconciled.receipt } : {}),
          result: payload, toolResult: payload,
          ...(reconciled.status === 'failed' && reconciled.errorCode ? { errorCode: reconciled.errorCode } : {}),
          ...(reconciled.status === 'failed' && reconciled.errorMessage ? { errorMessage: reconciled.errorMessage } : {}),
        })
        if (!settledCall) continue
        this.deps.transcript.signal(addressOf(session), 'session')
        continue
      }
      if (alreadyUnknown) {
        // Reconciliation is retried at the same bounded interval as stale intent recovery.
        await repository.settleToolCall(session.id, call.callId, { status: 'unknown_outcome', expectedStatus: 'unknown_outcome', timestamp })
      }
      if (!alreadyUnknown) {
        await recordObjectiveMetrics(this.deps, session, { unknownOutcomeCount: 1 })
        await repository.appendItems(session, [{ kind: 'notice', refId: `tool-unknown:${call.id}`, payload: {
          text: `Tool call ${call.name} (${call.callId}) has an unknown outcome because its worker stopped before recording the provider result. It was not retried automatically; reconcile the provider receipt before continuing.`,
        } }])
      }
      this.deps.transcript.signal(addressOf(session), 'session')
    }
    await this.consumeOutbox(now)
    for (const job of await repository.claimDueJobs(new Date(now).toISOString(), CHECK_INTERVAL_MS, 20)) {
      await this.probe(job, now).catch(error => this.deps.logger?.error({ error, jobId: job.id }, 'Agent job probe failed.'))
    }
    for (const session of await repository.listSessionsNeedingObjectiveRecovery(new Date(now).toISOString(), 20)) {
      await this.wake.recoverObjective(session.id).catch(error => this.deps.logger?.error({ error, sessionId: session.id }, 'Agent objective recovery failed.'))
    }
    await this.consumeOutbox(now)
    for (const session of await repository.listSessionsWithPendingWake(20)) {
      await this.wake.wake(session.id, [], `retry:${Math.floor(now / 60_000)}`, { onlyIfPending: true }).catch(error => this.deps.logger?.error({ error, sessionId: session.id }, 'Agent wake retry failed.'))
    }
    // Opened to attach files and abandoned: a day later nobody is coming back to it.
    await repository.softDeleteEmptySessions(new Date(now - DAY_MS).toISOString(), new Date(now).toISOString())
    const cutoff = new Date(now - kernelLimits(this.deps).processRetentionDays * DAY_MS)
    await repository.execution?.pruneDeclined(cutoff, 100)
    await repository.execution?.compactSettled(cutoff, 100)
    await this.purgeDeleted(now)
    // Process records are for looking at recent work; older ones go, a bounded batch per pass.
    await this.deps.runner.pruneProcess?.(new Date(now - kernelLimits(this.deps).processRetentionDays * DAY_MS).toISOString(), 2_000)
      .catch(error => this.deps.logger?.warn({ error }, 'Agent process records could not be pruned.'))
  }

  private async consumeOutbox(now: number): Promise<void> {
    const repository = this.deps.repository
    const events = await repository.claimOutbox(`agent-scheduler:${process.pid}`, new Date(now).toISOString(), 60_000, 20)
    for (const event of events) {
      const settle = (status: 'sent' | 'failed') => repository.settleOutbox(event.id, {
        status, timestamp: nowIso(this.deps), claim: { workerId: event.claimedBy!, attempt: event.attempts },
      })
      try {
        const session = await repository.findSessionById(event.sessionId)
        if (!session) { await settle('sent'); continue }
        const objective = event.objectiveId ? await repository.findObjective(event.objectiveId) : undefined
        const eventRevision = typeof event.payload.controlRevision === 'number' ? event.payload.controlRevision : undefined
        if (event.kind === 'session.wake' && objective && eventRevision !== undefined && eventRevision !== objective.controlRevision) {
          await settle('sent')
          continue
        }
        if (event.kind === 'session.wake') {
          if (session.paused || objective && ['completed', 'blocked', 'stalled', 'failed', 'cancelled', 'reconciling'].includes(objective.status)) {
            await settle('sent')
            continue
          }
          const payload = event.payload as { cards?: DispatchCard[]; key?: string; controlRevision?: number }
          const result = await this.wake.wake(session.id, payload.cards ?? [], payload.key ?? event.eventKey)
          await settle(result === 'skipped' ? 'failed' : 'sent')
          continue
        }
        if (event.kind === 'job.completed') {
          const payload = event.payload as { cards?: DispatchCard[]; key?: string }
          await this.wake.post(session, (payload.cards ?? []).map(card => ({
            kind: card.kind as 'gate', id: card.id, ...(card.label ? { label: card.label } : {}), ...(card.version !== undefined ? { version: card.version } : {}),
          })), payload.key ?? event.eventKey)
        }
        // Completion and block events are durable audit notifications. The session notice was
        // written by the command itself; consuming the outbox only acknowledges delivery.
        this.deps.transcript.signal(addressOf(session), 'session')
        await settle('sent')
      } catch (error) {
        this.deps.logger?.warn({ error, outboxId: event.id }, 'Agent outbox delivery failed.')
        await settle('failed')
      }
    }
  }

  private async probe(job: JobRecord, now: number): Promise<void> {
    const repository = this.deps.repository
    const session = await repository.findSessionById(job.sessionId, undefined, 'settlement')
    const { agent, entry, ledger } = session ? await this.handler(session, job) : {}
    if (ledger?.toolVersion && !entry) return
    const pack = entry?.pack
    const expired = Boolean(job.deadlineAt && Date.parse(job.deadlineAt) <= now)
    const targets = await repository.listTargets(job.id)
    const abandoned: Array<{ kind: string; refId: string }> = []
    for (const target of targets.filter(candidate => candidate.status === 'pending')) {
      const probe = session ? pack?.probes[target.kind] : undefined
      const status = probe ? await probe(target.refId, refOf(session!)).catch(() => 'pending' as const) : 'pending'
      if (status !== 'pending') await this.targetSettled(target.kind, target.refId, status)
      else if (expired || !session) abandoned.push({ kind: target.kind, refId: target.refId })
    }
    if (abandoned.length && session) {
      if (ledger?.planId) {
        // A deadline cannot manufacture a failed receipt or erase a successful capture.
        await repository.lockSession(session.id, async (current, tx) => {
          await repository.execution?.requestCancellation(current.id, tx, ledger.planId)
          return { value: undefined }
        }, undefined, 'settlement')
        await this.dispatcher.plans.admissions.cancelRequested(session.id)
        return
      }
    }
    // What the job gives up on is marked failed first (no retry follows a deadline), then stopped,
    // so it does not run on unread and hold its queue.
    let finished: JobRecord | undefined
    for (const target of abandoned) {
      const settled = await repository.settleTarget(target.kind, target.refId, 'failed')
      if (settled?.allSettled) finished = settled.job
    }
    if (abandoned.length && session && agent && entry?.tool.cancel) {
      await entry.tool.cancel(this.dispatcher.context(session, agent, entry, job.callId), job.args, abandoned)
        .catch(error => this.deps.logger?.warn({ error, jobId: job.id }, 'Agent job cancel failed.'))
    }
    if (abandoned.length && session) this.deps.transcript.signal(addressOf(session), 'job')
    if (finished) await this.finish(finished)
    // Every target settled but the job was never read (a process died in between).
    const current = await repository.findJob(job.id)
    if (current?.status === 'running' && current.settledTargets >= current.totalTargets) await this.finish(current)
  }

  private async purgeDeleted(now: number): Promise<void> {
    const before = new Date(now - kernelLimits(this.deps).deletedRetentionDays * DAY_MS).toISOString()
    const sessions = await this.deps.repository.listPurgeableSessions(before, 20)
    for (const session of sessions) {
      const agent = this.deps.catalog.get(session.agentKey)
      for (const pack of agent?.packs ?? []) {
        const reference = session.workspaces[pack.key]?.ref
        if (reference !== undefined && pack.workspace) await pack.workspace.dispose(reference, refOf(session))
          .catch(error => this.deps.logger?.warn({ error, sessionId: session.id }, 'Agent workspace disposal failed.'))
      }
    }
    // Removing the conversation removes the session, its items, jobs and gates with it.
    if (sessions.length) await this.deps.runner.purge(sessions.map(session => session.threadId))
  }

}
