import { afterEach, describe, expect, test } from 'bun:test'

import { providerRejectionCode } from '../../provider-failure'
import { ProviderRequestNotSentError } from '../../providers/provider'
import { OpenAiProviderClient } from './client'

const originalFetch = globalThis.fetch
const requests: Array<{ url: string; init: RequestInit }> = []
const client = (config: ConstructorParameters<typeof OpenAiProviderClient>[0] = {}) => new OpenAiProviderClient({
  apiBaseUrl: 'https://relay.example/v1/',
  apiKey: 'shared-key',
  ...config,
})
const respondWith = (body: string, response: ResponseInit = { status: 200 }) => {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    requests.push({ url, init })
    return new Response(body, response)
  }) as unknown as typeof fetch
}
const generate = (model = 'gpt-image-2.5-flare') => client().generateImages({ model, prompt: 'p', n: 1 })

afterEach(() => {
  globalThis.fetch = originalFetch
  requests.length = 0
})

describe('OpenAiProviderClient', () => {
  test('posts JSON to the generations path under the configured base URL and keeps the request id', async () => {
    respondWith(JSON.stringify({ data: [{ b64_json: 'aW1n' }] }), { status: 200, headers: { 'x-request-id': 'req_42' } })
    const answer = await generate()
    expect(requests[0]?.url).toBe('https://relay.example/v1/images/generations')
    expect(requests[0]?.init.headers).toMatchObject({ Authorization: 'Bearer shared-key', 'Content-Type': 'application/json' })
    expect(answer).toEqual({ payload: { data: [{ b64_json: 'aW1n' }] }, requestId: 'req_42' })
  })

  test('sends edits as multipart, naming one file `image` and several `image[]`', async () => {
    respondWith(JSON.stringify({ data: [{ b64_json: 'aW1n' }] }))
    const file = { bytes: Uint8Array.from([1, 2, 3]), filename: 'image-1.png', mimeType: 'image/png' }
    await client().editImages({ model: 'gpt-image-2.5-sunburst', n: '1', prompt: 'p' }, [file])
    await client().editImages({ model: 'gpt-image-2.5-sunburst', n: '1', prompt: 'p' }, [file, { ...file, filename: 'image-2.png' }])
    const forms = await Promise.all(requests.map(({ init }) => new Response(init.body, { headers: init.headers as Record<string, string> }).formData()))
    expect(requests[0]?.url).toBe('https://relay.example/v1/images/edits')
    expect(forms[0]?.getAll('image')).toHaveLength(1)
    expect(forms[0]?.get('model')).toBe('gpt-image-2.5-sunburst')
    expect(forms[1]?.getAll('image[]')).toHaveLength(2)
    expect(forms[1]?.has('image')).toBe(false)
  })

  test('uses a per-model key for the upstream model name when one is configured', async () => {
    respondWith(JSON.stringify({ data: [] }))
    await client({ modelApiKeys: { 'relay-flare': 'model-key' } }).generateImages({ model: 'relay-flare', prompt: 'p', n: 1 })
    expect(requests[0]?.init.headers).toMatchObject({ Authorization: 'Bearer model-key' })
  })

  test('keeps the status and message when a relay rejects credentials in plain text', async () => {
    respondWith('Invalid token', { status: 401 })
    await expect(generate()).rejects.toMatchObject({ message: 'Invalid token', statusCode: 401 })
  })

  test('reads the OpenAI error envelope and folds the moderation stage into a platform code', async () => {
    respondWith(JSON.stringify({ error: { type: 'image_generation_user_error', code: 'moderation_blocked', message: 'Blocked.', moderation_details: { moderation_stage: 'output', categories: ['violence'] } } }), { status: 400 })
    const error = await generate().catch((failure: unknown) => failure)
    expect(error).toMatchObject({ code: 'PROVIDER_OUTPUT_REJECTED', message: 'Blocked.', statusCode: 400 })
    expect(providerRejectionCode(400, 'PROVIDER_OUTPUT_REJECTED')).toBe('PROVIDER_OUTPUT_REJECTED')
  })

  test('classifies OpenAI quota and missing-model codes like the other providers', async () => {
    respondWith(JSON.stringify({ error: { code: 'insufficient_quota', message: 'You exceeded your current quota.' } }), { status: 429 })
    const quota = await generate().catch((failure: unknown) => failure) as { code: string; statusCode: number }
    expect(providerRejectionCode(quota.statusCode, quota.code)).toBe('PROVIDER_QUOTA_EXCEEDED')
    expect(providerRejectionCode(404, 'model_not_found')).toBe('PROVIDER_MODEL_UNAVAILABLE')
  })

  test('summarizes an HTML page from a relay route that does not exist', async () => {
    respondWith(`<!DOCTYPE html><html>${'<p>filler</p>'.repeat(80)}</html>`, { status: 404, headers: { 'content-type': 'text/html' } })
    const error = await generate().catch((failure: unknown) => failure) as Error & { statusCode: number }
    expect(error.statusCode).toBe(404)
    expect(error.message.length).toBeLessThanOrEqual(300)
  })

  test('never sends a request without a key', async () => {
    respondWith('{}')
    await expect(new OpenAiProviderClient({ apiBaseUrl: 'https://relay.example/v1', apiKey: '' }).generateImages({ model: 'm', prompt: 'p', n: 1 }))
      .rejects.toBeInstanceOf(ProviderRequestNotSentError)
    expect(requests).toHaveLength(0)
  })
})
