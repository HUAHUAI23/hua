import { Context } from '@deepseek-ai/cordis'
import { CloudHttpError, createFakeCloudAccess } from '@hua/account'
import { ModelKeySchema, type CloudPriceEstimate } from '@hua/contracts'
import { FakeEntitlements } from '@hua/entitlement'
import * as generation from '@hua/generation'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import * as plugin from '../src/index.ts'

const now = 1_800_000_000_000
const environment = 'https://api.example.test'
const { signal } = new AbortController()
const clip: generation.CloudQuoteRequest = {
  model: ModelKeySchema.parse('video/volcengine/clip'), kind: 'video', metrics: { durationSeconds: 5 }, spec: { resolution: '1080p' },
}

const params = z.strictObject({ prompt: z.string(), resolution: z.enum(['720p', '1080p']) })
const clipSpec: generation.ModelSpec = {
  key: clip.model, kind: 'video', displayName: 'Clip', paramsSchema: params, priceParams: ['resolution'],
  capabilities: { outputKind: 'video' }, getTaskMode: () => 'async', getPricingInput: () => ({}), collectInputResources: () => [],
  prepareConfig: input => ({ params: input.params, media: input.media }), parseConfig: config => config,
  pricingProfile: { currency: 'CNY', estimate: () => ({ currency: 'CNY', amount: 1, metrics: { durationSeconds: 5 } }) },
}

function setup() {
  const account = createFakeCloudAccess(async () => new Response('{}'))
  const binding = account.bind({ userId: 'user-1', accountId: 'account-1', environment })
  const entitlements = new FakeEntitlements({ signedIn: true, now: () => now })
  entitlements.setPriceRule({ priceVersion: '7', unitPrice: 1n, specPrices: [
    { spec: { resolution: '720p' }, unitPrice: 2n }, { spec: { resolution: '1080p' }, unitPrice: 5n },
  ] })
  return { account, binding, entitlements, quote: plugin.createCloudQuoter({ account, entitlements, now: () => now }) }
}

it('binds direct generation to the account without calling pricing', async () => {
  const { quote, entitlements, account } = setup()
  const pricing = vi.spyOn(entitlements, 'estimate')
  await expect(quote({ ...clip, direct: true }, signal)).resolves.toMatchObject({
    direct: true, cloud: { accountId: 'account-1', environment },
  })
  account.clear()
  await expect(quote({ ...clip, direct: true }, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN' })
  expect(pricing).not.toHaveBeenCalled()
})

it('binds the price and its specification to the account, environment and price version', async () => {
  const { quote, entitlements } = setup()
  const request = vi.spyOn(entitlements, 'estimate')
  expect(await quote(clip, signal)).toEqual({
    currency: 'HUA_CREDIT', amount: 25_000, metrics: { durationSeconds: 5 }, spec: { resolution: '1080p' },
    cloud: { accountId: 'account-1', environment, priceVersion: '7', expiresAt: now + 60_000 },
  })
  expect(request).toHaveBeenCalledExactlyOnceWith({
    model: 'video/volcengine/clip', taskKind: 'video', usage: [{ metric: 'milliseconds', quantity: '5000' }], spec: { resolution: '1080p' },
  }, signal)
  await quote({ ...clip, kind: 'image', metrics: { images: 2 } }, signal)
  expect(request.mock.lastCall?.[0].usage).toEqual([{ metric: 'images', quantity: '2' }])
})

it.each([
  ['an unpriced specification', new CloudHttpError('HUA_PRICING_MISSING', 422), 'HUA_PRICING_MISSING'],
  ['a rejected session', new CloudHttpError('HUA_AUTH_REQUIRED', 401), 'HUA_ACCOUNT_NOT_SIGNED_IN'],
  ['a rate limit', new CloudHttpError('HUA_API_RATE_LIMITED', 429), 'HUA_API_RATE_LIMITED'],
  ['an unknown failure', new Error('private response body'), 'HUA_GEN_ESTIMATE_UNAVAILABLE'],
])('explains %s without exposing the response', async (_label, failure, code) => {
  const { quote, entitlements } = setup()
  vi.spyOn(entitlements, 'estimate').mockRejectedValue(failure)
  const error: unknown = await quote(clip, signal).catch((reason: unknown) => reason)
  expect(error).toBeInstanceOf(generation.CloudQuoteError)
  expect(error).toMatchObject({ code })
  expect(String(error)).not.toContain('private')
})

it('refuses a price after sign-out, an account change, an unsafe amount or an elapsed expiry', async () => {
  const { quote, entitlements, account } = setup()
  const estimate = vi.spyOn(entitlements, 'estimate')
  const price: CloudPriceEstimate = {
    items: [{ metric: 'milliseconds', quantity: '5000', amount: '1' }], total: '1', priceVersion: '7', expiresAt: now + 1,
  }
  estimate.mockResolvedValueOnce({ ...price, total: '9007199254740993' })
  await expect(quote(clip, signal)).rejects.toMatchObject({ code: 'HUA_GEN_ESTIMATE_UNAVAILABLE' })
  estimate.mockResolvedValueOnce({ ...price, expiresAt: now })
  await expect(quote(clip, signal)).rejects.toMatchObject({ code: 'HUA_GEN_ESTIMATE_UNAVAILABLE' })
  estimate.mockImplementationOnce(async () => {
    account.bind({ userId: 'user-2', accountId: 'account-2', environment })
    return price
  })
  await expect(quote(clip, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN' })
  account.clear()
  estimate.mockClear()
  await expect(quote(clip, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN' })
  expect(estimate).not.toHaveBeenCalled()
})

it('prices the specification of the parameters that the gateway caller submits', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(generation)
  ctx.generation.models.register(clipSpec)
  const registration = ctx.plugin(plugin)
  await registration
  const media = plugin.createFakeCloudMediaSetup({})
  const { entitlements } = setup()
  const estimate = vi.spyOn(entitlements, 'estimate')
  const binding = media.account.bind({ userId: 'user-1', accountId: 'account-1', environment })
  ctx.provide('entitlements', entitlements)
  // 询价只读取当前账号绑定。
  ctx.provide('huaAccount', media.account as never)
  const task = ctx.generation.validate({ model: clipSpec.key, params: { prompt: 'rain', resolution: '1080p' } })
  const quoted = await vi.waitFor(() => ctx.generation.quote(task, 'cloud', signal))
  expect(quoted).toMatchObject({ spec: { resolution: '1080p' }, cloud: { accountId: 'account-1' } })

  const request = vi.fn(async (_url: string, _init: { readonly body: string }) => new Response('{}', { status: 400 }))
  await expect(new plugin.CloudGatewayMediaCaller().start({
    model: task.model, config: task.parsedConfig, media: [], mode: task.mode, pricingInput: task.pricingInput,
  }, {
    connectionId: '018f2f4e-7a50-7cc0-8a12-0d8d4ef0b002' as never, source: 'cloud', baseUrl: 'https://gateway.example.test',
    submissionToken: '018f2f4e-7a50-7cc0-8a12-0d8d4ef0b003', cloudAccountId: String(binding.accountId),
    transport: { request: request as never },
  })).rejects.toThrow()
  const body = JSON.parse(request.mock.calls[0]?.[1].body ?? '{}') as { params: Record<string, unknown> }
  expect(body.params).toMatchObject(estimate.mock.lastCall?.[0].spec ?? { missing: true })
  expect(body.params).not.toHaveProperty('media')

  await registration.dispose()
  await expect(ctx.generation.quote(task, 'cloud', signal)).rejects.toMatchObject({ code: 'HUA_GEN_CONNECTION_MISSING' })
})
