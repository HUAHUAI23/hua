import { describe, expect, test } from 'bun:test'
import { EstimateTaskCostSchema, type MediaInput, type Task, type TaskConfig } from '@mina/contracts/modules/tasks'
import { FakePricingRepository } from '../../../../test/doubles/pricing/fake-pricing.repository'
import { PricingService } from '../../../pricing/pricing.service'
import type { ProviderCallContext } from '../../api-formats/model-caller'
import type { VolcengineVideoTaskResponse } from '../../api-formats/volcengine-ark/client'
import { ArkSeedance25Caller } from '../../api-formats/volcengine-ark/seedance-25.caller'
import { TaskModelCatalogService } from '../model-catalog.service'
import { ModelRegistry } from '../model-registry'
import { registerTaskModels } from '../register-models'
import { VolcengineSeedance25Spec } from './seedance-25.spec'

/** A platform channel whose relay knows the model by another name. */
const platformContext = (modelAliases: Record<string, string>): ProviderCallContext => ({
  credential: { source: 'system', billingMode: 'platform_credit', capability: 'video' },
  connection: { upstream: 'custom', format: 'volcengine-ark', baseUrl: 'https://relay.example/api/v3', apiKey: 'platform-key', modelAliases, endpoints: {} },
})

const spec = new VolcengineSeedance25Spec()
const config = (params: Record<string, unknown> = {}): TaskConfig => ({
  ...spec.key, prompt: '参考@视频1的运镜，参考@音频1的节拍', params,
  media: { inputImages: [], referenceImages: [], referenceVideos: [], referenceAudios: [] },
})
const input = (kind: MediaInput['kind'], index = 0, durationSeconds?: number): MediaInput => ({
  kind, role: kind === 'image' ? 'reference_image' : kind === 'audio' ? 'reference_audio' : 'reference_video',
  url: `https://example.com/${kind}-${index}`,
  ...(durationSeconds === undefined ? {} : { metadata: { durationSeconds } }),
})
const task = (value = config()): Task => ({
  ...spec.key, id: 'task_25', accountId: 'account', config: value, mode: 'async', status: 'running', externalTaskId: 'cgt-test',
  cost: { estimatedCost: 1_500, usage: { amount: 30, metric: 'duration_second' } },
  createdAt: '2026-09-08T00:00:00.000Z', updatedAt: '2026-09-08T00:00:00.000Z',
})
class VideoClient {
  bodies: Record<string, unknown>[] = []
  models: string[] = []
  queries: string[] = []
  response: VolcengineVideoTaskResponse = { id: 'cgt-test', status: 'succeeded', duration: 15.6, content: { video_url: 'https://example.com/out.mov', last_frame_url: 'https://example.com/last.png' }, usage: { total_tokens: 123456 } }
  async createVideoTask(model: string, body: Record<string, unknown>) { this.models.push(model); this.bodies.push(body); return { id: 'cgt-test' } }
  async getVideoTask(id: string, model: string) { this.models.push(model); this.queries.push(id); return this.response }
}

