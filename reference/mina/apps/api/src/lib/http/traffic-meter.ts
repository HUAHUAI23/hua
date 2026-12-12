import { appLogger } from '../logger/logger'

/**
 * Per-process egress ledger. It records sizes only (never bodies), so a billing
 * spike can be traced to a route, a realtime channel or an outbound host by
 * reading the periodic summary log next to the gateway's numbers.
 */
type Entry = { count: number; rawBytes: number; sentBytes: number }

export type TrafficChannel = 'http' | 'realtime' | 'outbound'

const MAX_KEYS = 512
const SUMMARY_TOP = 20

export class TrafficMeter {
  readonly #entries = new Map<string, Entry>()
  #since = Date.now()

  /** `rawBytes` is the uncompressed payload; `sentBytes` what left the process. */
  record(channel: TrafficChannel, key: string, rawBytes: number, sentBytes = rawBytes): void {
    const id = `${channel} ${key}`
    let entry = this.#entries.get(id)
    if (!entry) {
      // A bounded ledger: unexpected key cardinality folds into one bucket.
      const bucket = this.#entries.size >= MAX_KEYS ? `${channel} (other)` : id
      entry = this.#entries.get(bucket) ?? { count: 0, rawBytes: 0, sentBytes: 0 }
      this.#entries.set(bucket, entry)
    }
    entry.count += 1
    entry.rawBytes += rawBytes
    entry.sentBytes += sentBytes
  }

  /** Returns and resets the window; the largest senders first. */
  drain(): { since: string; until: string; totalSentBytes: number; top: Array<{ key: string } & Entry> } {
    const until = Date.now()
    const rows = [...this.#entries].map(([key, entry]) => ({ key, ...entry }))
    rows.sort((a, b) => b.sentBytes - a.sentBytes)
    const summary = {
      since: new Date(this.#since).toISOString(),
      until: new Date(until).toISOString(),
      totalSentBytes: rows.reduce((sum, row) => sum + row.sentBytes, 0),
      top: rows.slice(0, SUMMARY_TOP),
    }
    this.#entries.clear()
    this.#since = until
    return summary
  }
}

export const trafficMeter = new TrafficMeter()

/** Logs one summary per window; quiet windows log nothing. */
export const startTrafficSummaryLog = (intervalMs = 10 * 60_000, meter = trafficMeter): (() => void) => {
  const timer = setInterval(() => {
    const summary = meter.drain()
    if (summary.top.length) appLogger.info({ traffic: summary }, 'Traffic summary.')
  }, intervalMs)
  timer.unref?.()
  return () => clearInterval(timer)
}

/** Request bodies the server sends to other hosts, measured where the size is known up front. */
export const outboundBodyBytes = (body: unknown): number | undefined => {
  if (body === undefined || body === null) return 0
  if (typeof body === 'string') return Buffer.byteLength(body)
  if (body instanceof ArrayBuffer) return body.byteLength
  if (ArrayBuffer.isView(body)) return body.byteLength
  if (body instanceof Blob) return body.size
  if (body instanceof URLSearchParams) return Buffer.byteLength(body.toString())
  if (body instanceof FormData) {
    let bytes = 0
    body.forEach((value, name) => { bytes += Buffer.byteLength(name) + (typeof value === 'string' ? Buffer.byteLength(value) : value.size) })
    return bytes
  }
  return undefined
}

/**
 * Counts what the server itself sends out through `fetch` (AI providers,
 * relays, webhooks), keyed by destination host. Streamed bodies of unknown
 * length are counted as requests only.
 */
export const instrumentOutboundFetch = (meter = trafficMeter): (() => void) => {
  const original = globalThis.fetch
  const instrumented = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    try {
      const url = input instanceof Request ? input.url : String(input)
      const host = new URL(url).host
      const bytes = outboundBodyBytes(init?.body ?? undefined)
      meter.record('outbound', host, bytes ?? 0)
    } catch { /* Metering never fails a request. */ }
    return original(input, init)
  }) as typeof fetch
  Object.assign(instrumented, original)
  globalThis.fetch = instrumented
  return () => { globalThis.fetch = original }
}
