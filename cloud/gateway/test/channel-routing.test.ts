import { expect, it } from 'bun:test'
import { classifyFailure, cooldownMs, defaultCooldowns } from '../src/channels/failover.ts'
import { WeightedRotation } from '../src/channels/rotation.ts'
import { supports } from '../src/channels/selection.ts'

const failure = (fields: Record<string, unknown>) => Object.assign(new Error('sample'), fields)
const channel = (channelId: string, weight: bigint) => ({ channelId, weight })
const ids = (channels: { channelId: string }[]) => channels.map(({ channelId }) => channelId).join('')

it.each([
  [{ statusCode: 401 }, { fault: 'auth' }],
  [{ statusCode: 402 }, { fault: 'quota' }],
  [{ statusCode: 403 }, { fault: 'auth' }],
  [{ statusCode: 403, providerCode: 'AccountOverdueError' }, { fault: 'quota' }],
  [{ statusCode: 404 }, { fault: 'not_found' }],
  [{ statusCode: 429, retryAfterMs: 7000 }, { fault: 'rate_limited', retryAfterMs: 7000 }],
  [{ statusCode: 429, retryAfterMs: Number.NaN }, { fault: 'rate_limited' }],
  [{ statusCode: 429, providerCode: 'insufficient_quota' }, { fault: 'quota' }],
  [{ code: 'ECONNREFUSED' }, { fault: 'unavailable' }],
  [{ code: 'HUA_GEN_CONNECTION_MISSING' }, { fault: 'unavailable' }],
])('%j is a confirmed refusal another channel may take', (fields, expected) => {
  expect(classifyFailure(failure(fields))).toEqual({ kind: 'declined', ...expected } as never)
})

it.each([
  { statusCode: 400 }, { statusCode: 413 }, { statusCode: 422 },
  { statusCode: 403, code: 'HUA_GEN_CONTENT_REJECTED' }, { code: 'HUA_GEN_REAL_PERSON_REJECTED' },
  { code: 'HUA_GEN_INVALID_CONFIG' },
])('%j ends the request without blaming the channel', fields => {
  expect(classifyFailure(failure(fields))).toEqual({ kind: 'rejected' })
})

it.each([
  { name: 'TimeoutError' }, { code: 'ECONNRESET' }, { code: 'HUA_GEN_PROVIDER_RETRYABLE' },
  { statusCode: 200, code: 'HUA_GEN_PROVIDER_FAILED' },
  { statusCode: 408 }, { statusCode: 500 }, { statusCode: 502 }, { statusCode: 503, retryAfterMs: 1000 }, { statusCode: 504 },
])('%j leaves the outcome unknown and cools the channel', fields => {
  expect(classifyFailure(failure(fields))).toEqual({ kind: 'unknown', fault: 'unavailable' })
})

it('cancellation, conflicts and thrown non-errors never permit another channel', () => {
  expect(classifyFailure(new DOMException('stopped', 'AbortError'))).toEqual({ kind: 'unknown' })
  expect(classifyFailure(failure({ statusCode: 409 }))).toEqual({ kind: 'unknown' })
  for (const thrown of [undefined, null, 'text']) expect(classifyFailure(thrown).kind).toBe('unknown')
})

it('honours Retry-After for transient faults and keeps operator faults out at least as long as configured', () => {
  const cooldown = (fault: 'auth' | 'rate_limited' | 'unavailable', retry?: number) => cooldownMs(fault, retry, defaultCooldowns)
  expect(cooldown('unavailable')).toBe(15_000)
  expect(cooldown('rate_limited')).toBe(30_000)
  expect(cooldown('rate_limited', 2000)).toBe(2000)
  expect(cooldown('rate_limited', 3_600_000)).toBe(3_600_000)
  expect(cooldown('rate_limited', 1e12)).toBe(defaultCooldowns.max)
  expect(cooldown('auth', 2000)).toBe(600_000)
})

it('rotation delivers the exact weights, interleaved, and puts standby channels last', () => {
  const rotation = new WeightedRotation()
  const pool = [channel('s', 0n), channel('b', 1n), channel('a', 3n), channel('c', 1n)]
  const orders = Array.from({ length: 500 }, () => ids(rotation.order('sample', pool)))
  expect(orders.slice(0, 5).map(order => order[0]).join('')).toBe('abaca')
  expect(orders.filter(order => order.startsWith('a'))).toHaveLength(300)
  expect(orders.filter(order => order.startsWith('b'))).toHaveLength(100)
  expect(new Set(orders)).toEqual(new Set(['abcs', 'bacs', 'cabs']))
  expect(ids(rotation.order('sample', [channel('s', 0n), channel('t', 0n)]))).toBe('st')
  expect(rotation.order('sample', [])).toEqual([])
})

it('requests that narrow the pool differently keep separate cycles, bounded in number', () => {
  const rotation = new WeightedRotation(2)
  const first = (model: string, ...names: string[]) => rotation.order(model, names.map(name => channel(name, 1n)))[0]?.channelId
  expect([first('m', 'a', 'b'), first('m', 'a', 'c'), first('m', 'a', 'b'), first('m', 'a', 'c')]).toEqual(['a', 'a', 'b', 'c'])
  expect([first('m', 'a', 'b'), first('m', 'a', 'c'), first('n', 'a', 'b')]).toEqual(['a', 'a', 'a'])
  // The oldest pool was evicted halfway through its cycle and starts again. The other continues.
  expect([first('n', 'a', 'b'), first('m', 'a', 'b')]).toEqual(['b', 'a'])
})

it('rotation keeps weights beyond the safe integer range exact', () => {
  const rotation = new WeightedRotation()
  const pool = [channel('a', 9007199254740992n), channel('b', 9007199254740993n)]
  expect(ids(rotation.order('sample', pool))).toBe('ba')
})

it('capabilities match minimums, listed values and flags, and fail closed', () => {
  const capabilities = { max_images: 4, sizes: ['1k', '2k'], tools: true, broken: 'yes' }
  expect(supports(capabilities, {})).toBe(true)
  expect(supports(capabilities, { max_images: 4, sizes: '2k', tools: true })).toBe(true)
  for (const requires of [{ max_images: 5 }, { sizes: '4k' }, { broken: true }, { missing: 1 }, { constructor: true }] as const) {
    expect(supports(capabilities, requires)).toBe(false)
  }
})
