import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { Config, createFakeCloudAccess, HuaAccountService, type AccountPlatform, type CloudAccess } from '../src/index.ts'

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
  writeGate: Promise<void> | null = null
  constructor(private readonly events: string[]) {}
  private record(event: string): void { this.events.push(`platform:${event}`) }
  async readRefreshToken(): Promise<string | null> { this.record('read'); return this.stored }
  async writeRefreshToken(token: string): Promise<void> {
    this.record('write')
    if (this.writeGate !== null) await this.writeGate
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

function createAccount(platform: FakePlatform, apiBaseUrl = 'https://cloud.example.test', context = new Context(),
  timing: Partial<Pick<Config, 'requestTimeoutMs' | 'refreshLeadMs'>> = {}) {
  const account = new HuaAccountService(context, Config({ apiBaseUrl, requestTimeoutMs: 1000, ...timing }), platform, deviceId)
  onTestFinished(async () => { await context.fiber.dispose() })
  return account
}
function mockCloud(events: string[], overrides: { offlineRefresh?: boolean; profileGate?: Promise<void>; logoutGate?: Promise<void> } = {}): void {
  vi.stubGlobal('fetch', vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    events.push(`fetch:${url.pathname}`)
    if (url.pathname === '/v1/auth/device') return Response.json({
      device_code: 'd'.repeat(48), user_code: 'ABCD-EFGH',
      verify_url: 'https://cloud.example.test/auth/authorize', expires_in: 600,
    }, { status: 201 })
    if (url.pathname === '/v1/auth/token' || url.pathname === '/v1/auth/refresh') {
      if (overrides.offlineRefresh && url.pathname.endsWith('/refresh')) {
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect failed'), { code: 'ENETUNREACH', syscall: 'connect' }) })
      }
      if (url.pathname.endsWith('/refresh')) {
        expect(new Headers(init?.headers).get('X-Hua-Device-Id')).toBe(deviceId)
      }
      return Response.json(tokenSet)
    }
    if (url.pathname === '/v1/me') {
      if (overrides.profileGate !== undefined) await overrides.profileGate
      return Response.json(profile)
    }
    if (url.pathname === '/v1/auth/logout') {
      if (overrides.logoutGate !== undefined) await overrides.logoutGate
      return new Response(null, { status: 204 })
    }
    throw new Error(`Unexpected cloud request ${url.pathname}`)
  }))
}
afterEach(() => { vi.unstubAllGlobals() })

it('completes browser PKCE login and exposes no token fields', async () => {
  const events: string[] = []
  mockCloud(events)
  const platform = new FakePlatform(events)
  const account = createAccount(platform)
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
  expect(platform.stored).toBe(savedRecord())
  const call = vi.mocked(fetch).mock.calls.find(([input]) => new URL(input instanceof Request ? input.url : input).pathname === '/v1/auth/token')
  const requestBody = call?.[1]?.body
  expect(typeof requestBody).toBe('string')
  const body = JSON.parse(requestBody as string) as { pkce_verifier: string; device_info: { device_id: string } }
  expect(body.pkce_verifier).toHaveLength(43)
  expect(body.device_info.device_id).toBe(deviceId)
})

it('makes no request and leaves saved credentials alone in a build without a cloud environment', async () => {
  const events: string[] = []
  mockCloud(events)
  const platform = new FakePlatform(events)
  platform.stored = savedRecord()
  const context = new Context()
  onTestFinished(async () => { await context.fiber.dispose() })
  const account = new HuaAccountService(context,
    Config({ cloudEnvironment: 'none', apiBaseUrl: '', gatewayBaseUrl: '' }), platform, deviceId)
  const state = { phase: 'not-connected', user: null, accountId: null, tier: null, login: null, error: null }
  expect(account.state()).toEqual(state)
  expect(await account.startSignIn()).toEqual(state)
  expect(await account.retry()).toEqual(state)
  expect(await account.signOut()).toEqual(state)
  expect(account.cancelSignIn('attempt')).toEqual(state)
  await expect(account.requestPublic({ name: 'listPlans' }, new AbortController().signal))
    .rejects.toMatchObject({ code: 'HUA_ACCOUNT_UNAVAILABLE' })
  expect(account.current()).toBeNull()
  expect(events).toEqual([])
})

it('requires valid addresses in every connected environment', () => {
  const platform = new FakePlatform([])
  for (const cloudEnvironment of ['development', 'staging', 'production'] as const) {
    const context = new Context()
    onTestFinished(async () => { await context.fiber.dispose() })
    expect(() => new HuaAccountService(context, Config({ cloudEnvironment, apiBaseUrl: '' }), platform, deviceId)).toThrow()
  }
})

it('deletes local refresh token before best-effort logout', async () => {
  const events: string[] = []
  mockCloud(events)
  const platform = new FakePlatform(events)
  platform.stored = tokenSet.refresh_token
  const account = createAccount(platform)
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
  const account = createAccount(platform)
  await expect(account.signOut()).rejects.toMatchObject({ code: 'HUA_ACCOUNT_KEYCHAIN_ERROR' })
  expect(account.state()).toMatchObject({ phase: 'error', error: 'keychain' })
  expect(events).not.toContain('fetch:/v1/auth/logout')
})

it('keeps the keychain refresh token when the service is offline', async () => {
  const events: string[] = []
  mockCloud(events, { offlineRefresh: true })
  const platform = new FakePlatform(events)
  platform.stored = tokenSet.refresh_token
  const account = createAccount(platform)
  await vi.waitFor(() => { expect(account.state().phase).toBe('offline') })
  expect(platform.stored).toBe(tokenSet.refresh_token)
  expect(account.current()).toBeNull()
})

it('cancels a browser attempt without exchanging a late callback', async () => {
  const events: string[] = []
  mockCloud(events)
  const platform = new FakePlatform(events)
  const account = createAccount(platform)
  const state = await account.startSignIn()
  const callback = platform.callback
  if (callback === null || state.login === null) throw new Error('Expected pending authorization')
  account.cancelSignIn(state.login.id)
  callback('late-single-use-code-with-at-least-32-bytes')
  await account.signOut()
  expect(account.state().phase).toBe('signed-out')
  expect(events).not.toContain('fetch:/v1/auth/token')
})

