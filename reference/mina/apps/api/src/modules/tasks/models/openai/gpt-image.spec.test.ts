/** 覆盖 GPT Image 的参数边界、生成/编辑分流、别名与凭据隔离、计价与产物映射。 */
import { describe, expect, test } from 'bun:test'
import type { MediaInput, Task, TaskConfig } from '@mina/contracts/modules/tasks'
import {
  OPENAI_GPT_IMAGE_2_5_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL,
  OPENAI_IMAGE_SIZE_MATRIX,
} from '@mina/contracts/modules/tasks/image-model-params'

import type { OpenAiImageParams } from '@mina/contracts/modules/tasks/image-model-params'
import { FakePricingRepository } from '../../../../test/doubles/pricing/fake-pricing.repository'
import { PricingService } from '../../../pricing/pricing.service'
import type { ProviderCallContext } from '../../api-formats/model-caller'
import type { OpenAiImageFile, OpenAiImagesAnswer } from '../../api-formats/openai-images/client'
import { OpenAiGptImageCaller } from '../../api-formats/openai-images/gpt-image.caller'
import type { OpenAiInputImageReader } from '../../api-formats/openai-images/gpt-image.inputs'
import { TaskModelCatalogService } from '../model-catalog.service'
import { ModelRegistry } from '../model-registry'
import type { ParsedTask } from '../model-spec'
import { OpenAiGptImageSpec } from './gpt-image.spec'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const GIF = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0])
const dataUrl = (bytes: Uint8Array, type = 'image/png') => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`

const config = (model: string, params: Record<string, unknown> = {}, inputs: MediaInput[] = []): TaskConfig => ({
  kind: 'image_generation', provider: 'openai', model, prompt: 'A ceramic mug on a desk', params,
  media: { inputImages: inputs, referenceImages: [], referenceAudios: [], referenceVideos: [] },
})
const task = (value: TaskConfig): Task => ({
  kind: value.kind, provider: value.provider, model: value.model, id: 'task_gpt', accountId: 'account', config: value, mode: 'sync',
  status: 'running', cost: { estimatedCost: 2, usage: { amount: 1, metric: 'image' } },
  createdAt: '2026-10-06T00:00:00.000Z', updatedAt: '2026-10-06T00:00:00.000Z',
})

class ImageClient {
  generations: Record<string, unknown>[] = []
  edits: Array<{ fields: Record<string, string>; images: readonly OpenAiImageFile[] }> = []
  constructor(private readonly answer: OpenAiImagesAnswer = { payload: { data: [{ b64_json: 'aW1n', revised_prompt: 'revised' }], output_format: 'png', size: '1024x1024' }, requestId: 'req_1' }, private readonly error?: Error) {}
  async generateImages(body: Record<string, unknown>): Promise<OpenAiImagesAnswer> {
    this.generations.push(body)
    if (this.error) throw this.error
    return this.answer
  }
  async editImages(fields: Record<string, string>, images: readonly OpenAiImageFile[]): Promise<OpenAiImagesAnswer> {
    this.edits.push({ fields, images })
    if (this.error) throw this.error
    return this.answer
  }
}

const noExternalReads: OpenAiInputImageReader = {
  externalTransport: { request: async () => { throw new Error('external reads are not expected') } },
  fetch: (async () => { throw new Error('platform reads are not expected') }) as unknown as typeof fetch,
}
/** A platform channel on a relay that knows models by its own names. */
const relayContext = (modelAliases: Record<string, string>): ProviderCallContext => ({
  credential: { source: 'system', billingMode: 'platform_credit', capability: 'image' },
  connection: { upstream: 'custom', format: 'openai-images', baseUrl: 'https://relay.example/v1', apiKey: 'admin-key', modelAliases, endpoints: {} },
})
/** The model's spec, with `start` sending through its caller to the given client. */
const runtime = (client = new ImageClient(), aliases: Record<string, string> = {}, reader = noExternalReads, model = OPENAI_GPT_IMAGE_2_5_FLARE_MODEL) => {
  const caller = new OpenAiGptImageCaller(model, { fallback: client, forConnection: () => client }, reader)
  return Object.assign(new OpenAiGptImageSpec(model), {
    start: (parsed: ParsedTask<OpenAiImageParams>, context = Object.keys(aliases).length ? relayContext(aliases) : undefined) => caller.start(parsed, context),
  })
}

describe('OpenAI GPT Image', () => {
  test('accepts every frame size and enforces the documented custom-size rules', () => {
    const spec = runtime()
    for (const row of Object.values(OPENAI_IMAGE_SIZE_MATRIX)) {
      for (const size of Object.values(row)) expect(spec.parseConfig(config(spec.key.model, { size })).params.size).toBe(size)
    }
    expect(spec.parseConfig(config(spec.key.model, { size: 'auto' })).params.size).toBe('auto')
    for (const size of ['1000x1000', '4096x2160', '3840x1024', '512x512', '2880x2896', '1K']) {
      expect(() => spec.parseConfig(config(spec.key.model, { size }))).toThrow()
    }
  })

  test('limits quality tiers and transparency to the models that offer them', () => {
    const sunburst = runtime(undefined, undefined, undefined, OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL)
    for (const params of [
      { background: 'transparent', outputFormat: 'jpeg' }, { outputCompression: 101 }, { count: 5 }, { response_format: 'url' },
    ]) expect(() => sunburst.parseConfig(config(sunburst.key.model, params))).toThrow()
    expect(() => new OpenAiGptImageSpec('gpt-image-9')).toThrow('Unsupported OpenAI image model')
  })

  test('accepts up to sixteen input images and refuses video-only media slots', () => {
    const spec = runtime()
    const input = { kind: 'image', role: 'reference_image', url: dataUrl(PNG) } as const
    expect(spec.collectInputResources(spec.parseConfig(config(spec.key.model, {}, Array.from({ length: 16 }, () => ({ ...input })))))).toHaveLength(16)
    expect(() => spec.parseConfig(config(spec.key.model, {}, Array.from({ length: 17 }, () => ({ ...input }))))).toThrow('at most 16')
    expect(() => spec.parseConfig({ ...config(spec.key.model), media: { ...config(spec.key.model).media, firstFrame: input } })).toThrow()
  })

  test('generates through the Images API with every option explicit and the relay model name', async () => {
    const client = new ImageClient()
    const spec = runtime(client, { [OPENAI_GPT_IMAGE_2_5_FLARE_MODEL]: 'relay-flare' })
    const result = await spec.start(spec.parseTask(task(config(spec.key.model, { count: 2, quality: 'high', outputFormat: 'webp', outputCompression: 70 }))))
    expect(client.generations).toEqual([{
      model: 'relay-flare', prompt: 'A ceramic mug on a desk', n: 2, size: '1024x1024', quality: 'high',
      background: 'auto', output_format: 'webp', moderation: 'auto', output_compression: 70,
    }])
    expect(client.edits).toHaveLength(0)
    expect(result).toMatchObject({
      status: 'succeeded',
      actualUsage: { amount: 1, metric: 'image' },
      metadata: { upstreamModel: 'relay-flare', endpoint: 'generations', providerRequestId: 'req_1' },
      output: { resources: [{ id: 'task_gpt:image:0', url: 'data:image/png;base64,aW1n', metadata: { revisedPrompt: 'revised' } }] },
    })
  })

  test('edits when images are attached, uploading sniffed files instead of URLs', async () => {
    const client = new ImageClient()
    const reads: string[] = []
    const reader: OpenAiInputImageReader = {
      externalTransport: { request: async () => { throw new Error('unexpected') } },
      fetch: (async (url: string) => { reads.push(url); return new Response(PNG) }) as unknown as typeof fetch,
    }
    const spec = runtime(client, {}, reader)
    const inputs: MediaInput[] = [
      { kind: 'image', role: 'reference_image', url: dataUrl(PNG, 'application/octet-stream') },
      { kind: 'image', role: 'reference_image', url: 'https://storage.internal/signed?x=1', mediaObjectId: 'media_1' },
    ]
    const result = await spec.start(spec.parseTask(task(config(spec.key.model, {}, inputs))))
    expect(result.status).toBe('succeeded')
    expect(reads).toEqual(['https://storage.internal/signed?x=1'])
    expect(client.edits[0]?.fields).toMatchObject({ model: OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, n: '1', size: '1024x1024', output_format: 'png' })
    expect(client.edits[0]?.fields).not.toHaveProperty('output_compression')
    expect(client.edits[0]?.images.map((image) => [image.filename, image.mimeType])).toEqual([['image-1.png', 'image/png'], ['image-2.png', 'image/png']])
  })

  test('fails cleanly before sending when an input image is unusable', async () => {
    const client = new ImageClient()
    const spec = runtime(client)
    const gif = await spec.start(spec.parseTask(task(config(spec.key.model, {}, [{ kind: 'image', role: 'reference_image', url: dataUrl(GIF, 'image/gif') }]))))
    expect(gif).toMatchObject({ status: 'failed', code: 'PROVIDER_INPUT_IMAGE_UNSUPPORTED' })
    // A plain http URL without a platform media object is never fetched by this server.
    const http = await spec.start(spec.parseTask(task(config(spec.key.model, {}, [{ kind: 'image', role: 'reference_image', url: 'http://169.254.169.254/latest' }]))))
    expect(http).toMatchObject({ status: 'failed', code: 'PROVIDER_INPUT_IMAGE_UNSUPPORTED' })
    expect(client.edits).toHaveLength(0)
  })

  test('uses the personal connection’s key and model name, and passes provider errors through', async () => {
    const systemClient = new ImageClient()
    const userClient = new ImageClient()
    const keys: string[] = []
    const spec = new OpenAiGptImageSpec(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL)
    const caller = new OpenAiGptImageCaller(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { fallback: systemClient, forConnection: (connection) => { keys.push(connection.apiKey); return userClient } }, noExternalReads)
    const context: ProviderCallContext = {
      credential: {
        source: 'user', billingMode: 'byok', accountId: 'account', capability: 'image', provider: 'openai',
        credentialId: 'credential', credentialVersionId: 'pinned', apiKey: 'test-user-key',
        providerConfig: { provider: 'openai', capability: 'image', allowedModels: [], modelAliases: { [OPENAI_GPT_IMAGE_2_5_FLARE_MODEL]: 'user-name' } },
      },
      connection: { upstream: 'openai', format: 'openai-images', baseUrl: 'https://api.openai.com/v1', apiKey: 'test-user-key', modelAliases: { [OPENAI_GPT_IMAGE_2_5_FLARE_MODEL]: 'user-name' }, endpoints: {} },
    }
    await caller.start(spec.parseTask(task(config(spec.key.model))), context)
    expect(keys).toEqual(['test-user-key'])
    expect(userClient.generations[0]).toMatchObject({ model: 'user-name' })
    expect(systemClient.generations).toHaveLength(0)
    const authError = Object.assign(new Error('Incorrect API key provided'), { statusCode: 401 })
    const failing = new OpenAiGptImageCaller(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { fallback: systemClient, forConnection: () => new ImageClient(undefined, authError) }, noExternalReads)
    await expect(failing.start(spec.parseTask(task(config(spec.key.model))), context)).rejects.toBe(authError)
  })

  test('a platform channel builds its own client against the relay and sends the relay’s model name', async () => {
    const client = new ImageClient()
    const spec = new OpenAiGptImageSpec(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL)
    const caller = new OpenAiGptImageCaller(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { fallback: client }, noExternalReads)
    const context = relayContext({ [OPENAI_GPT_IMAGE_2_5_FLARE_MODEL]: 'admin-name' })
    // The saved configuration builds its own client against the relay, so only the alias is observable here.
    const sent: string[] = []
    const original = globalThis.fetch
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(new TextDecoder().decode(init.body as Uint8Array)).model)
      return new Response(JSON.stringify({ data: [{ b64_json: 'aW1n' }] }), { status: 200 })
    }) as unknown as typeof fetch
    try {
      await caller.start(spec.parseTask(task(config(spec.key.model))), context)
    } finally { globalThis.fetch = original }
    expect(sent).toEqual(['admin-name'])
    expect(client.generations).toHaveLength(0)
  })

  test('reports an empty answer as a failure instead of storing nothing', async () => {
    const spec = runtime(new ImageClient({ payload: { data: [{}] } }))
    expect(await spec.start(spec.parseTask(task(config(spec.key.model))))).toMatchObject({ status: 'failed', code: 'OPENAI_IMAGE_NO_OUTPUT' })
  })

  test('prices every quality tier it exposes from the seed rules and describes itself in the catalog', async () => {
    const pricing = new PricingService(new FakePricingRepository())
    const registry = new ModelRegistry()
    for (const model of [OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL, OPENAI_GPT_IMAGE_2_5_FLARE_MODEL]) {
      const spec = new OpenAiGptImageSpec(model)
      registry.register(spec)
      for (const tier of spec.pricingProfile.tiers) {
        const quality = tier.replace('quality:', '')
        const estimate = await pricing.estimate(spec.getPricingInput(spec.parseConfig(config(model, { quality, count: 2 }))))
        expect(estimate.estimatedCost).toBeGreaterThan(0)
      }
    }
    const descriptors = await new TaskModelCatalogService(registry, pricing, undefined, { isConfigured: () => true }).listDescriptors()
    expect(descriptors.map((descriptor) => [descriptor.displayName, descriptor.available])).toEqual([
      ['GPT Image 2.5 Sunburst', true], ['GPT Image 2.5 Flare', true],
    ])
  })
})
