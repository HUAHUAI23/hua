import { and, asc, eq, gt, lte, sql } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { modelProviderLeases } from '../../db/schema'
import { waitForModelRetry } from './call-policy'
import { ModelCallError } from './model-errors'
import { waitForModelResultSave } from './persist-retry'
import { modelQueueTimeout, scaledAdmissionLimits, type AdmissionSlots, type ModelAdmissionLimits, type ModelProviderAdmission, type ModelProviderLease } from './provider-queue'

/** Short transactions protect admission only. No database connection is held during generation. */
export class DrizzleModelProviderQueue implements ModelProviderAdmission {
  private readonly limits: () => ModelAdmissionLimits
  private readonly leaseMs: number
  private readonly heartbeatMs: number
  private readonly pollMs: number
  constructor(private readonly db: MinaDbClient, options: {
    concurrency?: number; maximumWaiting?: number; leaseMs?: number; heartbeatMs?: number; pollMs?: number
    /** Follows limits an administrator changes at runtime; overrides the fixed values. */
    limits?: () => ModelAdmissionLimits
  } = {}) {
    const concurrency = options.concurrency ?? 4, maximumWaiting = options.maximumWaiting ?? 64
    this.limits = options.limits ?? (() => ({ concurrency, maximumWaiting }))
    const initial = this.limits()
    this.leaseMs = options.leaseMs ?? 45_000
    this.heartbeatMs = options.heartbeatMs ?? 10_000
    this.pollMs = options.pollMs ?? 500
    if (![initial.concurrency, initial.maximumWaiting, this.leaseMs, this.heartbeatMs, this.pollMs].every(Number.isSafeInteger)
      || initial.concurrency < 1 || initial.maximumWaiting < 0 || this.heartbeatMs < 1 || this.heartbeatMs >= this.leaseMs || this.pollMs <= 0) {
      throw new Error('Invalid model admission settings.')
    }
  }

  capacity(slots: AdmissionSlots = 1): number { return scaledAdmissionLimits(this.limits(), slots).concurrency }

  async acquire(key: string, input: Parameters<ModelProviderAdmission['acquire']>[1] = {}): Promise<ModelProviderLease> {
    input.signal?.throwIfAborted()
    const started = Date.now(), id = crypto.randomUUID()
    const waitMs = Math.min(input.maximumWaitMs ?? 60_000, (input.deadlineAt ?? Infinity) - started)
    if (waitMs <= 0) throw modelQueueTimeout(started)
    const controller = new AbortController()
    const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal
    const deadline = setTimeout(() => controller.abort(modelQueueTimeout(started)), waitMs)
    // Removing one's own lease only frees capacity, so it needs no channel lock: an
    // admission that still counted it simply admits on its next poll.
    const clean = async () => {
      await this.db.delete(modelProviderLeases).where(and(eq(modelProviderLeases.id, id), eq(modelProviderLeases.channelKey, key)))
    }
    let first = true
    let occupancy: Pick<ModelProviderLease, 'activeAtAdmission' | 'admissionCapacity'> = {}
    try {
      while (true) {
        signal.throwIfAborted()
        const admitted = await waitForModelResultSave(this.db.transaction(async tx => {
          await tx.execute(sql`select set_config('lock_timeout', '3s', true), set_config('statement_timeout', '5s', true)`)
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`model-admission:${key}`}))`)
          signal.throwIfAborted()
          await tx.delete(modelProviderLeases).where(and(eq(modelProviderLeases.channelKey, key), lte(modelProviderLeases.expiresAt, sql`now()`)))
          const rows = await tx.select().from(modelProviderLeases).where(eq(modelProviderLeases.channelKey, key))
            .orderBy(asc(modelProviderLeases.createdAt), asc(modelProviderLeases.id))
          const active = rows.filter(row => row.state === 'running').length
          const queued = rows.filter(row => row.state === 'queued')
          const { concurrency, maximumWaiting } = scaledAdmissionLimits(this.limits(), input.slots)
          if (first) {
            if (queued.length >= maximumWaiting && active + queued.length >= concurrency) throw new ModelCallError('AI_PROVIDER_RATE_LIMITED', { phase: 'queue', retryAfterMs: 1000 })
            const [row] = await tx.insert(modelProviderLeases).values({ id, channelKey: key, state: 'queued',
              expiresAt: sql`now() + ${Math.max(1, waitMs - (Date.now() - started))} * interval '1 millisecond'` }).returning()
            queued.push(row!)
          } else if (!queued.some(row => row.id === id)) throw modelQueueTimeout(started)
          const index = queued.findIndex(row => row.id === id)
          if (index < concurrency - active) {
            await tx.update(modelProviderLeases).set({ state: 'running', expiresAt: sql`now() + ${this.leaseMs} * interval '1 millisecond'` })
              .where(eq(modelProviderLeases.id, id))
            return { activeAtAdmission: active + 1, admissionCapacity: concurrency }
          }
          return false
        }), signal, Math.min(waitMs, 10_000))
        first = false
        if (admitted) { occupancy = admitted; break }
        await waitForModelRetry(this.pollMs, signal)
      }
      clearTimeout(deadline)
      signal.throwIfAborted()
      let released = false, heartbeatPending = false
      const release = () => {
        if (released) return
        released = true
        clearInterval(heartbeat)
        input.signal?.removeEventListener('abort', release)
        // Expiry provides recovery if the database cannot accept cleanup after cancellation/crash.
        void clean().catch(() => {})
      }
      const heartbeat = setInterval(() => {
        if (released || heartbeatPending) return
        heartbeatPending = true
        void waitForModelResultSave(this.db.update(modelProviderLeases)
          .set({ expiresAt: sql`now() + ${this.leaseMs} * interval '1 millisecond'` })
          .where(and(eq(modelProviderLeases.id, id), eq(modelProviderLeases.channelKey, key), eq(modelProviderLeases.state, 'running'), gt(modelProviderLeases.expiresAt, sql`now()`)))
          .returning({ id: modelProviderLeases.id }), signal, Math.min(5000, this.heartbeatMs))
          .then(rows => { if (!rows.length) throw new Error('Model admission lease lost.') })
          .catch(() => {
            controller.abort(new ModelCallError('AI_PROVIDER_UNAVAILABLE', { phase: 'queue', leaseLost: 1 }))
            release()
          }).finally(() => { heartbeatPending = false })
      }, this.heartbeatMs)
      input.signal?.addEventListener('abort', release, { once: true })
      return { signal, waitMs: Date.now() - started, ...occupancy, release }
    } catch (error) {
      clearTimeout(deadline)
      void clean().catch(() => {})
      if ((error instanceof ModelCallError && error.code !== 'AI_RESPONSE_PERSIST_FAILED') || input.signal?.aborted) throw error
      throw new ModelCallError('AI_PROVIDER_UNAVAILABLE', { phase: 'queue' })
    }
  }
}
