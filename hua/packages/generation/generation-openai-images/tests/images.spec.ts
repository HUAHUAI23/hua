import { Context } from '@deepseek-ai/cordis'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import * as connections from '@hua/connections'
import { ConnectionIdSchema } from '@hua/contracts'
import * as generation from '@hua/generation'
import type { HttpTransport } from '@hua/provider-callers'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as images from '../src/index.ts'
import { recording } from './fixtures/images.ts'

const connectionId = ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b002')
const model = images.openAIImageSpec.key
const connection = {
  id: connectionId, source: 'byok', kind: 'image', upstream: 'openai', format: 'openai-images',
  baseUrl: 'https://images.example.test/v1/', models: [model], secretRef: 'IMAGE_TEST_REF',
  weight: 1, enabled: true, health: 'healthy', healthScore: 1,
} satisfies connections.ConnectionInput

async function boot(mode: 'mock' | 'real' | 'unset' = 'real') {
  vi.stubEnv('HUA_MODEL_MODE', mode === 'unset' ? undefined : mode)
  const ctx = new Context()
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await ctx.fiber.dispose()
  })
  await ctx.plugin(generation)
  await ctx.plugin(connections)
  const selector = ctx.connections.selector
  selector.register(connection)
  const resolve = vi.fn<CredentialProvider['resolve']>().mockResolvedValue({ source: 'keychain', value: 'fixture-only' })
  ctx.provide('credentials', { resolve })
  const plugin = await ctx.plugin(images)
  const service = ctx.generation
  const task = service.validate({ model, params: { prompt: '画一只猫' } })
  const request = vi.fn<HttpTransport['request']>()
  function submit(options: Partial<generation.ConnectionRoute> = {}) {
    return service.submit(task, { connectionId, source: 'byok', format: connection.format, transport: { request }, ...options })
  }
  return { service, task, selector, resolve, request, submit, plugin }
}

function replay(name: keyof typeof recording.responses) {
  const { status, body } = recording.responses[name]
  return new Response(body, { status, headers: { 'content-type': 'application/json' } })
}

describe('OpenAI Images HTTP replay', () => {
  it('sends the recorded JSON and bearer header, then returns one PNG and numeric token usage', async () => {
    const { resolve, request, submit, task } = await boot()
    request.mockResolvedValueOnce(replay('success'))
    const result = await submit()
    expect(resolve).toHaveBeenCalledWith(connection.secretRef)
    expect(request).toHaveBeenCalledExactlyOnceWith(new URL(recording.request.path, connection.baseUrl), {
      method: recording.request.method, redirect: 'error', headers: recording.request.headers,
      body: JSON.stringify(recording.request.body),
    })
    expect(result.status).toBe('succeeded')
    expect(result.outputs).toHaveLength(1)
    expect(result.outputs?.[0]?.mimeType).toBe('image/png')
    expect(result.outputs?.[0]?.url).toMatch(/^data:image\/png;base64,iVBORw0KGgo/)
    expect(result.usage).toEqual({ input_tokens: 8, output_tokens: 1056, total_tokens: 1064 })
    expect(JSON.stringify({ task, result })).not.toContain('fixture-only')
  })

  it.each([
    ['invalid', 'HUA_GEN_PROVIDER_FAILED'],
    ['unauthorized', 'HUA_GEN_PROVIDER_FAILED'],
    ['timeout', 'HUA_GEN_PROVIDER_RETRYABLE'],
    ['limited', 'HUA_GEN_PROVIDER_RETRYABLE'],
    ['unavailable', 'HUA_GEN_PROVIDER_RETRYABLE'],
    ['unknown', 'HUA_GEN_PROVIDER_FAILED'],
    ['malformed', 'HUA_GEN_PROVIDER_FAILED'],
  ] as const)('maps %s without leaking the upstream body or resubmitting', async (name, code) => {
    const { request, submit } = await boot()
    request.mockResolvedValueOnce(replay(name))
    const result = submit()
    await expect(result).rejects.toMatchObject({ code })
    await expect(result).rejects.not.toThrow(/画一只猫|fixture-only/)
    expect(request).toHaveBeenCalledOnce()
  })

  it.each(['TimeoutError', 'AbortError'])('propagates a mid-request %s through the transport', async name => {
    const { request, submit } = await boot()
    const controller = new AbortController()
    request.mockImplementationOnce(async (_, init) => {
      controller.abort(new DOMException('fixture-only', name))
      init?.signal?.throwIfAborted()
      return replay('success')
    })
    const result = submit({ signal: controller.signal })
    await expect(result).rejects.toMatchObject(name === 'TimeoutError'
      ? { code: 'HUA_GEN_PROVIDER_RETRYABLE' }
      : { name: 'AbortError', message: 'Image request cancelled' })
    expect(request.mock.calls[0]?.[1]?.signal).toBe(controller.signal)
  })

  it('checks cancellation before reading credentials', async () => {
    const { request, resolve, submit } = await boot()
    await expect(submit({ signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' })
    expect(resolve).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
  })

  it('keeps transport details out of errors', async () => {
    const { request, submit } = await boot()
    request.mockRejectedValueOnce(new Error('Bearer fixture-only'))
    const result = submit()
    await expect(result).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE', message: 'Image request failed' })
    await expect(result).rejects.not.toHaveProperty('cause')
  })
})

describe('OpenAI Images Host registration', () => {
  it.each(['mock', 'unset'] as const)('stays offline with mode %s and removes both registrations on unload', async mode => {
    const { request, resolve, submit, service, plugin } = await boot(mode)
    const result = await submit()
    expect(result.outputs?.[0]?.url).toMatch(/^data:image\/png;base64,/)
    expect(await submit()).toEqual(result)
    expect(resolve).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
    await plugin.dispose()
    expect(service.listModels()).toEqual([])
    expect(() => service.callers.resolve(connection.format, model))
      .toThrow(expect.objectContaining({ code: 'HUA_GEN_CALLER_MISSING' }))
  })

  it('reads the keychain on every submission and rejects other credential sources', async () => {
    const { request, resolve, submit } = await boot()
    request.mockResolvedValueOnce(replay('success'))
    await submit()
    resolve.mockResolvedValueOnce({ value: 'ambient', source: 'env' })
      .mockResolvedValueOnce({ value: 'local', source: 'file' })
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('fixture-only'))
    for (let index = 0; index < 4; index++) {
      await expect(submit()).rejects.toMatchObject({
        code: 'HUA_GEN_CONNECTION_MISSING', message: 'BYOK image connection unavailable',
      })
    }
    expect(resolve).toHaveBeenCalledTimes(5)
    expect(request).toHaveBeenCalledOnce()
  })

  it('never substitutes a different route or sends credentials over plain HTTP', async () => {
    const { request, resolve, submit, selector } = await boot()
    const missing = { code: 'HUA_GEN_CONNECTION_MISSING' }
    await expect(submit({ source: 'cloud' })).rejects.toMatchObject(missing)
    await expect(submit({ connectionId: ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b003') })).rejects.toMatchObject(missing)
    selector.replace({ ...connection, baseUrl: 'http://example.test' })
    await expect(submit()).rejects.toMatchObject(missing)
    expect(resolve).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
  })
})
