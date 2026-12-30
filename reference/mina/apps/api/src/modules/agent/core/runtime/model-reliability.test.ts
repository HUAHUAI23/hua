import { expect, test } from 'bun:test'
import { z } from 'zod'
import { OpenAiCompatibleChatModelFactory } from '../../../chat/ai-chat-provider'
import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import type { LlmCallTraceRecord } from './llm-trace'
import { streamChainText } from './llm-stream'
import { runProtocolCompletion } from './protocol-completion'
import { jsonProtocolParser } from './json-protocol'
import { accountPoolResolver, llmConnection } from '../../../../test/doubles/ai-credentials/account-pool-resolver'
import { AiChatModelBindingResolver } from '../../../chat/ai-chat-provider'
import { LlmTraceService } from '../../services/llm-trace.service'
import { FakeAgentLlmCallsRepository } from '../../../../test/doubles/agent/fake-llm-calls.repository'

const input: GenerateAssistantMessageInput = { accountId: 'account', userId: 'user', history: [], locale: 'zh-Hans',
  run: { id: 'run', assistantMessageId: 'message', attempt: 1 },
  thread: { id: 'thread', accountId: 'account', status: 'active', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } }
function sse(text: string, reason: string | null = 'stop') {
  const chunk = (content: unknown) => `data: ${JSON.stringify({ id: 'stream', created: 1, model: 'model', choices: [content] })}\n\n`
  return new Response(chunk({ index: 0, delta: { content: text }, finish_reason: null })
    + (reason ? chunk({ index: 0, delta: {}, finish_reason: reason }) : '') + 'data: [DONE]\n\n',
  { headers: { 'content-type': 'text/event-stream', 'x-request-id': 'provider-receipt' } })
}
function setup(fetcher: typeof fetch) {
  const traces: LlmCallTraceRecord[] = []
  return { traces, deps: { timeoutMs: 1000, llmTrace: { async record(record: LlmCallTraceRecord) { traces.push(record) } },
    modelFactory: new OpenAiCompatibleChatModelFactory({ apiKey: 'key', baseUrl: 'https://provider.test/v1', providerName: 'test', model: 'model',
      timeoutMs: 1000, structuredOutputMode: 'schema', fetch: fetcher }) } }
}
const request = { messages: [{ role: 'user' as const, content: 'write' }], purpose: 'generate' as const, stepId: 'write', system: 'Write prose.' }

for (const finish of ['length', 'content_filter', 'other', null]) test(`agent records and rejects incomplete HTTP stream finish=${finish} without another paid request`, async () => {
  let calls = 0
  const { deps, traces } = setup((async () => { calls++; return sse('partial manuscript', finish) }) as unknown as typeof fetch)
  await expect(streamChainText(deps, input, request)).rejects.toMatchObject({ classification: {
    code: finish === 'content_filter' ? 'AI_OUTPUT_FILTERED' : finish === 'length' ? 'AI_OUTPUT_INCOMPLETE' : 'AI_OUTPUT_INTERRUPTED' } })
  expect(calls).toBe(1)
  expect(traces).toHaveLength(1)
  expect(traces[0]).toMatchObject({ responseText: 'partial manuscript', diagnostics: {
    providerRequestId: 'provider-receipt', receivedCharacters: 18, protocolMode: 'text', usageKnown: false, failurePhase: 'completion' } })
  if (finish) expect(traces[0]!.diagnostics?.rawFinishReason).toBe(finish)
})

test('Agent JSON uses the declared native schema, streams, and restores optional nulls without touching author strings', async () => {
  const bodies: any[] = []
  const { deps, traces } = setup((async (_url: string | URL | Request, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return sse('{"reply":"literal 🐈","replacement":null}') }) as unknown as typeof fetch)
  const result = await runProtocolCompletion(deps, { input, stepId: 'selection' }, {
    content: 'Discuss', system: 'Return JSON.', parse: jsonProtocolParser(z.object({ reply: z.string(), replacement: z.string().optional() }).strict()),
    buildRepairPrompt: () => 'repair',
  })
  expect(result.value).toEqual({ reply: 'literal 🐈' })
  expect(bodies[0].stream).toBe(true)
  expect(bodies[0].response_format.type).toBe('json_schema')
  expect(traces[0]!.diagnostics?.protocolMode).toBe('schema')
})

