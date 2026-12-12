import { and, eq, sql } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { mediaProcessingJobs } from '../../db/schema'

export type MediaJob = typeof mediaProcessingJobs.$inferSelect
export const MEDIA_LEASE_MS = 90_000

/** Every transition is fenced by its attempt token; no transaction spans media or model I/O. */
export class MediaJobsRepository {
  constructor(private readonly db: MinaDbClient) {}

  async enqueue(input: { accountId: string; mediaObjectId: string; userId?: string; workflowId?: string; key: string; kind: string }) {
    await this.db.insert(mediaProcessingJobs).values({ ...input, id: `media_job_${crypto.randomUUID()}` }).onConflictDoNothing()
  }

  async claim(kind: string): Promise<MediaJob | undefined> {
    return this.db.transaction(async tx => {
      const rows = await tx.execute(sql`select id from media_processing_jobs where kind=${kind}
        and ((status='queued' and available_at <= now()) or (status='running' and lease_until < now()))
        order by available_at, created_at limit 1 for update skip locked`)
      const candidate = rows[0] as { id: string } | undefined
      if (!candidate) return undefined
      const [job] = await tx.update(mediaProcessingJobs).set({ status: 'running', attempt: sql`${mediaProcessingJobs.attempt}+1`, leaseToken: crypto.randomUUID(), leaseUntil: new Date(Date.now() + MEDIA_LEASE_MS), updatedAt: new Date() }).where(eq(mediaProcessingJobs.id, candidate.id)).returning()
      return job
    })
  }

  async renew(job: MediaJob) {
    const rows = await this.db.update(mediaProcessingJobs).set({ leaseUntil: new Date(Date.now() + MEDIA_LEASE_MS), updatedAt: new Date() })
      .where(and(eq(mediaProcessingJobs.id, job.id), eq(mediaProcessingJobs.status, 'running'), eq(mediaProcessingJobs.leaseToken, job.leaseToken!))).returning({ id: mediaProcessingJobs.id })
    return rows.length > 0
  }

  async finish(job: MediaJob, error?: string, metadata?: Record<string, unknown>) {
    const retry = Boolean(error && job.attempt < 3)
    const rows = await this.db.update(mediaProcessingJobs).set({ status: retry ? 'queued' : error ? 'failed' : 'succeeded',
      error: error?.slice(0, 1000) ?? null, metadata: metadata ?? null, leaseToken: null, leaseUntil: null,
      availableAt: new Date(Date.now() + Math.min(600_000, 30_000 * 2 ** job.attempt)), updatedAt: new Date() })
      .where(and(eq(mediaProcessingJobs.id, job.id), eq(mediaProcessingJobs.status, 'running'), eq(mediaProcessingJobs.leaseToken, job.leaseToken!))).returning({ id: mediaProcessingJobs.id })
    return rows.length > 0
  }
}