describe('Seedance 2.5', () => {
  test('accepts automatic and 4-30 second durations; rejects old capabilities and unsupported sizes', () => {
    expect(spec.parseConfig(config()).params).toMatchObject({ durationSeconds: -1, ratio: 'adaptive', resolution: '720p', outputFormat: 'mp4', generateAudio: true })
    for (const durationSeconds of [-1, 4, 15, 30]) expect(spec.parseConfig(config({ durationSeconds })).params.durationSeconds).toBe(durationSeconds)
    for (const params of [{ durationSeconds: 3 }, { durationSeconds: 31 }, { durationSeconds: 4.5 }, { resolution: '4k' }, { outputFormat: 'webm' }, { cameraFixed: false }, { draft: true }, { serviceTier: 'flex' }]) {
      expect(() => spec.parseConfig(config(params))).toThrow()
    }
    expect(() => spec.parseConfig({ ...config(), prompt: ' ' })).toThrow('Prompt is required')
    expect(() => spec.parseConfig({ ...config(), model: 'other' })).toThrow('does not match')
  })

  test('supports pure audio and 50 references while enforcing each modality limit and known duration totals', () => {
    const audio = config({ omniReferenceTaskType: 'reference' })
    audio.media.referenceAudios = [input('audio', 0, 30)]
    expect(spec.collectInputResources(spec.parseConfig(audio))).toHaveLength(1)
    const full = config({ durationSeconds: 30 })
    full.media.referenceImages = Array.from({ length: 30 }, (_, i) => input('image', i))
    // These fixtures intentionally omit duration metadata: the catalog can estimate by
    // reference count when upstream media duration is unavailable.
    full.media.referenceVideos = Array.from({ length: 10 }, (_, i) => input('video', i))
    full.media.referenceAudios = Array.from({ length: 10 }, (_, i) => input('audio', i))
    expect(spec.collectInputResources(spec.parseConfig(full))).toHaveLength(50)
    for (const slot of ['referenceImages', 'referenceVideos', 'referenceAudios'] as const) {
      const invalid = structuredClone(full)
      invalid.media[slot].push(invalid.media[slot][0]!)
      expect(() => spec.parseConfig(invalid)).toThrow('at most')
    }
    audio.media.referenceAudios.push(input('audio', 1, 2))
    expect(() => spec.parseConfig(audio)).toThrow('total duration')
    for (const duration of [1, 31, NaN]) {
      audio.media.referenceAudios = [input('audio', 0, duration)]
      expect(() => spec.parseConfig(audio)).toThrow('duration')
    }
  })

  test('enforces first/last frame and explicit edit/extend constraints without guessing prompt intent', () => {
    const frames = config()
    frames.media.lastFrame = { ...input('image'), role: 'last_frame' }
    expect(() => spec.parseConfig(frames)).toThrow('requires firstFrame')
    frames.media.firstFrame = { ...input('image'), role: 'first_frame' }
    expect(spec.parseConfig(frames).params.ratio).toBe('adaptive')
    expect(() => spec.parseConfig({ ...frames, params: { ratio: '16:9' } })).toThrow('adaptive')
    frames.media.referenceAudios.push(input('audio'))
    expect(() => spec.parseConfig(frames)).toThrow('cannot be mixed')
    for (const mode of ['reference', 'edit', 'extend']) {
      expect(() => spec.parseConfig(config({ omniReferenceTaskType: mode }))).toThrow('requires reference media')
    }
    const edit = config({ omniReferenceTaskType: 'edit' })
    edit.media.referenceVideos = [input('video', 0, 16)]
    expect(spec.parseConfig(edit).params.durationSeconds).toBe(-1)
    expect(() => spec.parseConfig({ ...edit, params: { ...edit.params, durationSeconds: 16 } })).toThrow('automatic duration')
    expect(() => spec.parseConfig({ ...edit, params: { ...edit.params, ratio: '16:9' } })).toThrow('adaptive')
    edit.media.referenceVideos = [input('video', 0, 3)]
    expect(() => spec.parseConfig(edit)).toThrow('4-30')
    const extend = { ...edit, params: { omniReferenceTaskType: 'extend', durationSeconds: 30 } }
    expect(spec.parseConfig(extend).params.durationSeconds).toBe(30)
    extend.media.referenceVideos = []
    extend.media.referenceImages = [input('image')]
    expect(() => spec.parseConfig(extend)).toThrow('at least 1')
    const auto = config({ durationSeconds: 10, ratio: '16:9' })
    auto.media.referenceVideos = [input('video')]
    // auto 可以是参考生成，由上游判断提示词意图，不能把所有参考视频都视作编辑。
    expect(spec.parseConfig(auto).params.durationSeconds).toBe(10)
  })

  test('maps media order and new parameters, preserves explicit false, and omits omni type for text/frames', async () => {
    const client = new VideoClient()
    const runtime = new ArkSeedance25Caller({ forConnection: () => client })
    const context = platformContext({ [spec.key.model]: 'ep-system' })
    const value = config({ durationSeconds: 30, outputFormat: 'mov', generateAudio: false, watermark: true, returnLastFrame: true, webSearch: true, omniReferenceTaskType: 'reference' })
    value.media.referenceImages = [input('image')]
    value.media.referenceAudios = [input('audio')]
    value.media.referenceVideos = [input('video', 0), input('video', 1)]
    const result = await runtime.start(spec.parseTask(task(value)), context)
    expect(result).toMatchObject({ status: 'submitted', externalTaskId: 'cgt-test', metadata: { upstreamModel: 'ep-system' } })
    expect(client.bodies[0]).toEqual({
      model: 'ep-system', duration: 30, ratio: 'adaptive', resolution: '720p', output_format: 'mov',
      generate_audio: false, watermark: true, return_last_frame: true, omni_reference_task_type: 'reference',
      content: [{ type: 'text', text: value.prompt }, { type: 'image_url', role: 'reference_image', image_url: { url: input('image').url } }, { type: 'audio_url', role: 'reference_audio', audio_url: { url: input('audio').url } }, ...[0, 1].map((i) => ({ type: 'video_url', role: 'reference_video', video_url: { url: input('video', i).url } }))],
    })
    await runtime.start(spec.parseTask(task()), context)
    expect(client.bodies[1]).not.toHaveProperty('omni_reference_task_type')
    expect(client.bodies[1]).toMatchObject({ watermark: false, output_format: 'mp4' })
  })

  test('polls all terminal states, retains MOV/tail output, and bills fractional seconds instead of tokens', async () => {
    const client = new VideoClient()
    const runtime = new ArkSeedance25Caller({ fallback: client })
    const parsed = spec.parseTask(task(config({ outputFormat: 'mov' })))
    const result = await runtime.poll(parsed)
    expect(result).toMatchObject({ status: 'succeeded', actualUsage: { metric: 'duration_second', amount: 15.6 }, metadata: { upstreamUsage: { total_tokens: 123456 } } })
    if (result.status !== 'succeeded') throw new Error('Expected success')
    expect(result.output.resources[0]?.metadata).toMatchObject({ durationSeconds: 15.6, outputFormat: 'mov' })
    expect(result.output.resources[1]?.role).toBe('last_frame')
    for (const [status, expected] of [['queued', 'pending'], ['running', 'pending'], ['cancelled', 'cancelled'], ['failed', 'failed'], ['expired', 'failed']] as const) {
      client.response.status = status
      expect((await runtime.poll(parsed)).status).toBe(expected)
    }
    client.response = { id: 'cgt-test', status: 'failed', error: { code: 'TaskTypeMismatch', message: 'Intent mismatch' } }
    expect(await runtime.poll(parsed)).toMatchObject({ code: 'TaskTypeMismatch', message: 'Intent mismatch' })
    for (const response of [{ id: 'cgt-test', status: 'succeeded' as const }, { id: 'cgt-test', status: 'succeeded' as const, duration: NaN, content: { video_url: 'https://example.com/video' } }]) {
      client.response = response
      expect(await runtime.poll(parsed)).toMatchObject({ status: 'failed', code: 'VOLCENGINE_SEEDANCE_INVALID_OUTPUT' })
    }
  })

  test('registers the model and prices all output resolutions, including 30 image estimate requests', async () => {
    const registry = registerTaskModels(new ModelRegistry())
    expect(registry.get(spec.key.kind, spec.key.provider, spec.key.model)).toBeInstanceOf(VolcengineSeedance25Spec)
    const pricing = new PricingService(new FakePricingRepository())
    for (const [resolution, rate] of [['480p', 50], ['720p', 50], ['1080p', 80]] as const) {
      for (const durationSeconds of [-1, 4, 30]) {
        const estimate = await pricing.estimate(spec.getPricingInput(spec.parseConfig(config({ resolution, durationSeconds }))))
        expect(estimate.estimatedCost).toBe((durationSeconds === -1 ? 30 : durationSeconds) * rate)
      }
    }
    expect(EstimateTaskCostSchema.parse({ draft: config(), mediaCounts: { referenceImages: 30, referenceVideos: 10, referenceAudios: 10 } }).mediaCounts.referenceImages).toBe(30)
    const descriptor = (await new TaskModelCatalogService(registry, pricing).listDescriptors()).find((item) => item.model === spec.key.model)
    expect(descriptor).toMatchObject({ available: true, displayName: 'Seedance 2.5', defaults: { durationSeconds: -1 }, capabilities: spec.capabilities })
    expect(descriptor?.fields.find((field) => field.key === 'durationSeconds')?.options?.map((item) => item.value)).toContain('30')
    expect(descriptor?.fields.find((field) => field.key === 'outputFormat')?.options?.map((item) => item.value)).toEqual(['mp4', 'mov'])
  })

  test('uses the connection’s key and model name for both creation and polling', async () => {
    const systemClient = new VideoClient()
    const userClient = new VideoClient()
    const keys: string[] = []
    const runtime = new ArkSeedance25Caller({ fallback: systemClient, forConnection: (connection) => { keys.push(connection.apiKey); return userClient } })
    const context: ProviderCallContext = {
      credential: {
        source: 'user', billingMode: 'byok', accountId: 'account', capability: 'video', provider: 'volcengine', apiKey: 'test-key', credentialId: 'credential', credentialVersionId: 'pinned',
        providerConfig: { provider: 'volcengine', capability: 'video', allowedModels: [], modelAliases: { [spec.key.model]: 'ep-user' } },
      },
      connection: { upstream: 'volcengine', format: 'volcengine-ark', baseUrl: 'https://ark.example/api/v3', apiKey: 'test-key', modelAliases: { [spec.key.model]: 'ep-user' }, endpoints: {} },
    }
    const parsed = spec.parseTask(task())
    await runtime.start(parsed, context)
    await runtime.poll(parsed, context)
    expect(keys).toEqual(['test-key', 'test-key'])
    expect(userClient.models).toEqual(['ep-user', 'ep-user'])
    expect(userClient.queries).toEqual(['cgt-test'])
    expect(systemClient.models).toHaveLength(0)
  })
})
