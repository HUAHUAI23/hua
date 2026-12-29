/** The browser can inspect authorization progress but never receives a cloud credential. */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { Config, HuaAccountService } from '../src/index.ts'

const host = 'https://auth.example.test'
const gateway = 'https://models.example.test'
const device = '019b0000-0000-7000-8000-000000000003'
const code = 'd'.repeat(43)
const token = (letter: string) => ({
  token_type: 'Bearer', access_token: letter.repeat(48), expires_in: 3600,
  refresh_token: letter.repeat(64), refresh_expires_in: 7_776_000,
})
const wait = vi.hoisted(() => vi.fn(async (_ms: number) => {}))
vi.mock('node:timers/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:timers/promises')>(),
  setTimeout: wait,
}))

afterEach(() => { vi.unstubAllGlobals(); wait.mockReset() })

function setup() {
  const calls: string[] = []
  let stored: string | null = null
  let user = '1'
  const store = {
    canWrite: vi.fn(async () => true),
    readRefreshToken: async () => stored,
    writeRefreshToken: vi.fn(async (payload: string) => { stored = payload }),
    deleteRefreshToken: async () => { stored = null },
  }
  const poll = vi.fn(async () => Response.json(token(user)))
  const logout = vi.fn(async () => new Response(null, { status: 204 }))
  const rotate = vi.fn(async () => Response.json(token(user)))
  const authorization = {
    device_code: code, user_code: 'ABCD-EFGH', verify_url: host + '/auth/device', interval: 5, expires_in: 600,
  }
  vi.stubGlobal('fetch', vi.fn(async (url: URL, init: RequestInit) => {
    init.signal?.throwIfAborted()
    calls.push(url.href)
    expect(new Headers(init.headers).get('X-Hua-Device-Id')).toBe(device)
    switch (url.pathname) {
      case '/v1/auth/device':
        expect(JSON.parse(typeof init.body === 'string' ? init.body : '')).toMatchObject({ flow: 'poll' })
        return Response.json(authorization)
      case '/v1/auth/device/token':
        expect(JSON.parse(typeof init.body === 'string' ? init.body : '')).toMatchObject({ device_code: code })
        return new Promise<Response>((resolve, reject) => {
          const abort = () => { reject(new DOMException('Aborted', 'AbortError')) }
          init.signal?.addEventListener('abort', abort, { once: true })
          void poll().then(resolve, reject).finally(() => init.signal?.removeEventListener('abort', abort))
        })
      case '/v1/auth/logout': return logout()
      case '/v1/auth/refresh': return rotate()
      case '/v1/me':
        return Response.json({ user: { id: 'user-' + user, display_name: 'Owner' }, account: { id: 'account-' + user }, membership: { tier: 'pro' } })
      case '/v1/chat/completions':
        expect(new Headers(init.headers).get('Authorization')).toBe('Bearer ' + token(user).access_token)
        return new Response('data: [DONE]')
      default: throw new Error('Unexpected account request')
    }
  }))
  function launch() {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const account = new HuaAccountService(ctx, Config({ apiBaseUrl: host, gatewayBaseUrl: gateway }), {
      forDevice(origin, id) {
        expect([origin, id]).toEqual([host, device])
        return store
      },
    }, device)
    return { account, stop: () => ctx.fiber.dispose() }
  }
  return { launch, poll, logout, rotate, calls, store, authorization, changeUser: () => { user = '2' } }
}

it('shares one poll, backs off and authenticates model requests only for the current account', async () => {
  const { launch, poll, calls, store, changeUser } = setup()
  poll.mockResolvedValueOnce(Response.json({ interval: 5 }, { status: 202 }))
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '12' } }))
    .mockRejectedValueOnce(new TypeError('temporarily offline'))
    .mockResolvedValueOnce(Response.json({ retryable: true }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ retryable: true }, { status: 500 }))
  const first = launch()
  const [view] = await Promise.all([first.account.startSignIn(), first.account.startSignIn()])
  expect(view.login).toMatchObject({ verifyUrl: host + '/auth/device', userCode: 'ABCD-EFGH' })
  expect(calls.filter(url => url === host + '/v1/auth/device')).toHaveLength(1)
  expect(JSON.stringify(view)).not.toContain(code)
  await vi.waitFor(() => { expect(first.account.state().phase).toBe('signed-in') })
  expect(wait.mock.calls.map(([ms]) => ms)).toEqual([5000, 5000, 12000, 24000, 48000, 96000])
  expect(JSON.stringify(first.account.state())).not.toContain(token('1').access_token)
  await first.stop()
  const { account } = launch()
  await vi.waitFor(() => { expect(account.state().accountId).toBe('account-1') })
  expect(calls).toContain(host + '/v1/auth/refresh')
  const previous = account.current()!
  const request = () => account.request(previous, {
    name: 'streamChat', idempotencyKey: '019b0000-0000-7000-8000-000000000099',
    body: { model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true, max_tokens: 10 },
  }, new AbortController().signal)
  expect(await (await request()).text()).toContain('[DONE]')
  await account.signOut()
  expect(await store.readRefreshToken()).toBeNull()
  changeUser()
  await account.startSignIn()
  await vi.waitFor(() => { expect(account.state().accountId).toBe('account-2') })
  await expect(request()).rejects.toThrow()
  expect(calls.filter(url => url === gateway + '/v1/chat/completions')).toHaveLength(1)
})

