import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { HuaAccountService, type AccountPlatform } from '../src/index.ts'

const deviceId = '019b0000-0000-7000-8000-000000000003'
const tokenSet = {
  token_type: 'Bearer', access_token: 'a'.repeat(48), expires_in: 3600,
  refresh_token: 'r'.repeat(48), refresh_expires_in: 7_776_000,
}
const profile = { user: { id: 'user-1', display_name: 'Hua Test', avatar_url: null }, account: { id: 'account-1' }, membership: { tier: 'free' } }

class FakePlatform implements AccountPlatform {
  stored: string | null = null
  callback: ((value: string) => void) | null = null
  failDelete = false
  failWrite = false
  constructor(private readonly events: string[]) {}
  private record(event: string): void { this.events.push(`platform:${event}`) }
  async readRefreshToken(): Promise<string | null> { this.record('read'); return this.stored }
  async writeRefreshToken(token: string): Promise<void> {
    this.record('write')
    if (this.failWrite) throw new Error('safeStorage unavailable')
    this.stored = token
  }
  async deleteRefreshToken(): Promise<void> {
    this.record('delete')
    if (this.failDelete) throw new Error('safeStorage unavailable')
    this.stored = null
  }
  async openExternal(url: string): Promise<void> { this.record(`open:${new URL(url).hostname}`) }
  waitForAuthorization(_id: string, _expiresAt: number, signal: AbortSignal): Promise<string> {
    this.record('wait-callback')
    return new Promise((resolve, reject) => {
      this.callback = resolve
      signal.addEventListener('abort', () => {
        reject(signal.reason instanceof Error ? signal.reason : new Error('authorization aborted'))
      }, { once: true })
    })
  }
}

function createAccount(platform: FakePlatform, events: string[], apiBaseUrl = 'https://cloud.example.test') {
  const context = new Context()
  const account = new HuaAccountService(context, { apiBaseUrl, requestTimeoutMs: 1000 }, platform, deviceId)
  onTestFinished(async () => { await context.fiber.dispose() })
  return account
}
function mockCloud(events: string[], overrides: { offlineRefresh?: boolean } = {}): void {
  vi.stubGlobal('fetch', vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    events.push(`fetch:${url.pathname}`)
    if (url.pathname === '/v1/auth/device') return Response.json({
      device_code: 'd'.repeat(48), user_code: 'ABCD-EFGH',
      verify_url: 'https://cloud.example.test/auth/authorize', expires_in: 600,
    }, { status: 201 })
    if (url.pathname === '/v1/auth/token' || url.pathname === '/v1/auth/refresh') {
      if (overrides.offlineRefresh && url.pathname.endsWith('/refresh')) throw new TypeError('offline')
      if (url.pathname.endsWith('/refresh')) {
        expect(new Headers(init?.headers).get('X-Hua-Device-Id')).toBe(deviceId)
      }
      return Response.json(tokenSet)
    }
    if (url.pathname === '/v1/me') return Response.json(profile)
    if (url.pathname === '/v1/auth/logout') return new Response(null, { status: 204 })
    throw new Error(`Unexpected cloud request ${url.pathname}`)
  }))
}
afterEach(() => { vi.unstubAllGlobals() })

it('completes browser PKCE login and exposes no token fields', async () => {
  const events: string[] = []
  mockCloud(events)
  const platform = new FakePlatform(events)
  const account = createAccount(platform, events)
  expect(await account.startSignIn()).toMatchObject({ phase: 'authorizing', login: { userCode: 'ABCD-EFGH' } })
  expect(platform.callback).not.toBeNull()
  expect(events.indexOf('platform:wait-callback')).toBeLessThan(events.indexOf('platform:open:cloud.example.test'))
  const callback = platform.callback
  if (callback === null) throw new Error('Expected browser callback waiter')
  callback('single-use-code-with-at-least-32-bytes')
  await vi.waitFor(() => { expect(account.state().phase).toBe('signed-in') })
  expect(account.state()).toEqual({ phase: 'signed-in', user: { id: 'user-1', displayName: 'Hua Test' }, accountId: 'account-1', tier: 'free', login: null, error: null })
  expect(JSON.stringify(account.state()).includes(tokenSet.access_token)).toBe(false)
  expect(JSON.stringify(account.state()).includes(tokenSet.refresh_token)).toBe(false)
  expect(platform.stored).toBe(tokenSet.refresh_token)
  const call = vi.mocked(fetch).mock.calls.find(([input]) => new URL(input instanceof Request ? input.url : input).pathname === '/v1/auth/token')
  const requestBody = call?.[1]?.body
  expect(typeof requestBody).toBe('string')
  const body = JSON.parse(requestBody as string) as { pkce_verifier: string; device_info: { device_id: string } }
  expect(body.pkce_verifier).toHaveLength(43)
  expect(body.device_info.device_id).toBe(deviceId)
})

