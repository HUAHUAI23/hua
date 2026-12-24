/** 冷启动时的私有缓存清理：真实账号服务接权益服务，只替换安全存储与网络。 */
import { Context } from '@deepseek-ai/cordis'
import { Config, HuaAccountService, type AccountPlatform } from '@hua/account'
import { openTestDatabase } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as entitlement from '../src/index.ts'
import { keys } from './tokens.ts'

const environment = 'https://cloud.example.test'
const userId = 'user-1'
const accountId = 'account-1'
const tokens = {
  token_type: 'Bearer', access_token: 'a'.repeat(48), expires_in: 3600,
  refresh_token: 'n'.repeat(48), refresh_expires_in: 7_776_000,
}
const balance = JSON.stringify({ total: '10', held: '0', available: '10', usedThisMonth: '0', asOf: 0 })

function savedSession(recordEnvironment: string): string {
  return JSON.stringify({
    version: 1, environment: recordEnvironment, refreshToken: 'r'.repeat(48), identity: { userId, accountId },
  })
}

/** 写入两个账号的私有行和一条公共目录，再用保存的会话启动账号与权益服务。 */
async function coldStart(stored: string, refresh: () => Response) {
  const { database, cleanup } = openTestDatabase()
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    cleanup()
    vi.unstubAllGlobals()
  })
  ctx.provide('huaDb', database)
  await ctx.plugin(entitlement)
  database.transaction(tx => {
    const insert = (subject: string, account: string, kind: string, payload: string): void => {
      tx.run(`INSERT INTO cloud_cache (id, environment, subject, account_id, kind, payload, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 0, 0)`, [uuidv7(), environment, subject, account, kind, payload])
    }
    insert(userId, accountId, 'entitlement', 'cached-token')
    insert(userId, accountId, 'balance', balance)
    insert('user-2', 'account-2', 'balance', balance)
    insert('', '', 'catalog', '{}')
  })
  vi.stubGlobal('fetch', vi.fn(async (input: URL) => {
    if (input.pathname === '/v1/auth/refresh') return refresh()
    if (input.pathname === '/v1/me') {
      return Response.json({ user: { id: userId, display_name: 'Tester' }, account: { id: accountId }, membership: { tier: 'free' } })
    }
    return new Response(null, { status: 503 })
  }))
  let record: string | null = stored
  const platform: AccountPlatform = {
    readRefreshToken: async () => record,
    writeRefreshToken: async token => { record = token },
    deleteRefreshToken: async () => { record = null },
    openExternal: async () => {},
    waitForAuthorization: async () => { throw new Error('unexpected authorization') },
  }
  const account = new HuaAccountService(ctx, Config({ apiBaseUrl: environment }), platform, uuidv7())
  const service = new entitlement.CloudEntitlements(ctx, { db: database, account, keysFor: () => keys })
  const kinds = (): string[] => database
    .read(tx => tx.all('SELECT kind FROM cloud_cache ORDER BY kind'))
    .map(row => String(row.kind))
  return { account, service, kinds }
}

it.each([
  { session: 'revoked', stored: savedSession(environment), status: 401, error: null },
  // 刷新请求送达后失败时结果未知，账号服务按登录过期处理。
  { session: 'expired', stored: savedSession(environment), status: 503, error: 'expired' },
  { session: 'from another cloud environment', stored: savedSession('https://other.example.test'), status: 401, error: null },
])('deletes every private row when the saved session is $session', async ({ stored, status, error }) => {
  const env = await coldStart(stored, () => new Response(null, { status }))
  await vi.waitFor(() => { expect(env.kinds()).toEqual(['catalog']) })
  expect(env.account.state()).toMatchObject({ phase: 'signed-out', error })
  expect(env.account.current()).toBeNull()
})

it.each([
  { start: 'signed-in', phase: 'signed-in', refresh: () => Response.json(tokens) },
  {
    start: 'offline',
    phase: 'offline',
    refresh: (): Response => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' }) })
    },
  },
])('keeps private rows on a $start cold start', async ({ phase, refresh }) => {
  const env = await coldStart(savedSession(environment), refresh)
  // 缓存余额出现在视图中，说明权益服务已处理账号快照。
  await vi.waitFor(() => { expect(env.service.getState().balance?.total).toBe('10') })
  expect(env.account.state().phase).toBe(phase)
  expect(env.kinds()).toEqual(['balance', 'balance', 'catalog', 'entitlement'])
})
