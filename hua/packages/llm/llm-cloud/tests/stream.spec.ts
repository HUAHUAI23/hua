import LlmRuntime, { type StreamChunk } from '@deepseek-ai/dsh-llm'
import { Context } from '@deepseek-ai/cordis'
import { AccountError, CloudHttpError, createFakeCloudAccess, type CloudOperation } from '@hua/account'
import { FakeConnectionsService, type CloudCatalogSource } from '@hua/connections'
import type { CloudBillingChangedEvent } from '@hua/entitlement'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as llmCloud from '../src/index.ts'
import { CloudLlmAdapter, createFakeCloudLlmSetup, HUA_CLOUD_LLM_PROVIDER, parseCloudChatSse } from '../src/index.ts'

const identity = { userId: 'user-1', accountId: 'account-1', environment: 'https://api.hua.example.test' }
const model = 'hua-chat-v1'
const ask = {
  provider: HUA_CLOUD_LLM_PROVIDER, model,
  messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: '你好' }] }],
}
const base = { id: 'call-1', object: 'chat.completion.chunk', created: 1, model }
const text = (content: string, finish: string | null = null) =>
  JSON.stringify({ ...base, choices: [{ index: 0, delta: { content }, finish_reason: finish }] })
const usage = JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } })

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

/** 保持打开的响应体，记录是否被取消。 */
function openBody(...frames: string[]) {
  const cancelled = vi.fn()
  const body = new ReadableStream<BufferSource>({
    start(controller) {
      for (const data of frames) controller.enqueue(new TextEncoder().encode(`data: ${data}\n\n`))
    },
    cancel: cancelled,
  })
  return { body, cancelled }
}

it.each([{ name: 'LF', eol: '\n' }, { name: 'CRLF', eol: '\r\n' }])('reads $name frames, comments and multi-byte text split at every byte', async ({ eol }) => {
  const wire = [': ping', '', `data: ${text('画布')}`, '', `data:${text('🎬', 'stop')}`, '', `data: ${usage}`, '', 'data: [DONE]', '', ''].join(eol)
  const bytes = new TextEncoder().encode(wire)
  for (const size of [1, 2, 7, bytes.length]) {
    const body = new ReadableStream<BufferSource>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size))
        controller.close()
      },
    })
    expect(await collect(parseCloudChatSse(body, undefined))).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: '画布' },
      { type: 'text-delta', index: 0, text: '🎬' },
      { type: 'block-end', index: 0, block: { type: 'text', text: '画布🎬' } },
      { type: 'usage', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
  }
})

it('cancels the response body when the reader leaves, a frame is broken or the call is aborted', async () => {
  const left = openBody(text('a'))
  for await (const chunk of parseCloudChatSse(left.body, undefined)) if (chunk.type === 'text-delta') break
  expect(left.cancelled).toHaveBeenCalledOnce()

  const broken = openBody('{"not":"a chunk"}')
  await expect(collect(parseCloudChatSse(broken.body, undefined))).rejects.toMatchObject({ code: 'HUA_GW_OUTCOME_UNKNOWN' })
  expect(broken.cancelled).toHaveBeenCalledOnce()

  const stalled = openBody(text('a'))
  const controller = new AbortController()
  const reason = new Error('用户取消')
  const reading = collect((async function* () {
    for await (const chunk of parseCloudChatSse(stalled.body, undefined, controller.signal)) {
      if (chunk.type === 'text-delta') setImmediate(() => { controller.abort(reason) })
      yield chunk
    }
  })())
  await expect(reading).rejects.toBe(reason)
  expect(stalled.cancelled).toHaveBeenCalledOnce()
})

it('explains a content filter stop after the partial answer and usage, and still reports the charge', async () => {
  const billing: CloudBillingChangedEvent[] = []
  const { account, gateway, adapter } = createFakeCloudLlmSetup({ onBillingChanged: event => { billing.push(event) } })
  account.bind(identity)
  gateway.scenario = { kind: 'succeeded', textPackets: ['半截'], finishReason: 'content_filter' }
  const chunks: StreamChunk[] = []
  for await (const chunk of adapter.stream(ask)) {
    chunks.push(chunk)
    if (chunk.type === 'finish') break
  }
  expect(chunks.slice(-3)).toMatchObject([
    { type: 'block-end', block: { text: '半截' } },
    { type: 'usage' },
    { type: 'finish', reason: { kind: 'error', failure: {
      code: 'CONTENT_REFUSED', message: expect.stringContaining('content safety filter') as string,
      requestId: gateway.submissions[0]?.callId,
    } } },
  ])
  expect(billing).toMatchObject([{ operation: 'chat', status: 'settled' }])
})

