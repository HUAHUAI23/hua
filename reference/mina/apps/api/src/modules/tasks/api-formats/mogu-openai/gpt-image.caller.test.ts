/** 蘑菇云 GPT Image: relay names, sizes, one image per request on 2.5, URL answers, and what it refuses. */
import { afterEach, describe, expect, test } from 'bun:test'
import type { TaskConfig } from '@mina/contracts/modules/tasks'
import {
  OPENAI_GPT_IMAGE_2_5_FLARE_MODEL,
  type OpenAiImageParams,
} from '@mina/contracts/modules/tasks/image-model-params'

import type { ParsedTask } from '../../models/model-spec'
import { OpenAiGptImageSpec } from '../../models/openai/gpt-image.spec'
import type { ProviderCallContext } from '../model-caller'
import { OpenAiProviderClient, type OpenAiImageFile, type OpenAiImagesAnswer } from '../openai-images/client'
import type { OpenAiInputImageReader } from '../openai-images/gpt-image.inputs'
import { MoguGptImageCaller, moguImageSize } from './gpt-image.caller'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const dataUrl = `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`
const noReads: OpenAiInputImageReader = {
  externalTransport: { request: async () => { throw new Error('unexpected read') } },
  fetch: (async () => { throw new Error('unexpected read') }) as unknown as typeof fetch,
}
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

class Relay {
  generations: Record<string, unknown>[] = []
  edits: { fields: Record<string, string>; images: readonly OpenAiImageFile[] }[] = []
  constructor(private readonly answers: Array<OpenAiImagesAnswer | Error> = []) {}
  private next(index: number): OpenAiImagesAnswer {
    const answer = this.answers[index]
    if (answer instanceof Error) throw answer
    return answer ?? { payload: { data: [{ url: `https://cdn.mogu.example/${index}.png` }] } }
  }
  async generateImages(body: Record<string, unknown>) { this.generations.push(body); return this.next(this.generations.length - 1) }
  async editImages(fields: Record<string, string>, images: readonly OpenAiImageFile[]) { this.edits.push({ fields, images }); return this.next(this.edits.length - 1) }
}

const context: ProviderCallContext = {
  credential: { source: 'system', billingMode: 'platform_credit', capability: 'image' },
  connection: {
    upstream: 'mogu', format: 'mogu-openai', baseUrl: 'https://751855.wengaocloud.com/v1', apiKey: 'mogu-key', endpoints: {},
    modelAliases: { [OPENAI_GPT_IMAGE_2_5_FLARE_MODEL]: 'gpt-image-2.5-flare-economy' },
  },
}

const task = (model: string, params: Record<string, unknown> = {}, inputs = 0): ParsedTask<OpenAiImageParams> => {
  const spec = new OpenAiGptImageSpec(model)
  const config: TaskConfig = {
    kind: 'image_generation', provider: 'openai', model, prompt: '一张简洁的商业产品图', params,
    media: { inputImages: Array.from({ length: inputs }, () => ({ kind: 'image' as const, role: 'reference_image' as const, url: dataUrl })), referenceImages: [], referenceAudios: [], referenceVideos: [] },
  }
  return spec.parseTask({ id: 'task_mogu', accountId: 'account', kind: 'image_generation', provider: 'openai', model, mode: 'sync', status: 'running',
    config, cost: { estimatedCost: 1, usage: { amount: 1, metric: 'image' } }, createdAt: '2026-10-10T00:00:00.000Z', updatedAt: '2026-10-10T00:00:00.000Z' })
}