it('does not retain a token when cancellation races secure storage', async () => {
  const events: string[] = []
  let releaseLogout: (() => void) | undefined
  const logoutGate = new Promise<void>(resolve => { releaseLogout = resolve })
  mockCloud(events, { logoutGate })
  const platform = new FakePlatform(events)
  let releaseWrite: (() => void) | undefined
  platform.writeGate = new Promise(resolve => { releaseWrite = resolve })
  const account = createAccount(platform)
  const state = await account.startSignIn()
  const callback = platform.callback
  if (callback === null || state.login === null || releaseWrite === undefined) throw new Error('Expected pending authorization')
  callback('single-use-code-with-at-least-32-bytes')
  await vi.waitFor(() => { expect(events).toContain('platform:write') })
  account.cancelSignIn(state.login.id)
  const restart = account.startSignIn()
  if (releaseLogout === undefined) throw new Error('Expected a pending logout')
  releaseWrite()
  await vi.waitFor(() => { expect(events).toContain('fetch:/v1/auth/logout') })
  expect(events.filter(event => event === 'fetch:/v1/auth/device')).toHaveLength(1)
  releaseLogout()
  await expect(restart).resolves.toMatchObject({ phase: 'authorizing' })
  expect(platform.stored).toBeNull()
  expect(account.state().phase).toBe('authorizing')
  const nextLogin = account.state().login
  if (nextLogin !== null) account.cancelSignIn(nextLogin.id)
})

it('clears a token when cancellation races the profile request', async () => {
  const events: string[] = []
  let releaseProfile: (() => void) | undefined
  const profileGate = new Promise<void>(resolve => { releaseProfile = resolve })
  mockCloud(events, { profileGate })
  const platform = new FakePlatform(events)
  const account = createAccount(platform)
  const watchController = new AbortController()
  const phases: string[] = []
  const watcher = (async () => {
    for await (const snapshot of account.watch(watchController.signal)) phases.push(snapshot.phase)
  })()
  const state = await account.startSignIn()
  const callback = platform.callback
  if (callback === null || state.login === null || releaseProfile === undefined) throw new Error('Expected pending authorization')
  callback('single-use-code-with-at-least-32-bytes')
  await vi.waitFor(() => { expect(events).toContain('fetch:/v1/me') })
  account.cancelSignIn(state.login.id)
  releaseProfile()
  await vi.waitFor(() => { expect(events).toContain('fetch:/v1/auth/logout') })
  await vi.waitFor(() => { expect(account.state().phase).toBe('signed-out') })
  watchController.abort()
  await watcher
  expect(phases).not.toContain('signed-in')
  expect(platform.stored).toBeNull()
  expect(account.state().phase).toBe('signed-out')
})

it('reports secure-storage cleanup failure after cancellation', async () => {
  const events: string[] = []
  mockCloud(events)
  const platform = new FakePlatform(events)
  let releaseWrite: (() => void) | undefined
  platform.writeGate = new Promise(resolve => { releaseWrite = resolve })
  platform.failDelete = true
  const account = createAccount(platform)
  const state = await account.startSignIn()
  const callback = platform.callback
  if (callback === null || state.login === null) throw new Error('Expected pending authorization')
  callback('single-use-code-with-at-least-32-bytes')
  await vi.waitFor(() => { expect(events).toContain('platform:write') })
  if (releaseWrite === undefined) throw new Error('Expected a pending secure-storage write')
  account.cancelSignIn(state.login.id)
  releaseWrite()
  await vi.waitFor(() => { expect(account.state()).toMatchObject({ phase: 'error', error: 'keychain' }) })
  expect(platform.stored).toBe(savedRecord(null))
  expect(events).toContain('fetch:/v1/auth/logout')
})

it('keeps one active authorization attempt and does not publish a late cancellation error', async () => {
  const events: string[] = []
  mockCloud(events)
  const platform = new FakePlatform(events)
  const account = createAccount(platform)
  const first = await account.startSignIn()
  await expect(account.startSignIn()).resolves.toEqual(first)
  expect(events.filter(event => event === 'fetch:/v1/auth/device')).toHaveLength(1)
  if (first.login === null) throw new Error('Expected active authorization')
  account.cancelSignIn(first.login.id)
  expect(account.state().phase).toBe('signed-out')
})

it('rejects insecure API origins and credential-bearing URLs', () => {
  const events: string[] = []
  expect(() => createAccount(new FakePlatform(events), 'http://cloud.example.test')).toThrow(/HTTPS/u)
  expect(() => createAccount(new FakePlatform(events), 'https://user:pass@cloud.example.test')).toThrow(/query/u)
  expect(() => createAccount(new FakePlatform(events), 'https://cloud.example.test/?secret=1')).toThrow(/query/u)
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
  const account = createAccount(new FakePlatform(events))
  await expect(account.startSignIn()).rejects.toMatchObject({ code: 'HUA_ACCOUNT_PROTOCOL_ERROR' })
  expect(account.state()).toMatchObject({ phase: 'error', error: 'protocol' })
})

it('keeps the six CLD-0 endpoints and exposes no authorized requests over RPC', async () => {
  const account = createAccount(new FakePlatform([]))
  expect(remoteMethods(account).map(marker => [marker.exportName ?? marker.method, marker.mode])).toEqual([
    ['state', undefined], ['startSignIn', undefined], ['cancelSignIn', undefined],
    ['retry', undefined], ['signOut', undefined], ['watch', 'stream'],
  ])
  expect(account.current()).toBeNull()
  const controller = new AbortController()
  const stream = account.watch(controller.signal)[Symbol.asyncIterator]()
  const initial = account.state()
  expect((await stream.next()).value).toEqual(initial)
  expect((await stream.next()).value).toMatchObject({ phase: 'signed-out' })
  controller.abort()
  expect((await stream.next()).done).toBe(true)
})

const identity = { userId: profile.user.id, accountId: profile.account.id, environment: 'https://cloud.example.test' }
const read = { name: 'getEntitlements' } as const

function savedRecord(owner: { userId: string; accountId: string } | null = { userId: identity.userId, accountId: identity.accountId }, refreshToken = tokenSet.refresh_token): string {
  return JSON.stringify({ version: 1, environment: identity.environment, refreshToken, identity: owner })
}

it('upgrades CLD-0 after /me and restores only the confirmed binding on an offline cold start', async () => {
  const platform = new FakePlatform([])
  platform.stored = 'o'.repeat(48)
  mockCloud([])
  const online = createAccount(platform)
  await vi.waitFor(() => { expect(online.state().phase).toBe('signed-in') })
  expect(vi.mocked(fetch).mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ refresh_token: 'o'.repeat(48) }))
  expect(platform.stored).toBe(savedRecord())

  mockCloud([], { offlineRefresh: true })
  const cold = createAccount(platform)
  await vi.waitFor(() => { expect(cold.state().phase).toBe('offline') })
  const binding = cold.current()
  if (!binding) throw new Error('Expected the last confirmed identity')
  expect(binding).toEqual({ ...identity, generation: 1 })
  expect(binding).not.toBe(online.current())
  await expect(cold.request(binding, read, new AbortController().signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_UNAVAILABLE' })
  expect(fetch).toHaveBeenCalledOnce()
  expect(platform.stored).toBe(savedRecord())
  expect(JSON.stringify(cold.state())).not.toContain(tokenSet.refresh_token)
})

