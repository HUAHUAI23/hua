/**
 * A circuit breaker per channel. Consecutive failures open it for a cooldown; when the cooldown
 * ends the next request is the probe, and a success closes it. Reads are in memory on every
 * request. With the Redis bridge every transition is broadcast, so a key that just failed on one
 * replica is skipped by all of them; without it each replica learns on its own.
 */
import { appLogger, type AppLogger } from '../../lib/logger/logger'
import type { RealtimeBridge } from '../../lib/realtime/realtime-bridge'
import type { ChannelFailure, ChannelFault } from './failover'

const CHANNEL = 'ai-route-health'
const SECOND = 1000
const MINUTE = 60 * SECOND
/** Faults an operator has to fix: retrying sooner only spends requests on a known answer. */
const LONG_COOLDOWN_MS = 10 * MINUTE
const MAX_BACKOFF_MS = 5 * MINUTE

export interface ChannelHealthSnapshot {
  state: 'healthy' | 'cooling'
  failures: number
  /** Epoch milliseconds when a cooling channel is tried first again. */
  until?: number
  fault?: ChannelFault
  lastFailureAt?: number
}

interface Entry {
  failures: number
  until: number
  fault: ChannelFault
  lastFailureAt: number
}

type Transition = { id: string; failures: number; until: number; fault?: ChannelFault; at: number }

export const cooldownMs = (failure: ChannelFailure, failures: number): number => {
  const doubling = (base: number) => Math.min(MAX_BACKOFF_MS, base * 2 ** Math.max(0, Math.min(failures - 1, 10)))
  switch (failure.fault) {
    case 'auth':
    case 'quota':
    case 'not_found':
    case 'endpoint':
      return LONG_COOLDOWN_MS
    case 'rate_limited':
      return failure.retryAfterMs !== undefined
        ? Math.min(LONG_COOLDOWN_MS, Math.max(SECOND, failure.retryAfterMs))
        : doubling(30 * SECOND)
    case 'unavailable':
      return failure.retryAfterMs !== undefined
        ? Math.min(LONG_COOLDOWN_MS, Math.max(SECOND, failure.retryAfterMs))
        : doubling(15 * SECOND)
  }
}

export interface ChannelHealthReader {
  /** 0 when the channel may take traffic now; otherwise when its cooldown ends. */
  availableAt(id: string): number
}

export class ChannelHealth implements ChannelHealthReader {
  readonly #entries = new Map<string, Entry>()
  readonly #now: () => number
  #stop: (() => void) | undefined

  constructor(private readonly options: {
    bridge?: Pick<RealtimeBridge, 'publish' | 'subscribe'>
    now?: () => number
    logger?: Pick<AppLogger, 'warn'>
    maxEntries?: number
  } = {}) {
    this.#now = options.now ?? Date.now
  }

  start(): void {
    if (this.#stop || !this.options.bridge) return
    this.#stop = this.options.bridge.subscribe(CHANNEL, payload => {
      try { this.#applyRemote(payload as Transition) }
      catch (error) { (this.options.logger ?? appLogger).warn({ error }, 'Ignoring a malformed channel health update.') }
    })
  }

  stop(): void {
    this.#stop?.()
    this.#stop = undefined
  }

  availableAt(id: string): number {
    const entry = this.#entries.get(id)
    return entry && entry.until > this.#now() ? entry.until : 0
  }

  snapshot(id: string): ChannelHealthSnapshot {
    const entry = this.#entries.get(id)
    if (!entry) return { state: 'healthy', failures: 0 }
    const cooling = entry.until > this.#now()
    return {
      state: cooling ? 'cooling' : 'healthy',
      failures: entry.failures,
      ...(cooling ? { until: entry.until } : {}),
      fault: entry.fault,
      lastFailureAt: entry.lastFailureAt,
    }
  }

  reportFailure(id: string, failure: ChannelFailure): void {
    const now = this.#now()
    const failures = (this.#entries.get(id)?.failures ?? 0) + 1
    const entry: Entry = { failures, until: now + cooldownMs(failure, failures), fault: failure.fault, lastFailureAt: now }
    this.#set(id, entry)
    this.options.bridge?.publish(CHANNEL, { id, failures, until: entry.until, fault: failure.fault, at: now } satisfies Transition)
  }

  reportSuccess(id: string): void {
    // The common case — a healthy channel answering — touches nothing and broadcasts nothing.
    if (!this.#entries.delete(id)) return
    this.options.bridge?.publish(CHANNEL, { id, failures: 0, until: 0, at: this.#now() } satisfies Transition)
  }

  #applyRemote(transition: Transition): void {
    if (!transition || typeof transition.id !== 'string') return
    if (transition.failures <= 0) { this.#entries.delete(transition.id); return }
    const current = this.#entries.get(transition.id)
    // Keep whichever cooldown reaches further: the two replicas saw different failures.
    if (current && current.until >= transition.until) return
    this.#set(transition.id, {
      failures: Math.max(current?.failures ?? 0, transition.failures),
      until: transition.until,
      fault: transition.fault ?? current?.fault ?? 'unavailable',
      lastFailureAt: transition.at,
    })
  }

  #set(id: string, entry: Entry): void {
    this.#entries.delete(id)
    this.#entries.set(id, entry)
    const limit = this.options.maxEntries ?? 10_000
    if (this.#entries.size > limit) this.#entries.delete(this.#entries.keys().next().value!)
  }
}
