import { describe, expect, it } from 'bun:test'
import type { ChatRequest, MediaTaskRequest } from '../src/app.ts'
import { chatLimits, mediaLimits, mediaSpec } from '../src/billing/limits.ts'
import { image as part, pngOf, samples } from './images.ts'

const llm = { provider: 'fake', contextTokens: 1000, overheadTokens: 10 }
const invalid = expect.objectContaining({ code: 'HUA_GW_INVALID_REQUEST', status: 400 })

function chat(content: ChatRequest['messages'][number]['content'], changes: Partial<ChatRequest> = {}): ChatRequest {
  return { model: 'chat', stream: true, max_tokens: 5, messages: [{ role: 'user', content }], ...changes }
}

function media(kind: 'image' | 'video', params: MediaTaskRequest['params']): MediaTaskRequest {
  return { client_task_id: Bun.randomUUIDv7(), kind, model: 'sample', params, inputs: [] }
}

function failure(run: () => unknown): unknown {
  try {
    run()
  } catch (error) {
    return error
  }
  throw new Error('Expected a rejection')
}

describe('chat limits', () => {
  it('counts UTF-8 bytes, message syntax, tools and the provider preamble', () => {
    const empty = chatLimits(chat(''), llm).input_tokens!
    expect(empty).toBe(BigInt('{"messages":[{"role":"user","content":""}]}'.length + 10))
    expect(chatLimits(chat('ab'), llm).input_tokens).toBe(empty + 2n)
    expect(chatLimits(chat('画布'), llm).input_tokens).toBe(empty + 6n)
    expect(chatLimits(chat('', { tools: [{ name: 'x' }] }), llm).input_tokens).toBeGreaterThan(empty)
    expect(chatLimits(chat([{ type: 'text', text: 'ab' }]), llm).input_tokens).toBeGreaterThan(empty)
  })

  it('stops at the context window and takes output from max_tokens', () => {
    expect(chatLimits(chat('x'.repeat(5000), { max_tokens: 1000 }), llm)).toEqual({ input_tokens: 1000n, output_tokens: 1000n })
    expect(failure(() => chatLimits(chat('', { max_tokens: 1001 }), llm))).toEqual(invalid)
  })

  it('rejects content whose tokens cannot be bounded', () => {
    for (const part of [{ type: 'image_url', image_url: { url: 'data:,' } }, { type: 'text' }, {}]) {
      expect(failure(() => chatLimits(chat([{ type: 'text', text: 'ok' }, part]), llm))).toEqual(invalid)
    }
  })
})

