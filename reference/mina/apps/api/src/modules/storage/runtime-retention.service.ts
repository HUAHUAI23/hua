import { and, asc, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm'
import {
  DEFAULT_RUNTIME_RETENTION_POLICY, RuntimeRetentionPolicySchema, RuntimeRetentionViewSchema,
  type RuntimeRetentionPolicy, type RuntimeRetentionView, type UpdateRuntimeRetentionPolicyInput,
} from '@mina/contracts/modules/storage'
import type { MinaDbClient } from '../../db/client'
import { agentLlmCalls as agentCalls, agentLlmCallPayloads as agentPayloads, runtimeRetentionRuns as runs, runtimeRetentionSettings as settings, scriptLlmCallPayloads as callPayloads, scriptLlmCalls as calls, scriptRunEvents as events, scriptEventStreams as streams, scriptModelProgress as progress } from '../../db/schema'
import { HttpError } from '../../lib/http/http-error'
import { appLogger } from '../../lib/logger/logger'
import { DrizzleGenerationBodyRetention } from '../screenwriting/generation-body-retention.drizzle-repository'
import { CallDiagnosticRetention } from './call-diagnostic-retention'
import { DrizzleCheckpointRetention } from '../screenwriting/checkpoint-retention.drizzle-repository'
import { DrizzleProposalCopyRetention } from '../screenwriting/proposal-copy-retention.drizzle-repository'
import { DrizzleDocumentHistoryRetention, quietScriptKeys } from '../screenwriting/document-history-retention.drizzle-repository'
import { DrizzleValidationCheckRetention } from '../screenwriting/validation-check-retention.drizzle-repository'

const ID = 'runtime'
const DAY = 86_400_000

/** The pass ran out of its time budget: everything it did rolls back together. */
class RetentionBudgetExceeded extends Error {
  constructor() { super('Runtime retention cleanup exceeded its transaction budget') }
}
type Settings = typeof settings.$inferSelect
const view = (row?: Settings): RuntimeRetentionView => RuntimeRetentionViewSchema.parse(row ? {
  policy: row.policy, revision: row.revision, updatedAt: row.updatedAt.toISOString(),
  effectiveAt: row.effectiveAt.toISOString(), newDataFrom: row.newDataFrom.toISOString(),
} : { policy: structuredClone(DEFAULT_RUNTIME_RETENTION_POLICY), revision: 0 })

/** Only request copies and independently replayable observations are reclaimed.
 * Response, core failure evidence, error codes, usage,
 * settlement IDs and immutable business output remain authoritative and intact.
 * A transaction-held settings lock is the cross-process lease; crash rolls back
 * both deletions and audit. Collection is on by default: the first scheduled
 * pass persists the default policy, which freezes its new-data boundary and
 * starts the 24-hour grace. Reads never create the policy. */
export class RuntimeRetentionService {
  private nextCheckAt = 0
  private running = false
  constructor(private readonly db: MinaDbClient, private readonly now: () => number = Date.now) {}

  async get(): Promise<RuntimeRetentionView> {
    const [row] = await this.db.select().from(settings).where(eq(settings.id, ID))
    return view(row)
  }

  async update(actorUserId: string, input: UpdateRuntimeRetentionPolicyInput) {
    const policy = RuntimeRetentionPolicySchema.parse(input.policy)
    const timestamp = new Date(this.now())
    const updated = await this.db.transaction(async tx => {
      const changes = { policy, revision: input.expectedRevision + 1, updatedAt: timestamp,
        updatedByUserId: actorUserId, effectiveAt: new Date(+timestamp + DAY), nextSweepAt: new Date(+timestamp + DAY) }
      // Revision 0 is the default policy, whether or not the scheduler has
      // already persisted it. Its frozen new-data boundary is kept.
      let rows = input.expectedRevision === 0
        ? await tx.insert(settings).values({ id: ID, newDataFrom: timestamp, ...changes }).onConflictDoNothing().returning() : []
      if (!rows[0]) rows = await tx.update(settings).set(changes).where(and(eq(settings.id, ID), eq(settings.revision, input.expectedRevision))).returning()
      if (!rows[0]) throw new HttpError(409, 'STORAGE_POLICY_CONFLICT', {
        fallbackMessage: 'The retention policy changed. Reload before saving again.', messageKey: 'api_error_storage_policy_conflict',
      })
      return view(rows[0])
    })
    this.nextCheckAt = 0
    return updated
  }

  private eligibleRequests(policy: RuntimeRetentionPolicy, row: Settings, timestamp: number) {
    const rule = policy.rules.callRequests
    if (!rule.enabled || rule.days === 'forever') return undefined
    return and(isNull(calls.requestDetailsExpiredAt), gte(calls.startedAt, row.newDataFrom),
      lt(calls.startedAt, new Date(timestamp - rule.days * DAY)),
      lt(calls.finishedAt, new Date(timestamp - rule.days * DAY)),
      // Unknown and in-flight outcomes stay protected. Calls without a step
      // owner remain protected until they have an independent lifecycle.
      sql`${calls.finishReason} is not null and ${calls.finishReason} <> 'pending'`,
      sql`coalesce(${calls.diagnostics}->>'requestOutcome', '') <> 'unknown'`,
      sql`coalesce(${calls.diagnostics}->>'usageKnown', '') <> 'false'`,
      // An older rollout may keep the only response in its request payload.
      // Never delete it before the independent business-result backfill exists.
      sql`exists (select 1 from script_llm_call_results r where r.call_id = ${calls.id})`,
      sql`exists (select 1 from script_step_runs step
        join script_stage_runs stage on stage.id = step.stage_run_id and stage.account_id = step.account_id
        where step.id = ${calls.stepRunId} and step.account_id = ${calls.accountId}
        and stage.script_id = ${calls.scriptId}
        and step.status in ('succeeded', 'failed', 'superseded') and stage.status <> 'running'
        and coalesce(step.error_code, '') not in ('AI_BILLING_FAILED', 'AI_PROVIDER_REQUEST_FAILED', 'AI_REQUEST_OUTCOME_UNKNOWN'))`,
      sql`not exists (select 1 from billing_holds h where h.account_id = ${calls.accountId} and h.status = 'held')`)
  }

  private eligibleAgentRequests(policy: RuntimeRetentionPolicy, row: Settings, timestamp: number) {
    const rule = policy.rules.callRequests
    if (!rule.enabled || rule.days === 'forever') return undefined
    const cutoff = new Date(timestamp - rule.days * DAY)
    return and(isNull(agentCalls.requestDetailsExpiredAt), gte(agentCalls.startedAt, row.newDataFrom),
      lt(agentCalls.startedAt, cutoff), lt(agentCalls.finishedAt, cutoff),
      sql`${agentCalls.finishReason} is not null and ${agentCalls.finishReason} <> 'pending'`,
      sql`coalesce(${agentCalls.diagnostics}->>'requestOutcome', '') <> 'unknown'`,
      sql`coalesce(${agentCalls.diagnostics}->>'usageKnown', '') <> 'false'`,
      // Results must already be independent of the disposable diagnostics.
      sql`exists (select 1 from agent_llm_call_results r where r.call_id = ${agentCalls.id})`,
      sql`exists (select 1 from chat_assistant_runs r where r.id = ${agentCalls.runId}
        and r.account_id = ${agentCalls.accountId} and r.status in ('succeeded','failed','cancelled')
        and r.finished_at < ${cutoff.toISOString()}::timestamptz
        and coalesce(r.error_code, '') not in ('AI_BILLING_FAILED', 'AI_PROVIDER_REQUEST_FAILED', 'AI_REQUEST_OUTCOME_UNKNOWN'))`,
      // Conservative account fence: unsettled reservations keep diagnostics.
      sql`not exists (select 1 from billing_holds h where h.account_id = ${agentCalls.accountId} and h.status = 'held')`)
  }

  private eligibleEvents(policy: RuntimeRetentionPolicy, row: Settings, timestamp: number, process: boolean) {
    const rule = process ? policy.rules.processEvents : policy.rules.keyEvents
    if (!rule.enabled || rule.days === 'forever') return undefined
    const cutoff = new Date(timestamp - rule.days * DAY)
    return and(gte(events.createdAt, row.newDataFrom), lt(events.createdAt, cutoff),
      process ? sql`${events.type} = 'step.delta' and ${events.payload}->>'phase' = 'model_progress'`
        : sql`not (${events.type} = 'step.delta' and coalesce(${events.payload}->>'phase','') = 'model_progress')`,
      // No history can be pruned until its independent cursor is durable, and only in a script
      // that has been quiet since the cutoff: measured from the end of the most recent stage
      // activity, not from an early observation in a long-running generation.
      sql`(${events.scriptId}, ${events.accountId}) in (${quietScriptKeys(cutoff)})`)
  }

  private eligibleProgress(policy: RuntimeRetentionPolicy, row: Settings, timestamp: number) {
    const rule = policy.rules.processEvents
    if (!rule.enabled || rule.days === 'forever') return undefined
    const cutoff = new Date(timestamp - rule.days * DAY)
    return and(gte(progress.createdAt, row.newDataFrom), lt(progress.createdAt, cutoff), lt(progress.updatedAt, cutoff),
      sql`exists (select 1 from script_stage_runs stage where stage.id = ${progress.stageRunId} and stage.account_id = ${progress.accountId})`,
      sql`(${progress.scriptId}, ${progress.accountId}) in (${quietScriptKeys(cutoff)})`)
  }

  private bodyWindow(policy: RuntimeRetentionPolicy, row: Settings, timestamp: number) {
    const rule = policy.rules.temporaryText
    return rule.enabled && rule.days !== 'forever'
      ? { cutoff: new Date(timestamp - rule.days * DAY), newDataFrom: row.newDataFrom, limit: policy.batchSize } : undefined
  }

  private historyWindow(policy: RuntimeRetentionPolicy, row: Settings, timestamp: number, limit: number, category: 'checkpoints' | 'proposalCopies' | 'documentHistory' | 'autosaveSessions') {
    const rule = policy.rules[category]
    return rule.enabled && rule.days !== 'forever'
      ? { cutoff: new Date(timestamp - rule.days * DAY), newDataFrom: row.newDataFrom, now: new Date(timestamp), limit } : undefined
  }

  private validationWindow(policy: RuntimeRetentionPolicy, row: Settings, timestamp: number, limit: number) {
    const rule = policy.rules.validationChecks
    return rule.enabled && rule.days !== 'forever' && limit > 0
      ? { cutoff: new Date(timestamp - rule.days * DAY), newDataFrom: row.newDataFrom, limit } : undefined
  }

  async preview() {
    const timestamp = this.now()
    return this.db.transaction(async tx => {
      // Hundreds of tiny index lookups: compiling them (JIT) costs more than running them.
      await tx.execute(sql`select set_config('statement_timeout', '5s', true), set_config('jit', 'off', true)`)
      const [row] = await tx.select().from(settings).where(eq(settings.id, ID)).for('share')
      if (!row) return { proposalCopies: 0, documentHistory: 0, checkpoints: 0, validationChecks: 0, processEvents: 0, keyEvents: 0, callRequests: 0, temporaryText: 0, successfulDiagnostics: 0, failedDiagnostics: 0, cleanupAudit: 0, sampled: true }
      const policy = RuntimeRetentionPolicySchema.parse(row.policy)
      const bodyWindow = this.bodyWindow(policy, row, timestamp)
      const temporaryText = bodyWindow ? (await new DrizzleGenerationBodyRetention(tx as unknown as MinaDbClient).preview(bodyWindow)).length : 0
      const checkpointWindow = this.historyWindow(policy, row, timestamp, policy.batchSize - temporaryText, 'checkpoints')
      const checkpoints = checkpointWindow ? (await new DrizzleCheckpointRetention(tx as unknown as MinaDbClient).preview(checkpointWindow)).length : 0
      const proposalWindow = this.historyWindow(policy, row, timestamp, policy.batchSize - temporaryText - checkpoints, 'proposalCopies')
      const proposalCopies = proposalWindow ? (await new DrizzleProposalCopyRetention(tx as unknown as MinaDbClient).preview(proposalWindow)).reduce((sum, item) => sum + item.cost, 0) : 0
      const documentWindow = this.historyWindow(policy, row, timestamp, policy.batchSize - temporaryText - checkpoints - proposalCopies, 'documentHistory')
      const historyVersions = documentWindow ? (await new DrizzleDocumentHistoryRetention(tx as unknown as MinaDbClient)
        .preview(documentWindow, 'history', row.cursors.documentHistory)).candidates.length : 0
      const autosaveWindow = this.historyWindow(policy, row, timestamp, policy.batchSize - temporaryText - checkpoints - proposalCopies - historyVersions, 'autosaveSessions')
      const documentHistory = historyVersions + (autosaveWindow ? (await new DrizzleDocumentHistoryRetention(tx as unknown as MinaDbClient)
        .preview(autosaveWindow, 'autosave', row.cursors.autosaveSessions)).candidates.length : 0)
      const validationWindow = this.validationWindow(policy, row, timestamp, policy.batchSize - temporaryText - checkpoints - proposalCopies - documentHistory)
      const validationChecks = validationWindow ? (await new DrizzleValidationCheckRetention(tx as unknown as MinaDbClient).preview(validationWindow)).length : 0
      const history = checkpoints + proposalCopies + documentHistory + validationChecks
      const diagnostics = await new CallDiagnosticRetention(tx).collect({ policy, now: timestamp,
        newDataFrom: row.newDataFrom, limit: policy.batchSize - temporaryText - history }, false)
      const batchSize = policy.batchSize - diagnostics.successfulDiagnostics - diagnostics.failedDiagnostics - history
      const eligible = this.eligibleRequests(policy, row, timestamp)
      const candidates = eligible ? await tx.select({ id: calls.id }).from(calls).where(eligible)
        .orderBy(asc(calls.startedAt), asc(calls.id)).limit(Math.max(0, batchSize - temporaryText)) : []
      const agentEligible = this.eligibleAgentRequests(policy, row, timestamp)
      const agentCandidates = agentEligible && candidates.length + temporaryText < batchSize
        ? await tx.select({ id: agentCalls.id }).from(agentCalls).where(agentEligible)
          .orderBy(asc(agentCalls.startedAt), asc(agentCalls.id)).limit(Math.max(0, batchSize - candidates.length - temporaryText)) : []
      const requestCount = candidates.length + agentCandidates.length
      const eventCount = async (process: boolean, remaining: number) => {
        const predicate = this.eligibleEvents(policy, row, timestamp, process)
        return predicate && remaining > 0 ? tx.select({ id: events.id }).from(events).where(predicate)
          .orderBy(asc(events.createdAt), asc(events.scriptId), asc(events.sequence)).limit(remaining) : []
      }
      const processEvents = await eventCount(true, batchSize - requestCount - temporaryText)
      const progressPredicate = this.eligibleProgress(policy, row, timestamp)
      const progressRows = progressPredicate ? await tx.select({ id: progress.id }).from(progress).where(progressPredicate)
        .orderBy(asc(progress.createdAt), asc(progress.id)).limit(Math.max(0, batchSize - requestCount - processEvents.length - temporaryText)) : []
      const processCount = processEvents.length + progressRows.length
      const keyEvents = await eventCount(false, batchSize - requestCount - processCount - temporaryText)
      const auditRule = policy.rules.cleanupAudit
      const audit = auditRule.enabled && auditRule.days !== 'forever'
        ? await tx.select({ id: runs.id }).from(runs).where(lt(runs.finishedAt, new Date(timestamp - auditRule.days * DAY)))
          .orderBy(asc(runs.finishedAt), asc(runs.id)).limit(Math.max(0, batchSize - requestCount - processCount - keyEvents.length - temporaryText)) : []
      return { ...diagnostics, proposalCopies, documentHistory, checkpoints, validationChecks, processEvents: processCount, keyEvents: keyEvents.length, callRequests: requestCount, temporaryText, cleanupAudit: audit.length, sampled: true, effectiveAt: row.effectiveAt.toISOString() }
    })
  }

  async listRuns() {
    const rows = await this.db.select().from(runs).orderBy(desc(runs.finishedAt), desc(runs.id)).limit(10)
    return { items: rows.map(row => ({ ...row, startedAt: row.startedAt.toISOString(), finishedAt: row.finishedAt.toISOString() })) }
  }

  /** One batch, bounded across all categories. Callers cannot override TTL or grace. */
  async sweep() {
    const started = this.now()
    if (this.running || started < this.nextCheckAt) return
    this.running = true
    this.nextCheckAt = started + 60_000
    try {
      return await this.db.transaction(async tx => {
        // Hundreds of tiny index lookups: compiling them (JIT) costs more than running them.
        await tx.execute(sql`select set_config('lock_timeout', '250ms', true), set_config('statement_timeout', '5s', true), set_config('jit', 'off', true)`)
        const [row] = await tx.select().from(settings).where(eq(settings.id, ID)).for('update', { skipLocked: true })
        if (!row) {
          // Concurrent replicas converge on one default row; skipped locks are retried next pass.
          await tx.insert(settings).values({ id: ID, policy: structuredClone(DEFAULT_RUNTIME_RETENTION_POLICY), revision: 0,
            newDataFrom: new Date(started), effectiveAt: new Date(started + DAY), nextSweepAt: new Date(started + DAY),
            updatedAt: new Date(started) }).onConflictDoNothing()
          return
        }
        if (+row.effectiveAt > started || +row.nextSweepAt > started) return
        const policy = RuntimeRetentionPolicySchema.parse(row.policy)
        const deadline = started + policy.budgetSeconds * 1000
        const timeLeft = async () => {
          const remaining = deadline - this.now()
          if (remaining <= 0) throw new RetentionBudgetExceeded()
          await tx.execute(sql`select set_config('statement_timeout', ${String(Math.min(5000, remaining)) + 'ms'}, true)`)
        }
        await timeLeft()
        /** Each category in its own savepoint: one that fails (a statement timeout, say) rolls back
         * alone and is logged, and the others still commit. Only the pass budget stops everything. */
        const isolated = async <T>(category: string, fallback: T, work: (db: MinaDbClient) => Promise<T>): Promise<T> => {
          try { return await tx.transaction(savepoint => work(savepoint as unknown as MinaDbClient)) }
          catch (error) {
            if (error instanceof RetentionBudgetExceeded) throw error
            appLogger.warn({ err: error, category }, 'Runtime retention category failed; the rest of the pass continues.')
            return fallback
          }
        }
        const cursors = { ...row.cursors }
        const bodyWindow = this.bodyWindow(policy, row, started)
        const temporaryText = bodyWindow
          ? await isolated('temporaryText', 0, db => new DrizzleGenerationBodyRetention(db).sweep(bodyWindow, timeLeft)) : 0
        const checkpointWindow = this.historyWindow(policy, row, started, policy.batchSize - temporaryText, 'checkpoints')
        const checkpoints = checkpointWindow
          ? await isolated('checkpoints', 0, db => new DrizzleCheckpointRetention(db).sweep(checkpointWindow, timeLeft)) : 0
        const proposalWindow = this.historyWindow(policy, row, started, policy.batchSize - temporaryText - checkpoints, 'proposalCopies')
        const proposalCopies = proposalWindow
          ? await isolated('proposalCopies', 0, db => new DrizzleProposalCopyRetention(db).sweep(proposalWindow, timeLeft)) : 0
        const documentPass = async (category: 'documentHistory' | 'autosaveSessions', window: Parameters<DrizzleDocumentHistoryRetention['sweep']>[0] | undefined) => {
          if (!window) return 0
          const pass = await isolated(category, undefined, db => new DrizzleDocumentHistoryRetention(db)
            .sweep(window, timeLeft, category === 'documentHistory' ? 'history' : 'autosave', cursors[category]))
          if (!pass) return 0
          cursors[category] = pass.scan
          return pass.removed
        }
        const historyVersions = await documentPass('documentHistory',
          this.historyWindow(policy, row, started, policy.batchSize - temporaryText - checkpoints - proposalCopies, 'documentHistory'))
        const autosaves = await documentPass('autosaveSessions',
          this.historyWindow(policy, row, started, policy.batchSize - temporaryText - checkpoints - proposalCopies - historyVersions, 'autosaveSessions'))
        const documentHistory = historyVersions + autosaves
        const validationWindow = this.validationWindow(policy, row, started, policy.batchSize - temporaryText - checkpoints - proposalCopies - documentHistory)
        const validationChecks = validationWindow
          ? await isolated('validationChecks', 0, db => new DrizzleValidationCheckRetention(db).sweep(validationWindow, timeLeft)) : 0
        const history = checkpoints + proposalCopies + documentHistory + validationChecks
        const diagnostics = await new CallDiagnosticRetention(tx).collect({ policy, now: started,
          newDataFrom: row.newDataFrom, limit: policy.batchSize - temporaryText - history }, true, timeLeft)
        const diagnosticCount = diagnostics.successfulDiagnostics + diagnostics.failedDiagnostics
        const batchSize = policy.batchSize - diagnosticCount - history
        await timeLeft()
        const eligible = this.eligibleRequests(policy, row, started)
        const candidates = eligible ? await tx.select({ id: calls.id }).from(calls).where(eligible)
          .orderBy(asc(calls.startedAt), asc(calls.id)).limit(Math.max(0, batchSize - temporaryText)).for('update', { skipLocked: true }) : []
        await timeLeft()
        const changed = candidates.length ? await tx.update(calls).set({
          requestSystem: '', requestMessages: [], requestDetailsExpiredAt: new Date(started),
        }).where(and(inArray(calls.id, candidates.map(item => item.id)), this.eligibleRequests(policy, row, started))).returning({ id: calls.id }) : []
        if (changed.length) await tx.delete(callPayloads).where(inArray(callPayloads.callId, changed.map(item => item.id)))
        await timeLeft()
        const agentEligible = this.eligibleAgentRequests(policy, row, started)
        const agentCandidates = agentEligible && changed.length + temporaryText < batchSize
          ? await tx.select({ id: agentCalls.id }).from(agentCalls).where(agentEligible)
            .orderBy(asc(agentCalls.startedAt), asc(agentCalls.id)).limit(Math.max(0, batchSize - changed.length - temporaryText)).for('update', { skipLocked: true }) : []
        const agentChanged = agentCandidates.length ? await tx.update(agentCalls).set({
          requestSystem: '', requestMessages: [], requestDetailsExpiredAt: new Date(started),
        }).where(and(inArray(agentCalls.id, agentCandidates.map(item => item.id)), this.eligibleAgentRequests(policy, row, started)))
          .returning({ id: agentCalls.id }) : []
        if (agentChanged.length) await tx.delete(agentPayloads).where(inArray(agentPayloads.callId, agentChanged.map(item => item.id)))
        const requestCount = changed.length + agentChanged.length
        await timeLeft()
        let processEvents = 0, keyEvents = 0
        const collectEvents = async (db: MinaDbClient, process: boolean) => {
          const predicate = this.eligibleEvents(policy, row, started, process)
          const remaining = batchSize - requestCount - processEvents - keyEvents - temporaryText
          if (!predicate || remaining <= 0) return 0
          const candidates = await db.select({ id: events.id, scriptId: events.scriptId }).from(events)
            .where(predicate).orderBy(asc(events.createdAt), asc(events.scriptId), asc(events.sequence)).limit(remaining)
          let removed = 0
          // Lock the stream before its event rows, the same order as append.
          for (const scriptId of [...new Set(candidates.map(item => item.scriptId))].sort()) {
            await timeLeft()
            const [locked] = await db.select({ id: streams.scriptId }).from(streams).where(eq(streams.scriptId, scriptId))
              .for('update', { skipLocked: true })
            if (!locked) continue
            const deleted = await db.delete(events).where(and(predicate, inArray(events.id,
              candidates.filter(item => item.scriptId === scriptId).map(item => item.id)))).returning({ sequence: events.sequence })
            if (!deleted.length) continue
            removed += deleted.length
            await db.update(streams).set({ replayFloor: sql`greatest(${streams.replayFloor}, ${Math.max(...deleted.map(item => item.sequence))})` })
              .where(eq(streams.scriptId, scriptId))
          }
          return removed
        }
        processEvents = await isolated('processEvents', 0, db => collectEvents(db, true))
        const progressPredicate = this.eligibleProgress(policy, row, started)
        const progressRemaining = batchSize - requestCount - processEvents - temporaryText
        if (progressPredicate && progressRemaining > 0) processEvents += await isolated('progressSnapshots', 0, async db => {
          let removed = 0
          const snapshots = await db.select({ id: progress.id, scriptId: progress.scriptId }).from(progress).where(progressPredicate)
            .orderBy(asc(progress.createdAt), asc(progress.id)).limit(progressRemaining)
          for (const scriptId of [...new Set(snapshots.map(item => item.scriptId))].sort()) {
            await timeLeft()
            const [locked] = await db.select({ id: streams.scriptId }).from(streams).where(eq(streams.scriptId, scriptId)).for('update', { skipLocked: true })
            if (!locked) continue
            const deleted = await db.delete(progress).where(and(progressPredicate, inArray(progress.id,
              snapshots.filter(item => item.scriptId === scriptId).map(item => item.id)))).returning({ id: progress.id })
            if (!deleted.length) continue
            removed += deleted.length
            // Latest observations have no sequence; rotate the epoch so connected
            // clients also discard snapshots that disappeared through TTL.
            await db.update(streams).set({ epoch: crypto.randomUUID() }).where(eq(streams.scriptId, scriptId))
          }
          return removed
        })
        keyEvents = await isolated('keyEvents', 0, db => collectEvents(db, false))
        await timeLeft()
        const auditRule = policy.rules.cleanupAudit
        const used = requestCount + processEvents + keyEvents + temporaryText
        const audit = auditRule.enabled && auditRule.days !== 'forever' && used < batchSize
          ? await tx.select({ id: runs.id }).from(runs).where(lt(runs.finishedAt, new Date(started - auditRule.days * DAY)))
            .orderBy(asc(runs.finishedAt), asc(runs.id)).limit(batchSize - used).for('update', { skipLocked: true }) : []
        await timeLeft()
        if (audit.length) await tx.delete(runs).where(inArray(runs.id, audit.map(item => item.id)))
        await timeLeft()
        await tx.update(settings).set({ nextSweepAt: new Date(started + policy.intervalMinutes * 60_000), cursors }).where(eq(settings.id, ID))
        // Empty scheduled checks create no audit rows. Nothing grows just because a timer runs.
        if (!requestCount && !processEvents && !keyEvents && !temporaryText && !diagnosticCount && !history && !audit.length) return
        const run = { id: `retention_${crypto.randomUUID()}`, revision: row.revision, callRequests: requestCount,
          ...diagnostics, proposalCopies, documentHistory, checkpoints, validationChecks, processEvents, keyEvents, temporaryText,
          cleanupAudit: audit.length, startedAt: new Date(started), finishedAt: new Date(this.now()) }
        await timeLeft()
        await tx.insert(runs).values(run)
        return run
      })
    } finally { this.running = false }
  }
}
