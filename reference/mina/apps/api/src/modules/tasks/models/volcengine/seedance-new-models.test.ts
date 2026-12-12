import { describe, expect, test } from 'bun:test'
import type { MediaInput, Task, TaskConfig } from '@mina/contracts/modules/tasks'
import {
  VOLCENGINE_SEEDANCE_2_0_MINI_MODEL,
  VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL,
} from '@mina/contracts/modules/tasks/video-model-params'
import { FakePricingRepository } from '../../../../test/doubles/pricing/fake-pricing.repository'
import { PricingService } from '../../../pricing/pricing.service'
import type { VolcengineVideoTaskResponse } from '../../api-formats/volcengine-ark/client'
import { ArkSeedanceCaller } from '../../api-formats/volcengine-ark/seedance.caller'
import { ArkSeedance25Caller } from '../../api-formats/volcengine-ark/seedance-25.caller'
import { TaskModelCatalogService } from '../model-catalog.service'
import { ModelRegistry } from '../model-registry'
import { registerTaskModels } from '../register-models'
import { VolcengineSeedance20MiniSpec } from './seedance-20-mini.spec'
import { VolcengineSeedance25FlashSpec } from './seedance-25-flash.spec'

const mini = new VolcengineSeedance20MiniSpec()
const flash = new VolcengineSeedance25FlashSpec()
const config = (spec: typeof mini | typeof flash, params: Record<string, unknown> = {}): TaskConfig => ({
  ...spec.key, prompt: 'A slow camera move', params,
  media: { inputImages: [], referenceImages: [], referenceVideos: [], referenceAudios: [] },
})
const media = (kind: MediaInput['kind'], role = kind === 'image' ? 'reference_image' : kind === 'audio' ? 'reference_audio' : 'reference_video', durationSeconds?: number): MediaInput => ({
  kind, role: role as MediaInput['role'], url: `https://example.com/${kind}`,
  ...(durationSeconds === undefined ? {} : { metadata: { durationSeconds } }),
})
const task = (value: TaskConfig, id: string): Task => ({
  ...value, id, accountId: 'account', config: value, mode: 'async', status: 'running', externalTaskId: 'cgt-1',
  cost: { estimatedCost: 1, usage: { amount: 5, metric: 'duration_second' } },
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
})
class FakeVideoClient {
  bodies: Record<string, unknown>[] = []
  models: string[] = []
  response: VolcengineVideoTaskResponse = { id: 'cgt-1', status: 'succeeded', duration: 6.5, content: { video_url: 'https://example.com/out.mp4' } }
  async createVideoTask(model: string, body: Record<string, unknown>) { this.models.push(model); this.bodies.push(body); return { id: 'cgt-1' } }
  async getVideoTask(_id: string, model: string) { this.models.push(model); return this.response }
}