describe('蘑菇云 GPT Image', () => {
  test('sends a size the relay has as is, else its nearest of the same shape, and refuses a shape it lacks', () => {
    const sizes = ['1024x1024', '1254x1254', '1536x1024', '2048x1152', '2048x2048']
    expect(moguImageSize('1024x1024', sizes)).toBe('1024x1024')
    // 16:9 2K on the platform is 2560x1440; the relay's 16:9 is 2048x1152.
    expect(moguImageSize('2560x1440', sizes)).toBe('2048x1152')
    expect(moguImageSize('2880x2880', sizes)).toBe('2048x2048')
    expect(moguImageSize('864x1536', sizes)).toBeNull()
    // `auto` on a relay without it leaves the relay's own default.
    expect(moguImageSize('auto', sizes)).toBeUndefined()
    expect(moguImageSize('auto', ['auto', ...sizes])).toBe('auto')
  })

  test('GPT Image 2.5 asks once per image, by the relay’s name, for URLs and only the fields it documents', async () => {
    const relay = new Relay()
    const caller = new MoguGptImageCaller(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { forConnection: () => relay }, noReads)
    const result = await caller.start(task(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { count: 2, quality: 'high', size: '2560x1440' }), context)
    expect(relay.generations).toEqual([0, 1].map(() => ({
      model: 'gpt-image-2.5-flare-economy', prompt: '一张简洁的商业产品图', n: 1, size: '2048x1152', quality: 'high', response_format: 'url',
    })))
    expect(result).toMatchObject({
      status: 'succeeded',
      actualUsage: { amount: 2, metric: 'image' },
      metadata: { upstreamModel: 'gpt-image-2.5-flare-economy', requestedSize: '2560x1440', sentSize: '2048x1152', succeededImageCount: 2 },
      output: { resources: [{ id: 'task_mogu:image:0', url: 'https://cdn.mogu.example/0.png' }, { id: 'task_mogu:image:1', url: 'https://cdn.mogu.example/1.png' }] },
    })
  })

  test('edits send the reference images with each request', async () => {
    const relay = new Relay()
    const caller = new MoguGptImageCaller(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { forConnection: () => relay }, noReads)
    await caller.start(task(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { count: 2 }, 2), context)
    expect(relay.edits).toHaveLength(2)
    expect(relay.edits[0]).toMatchObject({ fields: { model: 'gpt-image-2.5-flare-economy', n: '1', quality: 'medium', response_format: 'url', size: '1024x1024' } })
    expect(relay.edits[0]!.images).toHaveLength(2)
  })

  test('what the relay cannot honour sends the task elsewhere instead of producing something else', () => {
    const flare = new MoguGptImageCaller(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL)
    expect(flare.unsupported(task(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL))).toBeUndefined()
    expect(flare.unsupported(task(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { quality: 'max' }))).toContain('quality max')
    expect(flare.unsupported(task(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { size: '864x1536' }))).toContain('864x1536')
    expect(flare.unsupported(task(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { background: 'transparent' }))).toContain('transparent')
    expect(flare.unsupported(task(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { outputFormat: 'webp' }))).toContain('webp')
  })

  test('a first refusal decides the task; a later one keeps the images already made', async () => {
    const rejection = Object.assign(new Error('busy'), { statusCode: 503 })
    const refused = new MoguGptImageCaller(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { forConnection: () => new Relay([rejection]) }, noReads)
    await expect(refused.start(task(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { count: 2 }), context)).rejects.toBe(rejection)
    const partial = new MoguGptImageCaller(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { forConnection: () => new Relay([{ payload: { data: [{ url: 'https://cdn.mogu.example/0.png' }] } }, rejection]) }, noReads)
    expect(await partial.start(task(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { count: 2 }), context)).toMatchObject({
      status: 'succeeded', actualUsage: { amount: 1 }, metadata: { partialFailures: [{ attempt: 1, message: 'busy' }] },
    })
  })

  test('the client repeats `image` for several edit inputs, as 蘑菇云 documents', async () => {
    let form: Awaited<ReturnType<Response['formData']>> | undefined
    let url = ''
    globalThis.fetch = (async (target: string, init: RequestInit) => {
      url = target
      form = await new Response(init.body, { headers: init.headers as Record<string, string> }).formData()
      return Response.json({ data: [{ url: 'https://cdn.mogu.example/0.png' }] })
    }) as unknown as typeof fetch
    const client = new OpenAiProviderClient({ apiBaseUrl: 'https://751855.wengaocloud.com/v1', apiKey: 'mogu-key', format: 'mogu-openai', multipleImageField: 'image' })
    const image = { bytes: PNG, filename: 'image.png', mimeType: 'image/png' }
    await client.editImages({ model: 'gpt-image-2.5-flare-economy', n: '1', prompt: 'p' }, [image, image])
    expect(url).toBe('https://751855.wengaocloud.com/v1/images/edits')
    expect(form!.getAll('image')).toHaveLength(2)
    expect(form!.getAll('image[]')).toHaveLength(0)
  })
})