it('keeps a rotated token unbound until the first /me succeeds', async () => {
  const gate = Promise.withResolvers<undefined>()
  const events: string[] = []
  mockCloud(events, { profileGate: gate.promise })
  const platform = new FakePlatform([])
  platform.stored = 'o'.repeat(48)
  const account = createAccount(platform)
  await vi.waitFor(() => { expect(events).toContain('fetch:/v1/me') })
  try {
    expect(account.current()).toBeNull()
    expect(platform.stored).toBe(savedRecord(null))
    mockCloud([], { offlineRefresh: true })
    const offline = createAccount(platform)
    await vi.waitFor(() => { expect(offline.state().phase).toBe('offline') })
    expect(offline.current()).toBeNull()
  } finally { gate.resolve(undefined) }
  await vi.waitFor(() => { expect(account.current()).toMatchObject(identity) })
})

it('never sends refresh or logout credentials to another environment', async () => {
  mockCloud([])
  const platform = new FakePlatform([])
  platform.stored = savedRecord()
  const account = createAccount(platform, 'https://other.example.test')
  await vi.waitFor(() => { expect(account.state().phase).toBe('signed-out') })
  expect(account.current()).toBeNull()
  expect(platform.stored).toBe(savedRecord())
  await account.signOut()
  expect(fetch).not.toHaveBeenCalled()
  expect(platform.stored).toBeNull()
})

it.each([
  savedRecord({ userId: 'wrong', accountId: identity.accountId }),
  savedRecord({ userId: identity.userId, accountId: 'wrong' }),
])('invalidates a rotated session if /me disagrees with the saved identity', async stored => {
  mockCloud([])
  const platform = new FakePlatform([])
  platform.stored = stored
  const account = createAccount(platform)
  await vi.waitFor(() => { expect(account.state()).toMatchObject({ phase: 'error', error: 'protocol' }) })
  expect(account.current()).toBeNull()
  expect(platform.stored).toBeNull()
})

it.each([
  savedRecord().slice(0, -1), savedRecord().replace('"version":1', '"version":2'),
  savedRecord({ userId: '', accountId: identity.accountId }),
])('rejects damaged or unknown records without falling back to legacy credentials', async stored => {
  mockCloud([])
  const platform = new FakePlatform([])
  platform.stored = stored
  const account = createAccount(platform)
  await vi.waitFor(() => { expect(account.state()).toMatchObject({ phase: 'error', error: 'keychain' }) })
  expect(account.current()).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})

