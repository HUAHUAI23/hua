import { expect, it } from 'bun:test'
import { sql } from 'drizzle-orm'
import { hasPostgres } from '../../api/test/postgres.ts'
import { withGateway } from './gateway-db.ts'

const redisUrl = process.env.HUA_CLOUD_TEST_REDIS_URL

it.skipIf(!hasPostgres || !redisUrl)('starts from the environment, answers probes and stops on SIGTERM', () => withGateway(async db => {
  const [row] = await db.execute<{ name: string }>(sql`SELECT current_database() AS name`)
  const url = new URL(process.env.HUA_CLOUD_TEST_DATABASE_URL!)
  url.pathname = '/' + row?.name
  const child = Bun.spawn([process.execPath, new URL('../src/index.ts', import.meta.url).pathname], {
    env: {
      PATH: process.env.PATH, HUA_CLOUD_ENV: 'development', HUA_CLOUD_DATABASE_URL: url.href, HUA_CLOUD_REDIS_URL: redisUrl,
      HUA_CLOUD_JWT_SECRET: 'x'.repeat(32), HUA_CLOUD_PUBLIC_URL: 'https://cloud.example.test',
      HUA_CLOUD_GATEWAY_HOST: '127.0.0.1', HUA_CLOUD_GATEWAY_PORT: '0',
      HUA_CLOUD_CHANNEL_KEYS: JSON.stringify({ active: '1', keys: { 1: Buffer.alloc(32, 7).toString('base64') } }),
      HUA_CLOUD_GATEWAY_CONFIG: JSON.stringify({
        llm: { chat: { provider: 'vendor', context_tokens: 1000, overhead_tokens: 0, tiers: { free: 0 } } },
      }),
    },
    stdout: 'pipe', stderr: 'inherit',
  })
  try {
    let log = ''
    let address: string | undefined
    for await (const part of child.stdout.pipeThrough(new TextDecoderStream())) {
      log += part
      address = /listening on (\S+)/.exec(log)?.[1]
      if (address) break
    }
    const get = (path: string, init?: RequestInit) => fetch(`http://${address}${path}`, init)
    expect((await get('/health')).status).toBe(200)
    expect((await get('/ready')).status).toBe(200)
    // Reaches the application, which verifies the session before anything else.
    const response = await get('/v1/chat/completions', { method: 'POST', body: '{}' })
    expect([response.status, (await response.json()).code]).toEqual([401, 'HUA_GW_AUTH_REQUIRED'])
    child.kill('SIGTERM')
    expect(await child.exited).toBe(0)
  } finally {
    child.kill('SIGKILL')
    await child.exited
  }
}))
