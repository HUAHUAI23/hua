import { expect, it } from 'bun:test'
import { loadConfig, loadEntitlementKeys, loadWorkerConfig } from './config.ts'

const env = {
  HUA_CLOUD_ENV: 'development', HUA_CLOUD_DATABASE_URL: 'postgres://localhost/test', HUA_CLOUD_REDIS_URL: 'redis://localhost',
  HUA_CLOUD_JWT_SECRET: 'x'.repeat(32), HUA_CLOUD_PUBLIC_URL: 'http://localhost:3100',
}

it.each([
  ['paymentKeys', 'HUA_CLOUD_PAYMENT_KEYS'], ['entitlementKeys', 'HUA_CLOUD_ENTITLEMENT_KEYS'],
] as const)('reads versioned %s and names only the variable when they are invalid', (field, name) => {
  const load = (keys: string) => loadConfig({ ...env, [name]: keys })
  expect(loadConfig(env)[field]).toBeUndefined()
  const key = Buffer.alloc(32, 7)
  const keys = load(JSON.stringify({ active: '2', keys: { 1: key.toString('base64'), 2: key.toString('base64') } }))[field]
  expect(keys?.active).toBe('2')
  expect(keys?.keys.get('1')).toEqual(key)
  for (const invalid of [
    'secret-text', '{}', JSON.stringify({ active: '1', keys: { 1: 'c2VjcmV0' } }),
    JSON.stringify({ active: '2', keys: { 1: key.toString('base64') } }),
  ]) expect(() => load(invalid)).toThrow(new RegExp('^Invalid Cloud API configuration for: ' + name + '$'))
})

it('loads entitlement keys alone for the rotation script and never quotes them', () => {
  const HUA_CLOUD_ENTITLEMENT_KEYS = JSON.stringify({ active: '1', keys: { 1: Buffer.alloc(32, 7).toString('base64') } })
  expect(loadEntitlementKeys({ HUA_CLOUD_ENTITLEMENT_KEYS }).active).toBe('1')
  for (const invalid of [undefined, 'secret-text']) {
    expect(() => loadEntitlementKeys({ HUA_CLOUD_ENTITLEMENT_KEYS: invalid }))
      .toThrow(/^Invalid Cloud API configuration for: HUA_CLOUD_ENTITLEMENT_KEYS$/)
  }
})

it('needs only the database, public origin and payment keys for the worker', () => {
  const { HUA_CLOUD_ENV, HUA_CLOUD_DATABASE_URL, HUA_CLOUD_PUBLIC_URL } = env
  const HUA_CLOUD_PAYMENT_KEYS = JSON.stringify({ active: '1', keys: { 1: Buffer.alloc(32, 7).toString('base64') } })
  const worker = { HUA_CLOUD_ENV, HUA_CLOUD_DATABASE_URL, HUA_CLOUD_PUBLIC_URL, HUA_CLOUD_PAYMENT_KEYS }
  expect(loadWorkerConfig(worker)).toMatchObject({
    databaseUrl: HUA_CLOUD_DATABASE_URL,
    publicBaseUrl: HUA_CLOUD_PUBLIC_URL,
    paymentKeys: { active: '1' },
    alerts: { kind: 'log' },
  })
  for (const value of [undefined, 'secret-text']) {
    expect(() => loadWorkerConfig({ ...worker, HUA_CLOUD_PAYMENT_KEYS: value }))
      .toThrow(/^Invalid Cloud API configuration for: HUA_CLOUD_PAYMENT_KEYS$/)
  }
  expect(() => loadWorkerConfig({ ...worker, HUA_CLOUD_PUBLIC_URL: 'http://cloud.example.test' })).toThrow('must use HTTPS')
})

it('validates configurable alert delivery channels for both API and worker without leaking tokens', () => {
  const { HUA_CLOUD_ENV, HUA_CLOUD_DATABASE_URL, HUA_CLOUD_PUBLIC_URL } = env
  const HUA_CLOUD_PAYMENT_KEYS = JSON.stringify({ active: '1', keys: { 1: Buffer.alloc(32, 7).toString('base64') } })
  const worker = { HUA_CLOUD_ENV, HUA_CLOUD_DATABASE_URL, HUA_CLOUD_PUBLIC_URL, HUA_CLOUD_PAYMENT_KEYS }

  expect(loadConfig(env).alerts).toEqual({ kind: 'log' })
  expect(loadConfig({ ...env, HUA_CLOUD_ALERT_CHANNEL: 'log' }).alerts).toEqual({ kind: 'log' })

  const webhook = {
    HUA_CLOUD_ALERT_WEBHOOK_URL: 'https://alerts.example.test/hooks/hua',
    HUA_CLOUD_ALERT_WEBHOOK_BEARER_TOKEN: 'private-webhook-token',
  }
  expect(loadConfig({ ...env, ...webhook }).alerts).toEqual({
    kind: 'webhook',
    url: 'https://alerts.example.test/hooks/hua',
    bearerToken: 'private-webhook-token',
  })
  expect(loadWorkerConfig({ ...worker, HUA_CLOUD_ALERT_CHANNEL: 'webhook', HUA_CLOUD_ALERT_WEBHOOK_URL: 'http://127.0.0.1:4100/alerts' }).alerts)
    .toEqual({ kind: 'webhook', url: 'http://127.0.0.1:4100/alerts' })

  expect(() => loadWorkerConfig({ ...worker, HUA_CLOUD_ALERT_CHANNEL: 'webhook' }))
    .toThrow(/^Invalid Cloud API configuration for: HUA_CLOUD_ALERT_WEBHOOK_URL$/)
  expect(() => loadWorkerConfig({ ...worker, HUA_CLOUD_ALERT_WEBHOOK_BEARER_TOKEN: 'private-secret' }))
    .toThrow(/^Invalid Cloud API configuration for: HUA_CLOUD_ALERT_WEBHOOK_URL$/)
  expect(() => loadWorkerConfig({ ...worker, HUA_CLOUD_ALERT_CHANNEL: 'log', ...webhook }))
    .toThrow(/^Invalid Cloud API configuration for: HUA_CLOUD_ALERT_CHANNEL$/)
  expect(() => loadWorkerConfig({ ...worker, HUA_CLOUD_ALERT_CHANNEL: 'email' }))
    .toThrow(/^Invalid Cloud API configuration for: HUA_CLOUD_ALERT_CHANNEL$/)
  expect(() => loadWorkerConfig({ ...worker, HUA_CLOUD_ALERT_WEBHOOK_URL: 'http://alerts.example.test/hook' }))
    .toThrow('HUA_CLOUD_ALERT_WEBHOOK_URL must use HTTPS except on loopback')
  expect(() => loadWorkerConfig({ ...worker, HUA_CLOUD_ALERT_WEBHOOK_URL: 'https://user:private-pass@alerts.example.test/hook' }))
    .toThrow('HUA_CLOUD_ALERT_WEBHOOK_URL must not embed credentials')
})
