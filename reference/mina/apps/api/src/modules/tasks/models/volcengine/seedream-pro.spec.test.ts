/** 覆盖 Pro 的请求边界、计价目录、图层产物与凭据隔离。 */
import { describe, expect, test } from 'bun:test'
import type { Task, TaskConfig } from '@mina/contracts/modules/tasks'
import { VOLCENGINE_SEEDREAM_5_PRO_SIZE_OPTIONS } from '@mina/contracts/modules/tasks/image-model-params'
import { FakePricingRepository } from '../../../../test/doubles/pricing/fake-pricing.repository'
import { PricingService } from '../../../pricing/pricing.service'
import type { ProviderCallContext } from '../../api-formats/model-caller'
import type { ArkApiResponse } from '../../api-formats/volcengine-ark/client'
import { ArkSeedreamProCaller } from '../../api-formats/volcengine-ark/seedream-pro.caller'
import { validateSeedreamProOutput } from '../../api-formats/volcengine-ark/seedream-pro.mapper'
import { TaskConfigAssembler } from '../../config/task-config-assembler'
import { TaskModelCatalogService } from '../model-catalog.service'
import { ModelRegistry } from '../model-registry'
import { mediaEnvelopeFromConfig } from '../model-spec-base'
import { VolcengineSeedreamProSpec } from './seedream-pro.spec'

const inputImage = { kind: 'image', role: 'reference_image', url: 'https://example.com/input.png' } as const
const spec = new VolcengineSeedreamProSpec()
const config = (params: Record<string, unknown> = {}, images = 0, prompt = '图1<point>999 0</point> 添加一朵花'): TaskConfig => ({
  ...spec.key, params, prompt,
  media: { inputImages: Array.from({ length: images }, () => ({ ...inputImage })), referenceImages: [], referenceAudios: [], referenceVideos: [] },
})
const task = (value: TaskConfig): Task => ({
  ...spec.key, id: 'task_pro', accountId: 'account', config: value, mode: 'sync', status: 'running',
  cost: { estimatedCost: 1_700, usage: { amount: 17, metric: 'image' } },
  createdAt: '2026-09-08T00:00:00.000Z', updatedAt: '2026-09-08T00:00:00.000Z',
})
const box = { absolute: [10, 20, 110, 120], normalized: [5, 10, 55, 60] }
const layerData = [
  { url: 'https://example.com/layer.png', z_index: 1, bounding_box: box, name: '花', description: '透明花朵', output_format: 'png' },
  { url: 'https://example.com/base.jpeg', z_index: 0, size: '2048x2048', output_format: 'jpeg' },
]
class ImageClient {
  bodies: Record<string, unknown>[] = []
  models: string[] = []
  constructor(private readonly data: unknown = [{ url: 'https://example.com/generated.png' }], private readonly error?: Error) {}
  async generateImages<T>(model: string, body: Record<string, unknown>): Promise<ArkApiResponse<T>> {
    this.models.push(model)
    this.bodies.push(body)
    if (this.error) throw this.error
    return { data: this.data as T }
  }
}

