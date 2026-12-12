import { and, asc, eq, inArray, lt, lte, or, sql } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { scriptCastSyncJobs } from '../../db/schema'

type Job = typeof scriptCastSyncJobs.$inferSelect
export const CAST_JOB_LEASE_MS = 5 * 60_000

/** Receipt identity is stable across leases: reclaim never resends a paid call. */
export class CastSyncJobStore {
  constructor(private readonly db: MinaDbClient) {}

  async enqueue(input: Pick<Job, 'stepRunId' | 'stageRunId' | 'accountId' | 'scriptId' | 'reason'>, timestamp: Date) {
    await this.db.insert(scriptCastSyncJobs).values({ ...input, availableAt: timestamp, createdAt: timestamp, updatedAt: timestamp }).onConflictDoNothing()
  }

  async claim(now = new Date()) {
    return this.db.transaction(async tx => {
      const [job] = await tx.select().from(scriptCastSyncJobs).where(or(
        and(eq(scriptCastSyncJobs.status, 'pending'), lte(scriptCastSyncJobs.availableAt, now)),
        and(eq(scriptCastSyncJobs.status, 'running'), lte(scriptCastSyncJobs.leaseUntil, now)),
      )).orderBy(asc(scriptCastSyncJobs.availableAt), asc(scriptCastSyncJobs.stepRunId)).limit(1).for('update', { skipLocked: true })
      if (!job) return undefined
      const token = crypto.randomUUID()
      const [claimed] = await tx.update(scriptCastSyncJobs).set({ status: 'running', leaseToken: token,
        leaseUntil: new Date(now.getTime() + CAST_JOB_LEASE_MS), updatedAt: now })
        .where(eq(scriptCastSyncJobs.stepRunId, job.stepRunId)).returning()
      return claimed
    })
  }

  /** Bounded cleanup of finished jobs; receipts keep blocking any second paid call. */
  async pruneDone(before: Date, limit = 500) {
    const removed = await this.db.delete(scriptCastSyncJobs).where(inArray(scriptCastSyncJobs.stepRunId,
      this.db.select({ id: scriptCastSyncJobs.stepRunId }).from(scriptCastSyncJobs)
        .where(and(eq(scriptCastSyncJobs.status, 'done'), lt(scriptCastSyncJobs.updatedAt, before))).limit(limit)))
      .returning({ id: scriptCastSyncJobs.stepRunId })
    return removed.length
  }

  async finish(job: Job, complete: boolean, now = new Date()) {
    await this.db.update(scriptCastSyncJobs).set({ status: complete ? 'done' : 'pending', leaseToken: null, leaseUntil: null,
      availableAt: new Date(now.getTime() + 60_000), updatedAt: now })
      .where(and(eq(scriptCastSyncJobs.stepRunId, job.stepRunId), eq(scriptCastSyncJobs.status, 'running'),
        sql`${scriptCastSyncJobs.leaseToken} = ${job.leaseToken}`))
  }
}