describe('chat images', () => {
  const images = { tokensPerImage: 300, maxImages: 3, maxEdge: 3, maxBytes: 503 }
  const vision = { ...llm, contextTokens: 5000, images }
  const tooLarge = expect.objectContaining({ code: 'HUA_GW_INPUT_TOO_LARGE', status: 413 })
  const reject = (parts: Record<string, unknown>[], billing: Parameters<typeof chatLimits>[1] = vision) =>
    failure(() => chatLimits(chat(parts), billing))

  it('reads the size of every supported format and freezes the configured tokens instead of its bytes', () => {
    for (const [name, url] of Object.entries(samples)) {
      const { input_tokens } = chatLimits(chat([part(url)]), vision)
      expect({ name, input_tokens }).toEqual({ name, input_tokens: BigInt(JSON.stringify(
        { messages: [{ role: 'user', content: [part('')] }] }).length + 300 + 10) })
      expect({ name, error: reject([part(url)], { ...vision, images: { ...images, maxEdge: 2 } }) }).toEqual({ name, error: tooLarge })
    }
  })

  it('counts every occurrence and stops at the context window', () => {
    const one = chatLimits(chat([part(samples.png)]), vision).input_tokens!
    const two = chatLimits(chat([part(samples.png), part(samples.png)]), vision).input_tokens!
    expect(two - one).toBe(BigInt(300 + JSON.stringify(part('')).length + 1))
    expect(chatLimits(chat([part(samples.png)]), { ...vision, contextTokens: 200 }).input_tokens).toBe(200n)
  })

  it('rejects images over the count, pixel or byte limit', () => {
    expect(reject(Array.from({ length: 4 }, () => part(samples.png)))).toEqual(tooLarge)
    expect(reject([part(pngOf(4, 1))])).toEqual(tooLarge)
    expect(reject([part(pngOf(1, 4))])).toEqual(tooLarge)
    // 94 bytes.
    expect(reject([part(samples.png)], { ...vision, images: { ...images, maxBytes: 93 } })).toEqual(tooLarge)
    expect(chatLimits(chat([part(samples.png)]), { ...vision, images: { ...images, maxBytes: 94 } })).toBeDefined()
  })

  it('rejects images it cannot measure and models without image settings', () => {
    const png = samples.png.split(',')[1]!
    for (const url of [
      'https://example.com/a.png', 'data:image/svg+xml;base64,PHN2Zy8+', 'data:image/png,raw', 'data:image/png;base64,',
      'data:image/jpeg;base64,' + png, 'data:image/png;base64,' + png.slice(0, 20), samples.png + '\n', samples.png + '画',
      samples.jpegWithExif.slice(0, 200), pngOf(0, 2),
    ]) expect({ url, error: reject([part(url)]) }).toEqual({ url, error: invalid })
    expect(reject([{ ...part(samples.png), extra: 1 }])).toEqual(invalid)
    expect(reject([{ type: 'image_url', image_url: { url: samples.png, detail: 'high' } }])).toEqual(invalid)
    expect(reject([{ type: 'input_audio', input_audio: {} }])).toEqual(invalid)
    expect(reject([part(samples.png)], llm)).toEqual(invalid)
    const system = chat('', { messages: [{ role: 'system', content: [part(samples.png)] }] })
    expect(failure(() => chatLimits(system, vision))).toEqual(invalid)
  })
})

describe('media limits', () => {
  const image = { provider: 'fake', param: 'n', max: 4, spec: {} }
  const video = { provider: 'fake', param: 'durationSeconds', max: 15, spec: {} }

  it('uses the requested quantity, or the maximum when the provider chooses', () => {
    expect(mediaLimits(media('image', { n: 3 }), image)).toEqual({ images: 3n })
    expect(mediaLimits(media('image', {}), image)).toEqual({ images: 4n })
    expect(mediaLimits(media('video', { durationSeconds: 5 }), video)).toEqual({ milliseconds: 5000n })
    expect(mediaLimits(media('video', { durationSeconds: -1 }), video)).toEqual({ milliseconds: 15_000n })
    expect(mediaLimits(media('video', {}), video)).toEqual({ milliseconds: 15_000n })
  })

  it('rejects quantities outside the model range', () => {
    for (const n of [0, -1, 5, 1.5, '2', null, Number.NaN]) {
      expect(failure(() => mediaLimits(media('image', { n }), image))).toEqual(invalid)
    }
    for (const durationSeconds of [0, -2, 16, 4.5, '5']) {
      expect(failure(() => mediaLimits(media('video', { durationSeconds }), video))).toEqual(invalid)
    }
  })
})

describe('media specification', () => {
  const billing = { spec: { resolution: ['720p', '1080p'], generateAudio: ['true', 'false'], fps: ['24'] } }
  const params = { prompt: 'private prompt', resolution: '1080p', generateAudio: false, fps: 24, tier: 'cheap' }

  it('keeps only the configured parameters, written as strings', () => {
    expect(mediaSpec({ params }, billing)).toEqual({ resolution: '1080p', generateAudio: 'false', fps: '24' })
    expect(mediaSpec({ params }, { spec: {} })).toBeUndefined()
  })

  it('rejects a missing or unlisted value instead of pricing another one', () => {
    for (const resolution of [undefined, null, '4k', '', ['1080p'], { value: '1080p' }]) {
      expect(failure(() => mediaSpec({ params: { ...params, resolution } }, billing))).toEqual(invalid)
    }
    const inherited: Record<string, unknown> = Object.create({ resolution: '1080p' })
    expect(failure(() => mediaSpec({ params: inherited }, { spec: { resolution: ['1080p'] } }))).toEqual(invalid)
  })
})