test('only explicit provider format rejection enables schema → JSON → text fallback, with one trace per request', async () => {
  const bodies: any[] = []
  const { deps, traces } = setup((async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)); bodies.push(body)
    return bodies.length < 3 ? Response.json({ error: { message: 'response_format unsupported' } }, { status: 400 })
      : sse('```json\n{"reply":"好"}\n```')
  }) as unknown as typeof fetch)
  const result = await runProtocolCompletion(deps, { input, stepId: 'selection' }, {
    content: 'Discuss', system: 'Return JSON.', parse: jsonProtocolParser(z.object({ reply: z.string() }).strict()), buildRepairPrompt: () => 'repair',
  })
  expect(result.value).toEqual({ reply: '好' })
  expect(bodies.map(body => body.response_format?.type)).toEqual(['json_schema', 'json_object', undefined])
  expect(traces.map(trace => trace.diagnostics?.protocolMode)).toEqual(['schema', 'json', 'text'])
  expect(new Set(traces.map(trace => trace.callId)).size).toBe(3)
})

test('a slow consumer cannot block timeout or make an incomplete response successful', async () => {
  const { deps } = setup((async () => sse('part')) as unknown as typeof fetch)
  deps.modelFactory = new OpenAiCompatibleChatModelFactory({ apiKey: 'key', baseUrl: 'https://provider.test/v1', model: 'model', providerName: 'test', timeoutMs: 30,
    executionLimits: { firstChunkTimeoutMs: 30, idleTimeoutMs: 30, streamTimeoutMs: 60, oneShotTimeoutMs: 60 },
    fetch: (async () => sse('part')) as unknown as typeof fetch })
  await expect(streamChainText(deps, input, { ...request, onText: () => new Promise<void>(() => {}) }))
    .rejects.toMatchObject({ classification: { code: 'AI_PROVIDER_TIMEOUT', automaticRetryable: false } })
})

test('BYOK format rejection survives sanitization and falls back without leaking the upstream error', async () => {
  let calls = 0
  const { deps, traces } = setup((async () => sse('unused')) as unknown as typeof fetch)
  const resolver = new AiChatModelBindingResolver(accountPoolResolver([llmConnection('provider', { baseUrl: 'https://provider.test/v1', mainModel: 'model', apiKey: 'secret' })]).resolver,
    deps.modelFactory, { request: async () => {
      calls++
      const response = calls === 1 ? Response.json({ error: { message: 'response_format is unsupported; SECRET' } }, { status: 400 }) : sse('{"reply":"好"}')
      return { status: response.status, headers: Object.fromEntries(response.headers), body: new Uint8Array(await response.arrayBuffer()) }
    } })
  const binding = await resolver.resolve({ accountId: input.accountId, credentialSource: 'user' })
  const result = await runProtocolCompletion({ ...deps, modelFactory: binding.modelFactory }, { input, stepId: 'selection' }, {
    content: 'Discuss', system: 'Return JSON.', parse: jsonProtocolParser(z.object({ reply: z.string() })), buildRepairPrompt: () => 'repair',
  })
  expect(result.value).toEqual({ reply: '好' })
  expect(calls).toBe(2)
  expect(traces[0]?.errorMessage).not.toContain('SECRET')
})

test('oversized streamed output cancels the provider before forwarding an invalid delta', async () => {
  const { deps, traces } = setup((async () => sse('too long')) as unknown as typeof fetch)
  let forwarded = ''
  await expect(streamChainText(deps, input, { ...request, maxCharacters: 3, onText: delta => { forwarded += delta } }))
    .rejects.toMatchObject({ classification: { code: 'AI_OUTPUT_LIMIT' } })
  expect(forwarded).toBe('')
  expect(traces[0]?.diagnostics).toMatchObject({ receivedCharacters: 8, failurePhase: 'completion' })
})

