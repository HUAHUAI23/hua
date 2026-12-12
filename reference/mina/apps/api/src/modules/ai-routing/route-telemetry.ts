/**
 * Requests and failures per channel over the last hour, for the administration console. Recording
 * is fire-and-forget on the hot path. Memory keeps the replica's own view; with Redis the counters
 * are shared five-minute hashes, so the console shows the whole fleet. A Redis failure falls back to
 * the replica's own numbers rather than to an empty chart.
 */
import type { RealtimeBridge } from '../../lib/realtime/realtime-bridge'

export type RouteOutcome = 'success' | 'failure'

export interface RouteTrafficSummary {
  /** `cluster` when every replica's traffic is counted, `replica` when only this one's. */
  scope: 'cluster' | 'replica'
  windowMinutes: number
  channels: Record<string, { success: number; failure: number }>
}

export interface RouteTelemetry {
  record(id: string, outcome: RouteOutcome): void
  summary(ids: readonly string[]): Promise<RouteTrafficSummary>
}

const BUCKET_MS = 5 * 60 * 1000
const WINDOW_BUCKETS = 12

const bucketOf = (now: number): number => Math.floor(now / BUCKET_MS)

export class InMemoryRouteTelemetry implements RouteTelemetry {
  readonly #buckets = new Map<number, Map<string, { success: number; failure: number }>>()

  constructor(private readonly now: () => number = Date.now) {}

  record(id: string, outcome: RouteOutcome): void {
    const bucket = bucketOf(this.now())
    let counts = this.#buckets.get(bucket)
    if (!counts) {
      counts = new Map()
      this.#buckets.set(bucket, counts)
      for (const key of this.#buckets.keys()) if (key <= bucket - WINDOW_BUCKETS) this.#buckets.delete(key)
    }
    const entry = counts.get(id) ?? { success: 0, failure: 0 }
    entry[outcome] += 1
    counts.set(id, entry)
  }

  async summary(ids: readonly string[]): Promise<RouteTrafficSummary> {
    return { scope: 'replica', windowMinutes: (WINDOW_BUCKETS * BUCKET_MS) / 60_000, channels: this.localCounts(ids) }
  }

  localCounts(ids: readonly string[]): RouteTrafficSummary['channels'] {
    const since = bucketOf(this.now()) - WINDOW_BUCKETS
    const channels: RouteTrafficSummary['channels'] = Object.fromEntries(ids.map(id => [id, { success: 0, failure: 0 }]))
    for (const [bucket, counts] of this.#buckets) {
      if (bucket <= since) continue
      for (const id of ids) {
        const entry = counts.get(id)
        if (entry) { channels[id]!.success += entry.success; channels[id]!.failure += entry.failure }
      }
    }
    return channels
  }
}

export class RedisRouteTelemetry implements RouteTelemetry {
  readonly #local: InMemoryRouteTelemetry

  constructor(
    private readonly bridge: Pick<RealtimeBridge, 'command'>,
    private readonly prefix: string,
    private readonly now: () => number = Date.now,
  ) {
    this.#local = new InMemoryRouteTelemetry(now)
  }

  record(id: string, outcome: RouteOutcome): void {
    this.#local.record(id, outcome)
    const key = this.#key(bucketOf(this.now()))
    void this.bridge.command('HINCRBY', [key, `${id}|${outcome === 'success' ? 's' : 'f'}`, '1'])
      // A field's first increment is the only write that needs to (re)arm the bucket's expiry.
      .then(value => Number(value) === 1
        ? this.bridge.command('EXPIRE', [key, String(Math.ceil((WINDOW_BUCKETS + 2) * BUCKET_MS / 1000))])
        : undefined)
      .catch(() => undefined)
  }

  async summary(ids: readonly string[]): Promise<RouteTrafficSummary> {
    const current = bucketOf(this.now())
    try {
      const hashes = await Promise.all(Array.from({ length: WINDOW_BUCKETS }, (_, index) =>
        this.bridge.command('HGETALL', [this.#key(current - index)])))
      const channels: RouteTrafficSummary['channels'] = Object.fromEntries(ids.map(id => [id, { success: 0, failure: 0 }]))
      for (const hash of hashes) {
        for (const [field, raw] of hashEntries(hash)) {
          const separator = field.lastIndexOf('|')
          const entry = channels[field.slice(0, separator)]
          if (!entry) continue
          entry[field.slice(separator + 1) === 's' ? 'success' : 'failure'] += Number(raw) || 0
        }
      }
      return { scope: 'cluster', windowMinutes: (WINDOW_BUCKETS * BUCKET_MS) / 60_000, channels }
    } catch {
      return this.#local.summary(ids)
    }
  }

  #key(bucket: number): string {
    return `${this.prefix}:ai-route:stats:${bucket}`
  }
}

/** Bun returns HGETALL as an object; other clients as a flat field/value array. */
const hashEntries = (value: unknown): [string, unknown][] => {
  if (Array.isArray(value)) {
    const entries: [string, unknown][] = []
    for (let index = 0; index + 1 < value.length; index += 2) entries.push([String(value[index]), value[index + 1]])
    return entries
  }
  return value && typeof value === 'object' ? Object.entries(value) : []
}