it.each(['before device response', 'while awaiting callback'])('isolates a new login from a late profile when retry runs %s', async timing => {
  const platform = new FakePlatform([])
  platform.stored = tokenSet.refresh_token
  mockCloud([])
  const account = createAccount(platform)
  await vi.waitFor(() => { expect(account.current()?.accountId).toBe(profile.account.id) })
  const first = account.current()
  if (!first) throw new Error('Expected the restored account')

  const secondTokens = { ...tokenSet, access_token: 'b'.repeat(48), refresh_token: 's'.repeat(48) }
  const secondProfile = { ...profile, user: { ...profile.user, id: 'user-2' }, account: { id: 'account-2' } }
  const started = Promise.withResolvers<undefined>()
  const lateProfile = Promise.withResolvers<Response>()
  const cloud = fetch
  const reads: string[] = []
  vi.stubGlobal('fetch', async (input: URL | RequestInfo, init?: RequestInit) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname
    const bearer = new Headers(init?.headers).get('Authorization')
    if (path === '/v1/auth/token') return Response.json(secondTokens)
    if (path === '/v1/me') {
      if (bearer === 'Bearer ' + secondTokens.access_token) return Response.json(secondProfile)
      started.resolve(undefined)
      return lateProfile.promise
    }
    if (path === '/v1/entitlements') {
      const owner = bearer === 'Bearer ' + secondTokens.access_token ? secondProfile.account.id : profile.account.id
      reads.push(owner)
      return Response.json({ owner })
    }
    return cloud(input, init)
  })

  const login = account.startSignIn()
  if (timing === 'while awaiting callback') await login
  const retry = account.retry()
  await login
  await Promise.race([retry, started.promise])
  try {
    platform.callback?.('single-use-code-with-at-least-32-bytes')
    await vi.waitFor(() => { expect(account.current()?.accountId).toBe(secondProfile.account.id) })
  } finally {
    lateProfile.resolve(Response.json(profile))
  }
  await retry
  const second = account.current()
  if (!second) throw new Error('Expected the new account')
  expect(second).toMatchObject({ userId: 'user-2', accountId: 'account-2', generation: first.generation + 1 })
  expect(account.state().accountId).toBe(second.accountId)
  expect(platform.stored).toBe(savedRecord({ userId: 'user-2', accountId: 'account-2' }, secondTokens.refresh_token))
  const signal = new AbortController().signal
  await expect(account.request(first, read, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN' })
  expect(reads).toEqual([])
  const response = await account.request(second, read, signal)
  expect(await response.json()).toEqual({ owner: second.accountId })
})

async function onlineAccount(context = new Context()) {
  const events: string[] = []
  const platform = new FakePlatform(events)
  platform.stored = savedRecord()
  mockCloud(events)
  const account = createAccount(platform, identity.environment, context)
  await account.retry()
  const binding = account.current()
  if (!binding) throw new Error('Expected a restored account')
  events.length = 0
  vi.mocked(fetch).mockClear()
  return { account, binding, platform, events, signal: new AbortController().signal }
}

it.each(['fake', 'host'])('restricts %s dispatch to named reads and refuses cross-origin redirects', async provider => {
  const redirect = () => Response.redirect('https://other.example.test/', 307)
  const respond = vi.fn(async () => redirect())
  const fake = createFakeCloudAccess(respond)
  const { account, binding, signal } = provider === 'host'
    ? await onlineAccount()
    : { account: fake, binding: fake.bind(identity), signal: new AbortController().signal }
  if (provider === 'host') vi.mocked(fetch).mockImplementationOnce(respond)
  await expect(account.request({ ...binding }, read, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN' })
  for (const name of ['https://other.example.test/', 'toString', '__proto__']) {
    // @ts-expect-error Unknown operations are not part of CloudOperation.
    await expect(account.request(binding, { name }, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_PROTOCOL_ERROR' })
  }
  expect(respond).not.toHaveBeenCalled()
  await expect(account.request(binding, read, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_PROTOCOL_ERROR' })
  expect(respond).toHaveBeenCalledOnce()
  if (provider === 'host') expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.any(URL), expect.objectContaining({ redirect: 'error' }))
})

it('builds each API read from the configured origin and Host credentials alone', async () => {
  const { account, binding, signal } = await onlineAccount()
  const paths = [
    ['getCurrentAccount', '/v1/me'], ['getEntitlements', '/v1/entitlements'], ['getBillingOverview', '/v1/billing/overview'],
  ] as const
  for (const [name, path] of paths) {
    const operation = { name, url: 'https://other.example.test', headers: { Authorization: 'overridden' }, method: 'POST', body: 'override' }
    const response = new Response(null, { status: 429 })
    vi.mocked(fetch).mockResolvedValueOnce(response)
    expect(await account.request(binding, operation, signal)).toBe(response)
    const [target, init] = vi.mocked(fetch).mock.calls.at(-1)!
    expect(target instanceof Request ? target.url : target instanceof URL ? target.href : target).toBe(identity.environment + path)
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' })
    expect(init?.body).toBeUndefined()
    const headers = new Headers(init?.headers)
    expect(headers.get('Authorization')).toBe('Bearer ' + tokenSet.access_token)
    expect(headers.get('X-Hua-Device-Id')).toBe(deviceId)
    expect(headers.get('X-Client-Platform')).toMatch(/^(linux|macos|windows)$/u)
    expect(headers.get('X-Client-Version')).toMatch(/^.{1,64}$/u)
  }
  expect(fetch).toHaveBeenCalledTimes(paths.length)
})

it.each(['fake', 'host'])('limits %s reads to the online login that started them', async provider => {
  const reply = Promise.withResolvers<Response>()
  const respond = vi.fn(async () => reply.promise)
  const fake = createFakeCloudAccess(respond)
  const platform = new FakePlatform([])
  platform.stored = tokenSet.refresh_token
  mockCloud([])
  const account = provider === 'host' ? createAccount(platform) : null
  const access: CloudAccess = account ?? fake
  if (account) {
    await vi.waitFor(() => { expect(account.current()).not.toBeNull() })
    vi.mocked(fetch).mockImplementationOnce(respond)
  } else fake.bind(identity)
  const binding = access.current()
  if (!binding) throw new Error('Expected a confirmed account')
  expect(binding).toEqual({ ...identity, generation: 1 })
  expect(Object.isFrozen(binding)).toBe(true)
  const controller = new AbortController()
  controller.abort()
  await expect(access.request(binding, read, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  const signal = new AbortController().signal
  expect(respond).not.toHaveBeenCalled()
  const pending = access.request(binding, read, signal)
  expect(respond).toHaveBeenCalledOnce()
  if (account) {
    const [input, init] = vi.mocked(fetch).mock.calls.at(-1)!
    const url = new URL(input instanceof Request ? input.url : input)
    expect(url.href).toBe(identity.environment + '/v1/entitlements')
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' })
    const headers = new Headers(init?.headers)
    expect(headers.get('Authorization')).toBe('Bearer ' + tokenSet.access_token)
    expect(headers.get('X-Hua-Device-Id')).toBe(deviceId)
    expect(headers.get('X-Client-Platform')).toBeTruthy()
    expect(headers.get('X-Client-Version')).toBeTruthy()
    mockCloud([], { offlineRefresh: true })
    await account.retry()
  } else fake.goOffline()
  reply.resolve(Response.json({}))
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(access.current()).toBe(binding)
  await expect(access.request(binding, read, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_UNAVAILABLE' })
  if (account) {
    mockCloud([])
    await account.retry()
  } else fake.bind(identity)
  expect(access.current()?.generation).toBeGreaterThan(binding.generation)
  await expect(access.request(binding, read, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN' })
  const current = access.current()
  if (!current) throw new Error('Expected a new binding')
  if (account) vi.mocked(fetch).mockImplementationOnce(respond)
  expect(await access.request(current, read, signal)).toBe(await reply.promise)
  const logout = account?.signOut()
  if (!account) fake.clear()
  expect(access.current()).toBeNull()
  await logout
  expect(respond).toHaveBeenCalledTimes(2)
})

it.each(['rotated', 'offline'])('aborts a retry on sign-out and ignores its late %s response', async result => {
  const events: string[] = []
  mockCloud(events)
  const platform = new FakePlatform(events)
  platform.stored = savedRecord()
  const account = createAccount(platform)
  await vi.waitFor(() => { expect(account.state().phase).toBe('signed-in') })
  const old = account.current()
  if (!old) throw new Error('Expected a restored session')
  events.length = 0
  const started = Promise.withResolvers<AbortSignal>()
  const reply = Promise.withResolvers<Response>()
  const rotated = 'n'.repeat(48)
  vi.mocked(fetch).mockImplementationOnce(async (_input, init) => {
    if (!init?.signal) throw new Error('Expected cancellable refresh')
    started.resolve(init.signal)
    return reply.promise
  })
  const retry = account.retry()
  const signal = await started.promise
  expect(platform.stored).not.toContain(tokenSet.refresh_token)
  events.length = 0
  const logout = account.signOut()
  const concurrent = account.signOut()
  try {
    expect(signal.aborted).toBe(true)
    expect(account.current()).toBeNull()
    expect(account.state()).toMatchObject({ user: null, accountId: null, tier: null })
    await expect(account.request(old, read, new AbortController().signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN' })
  } finally {
    if (result === 'rotated') reply.resolve(Response.json({ ...tokenSet, refresh_token: rotated }))
    else reply.reject(new TypeError('offline'))
  }
  await Promise.all([retry, logout, concurrent])
  expect(events).not.toContain('platform:write')
  expect(events).not.toContain('fetch:/v1/me')
  expect(events.filter(event => event === 'platform:delete')).toHaveLength(1)
  expect(events.at(-1)).toBe('fetch:/v1/auth/logout')
  expect(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.body).toBe(JSON.stringify({
    refresh_token: result === 'rotated' ? rotated : tokenSet.refresh_token,
  }))
  expect(platform.stored).toBeNull()
  expect(account.state().phase).toBe('signed-out')
  expect(account.current()).toBeNull()
})

it.each(['rotation', 'binding', 'browser'])('serializes sign-out after an unfinished %s write', async stage => {
  const events: string[] = []
  const platform = new FakePlatform(events)
  if (stage !== 'browser') platform.stored = 'o'.repeat(48)
  const write = Promise.withResolvers<undefined>()
  const profileGate = Promise.withResolvers<undefined>()
  mockCloud(events, stage === 'rotation' ? {} : { profileGate: profileGate.promise })
  if (stage === 'rotation') vi.mocked(fetch).mockImplementationOnce(async () => {
    events.length = 0
    platform.writeGate = write.promise
    return Response.json(tokenSet)
  })
  const account = createAccount(platform)
  try {
    if (stage === 'browser') {
      await account.startSignIn()
      platform.callback?.('single-use-code-with-at-least-32-bytes')
    }
    if (stage !== 'rotation') {
      await vi.waitFor(() => { expect(events).toContain('fetch:/v1/me') })
      events.length = 0
      platform.writeGate = write.promise
      profileGate.resolve(undefined)
    }
    await vi.waitFor(() => { expect(events).toContain('platform:write') })
    expect(account.current()).toBeNull()
    const logout = account.signOut()
    const retry = account.retry()
    await Promise.resolve()
    expect(events).not.toContain('platform:delete')
    write.resolve(undefined)
    await Promise.all([logout, retry])
    expect(events.slice(events.indexOf('platform:write'))).toEqual([
      'platform:write', 'platform:read', 'platform:delete', 'fetch:/v1/auth/logout',
    ])
    expect(platform.stored).toBeNull()
    expect(account.state().phase).toBe('signed-out')
    expect(account.current()).toBeNull()
  } finally {
    profileGate.resolve(undefined)
    write.resolve(undefined)
  }
})

it('does not reopen the browser when a device authorization arrives after logout', async () => {
  const events: string[] = []
  const platform = new FakePlatform(events)
  mockCloud(events)
  const account = createAccount(platform)
  await vi.waitFor(() => { expect(account.state().phase).toBe('signed-out') })
  const device = Promise.withResolvers<Response>()
  vi.mocked(fetch).mockImplementationOnce(async () => device.promise)
  const start = account.startSignIn()
  await account.signOut()
  device.resolve(Response.json({
    device_code: 'd'.repeat(48), user_code: 'ABCD-EFGH',
    verify_url: 'https://cloud.example.test/auth/authorize', expires_in: 600,
  }))
  await expect(start).resolves.toMatchObject({ phase: 'signed-out' })
  expect(platform.callback).toBeNull()
  expect(events).not.toContain('platform:open:cloud.example.test')
})

it('does not publish or recover a revoked identity when /me rejects a rotated session', async () => {
  const platform = new FakePlatform([])
  platform.stored = savedRecord()
  mockCloud([])
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(tokenSet)).mockResolvedValueOnce(new Response(null, { status: 401 }))
  const account = createAccount(platform)
  await vi.waitFor(() => { expect(account.state().phase).toBe('signed-out') })
  expect(account.current()).toBeNull()
  expect(platform.stored).toBeNull()
})

it.each([
  ['401', 'retry'], ['401', 'cold start'],
  ['account change', 'retry'], ['account change', 'cold start'],
  ['replay 401', 'retry'], ['replay 401', 'cold start'],
])('never restores a binding rejected by /me (%s) on offline %s after failed deletion', async (rejection, recovery) => {
  const platform = new FakePlatform([])
  platform.stored = savedRecord(undefined, 'o'.repeat(48))
  platform.failDelete = true
  mockCloud([])
  if (rejection !== 'replay 401') {
    const response = rejection === '401'
      ? unauthorized()
      : Response.json({ ...profile, account: { id: 'account-2' } })
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(tokenSet)).mockResolvedValueOnce(response)
  }
  const context = new Context()
  const account = createAccount(platform, identity.environment, context)
  if (rejection === 'replay 401') {
    await account.retry()
    const binding = account.current()
    if (!binding) throw new Error('Expected a restored account')
    vi.mocked(fetch).mockClear().mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(Response.json(nextTokens)).mockResolvedValueOnce(Response.json(profile))
      .mockResolvedValueOnce(unauthorized())
    await expect(account.request(binding, { name: 'getCurrentAccount' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'HUA_ACCOUNT_KEYCHAIN_ERROR' })
    expect(fetch).toHaveBeenCalledTimes(4)
  }
  const keychain = { phase: 'error', error: 'keychain' }
  await vi.waitFor(() => { expect(account.state()).toMatchObject(keychain) })
  expect(account.current()).toBeNull()
  expect(platform.stored).toBe(JSON.stringify({ version: 1, state: 'rotation-pending' }))

  mockCloud([], { offlineRefresh: true })
  let recovered = account
  if (recovery === 'cold start') {
    await context.fiber.dispose()
    recovered = createAccount(platform)
    await vi.waitFor(() => { expect(recovered.state().phase).not.toBe('loading') })
  } else await account.retry()
  expect(recovered.current()).toBeNull()
  expect(recovered.state()).toMatchObject(keychain)
  expect(fetch).not.toHaveBeenCalled()
  platform.failDelete = false
  await expect(recovered.retry()).resolves.toMatchObject({ phase: 'signed-out' })
  expect(recovered.current()).toBeNull()
  expect(platform.stored).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})

function interruptedBody(signal?: AbortSignal): Response {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"user":'))
      signal?.addEventListener('abort', () => { controller.error(signal.reason) }, { once: true })
    },
    pull(controller) {
      if (!signal) controller.error(new TypeError('terminated', { cause: { code: 'ECONNRESET' } }))
    },
  }))
}

it.each(['before headers', 'body disconnect', 'body timeout'])('retains the confirmed binding and rotated token when /me goes offline (%s)', async failure => {
  const platform = new FakePlatform([])
  platform.stored = savedRecord(undefined, 'o'.repeat(48))
  mockCloud([])
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(tokenSet)).mockImplementationOnce(async (_input, init) => {
    if (failure === 'before headers') throw new TypeError('offline')
    if (failure === 'body disconnect') return interruptedBody()
    if (!init?.signal) throw new Error('Expected a request deadline')
    return interruptedBody(init.signal)
  })
  const context = new Context()
  const account = createAccount(platform, identity.environment, context, { requestTimeoutMs: 25 })
  const offline = { phase: 'offline', error: 'network' }
  await vi.waitFor(() => { expect(account.state().phase).not.toBe('loading') })
  expect(account.state()).toMatchObject(offline)
  if (failure === 'body timeout') expect(vi.mocked(fetch).mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
  expect(account.current()).toMatchObject(identity)
  expect(platform.stored).toBe(savedRecord())
  await context.fiber.dispose()
  mockCloud([], { offlineRefresh: true })
  const cold = createAccount(platform)
  await vi.waitFor(() => { expect(cold.state()).toMatchObject(offline) })
  expect(vi.mocked(fetch).mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ refresh_token: tokenSet.refresh_token }))
  expect(cold.current()).toMatchObject(identity)
  expect(platform.stored).toBe(savedRecord())
})

it.each(['{"user":', '{"user":{}}'])('reports a protocol error for a complete invalid /me body %s', async body => {
  const platform = new FakePlatform([])
  platform.stored = savedRecord(undefined, 'o'.repeat(48))
  mockCloud([])
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(tokenSet)).mockResolvedValueOnce(new Response(body))
  const account = createAccount(platform)
  await vi.waitFor(() => { expect(account.state()).toMatchObject({ phase: 'error', error: 'protocol' }) })
  expect(account.current()).toBeNull()
  expect(platform.stored).not.toContain(tokenSet.refresh_token)
})

it('revokes the in-memory rotation after sign-out interrupts identity verification', async () => {
  const events: string[] = []
  const platform = new FakePlatform(events)
  platform.stored = savedRecord(undefined, 'o'.repeat(48))
  const gate = Promise.withResolvers<undefined>()
  mockCloud(events, { profileGate: gate.promise })
  const account = createAccount(platform)
  try {
    await vi.waitFor(() => { expect(events).toContain('fetch:/v1/me') })
    const logout = account.signOut()
    gate.resolve(undefined)
    await expect(logout).resolves.toMatchObject({ phase: 'signed-out' })
    expect(account.current()).toBeNull()
    expect(events.slice(-2)).toEqual(['platform:delete', 'fetch:/v1/auth/logout'])
    expect(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.body).toBe(JSON.stringify({ refresh_token: tokenSet.refresh_token }))
    expect(platform.stored).toBeNull()
  } finally { gate.resolve(undefined) }
})

it.each([true, false])('revokes a late browser exchange only after successful deletion (delete fails: %s)', async failDelete => {
  const events: string[] = []
  const platform = new FakePlatform(events)
  platform.failDelete = failDelete
  mockCloud(events)
  const account = createAccount(platform)
  await account.startSignIn()
  const reply = Promise.withResolvers<Response>()
  const exchange = vi.fn(async () => reply.promise)
  vi.mocked(fetch).mockImplementationOnce(exchange)
  platform.callback?.('single-use-code-with-at-least-32-bytes')
  await vi.waitFor(() => { expect(exchange).toHaveBeenCalledOnce() })
  const logout = account.signOut()
  reply.resolve(Response.json(tokenSet))
  if (failDelete) {
    await expect(logout).rejects.toMatchObject({ code: 'HUA_ACCOUNT_KEYCHAIN_ERROR' })
    expect(events).not.toContain('fetch:/v1/auth/logout')
  } else {
    await expect(logout).resolves.toMatchObject({ phase: 'signed-out' })
    expect(events.slice(-2)).toEqual(['platform:delete', 'fetch:/v1/auth/logout'])
  }
  expect(events).not.toContain('platform:write')
  expect(account.current()).toBeNull()
})

it.each(['keychain', 'protocol'])('does not replay a consumed refresh token after a %s failure', async failure => {
  const events: string[] = []
  const platform = new FakePlatform(events)
  platform.stored = savedRecord(undefined, 'o'.repeat(48))
  mockCloud(events)
  vi.mocked(fetch).mockImplementationOnce(async () => {
    platform.failWrite = failure === 'keychain'
    return Response.json(failure === 'protocol' ? { ...tokenSet, refresh_token: null } : tokenSet)
  })
  const account = createAccount(platform)
  await vi.waitFor(() => { expect(account.state()).toMatchObject({ phase: 'error', error: failure }) })
  expect(account.current()).toBeNull()
  expect(platform.stored).toBeNull()
  if (failure === 'keychain') expect(events.slice(-2)).toEqual(['platform:delete', 'fetch:/v1/auth/logout'])
  vi.mocked(fetch).mockClear()
  await expect(account.retry()).resolves.toMatchObject({ phase: 'signed-out' })
  expect(fetch).not.toHaveBeenCalled()
})

it.each(['timeout', 'connection reset', 'read failure', 'body disconnect', 'gateway error', 'write and delete failure'])('never replays a refresh after %s on retry or restart', async failure => {
  const events: string[] = []
  const platform = new FakePlatform(events)
  const old = 'o'.repeat(48)
  platform.stored = savedRecord(undefined, old)
  mockCloud(events)
  vi.mocked(fetch).mockImplementationOnce(async (_input, init) => {
    if (failure === 'timeout') {
      const signal = init?.signal
      if (!signal) throw new Error('Expected a request deadline')
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => { reject(new Error('response headers timed out')) }, { once: true })
      })
    }
    if (failure === 'connection reset') throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } })
    if (failure === 'read failure') throw new TypeError('fetch failed', { cause: { code: 'ENETUNREACH', syscall: 'read' } })
    if (failure === 'body disconnect') return interruptedBody()
    if (failure === 'gateway error') return new Response(null, { status: 504 })
    platform.failWrite = true
    platform.failDelete = true
    return Response.json(tokenSet)
  })
  const context = new Context()
  const account = createAccount(platform, identity.environment, context, { requestTimeoutMs: 25 })
  const storageFailure = failure === 'write and delete failure'
  const keychain = { phase: 'error', error: 'keychain' }
  await vi.waitFor(() => {
    expect(account.state()).toMatchObject(storageFailure ? keychain : { phase: 'signed-out', error: 'expired' })
  })
  expect(account.current()).toBeNull()
  expect(vi.mocked(fetch).mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ refresh_token: old }))
  if (failure === 'timeout') expect(vi.mocked(fetch).mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  if (storageFailure) {
    expect(events.slice(-2)).toEqual(['platform:write', 'platform:delete'])
    expect(platform.stored).not.toContain(old)
    expect(platform.stored).not.toContain(tokenSet.refresh_token)
  } else expect(platform.stored).toBeNull()

  const expected = storageFailure ? keychain : { phase: 'signed-out' }
  await expect(account.retry()).resolves.toMatchObject(expected)
  await context.fiber.dispose()
  const cold = createAccount(platform)
  await vi.waitFor(() => { expect(cold.state()).toMatchObject(expected) })
  expect(cold.current()).toBeNull()
  platform.failWrite = false
  platform.failDelete = false
  await expect(cold.retry()).resolves.toMatchObject({ phase: 'signed-out' })
  expect(platform.stored).toBeNull()
  const paths = vi.mocked(fetch).mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : input).pathname)
  expect(paths).toEqual(storageFailure ? ['/v1/auth/refresh', '/v1/me'] : ['/v1/auth/refresh'])
})