it('deletes local refresh token before best-effort logout', async () => {
  const events: string[] = []
  mockCloud(events)
  const platform = new FakePlatform(events)
  platform.stored = tokenSet.refresh_token
  const account = createAccount(platform, events)
  await account.signOut()
  expect(events.indexOf('platform:delete')).toBeLessThan(events.indexOf('fetch:/v1/auth/logout'))
  expect(account.state().phase).toBe('signed-out')
  expect(platform.stored).toBeNull()
})

it('does not send logout when secure deletion fails', async () => {
  const events: string[] = []
  mockCloud(events)
  const platform = new FakePlatform(events)
  platform.stored = tokenSet.refresh_token
  platform.failDelete = true
  const account = createAccount(platform, events)
  await expect(account.signOut()).rejects.toMatchObject({ code: 'HUA_ACCOUNT_KEYCHAIN_ERROR' })
  expect(account.state()).toMatchObject({ phase: 'error', error: 'keychain' })
  expect(events).not.toContain('fetch:/v1/auth/logout')
})

it('keeps the keychain refresh token when the service is offline', async () => {
  const events: string[] = []
  mockCloud(events, { offlineRefresh: true })
  const platform = new FakePlatform(events)
  platform.stored = tokenSet.refresh_token
  const account = createAccount(platform, events)
  await vi.waitFor(() => { expect(account.state().phase).toBe('offline') })
  expect(platform.stored).toBe(tokenSet.refresh_token)
})

it('cancels a browser attempt without exchanging a late callback', async () => {
  const events: string[] = []
  mockCloud(events)
  const platform = new FakePlatform(events)
  const account = createAccount(platform, events)
  const state = await account.startSignIn()
  const callback = platform.callback
  if (callback === null || state.login === null) throw new Error('Expected pending authorization')
  account.cancelSignIn(state.login.id)
  callback('late-single-use-code-with-at-least-32-bytes')
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(account.state().phase).toBe('signed-out')
  expect(events).not.toContain('fetch:/v1/auth/token')
})

it('keeps one active authorization attempt and does not publish a late cancellation error', async () => {
  const events: string[] = []
  mockCloud(events)
  const platform = new FakePlatform(events)
  const account = createAccount(platform, events)
  const first = await account.startSignIn()
  await expect(account.startSignIn()).resolves.toEqual(first)
  expect(events.filter(event => event === 'fetch:/v1/auth/device')).toHaveLength(1)
  if (first.login === null) throw new Error('Expected active authorization')
  account.cancelSignIn(first.login.id)
  expect(account.state().phase).toBe('signed-out')
})

it('rejects insecure API origins and credential-bearing URLs', () => {
  const events: string[] = []
  expect(() => createAccount(new FakePlatform(events), events, 'http://cloud.example.test')).toThrow(/HTTPS/u)
  expect(() => createAccount(new FakePlatform(events), events, 'https://user:pass@cloud.example.test')).toThrow(/query/u)
  expect(() => createAccount(new FakePlatform(events), events, 'https://cloud.example.test/?secret=1')).toThrow(/query/u)
})

it.each([
  { user_code: 'ABCI-EFGH', verify_url: 'https://cloud.example.test/auth/authorize', expires_in: 600 },
  { user_code: 'ABCD-EFGH', verify_url: 'https://attacker.example.test/auth/authorize', expires_in: 600 },
  { user_code: 'ABCD-EFGH', verify_url: 'https://cloud.example.test/auth/authorize', expires_in: 601 },
])('rejects an invalid authorization response', async (authorization) => {
  const events: string[] = []
  mockCloud(events)
  vi.mocked(fetch).mockImplementationOnce(async () => Response.json({
    device_code: 'd'.repeat(48), ...authorization,
  }, { status: 201 }))
  const account = createAccount(new FakePlatform(events), events)
  await expect(account.startSignIn()).rejects.toMatchObject({ code: 'HUA_ACCOUNT_PROTOCOL_ERROR' })
  expect(account.state()).toMatchObject({ phase: 'error', error: 'protocol' })
})
