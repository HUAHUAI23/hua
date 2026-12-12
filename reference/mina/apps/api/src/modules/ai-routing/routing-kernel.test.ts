import { describe, expect, test } from 'bun:test'
import { InMemoryRealtimeHub } from '../../lib/realtime/realtime-bridge'
import { ChannelHealth, cooldownMs } from './channel-health'
import { channelFailure } from './failover'
import { orderChannels, trafficShares } from './route-planner'
import { InMemoryRouteTelemetry, RedisRouteTelemetry } from './route-telemetry'
import { WeightedRotation } from './weighted-rotation'

const httpError = (statusCode: number, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(`HTTP ${statusCode}`), { statusCode, ...extra })

describe('WeightedRotation', () => {
  test('delivers the configured proportions exactly over every cycle, interleaved', () => {
    const rotation = new WeightedRotation()
    const members = [{ id: 'a', weight: 60 }, { id: 'b', weight: 20 }, { id: 'c', weight: 20 }]
    const picks = Array.from({ length: 5 }, () => rotation.pick('seedream', members))
    expect(picks.filter(id => id === 'a')).toHaveLength(3)
    expect(picks.filter(id => id === 'b')).toHaveLength(1)
    expect(picks.filter(id => id === 'c')).toHaveLength(1)
    // Smooth: the heavy member never takes the whole cycle in a row.
    expect(picks.slice(0, 3)).not.toEqual(['a', 'a', 'a'])
    const many = Array.from({ length: 1000 }, () => rotation.pick('seedream', members))
    expect(many.filter(id => id === 'a')).toHaveLength(600)
  })

  test('ignores standby members and forgets members that left', () => {
    const rotation = new WeightedRotation()
    expect(rotation.pick('k', [{ id: 'a', weight: 0 }])).toBeUndefined()
    expect(rotation.pick('k', [{ id: 'a', weight: 0 }, { id: 'b', weight: 5 }])).toBe('b')
    for (let index = 0; index < 7; index += 1) rotation.pick('k', [{ id: 'a', weight: 1 }, { id: 'b', weight: 9 }])
    const after = Array.from({ length: 4 }, () => rotation.pick('k', [{ id: 'c', weight: 1 }, { id: 'b', weight: 1 }]))
    expect(after.filter(id => id === 'c')).toHaveLength(2)
  })

  test('keeps state per key and bounds the number of keys', () => {
    const rotation = new WeightedRotation(2)
    const members = [{ id: 'a', weight: 1 }, { id: 'b', weight: 1 }]
    expect(rotation.pick('one', members)).toBe('a')
    expect(rotation.pick('two', members)).toBe('a')
    expect(rotation.pick('three', members)).toBe('a')
    // `one` was evicted, so it starts a fresh cycle.
    expect(rotation.pick('one', members)).toBe('a')
    expect(rotation.pick('three', members)).toBe('b')
  })
})

describe('channelFailure', () => {
  test('fails over only when the upstream provably created nothing', () => {
    expect(channelFailure(httpError(401))).toEqual({ fault: 'auth', status: 401 })
    expect(channelFailure(httpError(403))).toEqual({ fault: 'auth', status: 403 })
    expect(channelFailure(httpError(404))).toEqual({ fault: 'not_found', status: 404 })
    expect(channelFailure(httpError(429, { responseHeaders: { 'retry-after': '7' } }))).toEqual({ fault: 'rate_limited', status: 429, retryAfterMs: 7000 })
    expect(channelFailure(httpError(503))).toEqual({ fault: 'unavailable', status: 503 })
    expect(channelFailure(Object.assign(new Error('not configured'), { name: 'ProviderRequestNotSentError', code: 'PROVIDER_NOT_CONFIGURED' }))).toEqual({ fault: 'unavailable' })
    expect(channelFailure(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }))).toEqual({ fault: 'unavailable' })
    expect(channelFailure(Object.assign(new Error('invalid'), { code: 'AI_CREDENTIAL_INVALID' }))).toEqual({ fault: 'auth', status: 401 })
  })

  test('never fails over a request problem or an unknown outcome', () => {
    expect(channelFailure(httpError(400))).toBeUndefined()
    expect(channelFailure(httpError(422))).toBeUndefined()
    expect(channelFailure(httpError(400, { providerCode: 'InputImageSensitiveContentDetected' }))).toBeUndefined()
    expect(channelFailure(httpError(400, { message: 'maximum context length exceeded' }))).toBeUndefined()
    expect(channelFailure(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))).toBeUndefined()
    expect(channelFailure(Object.assign(new Error('reset'), { code: 'ECONNRESET' }))).toBeUndefined()
    expect(channelFailure(Object.assign(new Error('too large'), { name: 'ProviderRequestNotSentError', code: 'PROVIDER_REQUEST_TOO_LARGE' }))).toBeUndefined()
  })

  test('treats an exhausted upstream balance as the channel’s fault', () => {
    expect(channelFailure(httpError(429, { message: 'insufficient_quota' }))).toMatchObject({ fault: 'quota' })
    // 蘑菇云 out of balance, and a gateway in front of Ark whose account is unpaid.
    expect(channelFailure(httpError(402, { code: 'insufficient_balance', message: 'balance too low' }))).toMatchObject({ fault: 'quota' })
    expect(channelFailure(httpError(403, { message: 'Request denied by Key Auth check. Consumer account is in arrears' }))).toMatchObject({ fault: 'quota' })
  })
})