const unavailable = (cause?: unknown) => new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'unavailable', cause === undefined ? {} : { cause })
const network = (code: string) => new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) })
it.each<{ label: string; respond: () => Response; code: string }>([
  { label: 'a response header timeout', respond: () => { throw unavailable(new DOMException('timeout', 'TimeoutError')) }, code: 'HUA_GW_OUTCOME_UNKNOWN' },
  { label: 'a connection reset', respond: () => { throw unavailable(network('ECONNRESET')) }, code: 'HUA_GW_OUTCOME_UNKNOWN' },
  { label: 'a refused connection', respond: () => { throw unavailable(network('ECONNREFUSED')) }, code: 'HUA_ACCOUNT_UNAVAILABLE' },
  { label: 'an offline account', respond: () => { throw unavailable() }, code: 'HUA_ACCOUNT_UNAVAILABLE' },
  { label: 'a proxy timeout page', respond: () => new Response('<html>', { status: 504 }), code: 'HUA_GW_OUTCOME_UNKNOWN' },
  { label: 'a gateway refusal', respond: () => Response.json({ code: 'HUA_GW_INSUFFICIENT_CREDITS', retryable: false }, { status: 402 }), code: 'HUA_GW_INSUFFICIENT_CREDITS' },
  { label: 'a full gateway', respond: () => Response.json({ code: 'HUA_GW_ADMISSION_UNAVAILABLE', retryable: true }, { status: 503 }), code: 'HUA_GW_ADMISSION_UNAVAILABLE' },
])('reports $label as $code and sends the paid request once', async ({ respond, code }) => {
  const send = vi.fn(async (_operation: CloudOperation) => respond())
  const account = createFakeCloudAccess(send)
  account.bind(identity)
  const connections = new FakeConnectionsService()
  connections.registerCloudConnection({ kind: 'llm', gatewayBaseUrl: 'https://gw.example.test', models: [model] })
  connections.setSourceFor('llm', 'cloud')
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(LlmRuntime)
  const adapter = new CloudLlmAdapter({ account, connections })
  onTestFinished(() => adapter.dispose())
  ctx.llm.registerAdapter([HUA_CLOUD_LLM_PROVIDER], adapter)
  expect((await collect(ctx.llm.stream(ask))).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code } } })
  // 结果未知时另有免费的查账请求。
  expect(send.mock.calls.filter(([operation]) => operation.name === 'streamChat')).toHaveLength(1)
  // 原键保留在内存中，结果未知时可按键查账。
  expect(adapter.latestCallKey()).not.toBeNull()
})

it('refuses stop sequences before creating a call key', async () => {
  const { account, gateway, adapter } = createFakeCloudLlmSetup()
  account.bind(identity)
  await expect(collect(adapter.stream({ ...ask, stop: ['END'] }))).rejects.toMatchObject({ code: 'UNSUPPORTED_OPTION' })
  expect(gateway.reservationCount).toBe(0)
  expect(adapter.latestCallKey()).toBeNull()
})

/** 可更新的已验签目录。 */
class Catalog implements CloudCatalogSource {
  #data: unknown
  #changed = Promise.withResolvers<undefined>()
  constructor(data: unknown) { this.#data = data }
  getState() { return { entries: { models: { data: this.#data } } } }
  async *watch(signal: AbortSignal) {
    signal.addEventListener('abort', () => { this.#changed.resolve(undefined) }, { once: true })
    while (!signal.aborted) {
      const { promise } = this.#changed
      yield this.getState()
      await promise
    }
  }

  publish(data: unknown): void {
    this.#data = data
    this.#changed.resolve(undefined)
    this.#changed = Promise.withResolvers()
  }
}

it('offers the verified catalog chat models in real mode and follows catalog updates', async () => {
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  onTestFinished(() => { vi.unstubAllEnvs() })
  const images = { maxImages: 4, maxEdge: 2048, maxBytes: 1_000_000 }
  const catalog = new Catalog({ models: [
    { id: 'chat', name: 'Chat', kind: 'llm', contextWindow: 64_000, defaultMaxTokens: 8000, images, unknownField: 1 },
    { id: 'chat', name: 'Duplicate', kind: 'llm' },
    { id: 'draw', name: 'Draw', kind: 'image' },
  ] })
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(LlmRuntime)
  ctx.provide('huaAccount', createFakeCloudAccess(async () => new Response()) as never)
  ctx.provide('connections', new FakeConnectionsService() as never)
  const updated = vi.fn()
  ctx.on('llm/models-updated', updated)
  const plugin = ctx.plugin(llmCloud, { catalog })
  await plugin
  const ids = async () => (await ctx.llm.listModels(HUA_CLOUD_LLM_PROVIDER)).map(item => item.id)

  expect(await ctx.llm.listModels(HUA_CLOUD_LLM_PROVIDER)).toMatchObject([{ id: 'chat', name: 'Chat', inputModalities: ['text', 'image'] }])
  expect(await ctx.llm.resolveModelInfo(HUA_CLOUD_LLM_PROVIDER, 'chat')).toMatchObject({ context: { contextWindow: 64_000 }, defaultMaxTokens: 8000 })

  updated.mockClear()
  catalog.publish({ models: [{ id: 'broken', name: 'Broken', kind: 'llm', images: { maxImages: 0 } }] })
  await new Promise(resolve => { setImmediate(resolve) })
  expect(await ids()).toEqual(['chat'])
  expect(updated).not.toHaveBeenCalled()

  catalog.publish({ models: [{ id: 'chat-2', name: 'Chat 2', kind: 'llm' }] })
  await expect.poll(ids).toEqual(['chat-2'])
  expect(updated).toHaveBeenCalledExactlyOnceWith(HUA_CLOUD_LLM_PROVIDER)
  await plugin.dispose()
  expect(ctx.llm.listProviders()).toEqual([])
})

it('refuses to start in real mode without a catalog', () => {
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  onTestFinished(() => { vi.unstubAllEnvs() })
  expect(() => { llmCloud.apply(new Context()) }).toThrow(/verified model catalog/u)
})

it('keeps the status of a refused call for diagnostics', async () => {
  const account = createFakeCloudAccess(async () => { throw new CloudHttpError('HUA_GW_RATE_LIMITED', 429) })
  account.bind(identity)
  const connections = new FakeConnectionsService()
  connections.registerCloudConnection({ kind: 'llm', gatewayBaseUrl: 'https://gw.example.test', models: [model] })
  connections.setSourceFor('llm', 'cloud')
  await expect(collect(new CloudLlmAdapter({ account, connections }).stream(ask))).rejects.toMatchObject({ code: 'HUA_GW_RATE_LIMITED', failure: { status: 429 } })
})
