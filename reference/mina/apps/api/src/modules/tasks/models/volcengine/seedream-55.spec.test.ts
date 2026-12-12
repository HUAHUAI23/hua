import { describe, expect, test } from 'bun:test'
import type { Task, TaskConfig } from '@mina/contracts/modules/tasks'
import {
  VOLCENGINE_SEEDREAM_5_5_MODEL,
  VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES,
  VolcengineSeedream55ParamsSchema,
} from '@mina/contracts/modules/tasks/image-model-params'
import { FakePricingRepository } from '../../../../test/doubles/pricing/fake-pricing.repository'
import { PricingService } from '../../../pricing/pricing.service'
import type { ArkApiResponse } from '../../api-formats/volcengine-ark/client'
import { ArkSeedream55Caller } from '../../api-formats/volcengine-ark/seedream-55.caller'
import { buildVolcengineSeedream55Request, validateSeedream55Output } from '../../api-formats/volcengine-ark/seedream-55.mapper'
import { TaskModelCatalogService } from '../model-catalog.service'
import { ModelRegistry } from '../model-registry'
import { VolcengineSeedream55Spec } from './seedream-55.spec'

const spec = new VolcengineSeedream55Spec()
const inputImage = { kind: 'image', role: 'reference_image', url: 'https://example.com/input.png' } as const
const config = (params: Record<string, unknown> = {}, images = 0, prompt = '把主体拆分成图层'): TaskConfig => ({
  ...spec.key,
  params,
  prompt,
  media: { inputImages: Array.from({ length: images }, () => ({ ...inputImage })), referenceImages: [], referenceAudios: [], referenceVideos: [] },
})
const task = (value: TaskConfig): Task => ({
  ...spec.key,
  id: 'task_55',
  accountId: 'account',
  config: value,
  mode: 'sync',
  status: 'running',
  cost: { estimatedCost: 3_000, usage: { amount: 30, metric: 'image' } },
  createdAt: '2026-09-08T00:00:00.000Z',
  updatedAt: '2026-09-08T00:00:00.000Z',
})

class ImageClient {
  bodies: Record<string, unknown>[] = []
  constructor(private readonly data: unknown) {}
  async generateImages<T>(_model: string, body: Record<string, unknown>): Promise<ArkApiResponse<T>> {
    this.bodies.push(body)
    return { data: this.data as T }
  }
}

