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
    holdReviewMs: 86_400_000,
  })
  expect(loadWorkerConfig({ ...worker, HUA_CLOUD_HOLD_REVIEW_MS: '3600000' }).holdReviewMs).toBe(3_600_000)
  for (const value of ['0', '1.5', '86400001', 'bad']) {
    expect(() => loadWorkerConfig({ ...worker, HUA_CLOUD_HOLD_REVIEW_MS: value }))
      .toThrow('HUA_CLOUD_HOLD_REVIEW_MS')
  }
  for (const value of [undefined, 'secret-text']) {
    expect(() => loadWorkerConfig({ ...worker, HUA_CLOUD_PAYMENT_KEYS: value }))
      .toThrow(/^Invalid Cloud API configuration for: HUA_CLOUD_PAYMENT_KEYS$/)
  }
  expect(() => loadWorkerConfig({ ...worker, HUA_CLOUD_PUBLIC_URL: 'http://cloud.example.test' })).toThrow(/^Invalid Cloud API configuration for: HUA_CLOUD_PUBLIC_URL$/)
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
    .toThrow(/^Invalid Cloud API configuration for: HUA_CLOUD_ALERT_WEBHOOK_URL$/)
  expect(() => loadWorkerConfig({ ...worker, HUA_CLOUD_ALERT_WEBHOOK_URL: 'https://user:private-pass@alerts.example.test/hook' }))
    .toThrow(/^Invalid Cloud API configuration for: HUA_CLOUD_ALERT_WEBHOOK_URL$/)
})

const deployed = {
  ...env,
  HUA_CLOUD_DATABASE_URL: 'postgres://app:secret@db.internal:5432/hua',
  HUA_CLOUD_REDIS_URL: 'rediss://:secret@10.0.0.9:6379',
  HUA_CLOUD_PUBLIC_URL: 'https://api.example.com',
}

it.each(['staging', 'production'])('accepts private dependencies behind a public address in %s', name => {
  expect(loadConfig({ ...deployed, HUA_CLOUD_ENV: name })).toMatchObject({ environment: name, cookieSecure: true })
})

it.each([
  ['HUA_CLOUD_PUBLIC_URL', [
    'http://localhost:3100', 'https://localhost', 'https://127.1', 'https://[::1]', 'https://[::ffff:127.0.0.1]',
    'https://10.0.0.1', 'https://192.168.1.2', 'https://169.254.0.1', 'https://[fd00::1]', 'https://api',
    'https://api.internal', 'https://cloud.example.test', 'http://api.example.com', 'https://user:pass@api.example.com',
    'https://api.example.com/path', 'https://api.example.com?a=1',
  ]],
  ['HUA_CLOUD_DATABASE_URL', [
    'postgres://localhost/hua', 'postgres:///hua', 'postgres://app:p@127.0.0.2:5432/hua', 'postgres://db.internal,127.0.0.1/hua',
    'postgres://%2Fvar%2Frun%2Fpostgresql/hua', 'db.internal:5432',
  ]],
  ['HUA_CLOUD_REDIS_URL', ['redis://localhost', 'redis://127.1:6379', 'redis://[::1]:6379', 'redis://0.0.0.0', 'redis://']],
  ['HUA_CLOUD_ISSUER', ['http://localhost:3100']],
  ['HUA_CLOUD_ALERT_WEBHOOK_URL', ['http://localhost/hook', 'https://127.0.0.1/hook']],
  ['LOCAL_FAKES_URL', ['http://fakes:4000', '']],
  ['LOCAL_SMS_SECRET', ['local-only-local-only-local-only-local']],
])('refuses %s outside development and names only the variable', (name, values) => {
  for (const value of values) {
    for (const environment of ['staging', 'production']) {
      expect(() => loadConfig({ ...deployed, HUA_CLOUD_ENV: environment, [name]: value }))
        .toThrow(new RegExp('^Invalid Cloud API configuration for: ' + name + '$'))
    }
  }
})

it('reports every problem of one environment at once', () => {
  expect(() => loadConfig({ HUA_CLOUD_ENV: 'production', HUA_CLOUD_REDIS_URL: 'redis://localhost' })).toThrow(
    'Invalid Cloud API configuration for: HUA_CLOUD_DATABASE_URL, HUA_CLOUD_JWT_SECRET, HUA_CLOUD_PUBLIC_URL, HUA_CLOUD_REDIS_URL')
  expect(() => loadConfig({ ...env, HUA_CLOUD_ENV: 'prod' })).toThrow(/for: HUA_CLOUD_ENV$/)
})

it('reads trusted proxies and refuses entries that are not addresses or ranges', () => {
  expect(loadConfig(env).trustedProxies.check('10.0.0.1')).toBe(false)
  expect(loadConfig({ ...env, HUA_CLOUD_TRUSTED_PROXIES: '10.0.0.0/8, 2001:db8::1' }).trustedProxies.check('10.2.3.4')).toBe(true)
  for (const invalid of ['proxy', '10.0.0.0/0', '0.0.0.0/0', '10.0.0.0/33', '10.0.0.0/8/1', '10.0.0.1,', '::/129']) {
    expect(() => loadConfig({ ...env, HUA_CLOUD_TRUSTED_PROXIES: invalid })).toThrow(/for: HUA_CLOUD_TRUSTED_PROXIES$/)
  }
})