test('a billing failure after a durable complete trace cannot erase its reusable output or repeat generation', async () => {
  let calls = 0
  const { deps, traces } = setup((async () => { calls++; return sse('完整答复') }) as unknown as typeof fetch)
  deps.llmTrace.record = async trace => { traces.push(trace); throw new Error('Billing receipt failed') }
  await expect(streamChainText(deps, input, request)).rejects.toMatchObject({ classification: { automaticRetryable: false } })
  expect(calls).toBe(1)
  expect(traces).toHaveLength(1)
  expect(traces[0]).toMatchObject({ responseText: '完整答复', finishReason: 'stop' })
  expect(traces[0]?.errorCode).toBeUndefined()
})

test('accounting survives service recreation without creating a cumulative execution quota', async () => {
  let calls = 0
  const repository = new FakeAgentLlmCallsRepository()
  const modelFactory = new OpenAiCompatibleChatModelFactory({ apiKey: 'key', baseUrl: 'https://provider.test/v1', model: 'model', providerName: 'test',
    requestLimits: { maxInputCharacters: 500000, maxOutputTokens: 256 },
    fetch: (async () => { calls++; return sse('完整答复') }) as unknown as typeof fetch })
  const dependencies = () => ({ timeoutMs: 1000, modelFactory, llmTrace: new LlmTraceService(repository) })
  expect(await streamChainText(dependencies(), input, request)).toBe('完整答复')
  expect(await streamChainText(dependencies(), { ...input, run: { ...input.run!, attempt: 2 } }, { ...request, messages: [{ role: 'user', content: 'next step' }] })).toBe('完整答复')
  expect(calls).toBe(2)
  expect(repository.calls).toHaveLength(2)
  expect(repository.calls.every(call => call.diagnostics?.providerRequestStarted)).toBe(true)
})

test('changing output capacity changes the model request identity', () => {
  const factory = (output: number) => new OpenAiCompatibleChatModelFactory({ apiKey: 'key', baseUrl: 'https://provider.test/v1',
    model: 'model', providerName: 'test', requestLimits: { maxInputCharacters: 500000, maxOutputTokens: output } })
  expect(factory(4096).configurationHash()).not.toBe(factory(8192).configurationHash())
})

test('a long HTTP stream preserves Unicode and newlines across arbitrary transport boundaries', async () => {
  const passage = '清晨，修钟师推开窗。🐈\n'.repeat(10000)
  let offset = 0, forwarded = ''
  const chunk = (content: unknown) => `data: ${JSON.stringify({ id: 'long-stream', created: 1, model: 'model', choices: [content] })}\n\n`
  const parts = Array.from({ length: Math.ceil(passage.length / 127) }, (_, index) => chunk({ index: 0, delta: { content: passage.slice(index * 127, (index + 1) * 127) }, finish_reason: null }))
  const wire = new TextEncoder().encode(parts.join('') + chunk({ index: 0, delta: {}, finish_reason: 'stop' }) + 'data: [DONE]\n\n')
  const { deps, traces } = setup((async () => new Response(new ReadableStream<Uint8Array>({ pull(controller) {
    if (offset >= wire.length) { controller.close(); return }
    controller.enqueue(wire.slice(offset, offset + 113)); offset += 113
  } }), { headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch)
  await expect(streamChainText(deps, input, { ...request, onText: delta => { forwarded += delta } })).resolves.toBe(passage.trim())
  expect(forwarded).toBe(passage)
  expect(traces[0]?.responseText).toBe(passage)
  expect(traces[0]?.diagnostics?.receivedCharacters).toBe(passage.length)
  const trace = traces[0]?.diagnostics
  expect(trace?.activeAtAdmission).toBeGreaterThan(0)
  expect(trace?.admissionCapacity).toBeGreaterThanOrEqual(trace!.activeAtAdmission!)
  expect(trace?.outputMs).toBe(trace!.lastChunkMs! - trace!.firstChunkMs!)
  expect(trace?.queueWaitMs).toBeGreaterThanOrEqual(0)
})
