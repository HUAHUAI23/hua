import { expect, it } from 'bun:test'
import { loadConfig } from './config.ts'

const env = {
  HUA_CLOUD_ENV: 'development', HUA_CLOUD_DATABASE_URL: 'postgres://localhost/test', HUA_CLOUD_REDIS_URL: 'redis://localhost',
  HUA_CLOUD_JWT_SECRET: 'x'.repeat(32), HUA_CLOUD_PUBLIC_URL: 'http://localhost:3100',
}
const load = (keys: string) => loadConfig({ ...env, HUA_CLOUD_PAYMENT_KEYS: keys })

it('reads versioned payment keys and names only the variable when they are invalid', () => {
  expect(loadConfig(env).paymentKeys).toBeUndefined()
  const key = Buffer.alloc(32, 7)
  const { paymentKeys } = load(JSON.stringify({ active: '2', keys: { 1: key.toString('base64'), 2: key.toString('base64') } }))
  expect(paymentKeys?.active).toBe('2')
  expect(paymentKeys?.keys.get('1')).toEqual(key)
  for (const invalid of [
    'secret-text', '{}', JSON.stringify({ active: '1', keys: { 1: 'c2VjcmV0' } }),
    JSON.stringify({ active: '2', keys: { 1: key.toString('base64') } }),
  ]) expect(() => load(invalid)).toThrow(/^Invalid Cloud API configuration for: HUA_CLOUD_PAYMENT_KEYS$/)
})