it('restores the saved binding when every connection attempt failed before delivery', async () => {
  const platform = new FakePlatform([])
  platform.stored = savedRecord()
  mockCloud([])
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError('fetch failed', { cause: new AggregateError([
    { code: 'ENOTFOUND' }, { code: 'ECONNREFUSED' }, { code: 'ETIMEDOUT', syscall: 'connect' },
  ]) }))
  const account = createAccount(platform)
  await vi.waitFor(() => { expect(account.state().phase).toBe('offline') })
  expect(account.current()).toMatchObject(identity)
  expect(platform.stored).toBe(savedRecord())
  await expect(account.retry()).resolves.toMatchObject({ phase: 'signed-in' })
})

it('does not dispatch a refresh when secure storage cannot replace the old record', async () => {
  mockCloud([])
  const platform = new FakePlatform([])
  platform.stored = savedRecord()
  platform.failWrite = true
  const account = createAccount(platform)
  await vi.waitFor(() => { expect(account.state()).toMatchObject({ phase: 'error', error: 'keychain' }) })
  expect(fetch).not.toHaveBeenCalled()
  expect(platform.stored).toBe(savedRecord())
  platform.failWrite = false
  await expect(account.retry()).resolves.toMatchObject({ phase: 'signed-in' })
})

const nextTokens = { ...tokenSet, access_token: 'b'.repeat(48), refresh_token: 's'.repeat(48) }

