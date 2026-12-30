import type { SessionRecord } from '../agent-kernel.repository'
import { HttpError } from '../../../lib/http/http-error'
import { automaticRunAllowed, runScopeMatches } from '../domain/run-scope'
import { deriveSessionStatus } from '../domain/session-status'
import type { TranscriptCard, TurnRunSnapshot } from '../public/ports'
import type { DispatchCard } from './dispatcher'
import { addressOf, localeOf, newId, nowIso, type KernelDeps } from './kernel-deps'

const RUN_RECOVERY_LEASE_MS = 30_000
const PENDING_WAKE_RETRY_MS = 30_000

const toTranscript = (cards: readonly DispatchCard[]): TranscriptCard[] => cards.map(card => ({
  kind: card.kind as TranscriptCard['kind'], id: card.id, ...(card.version !== undefined ? { version: card.version } : {}), ...(card.label ? { label: card.label } : {}),
}))

/**
 * Starts the next reasoning segment when something happened without the person
 * (docs/design/agent-plaza/02 §6). A session has at most one segment at a time: a wake that
 * arrives during one is remembered on the row and delivered when that segment ends.
 */
export class WakeService {
  constructor(private readonly deps: KernelDeps) {}

  /** Rebuild a lost continuation only when no authoritative execution or wait owns it. */
  async recoverObjective(sessionId: string): Promise<boolean> {
    const repository = this.deps.repository
    const now = (this.deps.now ?? Date.now)()
    const recovered = await repository.lockSession(sessionId, async (session, tx) => {
      const objective = session.activeObjectiveId ? await repository.findObjective(session.activeObjectiveId, tx) : undefined
      if (session.workMode !== 'task' || !automaticRunAllowed(session, objective) || session.activeRun || session.pendingUserTurn || session.wakePending
        || session.workStopReason === 'generation_deferred' || !['working', 'waiting_jobs', 'waiting_user'].includes(session.workStatus)
        || Date.parse(session.lastActivityAt) > now - RUN_RECOVERY_LEASE_MS || session.checkAt && Date.parse(session.checkAt) > now) return { value: false }
      const [jobs, gates, unsettled] = await Promise.all([
        repository.listRunningJobs(session.id, tx), repository.listOpenGates(session.id, tx), repository.hasUnsettledCalls(session.id, tx),
      ])
      if (!objective || jobs.length || gates.length || unsettled) return { value: false }
      const timestamp = new Date(now).toISOString()
      const key = `objective-recovery:${objective.id}:${objective.revision}:${objective.controlRevision}:${session.revision}`
      await repository.updateObjective(objective.id, { status: 'active', nextWakeAt: timestamp }, tx)
      await repository.incrementObjectiveMetrics(objective.id, { objectiveRecoveryCount: 1,
        objectiveRecoveryLatencyMs: Math.max(0, now - Date.parse(session.lastActivityAt)) }, tx)
      await repository.enqueueOutbox({ id: newId('agent_outbox'), sessionId: session.id, objectiveId: objective.id,
        eventKey: `${session.id}:${key}`, kind: 'session.wake', payload: { key, cards: [], controlRevision: objective.controlRevision } }, tx)
      await repository.appendItems(session, [{ kind: 'notice', refId: key, payload: {
        text: 'The task remains active, but no reasoning segment, pending user turn, background job, decision or unsettled call owns its next action. Continue from the durable facts.',
      } }], tx)
      return { value: true, patch: { workStatus: 'working' as const, wakePending: true,
        checkAt: new Date(now + RUN_RECOVERY_LEASE_MS).toISOString() } }
    })
    return Boolean(recovered?.value)
  }

