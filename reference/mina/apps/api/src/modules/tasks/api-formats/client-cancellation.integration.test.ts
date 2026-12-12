import { describe, expect, test } from 'bun:test'
import { GoogleProviderClient } from './google-genai/client'
import { VolcengineProviderClient } from './volcengine-ark/client'
import type { CredentialHttpTransport } from '../../ai-credentials/credential-http-transport'

describe('provider HTTP cancellation without real AI', () => {
  test.each(['google', 'volcengine'] as const)('%s aborts a real local HTTP request with a streaming response', async vendor => {
    const entered = Promise.withResolvers<void>()
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => {
      entered.resolve()
      return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{')) } }))
    } })
    const controller = new AbortController()
    try {
      const config = { apiBaseUrl: server.url.toString(), apiKey: 'synthetic-no-real-key', timeoutMs: 1_000 }
      const work = vendor === 'google'
        ? new GoogleProviderClient(config).generateImage('fake', {}, controller.signal)
        : new VolcengineProviderClient(config).generateImages('fake', {}, controller.signal)
      const outcome = work.then(() => undefined, error => error as Error)
      await entered.promise
      controller.abort(new Error('synthetic local cancellation'))
      expect(await outcome).toBeInstanceOf(Error)
    } finally { controller.abort(); await server.stop(true) }
  })

  test.each(['google', 'volcengine'] as const)('%s passes abort to the BYOK DNS-pinned transport', async vendor => {
    const entered = Promise.withResolvers<AbortSignal>()
    const transport: CredentialHttpTransport = { request: async input => {
      expect(input.maxResponseBytes).toBe(16 * 1024 * 1024)
      entered.resolve(input.signal!)
      return new Promise((_resolve, reject) => input.signal!.addEventListener('abort', () => reject(input.signal!.reason), { once: true }))
    } }
    const controller = new AbortController()
    const config = { apiBaseUrl: 'https://synthetic.invalid', apiKey: 'synthetic', transport }
    const work = vendor === 'google'
      ? new GoogleProviderClient(config).getVideoOperation('fake', controller.signal)
      : new VolcengineProviderClient(config).getVideoTask('fake', 'fake-model', controller.signal)
    const outcome = work.then(() => undefined, error => error as Error)
    expect(await entered.promise).toBe(controller.signal)
    controller.abort(new Error('cancel synthetic transport'))
    expect((await outcome)?.message).toBe('cancel synthetic transport')
  })

  test('a pre-aborted request never reaches even the local transport', async () => {
    let calls = 0
    const transport: CredentialHttpTransport = { request: async () => { calls++; throw new Error('must not run') } }
    const controller = new AbortController(); controller.abort()
    await expect(new GoogleProviderClient({ apiKey: 'synthetic', transport }).generateImage('fake', {}, controller.signal)).rejects.toThrow()
    expect(calls).toBe(0)
  })

  test('oversized request bodies are rejected before either provider transport is called', async () => {
    let calls = 0
    const transport: CredentialHttpTransport = { request: async () => { calls++; throw new Error('must not run') } }
    const body = { prompt: 'x'.repeat(16 * 1024 * 1024) }
    for (const client of [new GoogleProviderClient({ apiKey: 'synthetic', transport }), new VolcengineProviderClient({ apiKey: 'synthetic', transport })]) {
      const request = client instanceof GoogleProviderClient ? client.generateImage('fake', body) : client.generateImages('fake', body)
      await expect(request).rejects.toMatchObject({ code: 'PROVIDER_REQUEST_TOO_LARGE' })
    }
    expect(calls).toBe(0)
  })
})
