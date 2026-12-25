import { Context } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  Config,
  createFakeCloudAccess,
  failedBeforeDelivery,
  HuaAccountService,
  readCloudHttpError,
  resolveCloudOperation,
  type AccountPlatform,
  type CloudOperation,
} from '../src/index.ts'

const deviceId = '019b0000-0000-7000-8000-000000000003'
const idempotencyKey = '019b0000-0000-7000-8000-000000000099'
const inputId = '019b0000-0000-7000-8000-0000000000aa'
const mediaTaskId = '019b0000-0000-7000-8000-0000000000bb'
const orderId = '019b0000-0000-7000-8000-0000000000cc'

const tokenSet = {
  token_type: 'Bearer',
  access_token: 'a'.repeat(48),
  expires_in: 3600,
  refresh_token: 'r'.repeat(48),
  refresh_expires_in: 7_776_000,
}
const rotatedTokens = {
  ...tokenSet,
  access_token: 'b'.repeat(48),
  refresh_token: 's'.repeat(48),
}
const profile = {
  user: { id: 'user-1', display_name: 'Hua Test', avatar_url: null },
  account: { id: 'account-1' },
  membership: { tier: 'pro' },
}

class MemoryPlatform implements AccountPlatform {
  stored: string | null
  constructor(apiOrigin: string) {
    this.stored = JSON.stringify({
      version: 1,
      environment: apiOrigin,
      refreshToken: tokenSet.refresh_token,
      identity: { userId: profile.user.id, accountId: profile.account.id },
    })
  }
  async readRefreshToken(): Promise<string | null> { return this.stored }
  async writeRefreshToken(token: string): Promise<void> { this.stored = token }
  async deleteRefreshToken(): Promise<void> { this.stored = null }
  async openExternal(_url: string): Promise<void> {}
  waitForAuthorization(): Promise<string> { return Promise.reject(new Error('unused')) }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('CloudOperation contract and gateway dispatch', () => {
  it('rejects insecure gatewayBaseUrl outside loopback and preserves the six CLD-0 RPC endpoints', () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const platform = new MemoryPlatform('https://api.example.test')
    expect(() => new HuaAccountService(
      ctx,
      Config({ apiBaseUrl: 'https://api.example.test', gatewayBaseUrl: 'http://gw.example.test' }),
      platform,
      deviceId,
    )).toThrow(/HTTPS/u)

    vi.stubGlobal('fetch', vi.fn(async () => Response.json(tokenSet)))
    const account = new HuaAccountService(
      ctx,
      Config({ apiBaseUrl: 'https://api.example.test', gatewayBaseUrl: 'https://gw.example.test' }),
      platform,
      deviceId,
    )
    expect(remoteMethods(account).map(marker => [marker.exportName ?? marker.method, marker.mode])).toEqual([
      ['state', undefined], ['startSignIn', undefined], ['cancelSignIn', undefined],
      ['retry', undefined], ['signOut', undefined], ['watch', 'stream'],
    ])
  })

  it('routes API and Gateway operations strictly by name and preserves Idempotency-Key across a 401 rotation', async () => {
    const apiOrigin = 'https://api.example.test'
    const gwOrigin = 'https://gw.example.test'
    const platform = new MemoryPlatform(apiOrigin)
    const calls: { url: string; method: string; headers: Headers; body: string | undefined }[] = []
    let firstOrder401 = true
    vi.stubGlobal('fetch', vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input)
      const headers = new Headers(init?.headers)
      const body = typeof init?.body === 'string' ? init.body : undefined
      calls.push({ url: url.href, method: init?.method ?? 'GET', headers, body })
      if (url.pathname === '/v1/auth/refresh') {
        return Response.json(calls.some(entry => entry.url.endsWith('/v1/orders')) ? rotatedTokens : tokenSet)
      }
      if (url.pathname === '/v1/me') return Response.json(profile)
      if (url.pathname === '/v1/orders' && firstOrder401) {
        firstOrder401 = false
        return Response.json({ code: 'AUTH_REQUIRED', retryable: false }, { status: 401 })
      }
      return Response.json({ ok: true })
    }))

    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const account = new HuaAccountService(
      ctx,
      Config({ apiBaseUrl: apiOrigin, gatewayBaseUrl: gwOrigin, requestTimeoutMs: 1000 }),
      platform,
      deviceId,
    )
    await vi.waitFor(() => { expect(account.state().phase).toBe('signed-in') })
    const binding = account.current()
    if (!binding) throw new Error('Expected online binding')
    const signal = new AbortController().signal
    calls.length = 0

    // Public read without binding sends desktop identity headers and no Bearer token.
    const publicResp = await account.requestPublic({ name: 'listPlans', limit: 10 }, signal)
    expect(publicResp.status).toBe(200)
    expect(calls[0]?.url).toBe(`${apiOrigin}/v1/membership/plans?limit=10`)
    expect(calls[0]?.headers.has('Authorization')).toBe(false)
    expect(calls[0]?.headers.get('X-Hua-Device-Id')).toBe(deviceId)

