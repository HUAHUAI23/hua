import { and, asc, eq, inArray, lte, or, sql } from 'drizzle-orm'
import type { MinaDbClient, MinaDbTransaction } from '../../../db/client'
import { knowledgeJobs as jobs, knowledgeJobItems as items, knowledgeJobEvents as events, knowledgePlatformCalls as calls } from '../../../db/knowledge-schema'
import { contentFingerprint } from '../domain/content-fingerprint'
import { knowledgeError } from '../knowledge-error'
import { audit, newId, notFound } from './knowledge-db.helpers'
import { knowledgeRetryPlan } from './knowledge-retry-plan'
import type { KnowledgeRetryJob } from '@mina/contracts/modules/knowledge'
import type { KnowledgeWriteActor } from './knowledge-content.repository'
import type { EnqueueKnowledgeJob, KnowledgeJob, KnowledgeJobKind, KnowledgeJobsRepository, KnowledgeLease } from './knowledge-jobs.repository'

const publicJob = (row: typeof jobs.$inferSelect): KnowledgeJob => ({
  id: row.id, kind: row.kind, targetId: row.targetId, inputSnapshot: row.inputSnapshot,
  state: row.state, attempt: row.attempt, availableAt: row.availableAt.toISOString(), createdAt: row.createdAt.toISOString(),
  cancelRequestedAt: row.cancelRequestedAt?.toISOString() ?? null, errorCode: row.errorCode,
})
const noLease = { leaseOwner: null, leaseToken: null, leaseUntil: null, heartbeatAt: null }
const safeCode = (value: string) => /^[A-Z][A-Z0-9_]{0,79}$/.test(value) ? value : 'KNOWLEDGE_JOB_FAILED'
const expiry = (ms: number) => sql<Date>`clock_timestamp() + ${Math.min(300_000, Math.max(100, ms))} * interval '1 millisecond'`
const fence = (lease: KnowledgeLease) => and(eq(jobs.id, lease.jobId), eq(jobs.leaseToken, lease.token), eq(jobs.state, 'running'), sql`${jobs.leaseUntil} > clock_timestamp()`)

/** Artifact repositories must hold this lock in the SAME transaction as their
 * candidate/document writes and item checkpoint. A late worker cannot publish. */
export async function lockKnowledgeLease(tx: MinaDbTransaction, lease: KnowledgeLease, allowCancellation = false) {
  const [job] = await tx.select().from(jobs).where(fence(lease)).for('update')
  if (!job || !allowCancellation && job.cancelRequestedAt) throw knowledgeError('KNOWLEDGE_LEASE_LOST', 'The knowledge task lease is no longer active.')
  return job
}
export async function checkpointKnowledgeItem(tx: MinaDbTransaction, lease: KnowledgeLease, key: string, resultRef: string) {
  await lockKnowledgeLease(tx, lease)
  const [item] = await tx.update(items).set({ state: 'succeeded', resultRef, errorCode: null }).where(and(eq(items.jobId, lease.jobId), eq(items.itemKey, key), eq(items.state, 'running'))).returning()
  if (!item) throw knowledgeError('KNOWLEDGE_LEASE_LOST', 'The task unit is no longer running.')
}
async function event(tx: MinaDbTransaction, id: string, type: string, summary: Record<string, string | number> = {}) {
  // Callers already hold the job lock, including enqueue's inserted row.
  const [last] = await tx.select({ sequence: sql<number>`coalesce(max(${events.sequence}),0)::int` }).from(events).where(eq(events.jobId, id))
  await tx.insert(events).values({ id: newId('kje'), jobId: id, sequence: last!.sequence + 1, type, publicSummary: summary })
}

/** Compose queue creation with its import/build record in one transaction. */
export async function enqueueKnowledgeJob(tx: MinaDbTransaction, input: EnqueueKnowledgeJob) {
  contentFingerprint(input.inputSnapshot)
  if (new Set(input.items.map(item => item.key)).size !== input.items.length) throw new Error('Task unit keys must be unique.')
  const [created] = await tx.insert(jobs).values({ id: newId('kj'), kind: input.kind, targetId: input.targetId, inputSnapshot: input.inputSnapshot, idempotencyKey: input.idempotencyKey }).onConflictDoNothing({ target: jobs.idempotencyKey }).returning()
  if (!created) {
    const [existing] = await tx.select().from(jobs).where(eq(jobs.idempotencyKey, input.idempotencyKey)).for('share')
    const units = await tx.select({ key: items.itemKey, inputHash: items.inputHash }).from(items).where(eq(items.jobId, existing!.id)).orderBy(asc(items.itemKey))
    if (existing!.kind !== input.kind || existing!.targetId !== input.targetId || contentFingerprint(existing!.inputSnapshot) !== contentFingerprint(input.inputSnapshot) || contentFingerprint(units.sort((a, b) => a.key.localeCompare(b.key))) !== contentFingerprint([...input.items].sort((a, b) => a.key.localeCompare(b.key)))) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'This task key already belongs to different immutable inputs.')
    return publicJob(existing!)
  }
  if (input.items.length) await tx.insert(items).values(input.items.map(item => ({ id: newId('kji'), jobId: created.id, itemKey: item.key, inputHash: item.inputHash })))
  await event(tx, created.id, 'queued', { total: input.items.length })
  return publicJob(created)
}