describe('Seedream 5.0 Pro', () => {
  test('accepts documented sizes and rejects Lite fields and invalid mode combinations', () => {
    for (const { value } of VOLCENGINE_SEEDREAM_5_PRO_SIZE_OPTIONS) expect(spec.parseConfig(config({ size: value })).params.size).toBe(value)
    for (const params of [
      { size: '3K' }, { size: '4K' }, { size: '512x512' }, { size: '4096x4096' }, { size: '100x10000' },
      { size: 'auto' }, { count: 2 }, { sequentialImageGeneration: 'auto' }, { webSearch: true }, { stream: true },
      { layerDecomposition: true, size: '2048x2048' }, { background: 'transparent', outputFormat: 'jpeg' },
    ]) expect(() => spec.parseConfig(config(params, 1))).toThrow()
    expect(spec.parseConfig(config({ size: '2048x1024' })).params.size).toBe('2048x1024')
    expect(() => spec.parseConfig({ ...config(), model: 'other' })).toThrow('does not match')
  })

  test('enforces 10 reference images, one input for layers/transparent editing, and prompt semantics', () => {
    expect(spec.collectInputResources(spec.parseConfig(config({}, 10)))).toHaveLength(10)
    expect(() => spec.parseConfig(config({}, 11))).toThrow('at most 10')
    for (const params of [{ layerDecomposition: true }, { background: 'transparent' }]) {
      expect(() => spec.parseConfig(config(params))).toThrow('at least 1')
      expect(() => spec.parseConfig(config(params, 2))).toThrow('at most 1')
    }
    expect(() => spec.parseConfig(config({}, 1, ' '))).toThrow('Prompt is required')
    const registry = new ModelRegistry()
    registry.register(spec)
    const draft = config({ layerDecomposition: true }, 1, '')
    const prepared = new TaskConfigAssembler(registry).prepare({ draft, media: mediaEnvelopeFromConfig(draft) })
    expect(prepared.prompt).toBe('')
    expect(prepared.params.size).toBe('auto')
    const jpeg = config({ background: 'transparent' }, 1)
    jpeg.media.inputImages[0]!.url = 'data:image/jpeg;base64,YQ=='
    expect(() => spec.parseConfig(jpeg)).toThrow('alpha channel')
  })

  test('preserves prompt coordinate tags and image order without unsupported upstream options', async () => {
    const client = new ImageClient()
    const runtime = new ArkSeedreamProCaller({ fallback: client })
    const value = config({ optimizePromptMode: 'fast', outputFormat: 'png', watermark: false }, 2,
      '将图1<bbox>179 283 796 986</bbox>放到图2<point>0 999</point>。')
    value.media.inputImages[1]!.url = 'https://example.com/second.png'
    await runtime.start(spec.parseTask(task(value)))
    expect(client.bodies).toEqual([{
      model: spec.key.model, prompt: value.prompt,
      image: [inputImage.url, 'https://example.com/second.png'], size: '2K',
      response_format: 'url', output_format: 'png', optimize_prompt_options: { mode: 'fast' }, watermark: false,
    }])
  })

  test('auto decomposition omits the prompt, orders layers, preserves placement, and reports actual usage', async () => {
    const client = new ImageClient(layerData)
    const runtime = new ArkSeedreamProCaller({ fallback: client })
    const result = await runtime.start(spec.parseTask(task(config({ layerDecomposition: true }, 1, ''))))
    expect(client.bodies[0]).toMatchObject({ layer_decomposition: true, image: inputImage.url, size: 'auto' })
    expect(client.bodies[0]).not.toHaveProperty('prompt')
    expect(client.bodies[0]).not.toHaveProperty('sequential_image_generation')
    expect(result.status).toBe('succeeded')
    if (result.status !== 'succeeded') throw new Error('Expected successful layer output')
    expect(result.actualUsage).toEqual({ amount: 2, metric: 'image' })
    expect(result.output.resources.map((resource) => resource.metadata?.zIndex)).toEqual([0, 1])
    expect(result.output.resources[1]?.metadata).toMatchObject({ boundingBox: box, name: '花', description: '透明花朵', outputFormat: 'png' })
  })

  test('transparent editing requests PNG even when output format is omitted', async () => {
    const client = new ImageClient()
    const runtime = new ArkSeedreamProCaller({ fallback: client })
    await runtime.start(spec.parseTask(task(config({ background: 'transparent' }, 1))))
    expect(client.bodies[0]).toMatchObject({ background: 'transparent', output_format: 'png' })
  })

  test('prices every exposed size, custom pixels and automatic layers from seed rules', async () => {
    const pricing = new PricingService(new FakePricingRepository())
    for (const { value } of VOLCENGINE_SEEDREAM_5_PRO_SIZE_OPTIONS) {
      const input = spec.getPricingInput(spec.parseConfig(config({ size: value })))
      expect((await pricing.estimate(input)).estimatedCost).toBe(100)
    }
    expect((await pricing.estimate(spec.getPricingInput(spec.parseConfig(config({ size: '2048x1024' }))))).estimatedCost).toBe(100)
    for (const size of ['auto', '1K', '1.5K', '2K']) {
      const input = spec.getPricingInput(spec.parseConfig(config({ layerDecomposition: true, size }, 1)))
      expect((await pricing.estimate(input)).estimatedCost).toBe(1_700)
    }
    const registry = new ModelRegistry()
    registry.register(spec)
    const [descriptor] = await new TaskModelCatalogService(registry, pricing, undefined, { isConfigured: () => true }).listDescriptors()
    expect(descriptor).toMatchObject({ available: true, displayName: 'Seedream 5.0 Pro', defaults: { size: '2K', count: 1 }, capabilities: { media: { inputImages: { max: 10 } } } })
    expect(descriptor?.fields.find((field) => field.key === 'size')?.options?.map((option) => option.value)).not.toContain('4K')
  })

  test('uses the connection’s key and model name and preserves authentication failures', async () => {
    const systemClient = new ImageClient()
    const userClient = new ImageClient()
    const keys: string[] = []
    const runtime = new ArkSeedreamProCaller({ fallback: systemClient, forConnection: (connection) => { keys.push(connection.apiKey); return userClient } })
    const context: ProviderCallContext = {
      credential: {
        source: 'user', billingMode: 'byok', accountId: 'account', capability: 'image', provider: 'volcengine',
        credentialId: 'credential', credentialVersionId: 'pinned', apiKey: 'test-user-key',
        providerConfig: { provider: 'volcengine', capability: 'image', allowedModels: [], modelAliases: { [spec.key.model]: 'user-endpoint' } },
      },
      connection: { upstream: 'volcengine', format: 'volcengine-ark', baseUrl: 'https://ark.example/api/v3', apiKey: 'test-user-key', modelAliases: { [spec.key.model]: 'user-endpoint' }, endpoints: {} },
    }
    await runtime.start(spec.parseTask(task(config())), context)
    expect(keys).toEqual(['test-user-key'])
    expect(userClient.models).toEqual(['user-endpoint'])
    expect(systemClient.bodies).toHaveLength(0)
    const authError = Object.assign(new Error('auth failed'), { statusCode: 401 })
    const failing = new ArkSeedreamProCaller({ fallback: systemClient, forConnection: () => new ImageClient([], authError) })
    await expect(failing.start(spec.parseTask(task(config())), context)).rejects.toBe(authError)
  })

  test('rejects missing content, excessive outputs and layers that cannot be reconstructed', () => {
    for (const data of [[], [{}], [{ url: '' }], Array.from({ length: 18 }, () => layerData[0]), [layerData[0]], [layerData[1], layerData[1]]]) {
      expect(() => validateSeedreamProOutput(data, true)).toThrow()
    }
    expect(() => validateSeedreamProOutput(layerData, false)).toThrow()
  })

  test('invalid output ends the task without scheduling another paid generation attempt', async () => {
    const client = new ImageClient([{ z_index: 0 }])
    const runtime = new ArkSeedreamProCaller({ fallback: client })
    const result = await runtime.start(spec.parseTask(task(config({ layerDecomposition: true }, 1, ''))))
    expect(result).toMatchObject({ status: 'failed', code: 'VOLCENGINE_SEEDREAM_PRO_INVALID_OUTPUT' })
    expect(client.bodies).toHaveLength(1)
  })
})