describe('Seedance 2.0 mini and 2.5 Flash', () => {
  test('registers both canonical models with their dedicated limits and price tiers', async () => {
    const registry = registerTaskModels(new ModelRegistry())
    expect(registry.get('video_generation', 'volcengine', VOLCENGINE_SEEDANCE_2_0_MINI_MODEL)).toBeInstanceOf(VolcengineSeedance20MiniSpec)
    expect(registry.get('video_generation', 'volcengine', VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL)).toBeInstanceOf(VolcengineSeedance25FlashSpec)
    expect(mini.capabilities.media).toMatchObject({ referenceImages: { max: 9 }, referenceVideos: { max: 3 }, referenceAudios: { max: 3 } })
    expect(flash.capabilities.media).toMatchObject({ referenceImages: { max: 10 }, referenceVideos: { max: 5 }, referenceAudios: { max: 5 } })
    const pricing = new PricingService(new FakePricingRepository())
    const miniEstimate = await pricing.estimate(mini.getPricingInput(mini.parseConfig(config(mini, { resolution: '720p' }))))
    expect(miniEstimate.estimatedCost).toBe(40 * 5)
    const flashEstimate = await pricing.estimate(flash.getPricingInput(flash.parseConfig(config(flash, { resolution: '480p' }))))
    expect(flashEstimate.estimatedCost).toBe(50 * 30)
  })

  test('publishes distinct catalog descriptors and keeps both models available with a configured channel', async () => {
    const registry = new ModelRegistry()
    registry.register(mini)
    registry.register(flash)
    const descriptors = await new TaskModelCatalogService(
      registry,
      new PricingService(new FakePricingRepository()),
      undefined,
      { isConfigured: () => true },
    ).listDescriptors()
    const miniDescriptor = descriptors.find((descriptor) => descriptor.model === VOLCENGINE_SEEDANCE_2_0_MINI_MODEL)
    const flashDescriptor = descriptors.find((descriptor) => descriptor.model === VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL)
    expect(miniDescriptor).toMatchObject({ available: true, displayName: 'Seedance 2.0 mini', defaults: { durationSeconds: 5, resolution: '720p' } })
    expect(flashDescriptor).toMatchObject({ available: true, displayName: 'Seedance 2.5 Flash', defaults: { durationSeconds: -1, resolution: '720p', outputFormat: 'mp4' } })
    expect(miniDescriptor?.frame?.resolutions.map((option) => option.value)).toEqual(['480p', '720p'])
    expect(flashDescriptor?.frame?.resolutions.map((option) => option.value)).toEqual(['480p', '720p'])
    expect(flashDescriptor?.fields.find((field) => field.key === 'outputFormat')?.options?.map((option) => option.value)).toEqual(['mp4', 'mov'])
  })

  test('mini accepts its audio pairing and 15-second boundary, and rejects unsupported input combinations', () => {
    const valid = config(mini, { durationSeconds: 15, resolution: '720p' })
    valid.media.referenceImages = [media('image')]
    valid.media.referenceAudios = [media('audio', 'reference_audio', 3)]
    expect(mini.parseConfig(valid).params.durationSeconds).toBe(15)
    const pureAudio = config(mini)
    pureAudio.media.referenceAudios = [media('audio')]
    expect(() => mini.parseConfig(pureAudio)).toThrow('require an image or video')
    for (const params of [{ durationSeconds: 16 }, { resolution: '1080p' }, { serviceTier: 'flex' }, { cameraFixed: true }]) {
      expect(() => mini.parseConfig(config(mini, params))).toThrow()
    }
    const tooMany = config(mini)
    tooMany.media.referenceImages = Array.from({ length: 9 }, () => media('image'))
    tooMany.media.referenceVideos = Array.from({ length: 3 }, () => media('video'))
    tooMany.media.referenceAudios = Array.from({ length: 3 }, () => media('audio'))
    expect(mini.parseConfig(tooMany).media.referenceImages).toHaveLength(9)
    tooMany.media.referenceAudios.push(media('audio'))
    expect(() => mini.parseConfig(tooMany)).toThrow('at most 3')
  })

  test('Flash accepts 30 seconds, pure audio, and MOV while rejecting 1080p and excessive references', () => {
    const valid = config(flash, { durationSeconds: 30, outputFormat: 'mov', resolution: '720p' })
    valid.media.referenceAudios = [media('audio', 'reference_audio', 30)]
    expect(flash.parseConfig(valid).params.outputFormat).toBe('mov')
    for (const params of [{ durationSeconds: 31 }, { resolution: '1080p' }, { outputFormat: 'webm' }, { cameraFixed: false }]) {
      expect(() => flash.parseConfig(config(flash, params))).toThrow()
    }
    const max = config(flash)
    max.media.referenceImages = Array.from({ length: 10 }, () => media('image'))
    max.media.referenceVideos = Array.from({ length: 5 }, () => media('video'))
    max.media.referenceAudios = Array.from({ length: 5 }, () => media('audio'))
    expect(flash.parseConfig(max).media.referenceAudios).toHaveLength(5)
    max.media.referenceImages.push(media('image'))
    expect(() => flash.parseConfig(max)).toThrow('at most 10')

    const overTotal = config(flash, { durationSeconds: 30 })
    overTotal.media.referenceVideos = [media('video', 'reference_video', 20)]
    overTotal.media.referenceAudios = [media('audio', 'reference_audio', 11)]
    expect(() => flash.parseConfig(overTotal)).toThrow('total duration')
  })

  test('official callers send canonical IDs and preserve explicit watermark and output options', async () => {
    const miniClient = new FakeVideoClient()
    const miniCaller = new ArkSeedanceCaller(VOLCENGINE_SEEDANCE_2_0_MINI_MODEL, { fallback: miniClient })
    const miniTask = mini.parseTask(task(config(mini, { watermark: true, webSearch: true }), 'mini-task'))
    await miniCaller.start(miniTask)
    expect(miniClient.models).toEqual([VOLCENGINE_SEEDANCE_2_0_MINI_MODEL])
    expect(miniClient.bodies[0]).toMatchObject({ model: VOLCENGINE_SEEDANCE_2_0_MINI_MODEL, watermark: true, tools: [{ type: 'web_search' }] })
    const miniPoll = await miniCaller.poll(miniTask)
    expect(miniPoll.status).toBe('succeeded')
    if (miniPoll.status === 'succeeded') expect(miniPoll.actualUsage).toEqual({ metric: 'duration_second', amount: 6.5 })

    const flashClient = new FakeVideoClient()
    const flashCaller = new ArkSeedance25Caller(VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL, { fallback: flashClient })
    const flashTask = config(flash, { durationSeconds: 30, outputFormat: 'mov', watermark: true, webSearch: true })
    flashTask.media.referenceAudios = [media('audio')]
    await flashCaller.start(flash.parseTask(task(flashTask, 'flash-task')))
    expect(flashClient.models).toEqual([VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL])
    expect(flashClient.bodies[0]).toMatchObject({ model: VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL, duration: 30, output_format: 'mov', watermark: true, omni_reference_task_type: 'auto' })
    expect(flashClient.bodies[0]).not.toHaveProperty('tools')
    expect((await flashCaller.poll(flash.parseTask(task(flashTask, 'flash-task')))).status).toBe('succeeded')
  })
})
