import { createHash } from 'node:crypto'
import { and, desc, eq, or, lt, ne } from 'drizzle-orm'
import type { MediaObservation } from '@mina/contracts/modules/production/edit-protocol'
import type { MinaDbClient } from '../../db/client'
import { mediaViewings, mediaProcessingJobs } from '../../db/schema'
export interface ViewingKey { accountId: string; mediaObjectId: string; rangeFromMs: number; rangeToMs: number; density: string; model: string; method: 'video' | 'frames'
  /**
   * A viewing of the whole material, found whatever end it recorded: a later probe can measure the
   * same file a few milliseconds longer or shorter, and that is no reason to watch it again.
   */
  whole?: boolean }
export interface ViewingRecord extends ViewingKey { result: MediaObservation; metadata?: { tokens?: number; bytes?: number; elapsedMs?: number; fallbackReason?: string } }
export interface ViewingRepository {
  find(key: ViewingKey): Promise<ViewingRecord | undefined>
  save(record: ViewingRecord): Promise<void>
  exclusive<T>(key: { accountId: string; id: string }, run: (signal: AbortSignal) => Promise<T>): Promise<T>
}
export class DrizzleViewingRepository implements ViewingRepository {
  constructor(private readonly db: MinaDbClient) {}
  async find(k: ViewingKey) {
    const [row] = await this.db.select().from(mediaViewings).where(and(eq(mediaViewings.accountId, k.accountId), eq(mediaViewings.mediaObjectId, k.mediaObjectId), eq(mediaViewings.rangeFromMs, k.rangeFromMs), ...(k.whole ? [] : [eq(mediaViewings.rangeToMs, k.rangeToMs)]), eq(mediaViewings.density, k.density), eq(mediaViewings.model, k.model), eq(mediaViewings.method, k.method))).orderBy(desc(mediaViewings.createdAt)).limit(1)
    return row ? { ...row, metadata: row.metadata ?? {} } : undefined
  }
  async save({ whole: _whole, ...record }: ViewingRecord) { await this.db.insert(mediaViewings).values({ ...record, id: `viewing_${crypto.randomUUID()}` }).onConflictDoNothing() }
  async exclusive<T>(key: { accountId: string; id: string }, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const id = `watch_${createHash('sha256').update(key.id).digest('hex')}`, token = crypto.randomUUID()
    const [reserved] = await this.db.insert(mediaProcessingJobs).values({ id, key: id, kind: 'watch', accountId: key.accountId, status: 'running', leaseToken: token, leaseUntil: new Date(Date.now() + 90_000) })
      .onConflictDoUpdate({ target: mediaProcessingJobs.key, set: { status: 'running', leaseToken: token, leaseUntil: new Date(Date.now() + 90_000), updatedAt: new Date() },
        where: or(ne(mediaProcessingJobs.status, 'running'), lt(mediaProcessingJobs.leaseUntil, new Date()))! }).returning()
    if (!reserved) throw new Error('This material is already being watched. Try again when that viewing finishes.')
    const controller = new AbortController()
    let renewing = false
    const heartbeat = setInterval(() => {
      if (renewing) return
      renewing = true
      void this.db.update(mediaProcessingJobs).set({ leaseUntil: new Date(Date.now() + 90_000), updatedAt: new Date() })
        .where(and(eq(mediaProcessingJobs.id, id), eq(mediaProcessingJobs.leaseToken, token))).returning({ id: mediaProcessingJobs.id })
        .then(rows => { if (!rows.length) controller.abort(new Error('The viewing reservation was lost.')) })
        .catch(error => controller.abort(error)).finally(() => { renewing = false })
    }, 20_000)
    heartbeat.unref()
    try { return await run(controller.signal) }
    finally {
      clearInterval(heartbeat)
      await this.db.delete(mediaProcessingJobs).where(and(eq(mediaProcessingJobs.id, id), eq(mediaProcessingJobs.leaseToken, token)))
    }
  }
}
