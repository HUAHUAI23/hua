import { describe, expect, test } from 'bun:test'
import type { TaskConfig } from '@mina/contracts/modules/tasks'
import {
  OPENAI_GPT_IMAGE_2_6_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL,
  type GptImage26Params,
} from '@mina/contracts/modules/tasks/image-model-params'

import type { ParsedTask } from '../../models/model-spec'
import { OpenAiGptImage26Spec } from '../../models/openai/gpt-image-26.spec'
import type { ProviderCallContext } from '../model-caller'
import type { OpenAiImageFile, OpenAiImagesAnswer } from '../openai-images/client'
import type { OpenAiInputImageReader } from '../openai-images/gpt-image.inputs'
import { MoguGptImage26Caller } from './gpt-image-26.caller'

const noReads: OpenAiInputImageReader = {
  externalTransport: { request: async () => { throw new Error('unexpected read') } },
  fetch: (async () => { throw new Error('unexpected read') }) as unknown as typeof fetch,
}

class Relay {
  generations: Record<string, unknown>[] = []
  edits: { fields: Record<string, string>; images: readonly OpenAiImageFile[] }[] = []
  constructor(private readonly answer: OpenAiImagesAnswer = { payload: { data: [{ url: 'https://cdn.mogu.example/image.png' }] } }) {}
  async generateImages(body: Record<string, unknown>) { this.generations.push(body); return this.answer }
  async editImages(fields: Record<string, string>, images: readonly OpenAiImageFile[]) { this.edits.push({ fields, images }); return this.answer }
}

const context: ProviderCallContext = {
  credential: { source: 'system', billingMode: 'platform_credit', capability: 'image' },
  connection: {
    upstream: 'mogu', format: 'mogu-openai', baseUrl: 'https://751855.wengaocloud.com/v1', apiKey: 'test-key', endpoints: {},
    modelAliases: {},
  },
}

const task = (model = OPENAI_GPT_IMAGE_2_6_FLARE_MODEL, params: Record<string, unknown> = {}, inputCount = 0): ParsedTask<GptImage26Params> => {
  const config: TaskConfig = {
    kind: 'image_generation', provider: 'openai', model, prompt: 'A product image', params,
    media: { inputImages: Array.from({ length: inputCount }, () => ({ kind: 'image' as const, role: 'reference_image' as const,
      url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB' })),
      referenceImages: [], referenceAudios: [], referenceVideos: [] },
  }
  return new OpenAiGptImage26Spec(model).parseTask({
    id: 'mogu-gpt26', accountId: 'account', kind: 'image_generation', provider: 'openai', model, mode: 'sync', status: 'running', config,
    cost: { estimatedCost: 1, usage: { amount: 1, metric: 'image' } }, createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z',
  })
}

describe('蘑菇云 GPT Image 2.6', () => {
  test.each([OPENAI_GPT_IMAGE_2_6_FLARE_MODEL, OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL])('uses the relay model id and documented URL response for %s', async model => {
    const relay = new Relay()
    const caller = new MoguGptImage26Caller(model, { forConnection: () => relay }, noReads)
    const result = await caller.start(task(model), context)
    expect(relay.generations).toEqual([{
      model, prompt: 'A product image', n: 1, quality: 'auto', response_format: 'url',
    }])
    expect(result).toMatchObject({ status: 'succeeded', actualUsage: { amount: 1, metric: 'image' },
      output: { resources: [{ url: 'https://cdn.mogu.example/image.png', metadata: { complexity: 'high', upstreamModel: model } }] } })
  })

  test('sends one image per upstream request and combines count locally', async () => {
    const relay = new Relay()
    const caller = new MoguGptImage26Caller(OPENAI_GPT_IMAGE_2_6_FLARE_MODEL, { forConnection: () => relay }, noReads)
    const result = await caller.start(task(OPENAI_GPT_IMAGE_2_6_FLARE_MODEL, { count: 3 }), context)
    expect(relay.generations).toHaveLength(3)
    expect(relay.generations.every(request => request.n === 1)).toBe(true)
    expect(result).toMatchObject({ status: 'succeeded', actualUsage: { amount: 3 }, output: { resources: [{ index: 0 }, { index: 1 }, { index: 2 }] } })
  })

  test('uses multipart edits with input_fidelity and accepts base64 responses for pre-persistence upload', async () => {
    const relay = new Relay({ payload: { data: [{ b64_json: 'aW1hZ2U=' }] } })
    const caller = new MoguGptImage26Caller(OPENAI_GPT_IMAGE_2_6_FLARE_MODEL, {
      forConnection: () => relay,
    }, noReads)
    const result = await caller.start(task(OPENAI_GPT_IMAGE_2_6_FLARE_MODEL, {}, 1), context)
    expect(relay.edits).toHaveLength(1)
    expect(relay.edits[0]?.fields).toMatchObject({
      model: OPENAI_GPT_IMAGE_2_6_FLARE_MODEL, n: '1', quality: 'auto', response_format: 'url', input_fidelity: 'high',
    })
    expect(result).toMatchObject({ status: 'succeeded', output: { resources: [{ url: 'data:image/png;base64,aW1hZ2U=' }] } })
  })

  test('refuses user selections outside the relay documentation rather than silently dropping them', () => {
    const caller = new MoguGptImage26Caller(OPENAI_GPT_IMAGE_2_6_FLARE_MODEL)
    expect(caller.unsupported(task())).toBeUndefined()
    expect(caller.unsupported(task(OPENAI_GPT_IMAGE_2_6_FLARE_MODEL, { complexity: 'low' }))).toContain('complexity low')
    expect(caller.unsupported(task(OPENAI_GPT_IMAGE_2_6_FLARE_MODEL, { quality: 'max' }))).toContain('quality max')
    expect(caller.unsupported(task(OPENAI_GPT_IMAGE_2_6_FLARE_MODEL, { outputFormat: 'webp' }))).toContain('webp')
    expect(caller.unsupported(task(OPENAI_GPT_IMAGE_2_6_FLARE_MODEL, { background: 'opaque' }))).toContain('backgrounds')
  })
})
