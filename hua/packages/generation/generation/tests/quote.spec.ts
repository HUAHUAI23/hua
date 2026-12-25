import { ModelKeySchema } from '@hua/contracts'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  HuaGenerationService, quoteExpired, quoteStillValid, submittedParams, type CloudQuoter, type CostEstimate,
  type ModelSpec,
} from '../src/index.ts'

const { signal } = new AbortController()
const quoted: CostEstimate = {
  currency: 'HUA_CREDIT', amount: 25, metrics: { durationSeconds: 5 }, spec: { resolution: '720p' },
  cloud: { accountId: 'account-1', environment: 'https://api.example.test', priceVersion: '3', expiresAt: 60_000 },
}

const params = z.strictObject({
  prompt: z.string(), size: z.enum(['1K', '2K']).default('2K'), hd: z.boolean().default(false), count: z.int().default(1),
})
const flat: ModelSpec = {
  key: ModelKeySchema.parse('image/test/flat'), kind: 'image', displayName: 'Flat', paramsSchema: params,
  capabilities: { outputKind: 'image' }, priceParams: ['size', 'hd'],
  prepareConfig: input => input.params, parseConfig: config => params.parse(config), getTaskMode: () => 'sync',
  getPricingInput: config => ({ count: params.parse(config).count }), collectInputResources: () => [],
  pricingProfile: {
    currency: 'USD', estimate: ({ count }) => ({ currency: 'USD', amount: Number(count) / 10, metrics: { images: Number(count) } }),
  },
}
/** Catalog models keep parameters beside the media references. */
const nested: ModelSpec = {
  ...flat, key: ModelKeySchema.parse('image/test/nested'),
  prepareConfig: input => ({ params: input.params, media: input.media }),
  parseConfig: config => ({ params: params.parse(config.params), media: config.media }),
  getPricingInput: config => ({ count: params.parse(config.params).count }),
}
const unpriced: ModelSpec = { ...flat, key: ModelKeySchema.parse('image/test/one-price'), priceParams: [] }
const broken: ModelSpec = { ...flat, key: ModelKeySchema.parse('image/test/broken'), priceParams: ['resolution'] }

function service() {
  const generation = new HuaGenerationService()
  for (const spec of [flat, nested, unpriced, broken]) generation.models.register(spec)
  return generation
}

it('keeps the BYOK reference price and never asks the cloud for it', async () => {
  const generation = service()
  const quoter = vi.fn<CloudQuoter>()
  generation.registerCloudQuoter(quoter)
  const task = generation.validate({ model: flat.key, params: { prompt: 'sky' } })
  expect(await generation.quote(task, 'byok', signal)).toEqual(generation.estimate(task))
  expect(quoter).not.toHaveBeenCalled()
})

it.each([flat, nested])('asks for the resolved specification that the gateway will receive ($displayName $key)', async ({ key: model }) => {
  const generation = service()
  const quoter = vi.fn<CloudQuoter>(async () => quoted)
  generation.registerCloudQuoter(quoter)
  const task = generation.validate({ model, params: { prompt: 'private prompt', hd: true, count: 2 } })
  expect(await generation.quote(task, 'cloud', signal)).toBe(quoted)
  expect(quoter).toHaveBeenCalledExactlyOnceWith(
    { model, kind: 'image', metrics: { images: 2 }, spec: { size: '2K', hd: 'true' } }, signal)
  expect(submittedParams(task.parsedConfig)).toEqual({ prompt: 'private prompt', size: '2K', hd: true, count: 2 })
})

it('omits the specification of a model with one price and rejects a price parameter that is not submitted', async () => {
  const generation = service()
  const quoter = vi.fn<CloudQuoter>(async () => quoted)
  generation.registerCloudQuoter(quoter)
  const task = (model: ModelSpec) => generation.validate({ model: model.key, params: { prompt: 'sky' } })
  await generation.quote(task(unpriced), 'cloud', signal)
  expect(quoter.mock.calls[0]?.[0]).not.toHaveProperty('spec')
  await expect(generation.quote(task(broken), 'cloud', signal)).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
  expect(quoter).toHaveBeenCalledOnce()
})

it('fails instead of showing a BYOK price when no cloud price service is registered', async () => {
  const generation = service()
  const task = generation.validate({ model: flat.key, params: { prompt: 'sky' } })
  await expect(generation.quote(task, 'cloud', signal)).rejects.toMatchObject({ code: 'HUA_GEN_CONNECTION_MISSING' })
  const remove = generation.registerCloudQuoter(async () => quoted)
  expect(() => generation.registerCloudQuoter(async () => quoted)).toThrow(
    expect.objectContaining({ code: 'HUA_GEN_INVALID_REGISTRATION' }))
  remove()
  await expect(generation.quote(task, 'cloud', signal)).rejects.toMatchObject({ code: 'HUA_GEN_CONNECTION_MISSING' })
})

it('checks the new quote against fixed terms and the original cloud spending limit', () => {
  const { cloud } = quoted
  if (!cloud) throw new Error('Expected cloud terms')
  const later: CostEstimate = { ...quoted, cloud: { ...cloud, expiresAt: 90_000 } }
  expect(quoteStillValid(quoted, later, 59_999)).toBe(true)
  expect(quoteStillValid(quoted, later, 60_000)).toBe(true)
  expect(quoteStillValid(quoted, { ...later, amount: 24 }, 60_000)).toBe(true)
  expect(quoteStillValid(quoted, later, 90_000)).toBe(false)
  for (const changed of [
    { ...later, amount: 26 },
    { ...later, metrics: { durationSeconds: 6 } },
    { ...later, spec: { resolution: '1080p' } },
    { ...later, cloud: { ...cloud, accountId: 'account-2' } },
    { ...later, cloud: { ...cloud, environment: 'https://staging.example.test' } },
    { ...later, cloud: { ...cloud, priceVersion: '4' } },
    { currency: 'USD', amount: 25, metrics: quoted.metrics },
  ]) expect(quoteStillValid(quoted, changed, 0)).toBe(false)
  const byok: CostEstimate = { currency: 'USD', amount: 1, metrics: {} }
  expect(quoteExpired(byok, Number.MAX_SAFE_INTEGER)).toBe(false)
  expect(quoteStillValid(byok, { ...byok }, Number.MAX_SAFE_INTEGER)).toBe(true)
})
