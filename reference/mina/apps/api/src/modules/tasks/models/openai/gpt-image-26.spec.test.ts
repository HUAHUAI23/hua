import { describe, expect, test } from 'bun:test'
import type { MediaInput, Task, TaskConfig } from '@mina/contracts/modules/tasks'
import {
  GptImage26ParamsSchema,
  OPENAI_GPT_IMAGE_2_6_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL,
} from '@mina/contracts/modules/tasks/image-model-params'

import type { OpenAiImageFile, OpenAiImagesAnswer } from '../../api-formats/openai-images/client'
import type { OpenAiInputImageReader } from '../../api-formats/openai-images/gpt-image.inputs'
import { OpenAiGptImage26Caller } from '../../api-formats/openai-images/gpt-image-26.caller'
import { OpenAiGptImage26Spec } from './gpt-image-26.spec'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const dataUrl = (bytes: Uint8Array) => `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`

const config = (model: string, params: Record<string, unknown> = {}, inputImages: MediaInput[] = []): TaskConfig => ({
  kind: 'image_generation', provider: 'openai', model, prompt: 'A glass greenhouse on the moon', params,
  media: { inputImages, referenceImages: [], referenceAudios: [], referenceVideos: [] },
})

const task = (value: TaskConfig): Task => ({
  kind: value.kind, provider: value.provider, model: value.model, id: 'task_gpt_26', accountId: 'account', config: value, mode: 'sync',
  status: 'running', cost: { estimatedCost: 1, usage: { amount: 1, metric: 'image' } },
  createdAt: '2026-12-09T00:00:00.000Z', updatedAt: '2026-12-09T00:00:00.000Z',
})

class ImageClient {
  generations: Record<string, unknown>[] = []
  edits: Array<{ fields: Record<string, string>; images: readonly OpenAiImageFile[] }> = []

  async generateImages(body: Record<string, unknown>): Promise<OpenAiImagesAnswer> {
    this.generations.push(body)
    return { payload: { data: [{ b64_json: 'aW1n' }], output_format: 'png' }, requestId: 'req_26' }
  }

  async editImages(fields: Record<string, string>, images: readonly OpenAiImageFile[]): Promise<OpenAiImagesAnswer> {
    this.edits.push({ fields, images })
    return { payload: { data: [{ b64_json: 'aW1n' }], output_format: 'png' }, requestId: 'req_26_edit' }
  }
}

const noExternalReads: OpenAiInputImageReader = {
  externalTransport: { request: async () => { throw new Error('external reads are not expected') } },
  fetch: (async () => { throw new Error('platform reads are not expected') }) as unknown as typeof fetch,
}

const runtime = (client: ImageClient, model = OPENAI_GPT_IMAGE_2_6_FLARE_MODEL) => {
  const spec = new OpenAiGptImage26Spec(model)
  const caller = new OpenAiGptImage26Caller(model, { fallback: client, forConnection: () => client }, noExternalReads)
  return { spec, caller }
}

describe('OpenAI GPT Image 2.6', () => {
  test('uses the official Images API fields and maps complexity for generation', async () => {
    const { spec, caller } = runtime(new ImageClient(), OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL)
    const parsed = spec.parseTask(task(config(spec.key.model, { count: 10, complexity: 'low', quality: 'high', size: '1536x1024' })))
    const client = new ImageClient()
    const wired = new OpenAiGptImage26Caller(spec.key.model, { fallback: client, forConnection: () => client }, noExternalReads)
    const result = await wired.start(parsed)

    expect(result).toMatchObject({ status: 'succeeded', metadata: { endpoint: 'generations', complexity: 'low', providerRequestId: 'req_26' } })
    expect(client.generations).toEqual([{
      model: OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL,
      prompt: 'A glass greenhouse on the moon',
      n: 10,
      size: '1536x1024',
      quality: 'high',
      background: 'auto',
      output_format: 'png',
      moderation: 'auto',
      complexity: 'low',
    }])
    expect(caller.format).toBe('openai-images')
  })

  test('routes image input to edits and carries complexity in multipart fields', async () => {
    const client = new ImageClient()
    const { spec } = runtime(client)
    const input = { kind: 'image', role: 'reference_image', url: dataUrl(PNG) } as const
    const caller = new OpenAiGptImage26Caller(spec.key.model, { fallback: client, forConnection: () => client }, noExternalReads)
    const result = await caller.start(spec.parseTask(task(config(spec.key.model, { complexity: 'medium' }, [input]))))

    expect(result).toMatchObject({ status: 'succeeded', metadata: { endpoint: 'edits', complexity: 'medium' } })
    expect(client.edits[0]?.fields).toMatchObject({ model: spec.key.model, n: '1', complexity: 'medium', output_format: 'png' })
    expect(client.edits[0]?.images).toHaveLength(1)
  })

  test('keeps 2.6 limits separate from legacy image models', () => {
    const spec = new OpenAiGptImage26Spec()
    expect(GptImage26ParamsSchema.parse({}).count).toBe(1)
    expect(spec.parseConfig(config(spec.key.model, { count: 10 })).params.count).toBe(10)
    expect(() => spec.parseConfig(config(spec.key.model, { count: 11 }))).toThrow()
    const input = { kind: 'image', role: 'reference_image', url: dataUrl(PNG) } as const
    expect(() => spec.parseConfig(config(spec.key.model, {}, Array.from({ length: 17 }, () => input)))).toThrow('at most 16')
  })
})