it('requires credential protection before requesting a code and rechecks on the next attempt', async () => {
  const { launch, calls, store } = setup()
  store.canWrite.mockResolvedValueOnce(false)
  const { account } = launch()
  expect(await account.startSignIn()).toMatchObject({ web: true, error: 'keychain', login: null })
  expect(calls).toEqual([])
  expect((await account.startSignIn()).login).not.toBeNull()
  await vi.waitFor(() => { expect(account.current()).not.toBeNull() })
})

it('stops polling when the server marks a 5xx as permanent', async () => {
  const { launch, poll } = setup()
  poll.mockResolvedValueOnce(Response.json({ retryable: false }, { status: 503 }))
  const { account } = launch()
  await account.startSignIn()
  await vi.waitFor(() => { expect(account.state().error).toBe('network') })
  expect(poll).toHaveBeenCalledOnce()
})

it.each([[403, 'denied'], [410, 'expired']] as const)('stops on status %i without saving anything', async (status, error) => {
  const { launch, poll, store } = setup()
  poll.mockResolvedValueOnce(new Response(null, { status }))
  const { account } = launch()
  await account.startSignIn()
  await vi.waitFor(() => { expect(account.state().error).toBe(error) })
  expect(poll).toHaveBeenCalledTimes(1)
  expect(store.writeRefreshToken).not.toHaveBeenCalled()
})

it('revokes a late exchange after cancellation and reports unconfirmed server logout', async () => {
  const { launch, poll, logout, store } = setup()
  const result = Promise.withResolvers<Response>()
  poll.mockReturnValueOnce(result.promise)
  const { account } = launch()
  const view = await account.startSignIn()
  await vi.waitFor(() => { expect(poll).toHaveBeenCalledTimes(1) })
  account.cancelSignIn(view.login!.id)
  result.resolve(Response.json(token('1')))
  await vi.waitFor(() => { expect(logout).toHaveBeenCalledTimes(1) })
  expect(store.writeRefreshToken).not.toHaveBeenCalled()
  await account.startSignIn()
  await vi.waitFor(() => { expect(account.current()).not.toBeNull() })
  logout.mockRejectedValue(new Error('offline'))
  expect(await account.signOut()).toMatchObject({ phase: 'signed-out', error: 'revoke' })
  expect(await store.readRefreshToken()).toBeNull()
})

it.each(['exchange', 'save'])('handles cancellation during %s without retaining a grant', async stage => {
  const { launch, poll, logout, store } = setup()
  const { account } = launch()
  const save = store.writeRefreshToken.getMockImplementation()!
  for (const outcome of ['recovered', 'unconfirmed', 'permanent']) {
    const gate = Promise.withResolvers<undefined>()
    poll.mockClear()
    store.writeRefreshToken.mockClear()
    if (stage === 'exchange') poll.mockImplementationOnce(async () => { await gate.promise; return Response.json(token('1')) })
    else store.writeRefreshToken.mockImplementationOnce(async payload => { await gate.promise; await save(payload) })
    logout.mockReset()
    const failed = () => Response.json({ retryable: outcome !== 'permanent' }, { status: 503 })
    logout.mockResolvedValueOnce(failed())
    if (outcome !== 'recovered') logout.mockImplementation(async () => failed())
    const view = await account.startSignIn()
    await vi.waitFor(() => { expect(stage === 'exchange' ? poll : store.writeRefreshToken).toHaveBeenCalledOnce() })
    account.cancelSignIn(view.login!.id)
    gate.resolve(undefined)
    await vi.waitFor(() => {
      expect(logout).toHaveBeenCalledTimes(outcome === 'permanent' ? 1 : 2)
      expect(account.state()).toMatchObject({ phase: 'signed-out', error: outcome === 'recovered' ? null : 'revoke' })
    })
    if (stage === 'exchange') expect(store.writeRefreshToken).not.toHaveBeenCalled()
    expect(await store.readRefreshToken()).toBeNull()
  }
})

it('keeps an unconfirmed cancellation visible when sign-out joins the pending revocation', async () => {
  const { launch, poll, logout, store } = setup()
  const exchange = Promise.withResolvers<Response>()
  const revocation = Promise.withResolvers<Response>()
  poll.mockReturnValueOnce(exchange.promise)
  logout.mockReturnValueOnce(revocation.promise).mockResolvedValueOnce(new Response(null, { status: 503 }))
  const { account } = launch()
  const view = await account.startSignIn()
  await vi.waitFor(() => { expect(poll).toHaveBeenCalledOnce() })
  account.cancelSignIn(view.login!.id)
  exchange.resolve(Response.json(token('1')))
  await vi.waitFor(() => { expect(logout).toHaveBeenCalledOnce() })
  const signingOut = account.signOut()
  revocation.resolve(new Response(null, { status: 503 }))
  expect(await signingOut).toMatchObject({ phase: 'signed-out', error: 'revoke' })
  expect(logout).toHaveBeenCalledTimes(2)
  expect(store.writeRefreshToken).not.toHaveBeenCalled()
})

it('rejects query-bearing web links and revokes grants if secure storage refuses a write', async () => {
  const { authorization, launch, poll, logout, store } = setup()
  const { account } = launch()
  authorization.verify_url = host + '/auth/device?code=x'
  await expect(account.startSignIn()).rejects.toMatchObject({ code: 'HUA_ACCOUNT_PROTOCOL_ERROR' })
  expect(poll).not.toHaveBeenCalled()
  authorization.verify_url = host + '/auth/device'
  store.writeRefreshToken.mockRejectedValueOnce(new Error('locked'))
  await account.startSignIn()
  await vi.waitFor(() => { expect(account.state().error).toBe('keychain') })
  expect(logout).toHaveBeenCalledOnce()
  expect(account.current()).toBeNull()
})