describe('ChannelHealth', () => {
  test('opens on failure, backs off, and closes on success', () => {
    let now = 1_000_000
    const health = new ChannelHealth({ now: () => now })
    expect(health.availableAt('a')).toBe(0)
    health.reportFailure('a', { fault: 'unavailable' })
    expect(health.availableAt('a')).toBe(now + 15_000)
    health.reportFailure('a', { fault: 'unavailable' })
    expect(health.availableAt('a')).toBe(now + 30_000)
    expect(health.snapshot('a')).toMatchObject({ state: 'cooling', failures: 2, fault: 'unavailable' })
    now += 31_000
    expect(health.availableAt('a')).toBe(0)
    health.reportSuccess('a')
    expect(health.snapshot('a')).toEqual({ state: 'healthy', failures: 0 })
  })

  test('honours Retry-After and keeps auth faults out for long', () => {
    expect(cooldownMs({ fault: 'rate_limited', retryAfterMs: 2_000 }, 1)).toBe(2_000)
    expect(cooldownMs({ fault: 'rate_limited' }, 3)).toBe(120_000)
    expect(cooldownMs({ fault: 'unavailable' }, 20)).toBe(300_000)
    expect(cooldownMs({ fault: 'auth' }, 1)).toBe(600_000)
  })

  test('shares transitions across replicas through the bridge', () => {
    const hub = new InMemoryRealtimeHub()
    const now = () => 5_000
    const first = new ChannelHealth({ bridge: hub.create(), now })
    const second = new ChannelHealth({ bridge: hub.create(), now })
    first.start(); second.start()
    first.reportFailure('relay', { fault: 'auth' })
    expect(second.availableAt('relay')).toBe(5_000 + 600_000)
    first.reportSuccess('relay')
    expect(second.availableAt('relay')).toBe(0)
    first.stop(); second.stop()
  })
})

describe('orderChannels', () => {
  test('orders the weighted pick, the other weighted channels, standby, then cooling', () => {
    let now = 0
    const health = new ChannelHealth({ now: () => now })
    const rotation = new WeightedRotation()
    const candidates = [
      { id: 'small', weight: 10 }, { id: 'big', weight: 90 }, { id: 'standby', weight: 0 }, { id: 'broken', weight: 50 },
    ]
    health.reportFailure('broken', { fault: 'unavailable' })
    const plan = orderChannels('m', candidates, { health, rotation }).map(candidate => candidate.id)
    expect(plan).toEqual(['big', 'small', 'standby', 'broken'])
    now = 60_000
    const healed = orderChannels('m', candidates, { health, rotation }).map(candidate => candidate.id)
    expect(healed.slice(2)).toEqual(['small', 'standby'])
  })

  test('falls back to standby, then to cooling channels, rather than to nothing', () => {
    const health = new ChannelHealth({ now: () => 0 })
    const rotation = new WeightedRotation()
    health.reportFailure('a', { fault: 'unavailable' })
    health.reportFailure('b', { fault: 'auth' })
    expect(orderChannels('k', [{ id: 'a', weight: 1 }, { id: 'b', weight: 1 }], { health, rotation }).map(c => c.id)).toEqual(['a', 'b'])
    expect(orderChannels('k', [{ id: 'a', weight: 1 }, { id: 's', weight: 0 }], { health, rotation }).map(c => c.id)).toEqual(['s', 'a'])
  })

  test('reports shares as percentages', () => {
    expect(trafficShares([3, 1, 1, 0])).toEqual([60, 20, 20, 0])
    expect(trafficShares([0, 0])).toEqual([0, 0])
  })
})

describe('RouteTelemetry', () => {
  test('counts the last hour in memory', async () => {
    let now = 0
    const telemetry = new InMemoryRouteTelemetry(() => now)
    telemetry.record('a', 'success'); telemetry.record('a', 'failure'); telemetry.record('b', 'success')
    expect(await telemetry.summary(['a', 'b', 'c'])).toEqual({ scope: 'replica', windowMinutes: 60,
      channels: { a: { success: 1, failure: 1 }, b: { success: 1, failure: 0 }, c: { success: 0, failure: 0 } } })
    now = 61 * 60_000
    expect((await telemetry.summary(['a'])).channels.a).toEqual({ success: 0, failure: 0 })
  })

  test('sums shared Redis buckets and falls back to local counts when Redis fails', async () => {
    const store = new Map<string, Map<string, number>>()
    let failing = false
    const bridge = {
      command: async (command: string, args: string[]) => {
        if (failing) throw new Error('redis down')
        if (command === 'HINCRBY') {
          const hash = store.get(args[0]!) ?? new Map<string, number>()
          hash.set(args[1]!, (hash.get(args[1]!) ?? 0) + Number(args[2]))
          store.set(args[0]!, hash)
          return hash.get(args[1]!)
        }
        if (command === 'HGETALL') return Object.fromEntries(store.get(args[0]!) ?? [])
        return 1
      },
    }
    const telemetry = new RedisRouteTelemetry(bridge, 'mina', () => 0)
    telemetry.record('a', 'success'); telemetry.record('a', 'success'); telemetry.record('a', 'failure')
    await Bun.sleep(0)
    expect(await telemetry.summary(['a'])).toMatchObject({ scope: 'cluster', channels: { a: { success: 2, failure: 1 } } })
    failing = true
    expect(await telemetry.summary(['a'])).toMatchObject({ scope: 'replica', channels: { a: { success: 2, failure: 1 } } })
  })
})

describe('channelHealthFailure', () => {
  test('counts timeouts and dropped connections against the channel without allowing failover', async () => {
    const { channelHealthFailure } = await import('./failover')
    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' })
    expect(channelFailure(timeout)).toBeUndefined()
    expect(channelHealthFailure(timeout)).toEqual({ fault: 'unavailable' })
    expect(channelHealthFailure(Object.assign(new Error('reset'), { code: 'ECONNRESET' }))).toEqual({ fault: 'unavailable' })
    expect(channelHealthFailure(httpError(400))).toBeUndefined()
  })
})