  /** Shows `cards` and asks the model to react; `key` makes a repeated wake for the same cause one wake. */
  async wake(sessionId: string, cards: readonly DispatchCard[], key: string, options: { onlyIfPending?: boolean } = {}): Promise<'started' | 'deferred' | 'skipped'> {
    const visible = toTranscript(cards)
    const wakeCards = visible.length ? visible : [{ kind: 'notice' as const, id: `wake:${key}` }]
    const locked = await this.deps.repository.lockSession<'started' | 'deferred' | 'skipped'>(sessionId, async (session, tx) => {
      if (session.paused) return { value: 'skipped' }
      if (session.workMode === 'task' && (await this.deps.repository.listUnknownToolCalls(session.id, tx)).length) {
        const objective = session.activeObjectiveId ? await this.deps.repository.findObjective(session.activeObjectiveId, tx) : undefined
        if (objective && ['active', 'waiting', 'reconciling'].includes(objective.status)) await this.deps.repository.updateObjective(objective.id, {
          status: 'reconciling', stopReason: 'unknown_outcome_reconciliation', nextWakeAt: null,
        }, tx)
        return { patch: { workStatus: 'reconciling', workStopReason: 'unknown_outcome_reconciliation', wakePending: false }, value: 'skipped' }
      }
      if (session.workMode === 'task' && ['completed', 'blocked', 'stalled', 'failed', 'reconciling'].includes(session.workStatus)) return { patch: { wakePending: false }, value: 'skipped' }
      if (session.pendingUserTurn) return { value: 'deferred' }
      if ((await this.deps.repository.listOpenGates(session.id, tx)).length) return { value: 'deferred', patch: { wakePending: false } }
      if (options.onlyIfPending && (!session.wakePending || session.activeRun)) return { value: 'skipped' }
      if (session.activeRun) return { ...(session.wakePending ? {} : { patch: { wakePending: true } }), value: 'deferred' }
      // Claimed before the segment exists, so a second cause arriving now defers instead of starting its own.
      const objective = session.activeObjectiveId ? await this.deps.repository.findObjective(session.activeObjectiveId, tx) : undefined
      if (!automaticRunAllowed(session, objective)) return { value: 'skipped', patch: { wakePending: false } }
      return { patch: {
        activeRun: { runId: `pending:${key}`, messageId: '', clientMessageId: `${session.id}:wake:${key}`, claimedAt: nowIso(this.deps),
          wake: { cards: wakeCards, locale: localeOf(session), ...(session.model ? { model: session.model } : {}) },
          ...(objective ? { objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision } : {}) },
        status: 'running', wakePending: false, checkAt: new Date((this.deps.now ?? Date.now)() + RUN_RECOVERY_LEASE_MS).toISOString(),
      }, value: 'started' }
    })
    if (!locked) return 'skipped'
    const { session, value } = locked
    if (value !== 'started') {
      if (visible.length) await this.post(session, visible, key)
      // Nothing started, but what caused the wake may have changed what the session waits for.
      await this.release(session.id)
      return value
    }
    try {
      const run = await this.deps.runner.noticeTurn(addressOf(session), {
        // A notice message needs content; an unlabeled marker is something no surface draws.
        cards: visible.length ? visible : [{ kind: 'notice', id: `wake:${key}` }],
        clientMessageId: `${session.id}:wake:${key}`, locale: localeOf(session), ...(session.model ? { model: session.model } : {}),
      })
      await this.bindRun(session.id, session.activeRun!.runId, run)
      return 'started'
    } catch (error) {
      this.deps.logger?.warn({ error, sessionId }, 'Agent wake could not start a segment.')
      await this.queueFailed(session, error)
      if (visible.length) await this.post(session, visible, key)
      return 'skipped'
    }
  }