describe('Seedream 5.5', () => {
  test('defaults and validates ordinary, transparent, and layer modes', () => {
    expect(VolcengineSeedream55ParamsSchema.parse({})).toMatchObject({ size: '2K', background: 'auto', outputFormat: 'png', maxImages: 30 })
    expect(spec.parseConfig(config({}, 0)).params.size).toBe('2K')
    expect(spec.parseConfig(config({ background: 'transparent' }, 10)).params.background).toBe('transparent')
    expect(spec.parseConfig(config({ layerDecomposition: true }, 1, '')).params.size).toBe('auto')
    expect(() => spec.parseConfig(config({}, 11))).toThrow('at most 10')
    expect(() => spec.parseConfig(config({}, 0, ''))).toThrow('Prompt')
    expect(() => spec.parseConfig(config({ layerDecomposition: true }, 0))).toThrow('at least 1')
    expect(() => spec.parseConfig(config({ layerDecomposition: true }, 2))).toThrow('at most 1')
    expect(() => spec.parseConfig(config({ layerDecomposition: true, maxImages: 101 }, 1))).toThrow('maxImages')
    expect(() => spec.parseConfig(config({ size: 'auto' }))).toThrow('size')
    expect(() => spec.parseConfig(config({ layerDecomposition: true, size: '2048x2048' }, 1))).toThrow()
    expect(() => spec.parseConfig(config({ background: 'transparent', outputFormat: 'jpeg' }, 0))).toThrow()
    expect(() => spec.parseConfig(config({ textRecognition: true }, 0))).toThrow()
    expect(() => spec.parseConfig(config({ size: '100x10000' }))).toThrow()
  })

  test('maps official request fields and preserves OCR metadata', async () => {
    const ocr = {
      text: '标题',
      lines: [{ bounding_box: { absolute: [1, 2, 3, 4], normalized: [0.1, 0.2, 0.3, 0.4] }, runs: [{ text: '标题', style: { similar_font_family: 'sans', foreground_color: '#000', bold: false, italic: false, underline: false, strikethrough: false, shadow: false, translucent: false } }] }],
    }
    const data = [
      { url: 'https://example.com/layer.png', z_index: 1, bounding_box: { absolute: [1, 2, 3, 4], normalized: [0.1, 0.2, 0.3, 0.4] }, text_recognition: ocr },
      { b64_json: 'aW1hZ2U=', z_index: 0, text_recognition: { lines: null } },
    ]
    const client = new ImageClient(data)
    const caller = new ArkSeedream55Caller({ fallback: client })
    const value = config({ layerDecomposition: true, outputFormat: 'jpeg', textRecognition: true, maxImages: 30 }, 1, '')
    const result = await caller.start(spec.parseTask(task(value)))
    expect(client.bodies[0]).toMatchObject({
      model: VOLCENGINE_SEEDREAM_5_5_MODEL,
      image: inputImage.url,
      size: 'auto',
      layer_decomposition: true,
      layer_decomposition_options: { max_images: 30, text_recognition: true },
      output_format: 'jpeg',
      response_format: 'url',
    })
    expect(client.bodies[0]).not.toHaveProperty('background')
    expect(result.status).toBe('succeeded')
    if (result.status !== 'succeeded') throw new Error('Expected successful output')
    expect(result.actualUsage).toEqual({ amount: 2, metric: 'image' })
    expect(result.output.resources.map((resource) => resource.metadata?.zIndex)).toEqual([0, 1])
    expect(result.output.resources[0]?.url).toBe('data:image/jpeg;base64,aW1hZ2U=')
    expect(result.output.resources[0]?.metadata).not.toHaveProperty('textRecognition')
    expect(result.output.resources[1]?.metadata).toMatchObject({
      outputFormat: 'png',
      textRecognition: { text: '标题', lines: [{ boundingBox: ocr.lines[0]?.bounding_box, runs: [{ style: { similarFontFamily: 'sans', foregroundColor: '#000' } }] }] },
    })
  })

  test('accepts 100 layers and rejects invalid reconstruction data', () => {
    const box = { absolute: [1, 2, 3, 4], normalized: [0.1, 0.2, 0.3, 0.4] }
    const data = [{ url: 'https://example.com/base.png', z_index: 0 }, ...Array.from({ length: 99 }, (_, index) => ({ url: `https://example.com/${index}.png`, z_index: index + 1, bounding_box: box }))]
    expect(validateSeedream55Output(data, true)).toHaveLength(100)
    expect(() => validateSeedream55Output([{ url: 'https://example.com/a.png', z_index: 1, bounding_box: box }], true)).toThrow()
    expect(() => validateSeedream55Output([{ url: 'https://example.com/a.png', z_index: 0 }, { url: 'https://example.com/b.png', z_index: 0 }], true)).toThrow()
    expect(() => validateSeedream55Output([data[0], { url: inputImage.url, z_index: 1 }], true)).toThrow()
    const images = Array.from({ length: 10 }, (_, index) => `https://example.com/input-${index}.jpg`)
    const body = buildVolcengineSeedream55Request('mapped-model', 'draw', VolcengineSeedream55ParamsSchema.parse({ background: 'transparent' }), images)
    expect(body).toMatchObject({ model: 'mapped-model', image: images, output_format: 'png', background: 'transparent', watermark: false })
    expect(body).not.toHaveProperty('layer_decomposition_options')
  })

  test('returns failures for unusable data and preserves identifier-shaped refusal codes', async () => {
    const parsed = spec.parseTask(task(config()))
    for (const data of [[], {}, [null], [{ url: ' ', b64_json: ' ' }], [{ error: { code: 123 } }]]) {
      const caller = new ArkSeedream55Caller({ fallback: new ImageClient(data) })
      expect(await caller.start(parsed)).toMatchObject({ status: 'failed', code: 'VOLCENGINE_SEEDREAM_55_INVALID_OUTPUT' })
    }
    const caller = new ArkSeedream55Caller({ fallback: new ImageClient([
      { url: inputImage.url, error: { code: 'OutputImageSensitiveContentDetected.PolicyViolation' } },
    ]) })
    expect(await caller.start(parsed)).toMatchObject({ status: 'failed', code: 'OutputImageSensitiveContentDetected.PolicyViolation' })
  })

  test('opens the platform catalog with an active price and channel, and estimates each size by image', async () => {
    const repository = new FakePricingRepository([])
    const pricing = new PricingService(repository)
    const registry = new ModelRegistry()
    registry.register(spec)
    let channelReady = true
    const catalog = new TaskModelCatalogService(registry, pricing, undefined, { isConfigured: () => channelReady })
    expect((await catalog.listDescriptors())[0]?.available).toBe(false)
    const prices: Record<'1K' | '1.5K' | '2K' | 'auto' | 'custom', number> = { '1K': 11, '1.5K': 15, '2K': 20, auto: 25, custom: 30 }
    for (const [size, unitPrice] of Object.entries(prices)) {
      repository.writeRule({
        id: `test-seedream-5-5-${size}`, taskKind: spec.key.kind, provider: spec.key.provider, model: spec.key.model,
        pricingKey: `size:${size}`, billingMetric: 'image', currency: 'credit', unitPrice,
        activeFrom: '2026-01-01T00:00:00.000Z', priority: 10,
      })
    }
    expect((await catalog.listDescriptors())[0]).toMatchObject({ available: true, displayName: 'Seedream 5.5' })
    channelReady = false
    expect((await catalog.listDescriptors())[0]?.available).toBe(false)

    const dimensions = Object.entries(VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES)
      .flatMap(([tier, sizes]) => sizes.map((size) => [size, tier] as const))
    for (const [size, tier] of [
      ['1K', '1K'], ['1.5K', '1.5K'], ['2K', '2K'],
      ...dimensions, ['1000x1000', 'custom'],
    ] as const) {
      const input = spec.getPricingInput(spec.parseConfig(config({ size })))
      expect(input.pricingKey).toBe(`size:${tier}`)
      const unitPrice = prices[tier as keyof typeof prices]
      expect(await pricing.estimate(input)).toMatchObject({ estimatedCost: unitPrice, unitPrice, usageAmount: 1 })
    }
    const layerInput = spec.getPricingInput(spec.parseConfig(config({ layerDecomposition: true, maxImages: 100 }, 1)))
    expect(layerInput.pricingKey).toBe('size:auto')
    expect(await pricing.estimate(layerInput)).toMatchObject({ estimatedCost: 2_500, unitPrice: 25, usageAmount: 100 })
  })

  test('shows Seedream 5.5 for a BYOK pool only when at least one connection supports it', async () => {
    const registry = new ModelRegistry()
    registry.register(spec)
    const pool = (members: { credentialId: string; provider: 'volcengine'; upstream: 'mogu' | 'volcengine'; allowedModels: string[] }[]) => ({
      async describe() {
        return {
          image: { capability: 'image' as const, source: 'user' as const, billingMode: 'byok' as const, members, usable: true },
          video: { capability: 'video' as const, source: 'system' as const, billingMode: 'platform_credit' as const, members: [], usable: true },
          llm: { capability: 'llm' as const, source: 'system' as const, billingMode: 'platform_credit' as const, members: [], usable: true },
        }
      },
    }) as never
    const list = (members: Parameters<typeof pool>[0]) =>
      new TaskModelCatalogService(registry, new PricingService(new FakePricingRepository([])), pool(members), { isConfigured: () => false })
        .listDescriptors('account')

    const moguOnly = await list([
      { credentialId: 'mogu', provider: 'volcengine', upstream: 'mogu', allowedModels: [] },
    ])
    expect(moguOnly[0]?.available).toBe(false)

    const mixedPool = await list([
      { credentialId: 'mogu', provider: 'volcengine', upstream: 'mogu', allowedModels: [] },
      { credentialId: 'official', provider: 'volcengine', upstream: 'volcengine', allowedModels: [] },
    ])
    expect(mixedPool[0]?.available).toBe(true)
    expect(mixedPool[0]?.billingMode).toBe('byok')
  })
})