it.each([0, -1, 0.5, Number.MAX_SAFE_INTEGER])('rejects invalid access lifetimes (%s seconds) before /me', async expires_in => {
  const platform = new FakePlatform([])
  platform.stored = savedRecord()
  mockCloud([])
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ...tokenSet, expires_in }))
  const account = createAccount(platform)
  await expect(account.retry()).resolves.toMatchObject({ phase: 'error', error: 'protocol' })
  expect(account.current()).toBeNull()
  expect(fetch).toHaveBeenCalledOnce()
})

it('defaults the refresh lead to 30 seconds and requires positive safe integer milliseconds', () => {
  expect(Config({}).refreshLeadMs).toBe(30_000)
  for (const refreshLeadMs of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => Config({ refreshLeadMs })).toThrow()
  }
})

it.each([
  { expires_in: 3600, refreshAtMs: 3_595_000 },
  { expires_in: 10, refreshAtMs: 9_000 },
])('applies the configured refresh lead at the exact boundary for a $expires_in second token', async ({ expires_in, refreshAtMs }) => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000)
  onTestFinished(() => { clock.mockRestore() })
  const platform = new FakePlatform([])
  platform.stored = savedRecord()
  mockCloud([])
  const fetchMock = vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ...tokenSet, expires_in }))
  const account = createAccount(platform, identity.environment, new Context(), { refreshLeadMs: 5_000 })
  await account.retry()
  const binding = account.current()
  if (!binding) throw new Error('Expected a restored account')
  fetchMock.mockClear()
  const signal = new AbortController().signal
  clock.mockReturnValue(100_000 + refreshAtMs - 1)
  await account.request(binding, { name: 'getCurrentAccount' }, signal)
  expect(fetchMock).toHaveBeenCalledOnce()
  clock.mockReturnValue(100_000 + refreshAtMs)
  await account.request(binding, { name: 'getCurrentAccount' }, signal)
  expect(fetchMock.mock.calls.map(([url]) => new URL(url instanceof Request ? url.url : url).pathname)).toEqual([
    '/v1/me', '/v1/auth/refresh', '/v1/me', '/v1/me',
  ])
})

