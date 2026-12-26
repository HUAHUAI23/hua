import { expect, it } from 'bun:test'
import { checkConfig } from '../../worker/src/check-config.ts'

const keys = JSON.stringify({ active: '1', keys: { 1: Buffer.alloc(32, 7).toString('base64') } })
const bucket = {
  endpoint: 'http://10.0.0.5:9000', public_url: 'https://media.example.com', bucket: 'temp', region: 'r',
  access_key_id: 'id', secret_access_key: 'bucket-secret',
}
const env = {
  HUA_CLOUD_ENV: 'production', HUA_CLOUD_DATABASE_URL: 'postgres://app:db-secret@db.internal/hua',
  HUA_CLOUD_REDIS_URL: 'redis://redis.internal', HUA_CLOUD_JWT_SECRET: 'x'.repeat(32),
  HUA_CLOUD_PUBLIC_URL: 'https://api.example.com', HUA_CLOUD_PAYMENT_KEYS: keys, HUA_CLOUD_CHANNEL_KEYS: keys,
  HUA_CLOUD_GATEWAY_CONFIG: JSON.stringify({ llm: {} }), HUA_CLOUD_TEMP_BUCKET: JSON.stringify(bucket),
}

it('accepts a complete production environment', () => {
  expect(checkConfig(['api', 'gateway', 'worker'], env)).toEqual([])
})

it('lists every missing and invalid variable of each process', () => {
  const broken = {
    ...env, HUA_CLOUD_DATABASE_URL: undefined, HUA_CLOUD_PAYMENT_KEYS: undefined, HUA_CLOUD_CHANNEL_KEYS: 'secret-text',
    HUA_CLOUD_GATEWAY_PORT: 'many', HUA_CLOUD_WORKER_DRAIN_MS: '-1', HUA_CLOUD_GATEWAY_URL: 'http://localhost:3101',
    HUA_CLOUD_TEMP_BUCKET: JSON.stringify({ ...bucket, endpoint: 'http://localhost:9000', public_url: 'https://10.0.0.5' }),
  }
  expect(checkConfig(['api', 'gateway', 'worker'], broken).map(problem => Object.values(problem).join(' '))).toEqual([
    'api HUA_CLOUD_DATABASE_URL missing',
    'gateway HUA_CLOUD_DATABASE_URL missing',
    'gateway HUA_CLOUD_CHANNEL_KEYS invalid',
    'gateway HUA_CLOUD_GATEWAY_PORT invalid',
    'worker HUA_CLOUD_DATABASE_URL missing',
    'worker HUA_CLOUD_PAYMENT_KEYS missing',
    'worker HUA_CLOUD_GATEWAY_URL invalid',
    'worker HUA_CLOUD_WORKER_TOKEN missing',
    'worker HUA_CLOUD_TEMP_BUCKET.endpoint invalid',
    'worker HUA_CLOUD_TEMP_BUCKET.public_url invalid',
    'worker HUA_CLOUD_WORKER_DRAIN_MS invalid',
  ])
})

it('prints variable names without values from the command line', async () => {
  const run = async (args: string[], changes: Record<string, string>) => {
    const child = Bun.spawn([process.execPath, new URL('../../worker/src/check-config.ts', import.meta.url).pathname, ...args], {
      env: { ...env, ...changes }, stdout: 'pipe', stderr: 'pipe',
    })
    const output = await new Response(child.stdout).text() + await new Response(child.stderr).text()
    return { code: await child.exited, output }
  }
  expect(await run([], {})).toEqual({ code: 0, output: 'api: ok\ngateway: ok\nworker: ok\n' })
  expect(await run(['api'], { HUA_CLOUD_REDIS_URL: 'redis://:redis-secret@localhost' }))
    .toEqual({ code: 1, output: 'api: HUA_CLOUD_REDIS_URL invalid\n' })
  expect((await run(['database'], {})).code).toBe(2)
})
