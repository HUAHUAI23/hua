/** 蘑菇云 Seedance: the official request, sent to the relay's own video task API under its model names. */
import { afterEach, describe, expect, test } from 'bun:test'
import type { MediaInput, Task, TaskConfig } from '@mina/contracts/modules/tasks'
import {
  VOLCENGINE_SEEDANCE_2_0_MINI_MODEL,
  VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL,
  VOLCENGINE_SEEDANCE_2_5_MODEL,
  type VolcengineSeedance20MiniParams,
  type VolcengineSeedance25FlashParams,
  type VolcengineSeedance25Params,
  type VolcengineSeedanceParams,
} from '@mina/contracts/modules/tasks/video-model-params'

import type { ParsedTask } from '../../models/model-spec'
import { VolcengineSeedance20MiniSpec } from '../../models/volcengine/seedance-20-mini.spec'
import { VolcengineSeedance25FlashSpec } from '../../models/volcengine/seedance-25-flash.spec'
import { VolcengineSeedance25Spec } from '../../models/volcengine/seedance-25.spec'
import { VolcengineSeedanceSpec } from '../../models/volcengine/seedance.spec'
import type { ProviderCallContext } from '../model-caller'
import type { VolcengineVideoTaskResponse } from '../volcengine-ark/client'
import { ArkSeedanceCaller } from '../volcengine-ark/seedance.caller'
import { MoguSeedanceCaller } from './seedance.caller'

const SEEDANCE_2 = 'doubao-seedance-2-0-260128'
const SEEDANCE_2_FAST = 'doubao-seedance-2-0-fast-260128'
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

const context = (modelAliases: Record<string, string> = {}): ProviderCallContext => ({
  credential: { source: 'system', billingMode: 'platform_credit', capability: 'video' },
  connection: { upstream: 'mogu', format: 'mogu-volcengine', baseUrl: 'https://751855.wengaocloud.com/v1', apiKey: 'mogu-key', modelAliases, endpoints: {} },
})

const image = (role: MediaInput['role']): MediaInput => ({ kind: 'image', role, url: `asset://asset_${role}` })

type SeedanceParams = VolcengineSeedanceParams | VolcengineSeedance25Params | VolcengineSeedance20MiniParams | VolcengineSeedance25FlashParams

const task = (model: string, params: Record<string, unknown> = {}, media: Partial<TaskConfig['media']> = {}): ParsedTask<SeedanceParams> => {
  const spec = model === VOLCENGINE_SEEDANCE_2_0_MINI_MODEL
    ? new VolcengineSeedance20MiniSpec()
    : model === VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL
      ? new VolcengineSeedance25FlashSpec()
      : model === VOLCENGINE_SEEDANCE_2_5_MODEL
        ? new VolcengineSeedance25Spec()
        : new VolcengineSeedanceSpec(model)
  const config: TaskConfig = {
    kind: 'video_generation', provider: 'volcengine', model, prompt: '图片 1 中的人物在雨夜街头回头', params,
    media: { inputImages: [], referenceImages: [], referenceVideos: [], referenceAudios: [], ...media },
  }
  const value: Task = {
    kind: 'video_generation', provider: 'volcengine', model, id: 'task_mogu', accountId: 'account', config, mode: 'async', status: 'running', externalTaskId: 'vidtask_1',
    cost: { estimatedCost: 1, usage: { amount: 5, metric: 'duration_second' } }, createdAt: '2026-10-12T00:00:00.000Z', updatedAt: '2026-10-12T00:00:00.000Z',
  }
  return spec.parseTask(value)
}

class VideoClient {
  createdId = 'vidtask_1'
  bodies: Record<string, unknown>[] = []
  models: string[] = []
  response: Record<string, unknown> = { id: 'vidtask_1', status: 'succeeded', content: { video_url: 'https://cdn.mogu.example/out.mp4' }, usage: { completion_tokens: 10, total_tokens: 10 } }
  async createVideoTask(model: string, body: Record<string, unknown>) { this.models.push(model); this.bodies.push(body); return { id: this.createdId } }
  async getVideoTask(_id: string, model: string) { this.models.push(model); return this.response as unknown as VolcengineVideoTaskResponse }
}

const caller = (model: string, client = new VideoClient()) => ({ client, caller: new MoguSeedanceCaller(model, { forConnection: () => client, fallback: client }) })

