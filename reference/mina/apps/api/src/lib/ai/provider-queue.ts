import { createHash } from 'node:crypto'
import { DEFAULT_USER_MODEL_CONCURRENCY } from '@mina/contracts/schemas/model-call'
import { ModelCallError } from './model-errors'

/** Same endpoint/key shares capacity across models and both workbenches. No secret leaves this function. */
export const modelProviderQueueKey = (baseUrl?: string, apiKey?: string) =>
  createHash('sha256').update(JSON.stringify([baseUrl?.replace(/\/+$/, ''), apiKey])).digest('hex')

type Waiter = { grant(): void; cancel(error: unknown): void }
type Channel = { active: number; waiting: Waiter[] }

export interface ModelProviderLease { waitMs: number; activeAtAdmission?: number; admissionCapacity?: number; signal?: AbortSignal; release(): void }
export interface ModelAdmissionRequest {
  signal?: AbortSignal
  deadlineAt?: number
  maximumWaitMs?: number
  /**
   * How many units of the configured limits this key may use. A channel pool passes one per
   * channel that takes regular traffic, so adding a channel adds capacity instead of sharing it.
   */
  slots?: AdmissionSlots
}
/**
 * A key's admission units: a count of slots at the configured limit, or one entry per channel with
 * that channel's own concurrency (unset follows the configured limit).
 */
export type AdmissionSlots = number | readonly (number | undefined)[]
export interface ModelProviderAdmission {
  acquire(key: string, input?: ModelAdmissionRequest): Promise<ModelProviderLease>
  /** Current configured capacity; acquisition still enforces contention and later limit changes. */
  capacity?(slots?: AdmissionSlots): number
}

/** A local queue deadline expires before this request can reach a provider. */
export const modelQueueTimeout = (startedAt: number): ModelCallError => new ModelCallError('AI_PROVIDER_TIMEOUT', {
  phase: 'queue', failureSource: 'local_timeout', requestOutcome: 'not_sent', elapsedMs: Math.max(0, Date.now() - startedAt),
})

/** The limits for one key, scaled by its slots. */
export const scaledAdmissionLimits = (limits: ModelAdmissionLimits, slots: AdmissionSlots = 1): ModelAdmissionLimits => {
  if (typeof slots === 'number') {
    const scale = Math.max(1, Math.min(64, Math.floor(slots)))
    return { concurrency: limits.concurrency * scale, maximumWaiting: limits.maximumWaiting * scale }
  }
  const units = slots.slice(0, 64)
  if (!units.length) return limits
  const concurrency = units.reduce<number>((sum, own) => sum + (own !== undefined && own >= 1 ? Math.floor(own) : limits.concurrency), 0)
  // The queue grows with what the key can take, never below one share per channel.
  const shares = Math.max(units.length, Math.ceil(concurrency / limits.concurrency))
  return { concurrency, maximumWaiting: limits.maximumWaiting * shares }
}

/** In-process fallback for standalone factories and tests. Application wiring uses PostgreSQL admission. */
export type ModelAdmissionLimits = { concurrency: number; maximumWaiting: number }

export class ModelProviderQueue implements ModelProviderAdmission {
  private readonly channels = new Map<string, Channel>()
  private readonly limits: () => ModelAdmissionLimits
  /** Pass a function to follow limits an administrator changes at runtime. */
  constructor(concurrency: number | (() => ModelAdmissionLimits) = DEFAULT_USER_MODEL_CONCURRENCY, maximumWaiting = 64) {
    this.limits = typeof concurrency === 'function' ? concurrency : () => ({ concurrency, maximumWaiting })
    const initial = this.limits()
    if (!Number.isInteger(initial.concurrency) || initial.concurrency < 1 || !Number.isInteger(initial.maximumWaiting) || initial.maximumWaiting < 0) {
      throw new Error('Invalid model provider queue limits.')
    }
  }

  capacity(slots: AdmissionSlots = 1): number { return scaledAdmissionLimits(this.limits(), slots).concurrency }

  async acquire(key: string, input: ModelAdmissionRequest = {}) {
    input.signal?.throwIfAborted()
    const started = Date.now()
    const waitMs = Math.min(input.maximumWaitMs ?? 60_000, (input.deadlineAt ?? Infinity) - started)
    if (waitMs <= 0) throw modelQueueTimeout(started)
    const channel = this.channels.get(key) ?? { active: 0, waiting: [] }
    this.channels.set(key, channel)
    const limits = scaledAdmissionLimits(this.limits(), input.slots)
    if (channel.active >= limits.concurrency) {
      if (channel.waiting.length >= limits.maximumWaiting) throw new ModelCallError('AI_PROVIDER_RATE_LIMITED', { phase: 'queue', retryAfterMs: 1000 })
      await new Promise<void>((resolve, reject) => {
        let settled = false
        const cleanup = () => { clearTimeout(timer); input.signal?.removeEventListener('abort', abort) }
        const waiter: Waiter = {
          grant() { if (settled) return; settled = true; cleanup(); channel.active++; resolve() },
          cancel(error) {
            if (settled) return
            settled = true; cleanup()
            const index = channel.waiting.indexOf(waiter)
            if (index !== -1) channel.waiting.splice(index, 1)
            reject(error)
          },
        }
        const abort = () => waiter.cancel(input.signal?.reason ?? new Error('Operation cancelled.'))
        const timer = setTimeout(() => waiter.cancel(modelQueueTimeout(started)), waitMs)
        channel.waiting.push(waiter)
        input.signal?.addEventListener('abort', abort, { once: true })
        if (input.signal?.aborted) abort()
      })
    } else channel.active++
    let released = false
    return {
      waitMs: Date.now() - started, activeAtAdmission: channel.active, admissionCapacity: this.capacity(input.slots),
      release: () => {
        if (released) return
        released = true
        channel.active--
        // A raised limit admits several waiters at once; a lowered one drains as calls finish.
        const { concurrency } = scaledAdmissionLimits(this.limits(), input.slots)
        while (channel.active < concurrency && channel.waiting.length) channel.waiting.shift()!.grant()
        if (!channel.active && !channel.waiting.length) this.channels.delete(key)
      },
    }
  }
}

export const modelProviderQueue = new ModelProviderQueue()
