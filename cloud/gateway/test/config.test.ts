import { expect, it } from 'bun:test'
import { loadGatewayConfig } from '../src/config.ts'

const keys = JSON.stringify({ active: '1', keys: { 1: Buffer.alloc(32, 7).toString('base64') } })
const model = { provider: 'vendor', context_tokens: 1000, overhead_tokens: 10, tiers: { studio: 2 } }
const load = (config: unknown, changes = {}) => loadGatewayConfig({
  HUA_CLOUD_ENV: 'development', HUA_CLOUD_DATABASE_URL: 'postgres://localhost/test', HUA_CLOUD_REDIS_URL: 'redis://localhost',
  HUA_CLOUD_JWT_SECRET: 'x'.repeat(32), HUA_CLOUD_PUBLIC_URL: 'https://cloud.example.test', HUA_CLOUD_CHANNEL_KEYS: keys,
  HUA_CLOUD_GATEWAY_CONFIG: typeof config === 'string' ? config : JSON.stringify(config), ...changes,
})

it('fills in every limit from the models alone', () => {
  const config = load({ llm: { chat: model } })
  expect(config.models.get('chat')).toEqual({
    provider: 'vendor', contextTokens: 1000, overheadTokens: 10, tiers: new Map([['studio', 2]]),
  })
  expect(config.channelKeys.active).toBe('1')
  expect(config.admission.rateLimits.ip).toEqual({ limit: 600, windowMs: 60_000 })
  expect(config.delivery).toEqual({ concurrency: 2, maxBytes: 134_217_728 })
  expect(load({ llm: {}, delivery: { concurrency: 1, max_bytes: 4096 } }).delivery)
    .toEqual({ concurrency: 1, maxBytes: 4096 })
  expect(() => load({ llm: {}, delivery: { concurrency: 0 } })).toThrow('delivery.concurrency')
  expect(config.stream.totalMs).toBe(1_800_000)
})

it('names the invalid setting without quoting it', () => {
  const invalid = 'Invalid Cloud gateway configuration for: '
  expect(() => load('secret')).toThrow(new RegExp(`^${invalid}HUA_CLOUD_GATEWAY_CONFIG$`))
  expect(() => load({ llm: { chat: { ...model, context_tokens: 0 } } }))
    .toThrow(invalid + 'HUA_CLOUD_GATEWAY_CONFIG.llm.chat.context_tokens')
  // The listener would cut the connection before this limit.
  expect(() => load({ llm: {}, stream: { idle_ms: 600_000 } })).toThrow('HUA_CLOUD_GATEWAY_CONFIG.stream.idle_ms')
  expect(() => load({ llm: {} }, { HUA_CLOUD_CHANNEL_KEYS: 'secret' })).toThrow(new RegExp(`^${invalid}HUA_CLOUD_CHANNEL_KEYS$`))
})

it('binds supported media keys to their billing dimensions and accepts only exact HTTPS origins', () => {
  const key = 'video/volcengine/doubao-seedance-2-0-260128'
  const entry = { provider: 'ark', tiers: { studio: 1 }, max: 15, spec: { resolution: ['720p'] } }
  const config = load({ llm: {}, media: { [key]: entry } })
  expect(config.media.get(key)?.billing).toEqual({ provider: 'ark', param: 'durationSeconds', max: 15, spec: entry.spec })
  expect(() => load({ llm: {}, media: { unknown: entry } })).toThrow('HUA_CLOUD_GATEWAY_CONFIG.media')
  for (const origin of ['http://files.test', 'https://files.test/path', 'https://user@files.test']) {
    expect(() => load({ llm: {}, delivery: { origins: [origin] } })).toThrow('delivery.origins')
  }
  expect(() => load({ llm: {} }, { HUA_CLOUD_WORKER_TOKEN: 'short' })).toThrow('HUA_CLOUD_WORKER_TOKEN')
})