describe('蘑菇云 Seedance', () => {
  test('posts to the relay’s own video task API by its model name, and polls the task there', async () => {
    const calls: { url: string; method: string; body?: Record<string, unknown> }[] = []
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), method: init.method ?? 'GET', ...(init.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) })
      return init.method === 'POST'
        ? Response.json({ id: 'vidtask_1', object: 'video.generation.task', status: 'queued' }, { status: 202 })
        : Response.json({ id: 'vidtask_1', object: 'video.generation.task', status: 'running', billing_status: 'frozen' })
    }) as unknown as typeof fetch
    const seedance = new MoguSeedanceCaller(SEEDANCE_2)
    const started = await seedance.start(task(SEEDANCE_2, { durationSeconds: 5 }, { firstFrame: image('first_frame') }), context())
    expect(started).toMatchObject({ status: 'submitted', externalTaskId: 'vidtask_1', metadata: { upstreamModel: 'doubao-seedance-2-0' } })
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://751855.wengaocloud.com/v1/videos/generations' })
    expect(calls[0]!.body).toEqual({
      model: 'doubao-seedance-2-0',
      content: [
        { type: 'text', text: '图片 1 中的人物在雨夜街头回头' },
        // A registered portrait goes out as its asset URI.
        { type: 'image_url', image_url: { url: 'asset://asset_first_frame' }, role: 'first_frame' },
      ],
      duration: 5, ratio: '16:9', resolution: '720p', return_last_frame: false, generate_audio: true,
    })
    expect(await seedance.poll(task(SEEDANCE_2), context())).toEqual({ status: 'pending', providerStatus: 'running' })
    expect(calls[1]).toMatchObject({ method: 'GET', url: 'https://751855.wengaocloud.com/v1/videos/generations/vidtask_1' })
  })

  test('a relay error is kept as a status and an identifier-shaped code', async () => {
    globalThis.fetch = (async () => Response.json({ error: { type: 'insufficient_balance', message: '余额不足' } }, { status: 402 })) as unknown as typeof fetch
    await expect(new MoguSeedanceCaller(SEEDANCE_2).start(task(SEEDANCE_2), context())).rejects.toMatchObject({ statusCode: 402, code: 'insufficient_balance' })
  })

  test('sends exactly what the official caller sends, under the relay’s name', async () => {
    const params = { durationSeconds: 8, webSearch: true, resolution: '1080p', returnLastFrame: true }
    const { client, caller: seedance } = caller(SEEDANCE_2)
    await seedance.start(task(SEEDANCE_2, params), context())
    const official = new VideoClient()
    await new ArkSeedanceCaller(SEEDANCE_2, { fallback: official }).start(task(SEEDANCE_2, params))
    expect(client.bodies[0]).toEqual({ ...official.bodies[0], model: 'doubao-seedance-2-0' })
    expect(client.bodies[0]).toMatchObject({ tools: [{ type: 'web_search' }] })
  })

  test('knows each model by the relay’s name, unless the connection names it otherwise', async () => {
    for (const [model, name] of [
      [SEEDANCE_2_FAST, 'doubao-seedance-2-0-fast'],
      [VOLCENGINE_SEEDANCE_2_0_MINI_MODEL, 'doubao-seedance-2-0-mini'],
      [VOLCENGINE_SEEDANCE_2_5_MODEL, 'doubao-seedance-2-5'],
      [VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL, 'doubao-seedance-2-5-flash'],
    ] as const) {
      const { client, caller: seedance } = caller(model)
      await seedance.start(task(model), context())
      expect(client.bodies[0]!.model).toBe(name)
    }
    const { client, caller: seedance } = caller(SEEDANCE_2)
    await seedance.start(task(SEEDANCE_2), context({ [SEEDANCE_2]: 'seedance-2.0' }))
    expect(client.models[0]).toBe('seedance-2.0')
    // 蘑菇云 has no Seedance 1.5 Pro.
    expect(() => new MoguSeedanceCaller('doubao-seedance-1-5-pro-251215')).toThrow()
  })

  test('Flash keeps its output-format and multimodal task fields on the relay', async () => {
    const { client, caller: seedance } = caller(VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL)
    const flashTask = task(VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL, {
      durationSeconds: 30,
      outputFormat: 'mov',
      omniReferenceTaskType: 'auto',
      webSearch: true,
    }, {
      referenceAudios: [{ kind: 'audio', role: 'reference_audio', url: 'https://example.com/music.mp3' }],
    })
    await seedance.start(flashTask, context())
    expect(client.bodies[0]).toMatchObject({
      model: 'doubao-seedance-2-5-flash',
      duration: 30,
      output_format: 'mov',
      omni_reference_task_type: 'auto',
    })
    expect(client.bodies[0]).not.toHaveProperty('tools')
  })

  test('mini and Flash reject an accepted response without a usable task ID', async () => {
    for (const model of [VOLCENGINE_SEEDANCE_2_0_MINI_MODEL, VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL]) {
      const { client, caller: seedance } = caller(model)
      for (const id of ['', ' ']) {
        client.createdId = id
        expect(await seedance.start(task(model), context())).toMatchObject({ status: 'failed', code: 'VOLCENGINE_TASK_ID_MISSING' })
      }
    }
  })

  test('mini and Flash reject successful responses without actual seconds instead of charging tokens as seconds', async () => {
    for (const model of [VOLCENGINE_SEEDANCE_2_0_MINI_MODEL, VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL]) {
      const { client, caller: seedance } = caller(model)
      for (const duration of [undefined, 'invalid', '0', '-1']) {
        client.response = { id: 'vidtask_1', status: 'succeeded', duration,
          content: { video_url: 'https://cdn.mogu.example/out.mp4' }, usage: { total_tokens: 100 } }
        expect(await seedance.poll(task(model), context())).toMatchObject({ status: 'failed', code: 'VOLCENGINE_SEEDANCE_INVALID_OUTPUT' })
      }
    }
  })

  test('a finished video becomes the output; 2.5 is billed by the seconds the relay reports', async () => {
    const { client, caller: seedance } = caller(SEEDANCE_2)
    expect(await seedance.poll(task(SEEDANCE_2), context())).toMatchObject({ status: 'succeeded', actualUsage: { metric: 'token', amount: 10 }, output: { variables: { videoUrls: ['https://cdn.mogu.example/out.mp4'] } } })
    client.response = { id: 'vidtask_1', status: 'failed', error: { code: 'OutputVideoSensitiveContentDetected', message: 'blocked' } }
    expect(await seedance.poll(task(SEEDANCE_2), context())).toMatchObject({ status: 'failed', code: 'OutputVideoSensitiveContentDetected' })

    const longer = caller(VOLCENGINE_SEEDANCE_2_5_MODEL)
    // The relay may report the duration as text, or only as billed seconds.
    longer.client.response = { id: 'vidtask_1', status: 'succeeded', duration: '12', content: { video_url: 'https://cdn.mogu.example/out.mp4' } }
    expect(await longer.caller.poll(task(VOLCENGINE_SEEDANCE_2_5_MODEL), context())).toMatchObject({ status: 'succeeded', actualUsage: { metric: 'duration_second', amount: 12 } })
    longer.client.response = { id: 'vidtask_1', status: 'succeeded', content: { video_url: 'https://cdn.mogu.example/out.mp4' }, usage: { billable_output_seconds: '9' } }
    expect(await longer.caller.poll(task(VOLCENGINE_SEEDANCE_2_5_MODEL), context())).toMatchObject({ actualUsage: { amount: 9 } })

    const mini = caller(VOLCENGINE_SEEDANCE_2_0_MINI_MODEL)
    mini.client.response = { id: 'vidtask_1', status: 'succeeded', duration: '6.5', content: { video_url: 'https://cdn.mogu.example/out.mp4' } }
    expect(await mini.caller.poll(task(VOLCENGINE_SEEDANCE_2_0_MINI_MODEL), context())).toMatchObject({ status: 'succeeded', actualUsage: { metric: 'duration_second', amount: 6.5 } })

    const flash = caller(VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL)
    flash.client.response = { id: 'vidtask_1', status: 'succeeded', content: { video_url: 'https://cdn.mogu.example/out.mp4' }, usage: { billable_output_seconds: '9.5' } }
    expect(await flash.caller.poll(task(VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL), context())).toMatchObject({ status: 'succeeded', actualUsage: { metric: 'duration_second', amount: 9.5 } })
  })
})