it.each([3570, 3600, 7200])('shares a rotation after %s seconds and waits for the secure write before sending reads', async elapsed => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000)
  onTestFinished(() => { clock.mockRestore() })
  const { account, binding, signal, platform, events } = await onlineAccount()
  const gate = Promise.withResolvers<undefined>()
  const saving = Promise.withResolvers<undefined>()
  const write = platform.writeRefreshToken.bind(platform)
  vi.spyOn(platform, 'writeRefreshToken').mockImplementationOnce(write).mockImplementationOnce(async record => {
    platform.writeGate = gate.promise
    saving.resolve(undefined)
    await write(record)
  })
  const fetchMock = vi.mocked(fetch)
  fetchMock.mockResolvedValueOnce(Response.json(nextTokens)).mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({}))
  clock.mockReturnValue(100_000 + elapsed * 1000)
  const first = account.request(binding, read, signal)
  const controller = new AbortController()
  const cancelled = account.request(binding, read, controller.signal)
  const retry = account.retry()
  try {
    await saving.promise
    controller.abort()
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(platform.stored).not.toContain(nextTokens.refresh_token)
    expect(account.current()).toBe(binding)
  } finally { gate.resolve(undefined) }
  await Promise.all([first, retry, account.request(binding, { name: 'getBillingOverview' }, signal)])
  expect(events).toEqual(['platform:read', 'platform:write', 'platform:write'])
  expect(platform.stored).toBe(savedRecord(undefined, nextTokens.refresh_token))
  expect(account.current()).toBe(binding)
  expect(fetchMock.mock.calls.map(([target]) => new URL(target instanceof Request ? target.url : target).pathname)).toEqual([
    '/v1/auth/refresh', '/v1/me', '/v1/entitlements', '/v1/billing/overview',
  ])
  for (const [, init] of fetchMock.mock.calls.slice(1)) {
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer ' + nextTokens.access_token)
  }
})

it('does not rotate credentials for a different saved account during an online refresh', async () => {
  const { account, binding, signal, platform } = await onlineAccount()
  platform.stored = savedRecord({ userId: identity.userId, accountId: 'other' })
  const retry = account.retry()
  const pending = account.request(binding, read, signal)
  await expect(retry).resolves.toMatchObject({ phase: 'error', error: 'protocol' })
  await expect(pending).rejects.toMatchObject({ code: 'HUA_ACCOUNT_PROTOCOL_ERROR' })
  expect(fetch).not.toHaveBeenCalled()
  expect(account.current()).toBeNull()
})

function unauthorized(): Response {
  return Response.json({ code: 'HUA_AUTH_TOKEN_INVALID', retryable: false }, { status: 401 })
}

it('joins concurrent 401s and reuses the replacement for a late 401 in the same login', async () => {
  const { account, binding, signal, platform } = await onlineAccount()
  const late = Promise.withResolvers<Response>()
  const rejected = unauthorized()
  const fetchMock = vi.mocked(fetch)
  fetchMock.mockResolvedValueOnce(rejected).mockResolvedValueOnce(unauthorized()).mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(Response.json(nextTokens)).mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({}))
  const first = account.request(binding, read, signal)
  const second = account.request(binding, { name: 'getBillingOverview' }, signal)
  const third = account.request(binding, read, signal)
  await Promise.all([first, second])
  expect(rejected.bodyUsed).toBe(true)
  expect(account.current()).toBe(binding)
  expect(platform.stored).toBe(savedRecord(undefined, nextTokens.refresh_token))
  late.resolve(unauthorized())
  await expect(third).resolves.toMatchObject({ status: 200 })
  expect(fetchMock.mock.calls.map(([url]) => new URL(url instanceof Request ? url.url : url).pathname)).toEqual([
    '/v1/entitlements', '/v1/billing/overview', '/v1/entitlements', '/v1/auth/refresh', '/v1/me',
    '/v1/entitlements', '/v1/billing/overview', '/v1/entitlements',
  ])
  for (const [index, [, init]] of fetchMock.mock.calls.entries()) {
    const headers = new Headers(init?.headers)
    if (index === 3) {
      expect(headers.has('Authorization')).toBe(false)
      expect(init?.body).toBe(JSON.stringify({ refresh_token: tokenSet.refresh_token }))
    } else {
      const expected = index < 3 ? tokenSet : nextTokens
      expect(headers.get('Authorization')).toBe('Bearer ' + expected.access_token)
    }
  }
})