export class DrizzleKnowledgeJobsRepository implements KnowledgeJobsRepository {
  constructor(private readonly db: MinaDbClient) {}
  async enqueue(input: EnqueueKnowledgeJob) { return this.db.transaction(tx => enqueueKnowledgeJob(tx, input)) }
  async get(id: string) { const [row] = await this.db.select().from(jobs).where(eq(jobs.id, id)); return row ? publicJob(row) : undefined }
  items(id: string) { return this.db.select().from(items).where(eq(items.jobId, id)).orderBy(asc(items.itemKey)) }
  async claim(owner: string, kinds: KnowledgeJobKind[], leaseMs: number) {
    if (!kinds.length) return undefined
    return this.db.transaction(async tx => {
      const [row] = await tx.select().from(jobs).where(and(inArray(jobs.kind, kinds), or(
        and(inArray(jobs.state, ['queued', 'retry_wait']), lte(jobs.availableAt, sql`clock_timestamp()`)),
        and(eq(jobs.state, 'running'), lte(jobs.leaseUntil, sql`clock_timestamp()`)),
      ))).orderBy(asc(jobs.availableAt), asc(jobs.createdAt), asc(jobs.id)).limit(1).for('update', { skipLocked: true })
      if (!row) return undefined
      if (row.cancelRequestedAt) {
        await tx.update(jobs).set({ state: 'canceled', ...noLease }).where(eq(jobs.id, row.id))
        await tx.update(items).set({ state: 'canceled' }).where(and(eq(items.jobId, row.id), inArray(items.state, ['queued', 'running', 'retry_wait'])))
        await event(tx, row.id, 'canceled'); return undefined
      }
      const token = crypto.randomUUID()
      const [claimed] = await tx.update(jobs).set({ state: 'running', attempt: row.attempt + 1, leaseOwner: owner, leaseToken: token, leaseUntil: expiry(leaseMs), heartbeatAt: sql`clock_timestamp()`, errorCode: null }).where(eq(jobs.id, row.id)).returning()
      // Only interrupted units are reset. Finished checkpoints survive recovery.
      await tx.update(items).set({ state: 'queued', errorCode: null }).where(and(eq(items.jobId, row.id), inArray(items.state, ['running', 'retry_wait'])))
      await event(tx, row.id, row.state === 'running' ? 'lease_recovered' : 'started', { attempt: claimed!.attempt })
      return { job: publicJob(claimed!), lease: { jobId: row.id, token } }
    })
  }
  async heartbeat(lease: KnowledgeLease, leaseMs: number) {
    const [row] = await this.db.update(jobs).set({ heartbeatAt: sql`clock_timestamp()`, leaseUntil: expiry(leaseMs) }).where(fence(lease)).returning({ cancel: jobs.cancelRequestedAt })
    return { valid: Boolean(row), cancelRequested: Boolean(row?.cancel) }
  }
  async startItem(lease: KnowledgeLease, key: string) {
    return this.db.transaction(async tx => {
      await lockKnowledgeLease(tx, lease)
      const [row] = await tx.update(items).set({ state: 'running', attempt: sql`${items.attempt}+1`, errorCode: null }).where(and(eq(items.jobId, lease.jobId), eq(items.itemKey, key), inArray(items.state, ['queued', 'retry_wait']))).returning()
      return row
    })
  }
  async checkpoint(lease: KnowledgeLease, key: string, resultRef: string) {
    await this.db.transaction(tx => checkpointKnowledgeItem(tx, lease, key, resultRef))
  }
  async failItem(lease: KnowledgeLease, key: string, errorCode: string) {
    await this.db.transaction(async tx => { await lockKnowledgeLease(tx, lease); await tx.update(items).set({ state: 'failed', errorCode: safeCode(errorCode) }).where(and(eq(items.jobId, lease.jobId), eq(items.itemKey, key), eq(items.state, 'running'))) })
  }
  async finish(lease: KnowledgeLease) {
    return this.db.transaction(async tx => {
      const job = await lockKnowledgeLease(tx, lease, true), units = await tx.select({ state: items.state }).from(items).where(eq(items.jobId, lease.jobId))
      if (!job.cancelRequestedAt && units.some(item => ['queued', 'running', 'retry_wait'].includes(item.state))) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'Task units are still incomplete.')
      const state = job.cancelRequestedAt ? 'canceled' : units.every(item => item.state === 'succeeded') ? 'succeeded' : 'failed'
      await tx.update(jobs).set({ state, ...noLease }).where(eq(jobs.id, lease.jobId))
      if (state === 'canceled') await tx.update(items).set({ state: 'canceled' }).where(and(eq(items.jobId, lease.jobId), inArray(items.state, ['queued', 'running', 'retry_wait'])))
      await event(tx, lease.jobId, state); return state
    })
  }
  async fail(lease: KnowledgeLease, errorCode: string, retryDelayMs?: number) {
    await this.db.transaction(async tx => {
      const job = await lockKnowledgeLease(tx, lease, true)
      const state = job.cancelRequestedAt ? 'canceled' : retryDelayMs === undefined ? 'failed' : 'retry_wait'
      await tx.update(jobs).set({ state, ...noLease, errorCode: safeCode(errorCode), ...(state === 'retry_wait' ? { availableAt: expiry(retryDelayMs!) } : {}) }).where(eq(jobs.id, lease.jobId))
      await tx.update(items).set({ state: state === 'canceled' ? 'canceled' : state === 'retry_wait' ? 'retry_wait' : 'failed', errorCode: safeCode(errorCode) }).where(and(eq(items.jobId, lease.jobId), eq(items.state, 'running')))
      await event(tx, lease.jobId, state, { errorCode: safeCode(errorCode) })
    })
  }
  async cancel(id: string) {
    await this.db.transaction(async tx => {
      const [job] = await tx.select().from(jobs).where(eq(jobs.id, id)).for('update'); if (!job) throw notFound()
      if (['succeeded', 'failed', 'canceled'].includes(job.state) || job.cancelRequestedAt) return
      await tx.update(jobs).set({ cancelRequestedAt: sql`clock_timestamp()`, ...(job.state === 'running' ? {} : { state: 'canceled' as const, ...noLease }) }).where(eq(jobs.id, id))
      if (job.state !== 'running') await tx.update(items).set({ state: 'canceled' }).where(and(eq(items.jobId, id), inArray(items.state, ['queued', 'retry_wait'])))
      await event(tx, id, 'cancel_requested')
    })
  }
  retryPreview(id: string) {
    return this.db.transaction(async tx => {
      const [job] = await tx.select().from(jobs).where(eq(jobs.id, id)); if (!job) throw notFound()
      return (await knowledgeRetryPlan(tx, job)).preview
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  }
  async retry(id: string, confirmation?: KnowledgeRetryJob, actor?: KnowledgeWriteActor) {
    return this.db.transaction(async tx => {
      const [job] = await tx.select().from(jobs).where(eq(jobs.id, id)).for('update'); if (!job) throw notFound()
      const plan = await knowledgeRetryPlan(tx, job, true)
      if ((confirmation?.previewHash && confirmation.previewHash !== plan.preview.fingerprint) || plan.preview.requiresConfirmation && confirmation?.previewHash !== plan.preview.fingerprint) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'Review the current retry costs and task state before confirming this retry.')
      if (plan.preview.uncertainCalls.length && !confirmation?.acknowledgePossibleDuplicateCost) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'The previous supplier receipt is uncertain. Explicitly acknowledge possible duplicate costs before sending a new request.')
      // These reservations provably never crossed dispatch; the old job lease
      // is gone and the locked job prevents it from sending after this release.
      if (plan.unsentCallIds.length) await tx.update(calls).set({ state: 'canceled', costEstimate: '0', usageSource: 'estimate', finishedAt: sql`clock_timestamp()`, errorCode: 'KNOWLEDGE_MANUAL_RETRY_UNSENT' }).where(inArray(calls.id, plan.unsentCallIds))
      for (const [key, generation] of plan.generations) await tx.update(items).set({ state: 'queued', attempt: 0, errorCode: null, callGeneration: generation }).where(and(eq(items.jobId, id), eq(items.itemKey, key)))
      const [row] = await tx.update(jobs).set({ state: 'queued', attempt: 0, cancelRequestedAt: null, errorCode: null, availableAt: sql`clock_timestamp()`, ...noLease }).where(eq(jobs.id, id)).returning()
      await event(tx, id, 'retry_requested', { previousAttempt: job.attempt, newRequestUnits: plan.preview.newRequestUnitKeys.length, uncertainCalls: plan.preview.uncertainCalls.length })
      if (actor) await audit(tx, actor, 'job.retry', 'job', id, plan.preview.fingerprint, null, { acknowledgePossibleDuplicateCost: confirmation?.acknowledgePossibleDuplicateCost ?? false, newRequestUnitKeys: plan.preview.newRequestUnitKeys, uncertainCallIds: plan.preview.uncertainCalls.map(call => call.id), maximumAdditionalUsd: plan.preview.maximumAdditionalUsd })
      return publicJob(row!)
    })
  }
}