  /** Reconciles the chat attempt referenced by a durable session claim after a process exit. */
  async recover(sessionId: string): Promise<{ runId: string; status: 'succeeded' | 'failed' | 'cancelled'; errorCode?: string; errorParams?: Record<string, string | number | boolean> } | undefined> {
    const repository = this.deps.repository
    const now = (this.deps.now ?? Date.now)()
    const claimed = await repository.lockSession(sessionId, async (session) => {
      if ((!session.activeRun && !session.pendingUserTurn) || session.checkAt && Date.parse(session.checkAt) > now) return { value: undefined }
      return { value: session, patch: { checkAt: new Date(now + RUN_RECOVERY_LEASE_MS).toISOString() } }
    })
    const session = claimed?.value
    if (!session) return undefined
    if (!session.activeRun && session.pendingUserTurn) {
      const pending = session.pendingUserTurn
      const snapshot = await this.deps.runner.inspectRun(addressOf(session), { runId: pending.runId })
      if (snapshot && (snapshot.status === 'queued' || snapshot.status === 'running')) {
        const invalid = await repository.lockSession(session.id, async (current, tx) => {
          const objective = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId, tx) : undefined
          return { value: current.pendingUserTurn?.runId === pending.runId && (current.paused || !runScopeMatches(pending, objective)) }
        })
        if (invalid?.value) await this.deps.runner.cancel(addressOf(session), snapshot.messageId)
      }
      if (!snapshot || snapshot.status === 'queued' || snapshot.status === 'running') return undefined
      return { runId: snapshot.runId, status: snapshot.status, ...(snapshot.errorCode ? { errorCode: snapshot.errorCode } : {}), ...(snapshot.errorParams ? { errorParams: snapshot.errorParams } : {}) }
    }
    if (!session.activeRun) return undefined
    const claim = session.activeRun
    let snapshot = claim.runId.startsWith('pending:')
      ? await this.deps.runner.inspectRun(addressOf(session), { clientMessageId: claim.clientMessageId ?? `${session.id}:wake:${claim.runId.slice('pending:'.length)}` })
      : await this.deps.runner.inspectRun(addressOf(session), { runId: claim.runId })
    const claimAge = claim.claimedAt ? now - Date.parse(claim.claimedAt) : Number.POSITIVE_INFINITY
    if (!snapshot && claim.runId.startsWith('pending:') && claimAge >= PENDING_WAKE_RETRY_MS) {
      const allowed = await repository.lockSession(session.id, async (current, tx) => {
        const objective = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId, tx) : undefined
        return { value: current.activeRun?.runId === claim.runId && automaticRunAllowed(current, objective) && runScopeMatches(claim, objective) }
      })
      if (!allowed?.value) {
        await this.retireClaim(session.id, claim.runId)
        return undefined
      }
      // Re-submit the exact idempotency key. A slow original request can still commit, and the
      // chat repository will return that same notice/run instead of creating a second attempt.
      try {
        const input = claim.wake ?? { cards: [{ kind: 'notice' as const, id: `wake:${claim.runId.slice('pending:'.length)}` }], locale: localeOf(session), ...(session.model ? { model: session.model } : {}) }
        snapshot = await this.deps.runner.noticeTurn(addressOf(session), {
          ...input, clientMessageId: claim.clientMessageId ?? `${session.id}:wake:${claim.runId.slice('pending:'.length)}`,
        })
      } catch (error) {
        this.deps.logger?.warn({ error, sessionId }, 'An orphaned agent wake could not be queued.')
        await this.queueFailed(session, error)
        return undefined
      }
    }
    // A missing observation is not proof that a provider request died. Keep the claim and let a
    // later authoritative chat reconciliation decide whether it is queued, terminal or unknown.
    if (!snapshot) return undefined
    if (!claim.runId.startsWith('pending:') && snapshot.runId === claim.runId && ['succeeded', 'failed', 'cancelled'].includes(snapshot.status)) {
      // Terminal settlement still owns clearing the reference, even after control changed.
      // bindRun would retire it first and lose the interrupted/paused settlement semantics.
      return { runId: snapshot.runId, status: snapshot.status as 'succeeded' | 'failed' | 'cancelled', ...(snapshot.errorCode ? { errorCode: snapshot.errorCode } : {}), ...(snapshot.errorParams ? { errorParams: snapshot.errorParams } : {}) }
    }
    const bound = await this.bindRun(session.id, claim.runId, snapshot)
    if (!bound || !['succeeded', 'failed', 'cancelled'].includes(snapshot.status)) return undefined
    return { runId: snapshot.runId, status: snapshot.status as 'succeeded' | 'failed' | 'cancelled', ...(snapshot.errorCode ? { errorCode: snapshot.errorCode } : {}), ...(snapshot.errorParams ? { errorParams: snapshot.errorParams } : {}) }
  }

  private async bindRun(sessionId: string, expectedRunId: string, run: TurnRunSnapshot): Promise<boolean> {
    const result = await this.deps.repository.lockSession(sessionId, async (current, tx) => {
      if (!current.activeRun || current.activeRun.runId !== expectedRunId && current.activeRun.runId !== run.runId) return { value: false }
      const objective = current.activeObjectiveId ? await this.deps.repository.findObjective(current.activeObjectiveId, tx) : undefined
      const claim = current.activeRun
      if (claim.interruptedBy || !automaticRunAllowed(current, objective) || !runScopeMatches(claim, objective)) return { value: false }
      return { value: true, patch: {
        activeRun: { ...claim, runId: run.runId, messageId: run.messageId },
        checkAt: ['succeeded', 'failed', 'cancelled'].includes(run.status) ? null : new Date((this.deps.now ?? Date.now)() + RUN_RECOVERY_LEASE_MS).toISOString(),
      } }
    })
    if (result && !result.value) {
      // Retain the claim until cancellation is authoritative. A transient failure must leave
      // the old run address available to the next recovery pass.
      if (run.status === 'queued' || run.status === 'running') {
        try { await this.deps.runner.cancel(addressOf(result.session), run.messageId) }
        catch (error) {
          this.deps.logger?.warn({ error, sessionId }, 'A superseded agent run could not be cancelled.')
          return false
        }
      }
      await this.retireClaim(sessionId, expectedRunId)
      if (result.session.activeRun?.runId === run.runId) await this.retireClaim(sessionId, run.runId)
    }
    return Boolean(result?.value)
  }

  private async retireClaim(sessionId: string, expectedRunId: string): Promise<void> {
    await this.deps.repository.lockSession(sessionId, async (current, tx) => {
      if (current.activeRun?.runId !== expectedRunId) return { value: undefined }
      const [gates, jobs] = await Promise.all([this.deps.repository.listOpenGates(current.id, tx), this.deps.repository.listRunningJobs(current.id, tx)])
      const objective = current.activeObjectiveId ? await this.deps.repository.findObjective(current.activeObjectiveId, tx) : undefined
      const shouldWake = !current.pendingUserTurn && automaticRunAllowed(current, objective) && (current.wakePending || current.workMode === 'task' && current.workStatus === 'working')
      return { value: undefined, patch: {
        activeRun: null, checkAt: null, wakePending: shouldWake,
        status: deriveSessionStatus({ running: false, paused: current.paused, openGates: gates.length, activeJobs: jobs.length, lastRunFailed: current.lastRunFailed }),
      } }
    })
  }

  private async queueFailed(session: SessionRecord, error: unknown): Promise<void> {
    // An uncertain database/transport error may have happened after queue commit. Keep the
    // original claim for inspection; clearing it and inventing another key can duplicate work.
    if (!(error instanceof HttpError) || error.status < 400 || error.status >= 500 || error.status === 408 || error.status === 429) return
    await this.deps.repository.lockSession(session.id, async (current, tx) => {
      if (!session.activeRun || current.activeRun?.runId !== session.activeRun.runId) return { value: undefined }
      const objective = current.activeObjectiveId ? await this.deps.repository.findObjective(current.activeObjectiveId, tx) : undefined
      if (!automaticRunAllowed(current, objective) || !runScopeMatches(session.activeRun, objective)) return { value: undefined }
      if (objective) await this.deps.repository.updateObjective(objective.id, {
        status: 'failed', stopReason: 'wake_queue_rejected', stopDetail: { code: error.code }, nextWakeAt: null,
      }, tx)
      return { value: undefined, patch: { activeRun: null, checkAt: null, wakePending: false, lastRunFailed: true,
        status: 'failed' as const, workStatus: 'failed' as const, workStopReason: 'wake_queue_rejected' } }
    })
  }

  /** Shows cards without asking the model. */
  async post(session: SessionRecord, cards: readonly TranscriptCard[], key: string): Promise<void> {
    if (!cards.length) return
    await this.deps.transcript.post(addressOf(session), { cards: [...cards], clientMessageId: `${session.id}:post:${key}` })
      .catch(error => this.deps.logger?.warn({ error, sessionId: session.id }, 'Agent transcript post failed.'))
  }

  /** Recomputes the status from facts; clears the active segment when `failed` is given. */
  async release(sessionId: string, failed?: boolean): Promise<SessionRecord | undefined> {
    const repository = this.deps.repository
    const locked = await repository.lockSession(sessionId, async (session, tx) => {
      const [gates, jobs, unknown] = await Promise.all([repository.listOpenGates(session.id, tx), repository.listRunningJobs(session.id, tx), repository.listUnknownToolCalls(session.id, tx)])
      const lastRunFailed = failed ?? session.lastRunFailed
      const running = failed === undefined ? Boolean(session.activeRun) : false
      const workStatus = session.paused ? 'paused' as const
        : session.workMode === 'task' && unknown.length ? 'reconciling' as const
        : failed === true ? 'failed' as const
        : gates.length ? 'waiting_user' as const
        : jobs.length ? 'waiting_jobs' as const
        : session.workMode === 'task' ? session.workStatus : 'idle' as const
      if (session.workMode === 'task' && session.activeObjectiveId) {
        const objective = await repository.findObjective(session.activeObjectiveId, tx)
        if (objective && !['completed', 'blocked', 'stalled', 'failed', 'cancelled'].includes(objective.status)) {
          const next = session.paused ? 'paused' as const : workStatus === 'reconciling' ? 'reconciling' as const
            : workStatus === 'waiting_user' || workStatus === 'waiting_jobs' ? 'waiting' as const
              : workStatus === 'failed' ? 'failed' as const : 'active' as const
          await repository.updateObjective(objective.id, { status: next,
            ...(next === 'paused' || next === 'waiting' || next === 'reconciling' ? { nextWakeAt: null } : {}),
          }, tx)
        }
      }
      return { value: undefined, patch: {
        status: deriveSessionStatus({ running, paused: session.paused, openGates: gates.length, activeJobs: jobs.length, lastRunFailed }),
        workStatus, lastRunFailed, lastActivityAt: nowIso(this.deps), ...(workStatus === 'reconciling' ? { wakePending: false, workStopReason: 'unknown_outcome_reconciliation' } : {}), ...(failed !== undefined ? { activeRun: null, checkAt: null } : {}),
      } }
    })
    if (locked) this.deps.transcript.signal(addressOf(locked.session), 'session')
    return locked?.session
  }
}

export const transcriptCards = toTranscript