    // Order POST receiving 401 rotates once and replays with the exact original Idempotency-Key and body.
    await account.request(binding, {
      name: 'createOrder',
      idempotencyKey,
      body: { product_id: 'pro-monthly', product_version: '2', method_id: 'wechat' },
    }, signal)
    const orderCalls = calls.filter(entry => entry.url === `${apiOrigin}/v1/orders`)
    expect(orderCalls).toHaveLength(2)
    expect(orderCalls[0]?.headers.get('Idempotency-Key')).toBe(idempotencyKey)
    expect(orderCalls[1]?.headers.get('Idempotency-Key')).toBe(idempotencyKey)
    expect(orderCalls[0]?.headers.get('Authorization')).toBe(`Bearer ${tokenSet.access_token}`)
    expect(orderCalls[1]?.headers.get('Authorization')).toBe(`Bearer ${rotatedTokens.access_token}`)
    expect(orderCalls[1]?.body).toBe(JSON.stringify({
      product_id: 'pro-monthly', product_version: '2', method_id: 'wechat',
    }))

    // Gateway chat & media operations route to gatewayBaseUrl with sanitized headers.
    await account.request(binding, {
      name: 'streamChat',
      idempotencyKey,
      attributionHeaders: { 'X-Dsh-Agent': 'hua-desktop' },
      body: {
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: 'hello' }],
        stream: true,
        max_tokens: 256,
      },
    }, signal)
    expect(calls.at(-1)?.url).toBe(`${gwOrigin}/v1/chat/completions`)
    expect(calls.at(-1)?.headers.get('X-Dsh-Agent')).toBe('hua-desktop')
    expect(calls.at(-1)?.headers.get('Idempotency-Key')).toBe(idempotencyKey)

    await account.request(binding, {
      name: 'submitMediaTask',
      idempotencyKey,
      body: {
        client_task_id: idempotencyKey,
        kind: 'image',
        model: 'image/openai/gpt-image-1',
        params: { prompt: 'mountain' },
        inputs: [inputId],
      },
    }, signal)
    expect(calls.at(-1)?.url).toBe(`${gwOrigin}/v1/media/tasks`)

    await account.request(binding, { name: 'getMediaTaskByKey', clientTaskId: idempotencyKey }, signal)
    expect(calls.at(-1)?.url).toBe(`${gwOrigin}/v1/media/tasks/by-key/${idempotencyKey}`)

    await account.request(binding, { name: 'cancelMediaTask', taskId: mediaTaskId }, signal)
    expect(calls.at(-1)?.url).toBe(`${gwOrigin}/v1/media/tasks/${mediaTaskId}/cancel`)
    expect(calls.at(-1)?.method).toBe('POST')
  })

  const chat: CloudOperation = {
    name: 'streamChat', idempotencyKey,
    body: { model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true, max_tokens: 10 },
  }

  /** Signed-in account whose gateway requests are answered by `respond`. */
  async function gatewayAccount(
    timing: { requestTimeoutMs?: number; streamHeaderTimeoutMs?: number },
    respond: (signal: AbortSignal) => Promise<Response>,
  ) {
    const apiOrigin = 'https://api.example.test'
    vi.stubGlobal('fetch', vi.fn((input: URL | RequestInfo, init?: RequestInit) => {
      const { pathname } = new URL(input instanceof Request ? input.url : input)
      if (pathname === '/v1/auth/refresh') return Promise.resolve(Response.json(tokenSet))
      if (pathname === '/v1/me') return Promise.resolve(Response.json(profile))
      if (!init?.signal) throw new Error('Expected a cancellable request')
      return respond(init.signal)
    }))
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const account = new HuaAccountService(ctx,
      Config({ apiBaseUrl: apiOrigin, gatewayBaseUrl: 'https://gw.example.test', ...timing }), new MemoryPlatform(apiOrigin), deviceId)
    await vi.waitFor(() => { expect(account.state().phase).toBe('signed-in') })
    const binding = account.current()
    if (!binding) throw new Error('Expected online binding')
    return (operation: CloudOperation) => account.request(binding, operation, new AbortController().signal)
  }

  const silent = (signal: AbortSignal): Promise<never> => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true })
  })

  it('keeps waiting for chat response headers after the read timeout has passed', async () => {
    const answer = Promise.withResolvers<Response>()
    const send = await gatewayAccount({ requestTimeoutMs: 500, streamHeaderTimeoutMs: 60_000 },
      signal => Promise.race([silent(signal), answer.promise]))
    const waiting = send(chat)
    await expect(send({ name: 'getChatCall', idempotencyKey })).rejects
      .toMatchObject({ code: 'HUA_ACCOUNT_UNAVAILABLE', cause: { name: 'TimeoutError' } })
    answer.resolve(new Response('data: [DONE]\n\n'))
    expect((await waiting).status).toBe(200)
  })

  const network = (code: string) => new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) })
  it.each([
    { label: 'a header timeout', respond: silent, undelivered: false },
    { label: 'a connection reset', respond: () => Promise.reject(network('ECONNRESET')), undelivered: false },
    { label: 'a refused connection', respond: () => Promise.reject(network('ECONNREFUSED')), undelivered: true },
  ])('sends a chat once and tells whether it can have reached the gateway after $label', async ({ respond, undelivered }) => {
    const respondOnce = vi.fn(respond)
    const send = await gatewayAccount({ streamHeaderTimeoutMs: 50 }, respondOnce)
    const failure: unknown = await send(chat).catch((reason: unknown) => reason)
    expect(failure).toMatchObject({ code: 'HUA_ACCOUNT_UNAVAILABLE' })
    expect(failedBeforeDelivery(failure instanceof Error ? failure.cause : undefined)).toBe(undelivered)
    expect(respondOnce).toHaveBeenCalledOnce()
  })

  it('sends the price specification with an estimate and rejects values that are not strings', () => {
    const estimate = (spec?: Record<string, string>) => resolveCloudOperation({
      name: 'estimatePricing',
      body: { model: 'clip', task_kind: 'video', usage: [{ metric: 'milliseconds', quantity: '5000' }], ...(spec && { spec }) },
    }).body
    expect(JSON.parse(estimate({ resolution: '1080p' }) ?? '')).toMatchObject({ model: 'clip', spec: { resolution: '1080p' } })
    expect(JSON.parse(estimate() ?? '')).not.toHaveProperty('spec')
    expect(() => estimate({ resolution: '' })).toThrow(/price specification/u)
    expect(() => estimate(JSON.parse('{"generateAudio":true}') as Record<string, string>)).toThrow(/price specification/u)
  })

  it('rejects header injection, mismatched media client_task_id, non-UUIDv7 keys and unauthorized public operations', async () => {
    expect(() => resolveCloudOperation({
      name: 'streamChat',
      idempotencyKey,
      attributionHeaders: { Authorization: 'Bearer attacker' },
      body: { model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true, max_tokens: 10 },
    })).toThrow(/Forbidden cloud header/u)

    expect(() => resolveCloudOperation({
      name: 'submitMediaTask',
      idempotencyKey,
      body: {
        client_task_id: mediaTaskId,
        kind: 'image',
        model: 'image/openai/gpt-image-1',
        params: {},
        inputs: [],
      },
    })).toThrow(/client_task_id must equal idempotencyKey/u)

    expect(() => resolveCloudOperation({
      name: 'cancelOrder',
      orderId,
      idempotencyKey: 'not-uuid-v7',
    })).toThrow(/idempotencyKey/u)

    const fake = createFakeCloudAccess(async op => Response.json(op))
    const signal = new AbortController().signal
    // @ts-expect-error Private operation is rejected on requestPublic.
    await expect(fake.requestPublic({ name: 'getEntitlements' }, signal))
      .rejects.toMatchObject({ code: 'HUA_ACCOUNT_PROTOCOL_ERROR' })
  })

  it('maps HTTP error payloads into structured codes without retaining raw response text', async () => {
    const rawSecretMessage = 'Internal upstream trace sk-live-secret-12345'
    const response = new Response(JSON.stringify({
      code: 'HUA_GW_RATE_LIMITED',
      message: rawSecretMessage,
      retryable: true,
      details: { id: mediaTaskId, status: 'reconciling' },
    }), {
      status: 429,
      headers: { 'Retry-After': '12' },
    })
    const err = await readCloudHttpError(response, { gateway: true, now: 1_000 })
    expect(err.code).toBe('HUA_GW_RATE_LIMITED')
    expect(err.status).toBe(429)
    expect(err.retryable).toBe(true)
    expect(err.retryAfterMs).toBe(12_000)
    expect(err.details).toEqual({ id: mediaTaskId, status: 'reconciling' })
    expect(err.message).toBe('HUA_GW_RATE_LIMITED')
    expect(JSON.stringify(err)).not.toContain(rawSecretMessage)

    const visited: CloudOperation[] = []
    const fake = createFakeCloudAccess(async operation => {
      visited.push(operation)
      return Response.json({ ok: true })
    })
    const binding = fake.bind({ userId: 'u-1', accountId: 'a-1', environment: 'https://api.example.test' })
    await fake.request(binding, {
      name: 'getOrder',
      orderId,
      // @ts-expect-error Extra properties are stripped by resolveCloudOperation.
      url: 'https://evil.invalid',
    }, new AbortController().signal)
    expect(visited).toEqual([{ name: 'getOrder', orderId }])
  })
})
