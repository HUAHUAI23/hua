import { Context } from '@deepseek-ai/cordis'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import * as connections from '@hua/connections'
import { ConnectionIdSchema } from '@hua/contracts'
import { openTestDatabase } from '@hua/db'
import * as generation from '@hua/generation'
import * as routes from '@hua/generation-route'
import { newGenTaskId } from '@hua/ids'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as images from '../src/index.ts'
import { recording } from './fixtures/images.ts'

const connectionId = ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b002')
const model = images.openAIImageSpec.key
const connection = {
  id: connectionId, source: 'byok', kind: 'image', vendor: 'openai', upstream: 'openai', format: 'openai-images',
  baseUrl: 'https://images.example.test/v1/', models: [model], secretRef: 'IMAGE_TEST_REF',
  weight: 1, enabled: true, health: 'healthy', healthScore: 1,
} satisfies connections.ConnectionInput

async function boot(mode: 'mock' | 'real' | 'unset' = 'real') {
  vi.stubEnv('HUA_MODEL_MODE', mode === 'unset' ? undefined : mode)
  const request = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', request)
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(() => { cleanup() })
  ctx.provide('huaDb', database)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await ctx.fiber.dispose()
  })
  await ctx.plugin(generation)
  await ctx.plugin(connections)
  const selector = ctx.connections.selector
  selector.register(connection)
  const resolve = vi.fn<CredentialProvider['resolve']>().mockResolvedValue({ source: 'keychain', value: 'fixture-only' })
  ctx.provide('credentials', { resolve })
  await ctx.plugin(routes)
  const plugin = await ctx.plugin(images)
  const service = ctx.generation
  const task = service.validate({ model, params: { prompt: '画一只猫' } })
  async function submit(options: Partial<generation.ConnectionRoute> = {}) {
    if (mode !== 'real') {
      return service.submit(task, { connectionId, source: 'byok', format: connection.format, transport: { request } })
    }
    const snapshot = { ...connection, id: options.connectionId ?? connectionId, source: options.source ?? connection.source,
      ...(options.modelAliases === undefined ? {} : { modelAliases: options.modelAliases }) }
    const route = await ctx.generationRouteResolver.resolve(
      snapshot, newGenTaskId(), 'attempt-1', options.signal ?? new AbortController().signal,
    )
    return service.submit(task, route)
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
    expect(resolve).toHaveBeenCalledOnce()
    expect(request).toHaveBeenCalledOnce()
    const sent = request.mock.calls[0]?.[0]
    expect.assert(sent instanceof Request)
    expect(sent.url).toBe(new URL(recording.request.path, connection.baseUrl).href)
    expect(sent.method).toBe(recording.request.method)
    expect(sent.redirect).toBe('error')
    expect(Object.fromEntries(sent.headers)).toEqual(recording.request.headers)
    expect(await sent.text()).toBe(JSON.stringify(recording.request.body))
    expect(result.status).toBe('succeeded')
    expect(result.outputs).toHaveLength(1)
    expect(result.outputs?.[0]?.mimeType).toBe('image/png')
    expect(result.outputs?.[0]?.url).toMatch(/^data:image\/png;base64,iVBORw0KGgo/)
    expect(result.usage).toEqual({ input_tokens: 8, output_tokens: 1056, total_tokens: 1064 })
    expect(JSON.stringify({ task, result })).not.toContain('fixture-only')
  })

  it('sends the name the relay uses for the model', async () => {
    const { request, submit } = await boot()
    request.mockResolvedValueOnce(replay('success'))
    await submit({ modelAliases: { [model]: 'relay-image' } })
    const sent = request.mock.calls[0]?.[0]
    expect.assert(sent instanceof Request)
    expect(await sent.json()).toMatchObject({ model: 'relay-image' })
  })

  it.each([
    ['invalid', 'HUA_GEN_PROVIDER_FAILED'],
    ['unauthorized', 'HUA_GEN_PROVIDER_FAILED'],
    ['timeout', 'HUA_GEN_PROVIDER_RETRYABLE'],
    ['limited', 'HUA_GEN_PROVIDER_RETRYABLE'],
    ['unavailable', 'HUA_GEN_PROVIDER_RETRYABLE'],
    ['unknown', 'HUA_GEN_PROVIDER_RETRYABLE'],
    ['malformed', 'HUA_GEN_PROVIDER_RETRYABLE'],
  ] as const)('maps %s without leaking the upstream body or resubmitting', async (name, code) => {
    const { request, submit } = await boot()
    request.mockResolvedValueOnce(replay(name))
    const result = submit()
    await expect(result).rejects.toMatchObject({ code })
    if (name === 'limited') await expect(result).rejects.toBeInstanceOf(generation.RetryableSubmissionRejection)
    else await expect(result).rejects.not.toBeInstanceOf(generation.RetryableSubmissionRejection)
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
    expect(request.mock.calls[0]?.[1]?.signal?.reason).toBe(controller.signal.reason)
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
        code: 'HUA_GEN_CONNECTION_MISSING',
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