it.each(['rotation', 'profile', 'replay', 'unknown outcome'])('stops after a rejected or interrupted %s without another rotation', async stage => {
  const { account, binding, signal, platform } = await onlineAccount()
  const fetchMock = vi.mocked(fetch)
  fetchMock.mockResolvedValueOnce(unauthorized())
  if (stage === 'unknown outcome') fetchMock.mockRejectedValueOnce(new TypeError('connection interrupted'))
  else {
    if (stage !== 'rotation') fetchMock.mockResolvedValueOnce(Response.json(nextTokens))
    if (stage === 'replay') fetchMock.mockResolvedValueOnce(Response.json(profile))
    fetchMock.mockResolvedValueOnce(unauthorized())
  }
  await expect(account.request(binding, read, signal)).rejects.toMatchObject({
    code: stage === 'unknown outcome' ? 'HUA_ACCOUNT_LOGIN_EXPIRED' : 'HUA_ACCOUNT_NOT_SIGNED_IN',
  })
  expect(account.current()).toBeNull()
  expect(account.state().phase).toBe('signed-out')
  expect(platform.stored).toBeNull()
  await account.retry()
  const paths = fetchMock.mock.calls.map(([url]) => new URL(url instanceof Request ? url.url : url).pathname)
  expect(paths.filter(path => path === '/v1/auth/refresh')).toHaveLength(1)
  expect(paths.filter(path => path === '/v1/entitlements')).toHaveLength(stage === 'replay' ? 2 : 1)
})

it.each(['retry', 'cold start'])('keeps a rejected session cleared on offline %s after a single revocation read failure', async recovery => {
  const context = new Context()
  const { account, binding, signal, platform, events } = await onlineAccount(context)
  const writes = vi.spyOn(platform, 'writeRefreshToken')
  vi.mocked(fetch).mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(Response.json(nextTokens))
    .mockResolvedValueOnce(Response.json(profile)).mockImplementationOnce(async () => {
      vi.spyOn(platform, 'readRefreshToken').mockRejectedValueOnce(new Error('safeStorage unavailable'))
      writes.mockClear()
      events.length = 0
      return unauthorized()
    })
  await expect(account.request(binding, { name: 'getCurrentAccount' }, signal))
    .rejects.toMatchObject({ code: 'HUA_ACCOUNT_KEYCHAIN_ERROR' })
  expect(account.state()).toMatchObject({ phase: 'error', error: 'keychain' })
  expect(account.current()).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(4)
  expect(writes).toHaveBeenCalledWith(JSON.stringify({ version: 1, state: 'rotation-pending' }))
  expect(events).toEqual(['platform:write', 'platform:delete'])
  expect(platform.stored).toBeNull()

  mockCloud([], { offlineRefresh: true })
  let recovered = account
  if (recovery === 'cold start') {
    await context.fiber.dispose()
    recovered = createAccount(platform)
    await vi.waitFor(() => { expect(recovered.state().phase).not.toBe('loading') })
  } else await account.retry()
  expect(recovered.current()).toBeNull()
  expect(recovered.state().phase).toBe('signed-out')
  expect(fetch).not.toHaveBeenCalled()
})

it('still deletes a rejected session before revocation if the marker write fails', async () => {
  const { account, binding, signal, platform, events } = await onlineAccount()
  vi.mocked(fetch).mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(Response.json(nextTokens))
    .mockResolvedValueOnce(Response.json(profile)).mockImplementationOnce(async () => {
      platform.failWrite = true
      return unauthorized()
    })
  await expect(account.request(binding, read, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN' })
  expect(events.slice(-3)).toEqual(['platform:write', 'platform:delete', 'fetch:/v1/auth/logout'])
  expect(platform.stored).toBeNull()
  expect(account.current()).toBeNull()
})

it('cancels readers on sign-out and only revokes a late 401 rotation after local deletion', async () => {
  const { account, binding, signal, platform, events } = await onlineAccount()
  const started = Promise.withResolvers<AbortSignal>()
  const reply = Promise.withResolvers<Response>()
  vi.mocked(fetch).mockResolvedValueOnce(unauthorized()).mockImplementationOnce(async (_url, init) => {
    if (!init?.signal) throw new Error('Expected a refresh signal')
    started.resolve(init.signal)
    return reply.promise
  })
  const first = account.request(binding, read, signal)
  const refreshSignal = await started.promise
  const second = account.request(binding, read, signal)
  const logout = account.signOut()
  try {
    expect(refreshSignal.aborted).toBe(true)
    expect(account.current()).toBeNull()
    await Promise.all([first, second].map(async pending => {
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    }))
  } finally { reply.resolve(Response.json(nextTokens)) }
  await logout
  expect(events).toEqual(['platform:read', 'platform:write', 'platform:delete', 'fetch:/v1/auth/logout'])
  expect(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.body).toBe(JSON.stringify({ refresh_token: nextTokens.refresh_token }))
  expect(platform.stored).toBeNull()
  expect(account.current()).toBeNull()
})

it('ignores an old login’s 401 after signing back in as the same user', async () => {
  const { account, binding, signal, platform } = await onlineAccount()
  const late = Promise.withResolvers<Response>()
  vi.mocked(fetch).mockReturnValueOnce(late.promise)
  const pending = account.request(binding, read, signal)
  await account.signOut()
  await account.startSignIn()
  platform.callback?.('single-use-code-with-at-least-32-bytes')
  await vi.waitFor(() => { expect(account.current()?.generation).toBe(binding.generation + 1) })
  const calls = vi.mocked(fetch)
  const before = calls.mock.calls.length
  late.resolve(unauthorized())
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(calls).toHaveBeenCalledTimes(before)
  expect(account.state().phase).toBe('signed-in')
})

it('reports failed rotation storage to all readers and never dispatches a replay', async () => {
  const { account, binding, signal, platform } = await onlineAccount()
  const fetchMock = vi.mocked(fetch)
  fetchMock.mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(unauthorized())
    .mockResolvedValueOnce(Response.json(nextTokens)).mockImplementationOnce(async () => {
      platform.failWrite = true
      return Response.json(profile)
    })
  const pending = [account.request(binding, read, signal), account.request(binding, read, signal)]
  await Promise.all(pending.map(async request => {
    await expect(request).rejects.toMatchObject({ code: 'HUA_ACCOUNT_KEYCHAIN_ERROR' })
  }))
  expect(account.current()).toBeNull()
  expect(account.state()).toMatchObject({ phase: 'error', error: 'keychain' })
  expect(platform.stored).toBeNull()
  expect(fetchMock.mock.calls.map(([url]) => new URL(url instanceof Request ? url.url : url).pathname)).toEqual([
    '/v1/entitlements', '/v1/entitlements', '/v1/auth/refresh', '/v1/me', '/v1/auth/logout',
  ])
})
