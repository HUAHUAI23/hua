import { describe, expect, test } from 'bun:test'
import type { LanguageModel } from 'ai'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'
import { NativeToolCallingRejectedError } from '../../../../lib/ai/tool-calling'
import { RoutedLanguageModel } from '../../../../lib/ai/routed-language-model'
import type { ChatMessage } from '@mina/contracts/modules/chat'

import type { AiChatModelFactory } from '../../../chat/ai-chat-provider'
import { OpenAiCompatibleChatModelFactory } from '../../../chat/ai-chat-provider'
import type { AssistantRunStepInput, GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import { ChatAttachmentReader } from '../../../chat/chat-attachment-reader'
import { ClassifiedChatAssistantError } from '../../../chat/chat-error-classifier'
import { MODEL_IMAGE_SOURCE_BYTES } from '../../../chat/model-image'
import { MediaObjectService } from '../../../media/media-object.service'
import { FakeMediaObjectRepository, FakeObjectStorage } from '../../../../test/doubles'
import { AgentContextSettingsService } from '../../services/context-settings.service'
import { FakeAgentContextSettingsRepository } from '../../../../test/doubles/agent/fake-context-settings.repository'
import type { LlmCallTraceRecord } from './llm-trace'
import { streamChainText } from './llm-stream'
import { mandatoryOutputLanguageProtocol, withMandatoryOutputLanguage } from '../../../../lib/ai/output-language'
import { chainModelMessages, configuredChainModelMessages } from './messages'

const timestamp = new Date().toISOString()

const userMessage = (parts: ChatMessage['parts']): ChatMessage => ({
  accountId: 'account_1',
  createdAt: timestamp,
  id: 'message_1',
  orderIndex: 0,
  parts,
  role: 'user',
  status: 'sent',
  threadId: 'thread_1',
  updatedAt: timestamp,
})

const assistantInput = (history: ChatMessage[]): GenerateAssistantMessageInput => ({
  accountId: 'account_1',
  history,
  run: {
    assistantMessageId: 'assistant_message_1',
    attempt: 1,
    chainKey: 'conversation.general',
    id: 'run_1',
  },
  thread: {
    accountId: 'account_1',
    createdAt: timestamp,
    id: 'thread_1',
    status: 'active',
    updatedAt: timestamp,
  },
  userId: 'user_1',
})

const historyMessage = (index: number, role: ChatMessage['role'] = 'user', parts?: ChatMessage['parts']): ChatMessage => ({
  accountId: 'account_1',
  createdAt: timestamp,
  id: `message_${index}`,
  orderIndex: index,
  parts: parts ?? [{ type: 'text', text: `message ${index}` }],
  role,
  status: 'sent',
  threadId: 'thread_1',
  updatedAt: timestamp,
})

const createMediaObjectService = () => new MediaObjectService(
  new FakeMediaObjectRepository(),
  new FakeObjectStorage(),
  {
    fetch: async () => {
      throw new Error('fetcher not configured')
    },
  },
)

class ThrowingModelFactory implements AiChatModelFactory {
  constructor(private readonly streamError: Error = new Error('SECRET_STREAM_FAILURE')) {}

  isConfigured(): boolean {
    return true
  }

  providerName(): string {
    return 'test-provider'
  }

  createModel(): LanguageModel {
    return {
      doGenerate: async () => {
        throw new Error('SECRET_PROVIDER_FAILURE')
      },
      doStream: async () => {
        throw this.streamError
      },
      modelId: 'throwing-model',
      provider: 'test-provider',
      specificationVersion: 'v3',
      supportedUrls: {},
    }
  }
}

class StreamingTextModelFactory implements AiChatModelFactory {
  constructor(private readonly text: string) {}

  isConfigured(): boolean {
    return true
  }

  providerName(): string {
    return 'test-provider'
  }

  createModel(): LanguageModel {
    const text = this.text
    return {
      doGenerate: async () => {
        throw new Error('generate not configured')
      },
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] })
            controller.enqueue({ type: 'text-start', id: 'text_1' })
            controller.enqueue({ type: 'text-delta', id: 'text_1', delta: text })
            controller.enqueue({ type: 'text-end', id: 'text_1' })
            controller.enqueue({
              type: 'finish',
              finishReason: { raw: 'stop', unified: 'stop' },
              usage: {
                inputTokens: {
                  cacheRead: undefined,
                  cacheWrite: undefined,
                  noCache: 1,
                  total: 1,
                },
                outputTokens: {
                  reasoning: undefined,
                  text: 1,
                  total: 1,
                },
              },
            })
            controller.close()
          },
        }),
      }),
      modelId: 'streaming-text-model',
      provider: 'test-provider',
      specificationVersion: 'v3',
      supportedUrls: {},
    }
  }
}

const sseResponse = (deltas: string[], options: { fail?: boolean; usage?: boolean; cachedTokens?: number } = {}): Response => {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const [index, delta] of deltas.entries()) {
        controller.enqueue(encoder.encode(`data: {"id":"chatcmpl_stream_test","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[{"index":0,"delta":{${index === 0 ? '"role":"assistant",' : ''}"content":${JSON.stringify(delta)}},"finish_reason":null}]}\n\n`))
      }
      if (options.fail) {
        // Deltas delivered, then the provider reports a failure instead
        // of finishing the answer.
        controller.enqueue(encoder.encode('data: {"error":{"message":"upstream request timeout","type":"server_error"}}\n\n'))
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
        return
      }
      controller.enqueue(encoder.encode('data: {"id":"chatcmpl_stream_test","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n'))
      if (options.usage) {
        const details = options.cachedTokens !== undefined ? `,"prompt_tokens_details":{"cached_tokens":${options.cachedTokens}}` : ''
        controller.enqueue(encoder.encode(`data: {"id":"chatcmpl_stream_test","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[],"usage":{"prompt_tokens":3,"completion_tokens":5,"total_tokens":8${details}}}\n\n`))
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
    },
  })
}

const serveSse = (requests: unknown[], deltas: string[], options: { usage?: boolean; cachedTokens?: number } = {}) => Bun.serve({
  fetch: async (request) => {
    requests.push(await request.json())
    return sseResponse(deltas, options)
  },
  port: 0,
})

const toolCallResponse = (): Response => {
  const encoder = new TextEncoder()
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"id":"chatcmpl_tool_test","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_native_1","type":"function","function":{"name":"read_demo","arguments":"{\\"offset\\":0}"}}]},"finish_reason":null}]}\n\n'))
      controller.enqueue(encoder.encode('data: {"id":"chatcmpl_tool_test","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n'))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
}

const providerFactory = (port: number | undefined): OpenAiCompatibleChatModelFactory =>
  new OpenAiCompatibleChatModelFactory({
    apiKey: 'test-key',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: 'test-model',
    providerName: 'test-provider',
    supportsToolCalling: true,
  })

interface StreamHarness {
  knowledge?: Pick<import('../chain-module').ChainRuntimeDeps, 'knowledgeContext' | 'knowledgeRuntime' | 'knowledgeBinding'>
  credentialBinding?: { source: 'system' | 'user'; versionId?: string }
  input: GenerateAssistantMessageInput
  modelFactory: AiChatModelFactory
  onText?: (delta: string, text: string) => void
  mediaObjectService?: MediaObjectService
  steps?: AssistantRunStepInput[]
  traces?: LlmCallTraceRecord[]
}

const streamThroughChokePoint = async (harness: StreamHarness): Promise<string> => {
  const deps = {
    ...harness.knowledge,
    attachmentReader: new ChatAttachmentReader(harness.mediaObjectService ?? createMediaObjectService()),
    ...(harness.credentialBinding ? { credentialBinding: harness.credentialBinding } : {}),
    llmTrace: {
      record: async (record: LlmCallTraceRecord) => {
        harness.traces?.push(record)
      },
    },
    modelFactory: harness.modelFactory,
    timeoutMs: 5_000,
  }
  const input: GenerateAssistantMessageInput = {
    ...harness.input,
    ...(harness.steps
      ? {
          publishStep: (step) => {
            harness.steps?.push(step)
          },
        }
      : {}),
  }
  const messages = await chainModelMessages(deps, input, { includeAttachments: true })
  return streamChainText(deps, input, {
    data: { chainKey: 'conversation.general' },
    messages,
    ...(harness.onText ? { onText: harness.onText } : {}),
    purpose: 'generate',
    stepId: 'chain.generate',
    system: 'You are Mina.',
  })
}

describe('streamChainText', () => {
  for (const source of ['system','user'] as const) test(`${source} unknown provider failure records one stable code and uncertain outcome`, async () => {
    const model = new MockLanguageModelV3({ doStream: async () => { throw new Error('SECRET_STREAM_FAILURE') } })
    const traces: LlmCallTraceRecord[] = []
    const error = await streamThroughChokePoint({ input: assistantInput([userMessage([{ type: 'text', text: 'hello' }])]),
      modelFactory: { isConfigured: () => true, providerName: () => 'test', createModel: () => model },
      credentialBinding: { source }, traces }).catch(error => error)
    expect(error.classification).toMatchObject({ code: 'AI_PROVIDER_REQUEST_FAILED', automaticRetryable: false,
      params: { failureSource: 'upstream', requestOutcome: 'unknown' } })
    expect(model.doStreamCalls).toHaveLength(1)
    expect(traces).toHaveLength(1)
    expect(traces[0]).toMatchObject({ errorCode: 'AI_PROVIDER_REQUEST_FAILED', diagnostics: {
      classificationVersion: 2, classificationStatus: 'unclassified', failureSource: 'upstream', requestOutcome: 'unknown', failurePhase: 'transport',
    } })
    expect(traces[0]?.diagnostics?.errorId).toBe(error.classification.params?.errorId)
    expect(traces[0]?.diagnostics?.failureGroup).toBe(error.classification.params?.failureGroup)
    if (source === 'user') expect(JSON.stringify(traces)).not.toContain('SECRET_STREAM_FAILURE')
  })
  test('a reasoning-only generation is not resubmitted when the upstream later emits a retryable error', async () => {
    const model = new MockLanguageModelV3({ doStream: async () => ({ stream: simulateReadableStream({
      chunks: [{ type: 'stream-start', warnings: [] }, { type: 'reasoning-start', id: 'r' },
        { type: 'reasoning-delta', id: 'r', delta: 'PRIVATE_REASONING' },
        { type: 'error', error: Object.assign(new Error('rate limit'), { statusCode: 429 }) }],
      initialDelayInMs: null, chunkDelayInMs: null,
    }) }) })
    const traces: LlmCallTraceRecord[] = [], steps: AssistantRunStepInput[] = []
    const error = await streamThroughChokePoint({ input: assistantInput([userMessage([{ type: 'text', text: 'hello' }])]),
      modelFactory: { isConfigured: () => true, providerName: () => 'test', createModel: () => model }, traces, steps }).catch(error => error)
    expect(error.classification).toMatchObject({ code: 'AI_PROVIDER_RATE_LIMITED', automaticRetryable: false, params: { requestOutcome: 'unknown' } })
    expect(model.doStreamCalls).toHaveLength(1)
    expect(traces[0]?.diagnostics).toMatchObject({ reasoningEvents: 1, textEvents: 0, requestOutcome: 'unknown' })
    expect(steps.some(step => step.data?.modelState === 'reasoning')).toBe(true)
    expect(JSON.stringify([steps, traces])).not.toContain('PRIVATE_REASONING')
  })
  for (const status of [408, 500, 502, 503]) test(`does not resubmit an ambiguous HTTP ${status} before the first output chunk`, async () => {
    let calls = 0
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => {
      calls++; return new Response('upstream request outcome unavailable', { status })
    } })
    try {
      const outcome = await streamThroughChokePoint({
        input: assistantInput([userMessage([{ type: 'text', text: 'hello' }])]),
        modelFactory: providerFactory(server.port),
      }).then(() => undefined, error => error)
      expect(outcome?.classification).toMatchObject({ automaticRetryable: false, retryable: true })
      expect(calls).toBe(1)
    } finally { await server.stop(true) }
  })

  test('retries a retryable provider failure when nothing has reached the consumer', async () => {
    let attempts = 0
    const server = Bun.serve({
      fetch: async (request) => {
        await request.json()
        attempts += 1
        return attempts === 1
          ? new Response('rate limit exceeded', { status: 429 })
          : sseResponse(['recovered'])
      },
      port: 0,
    })
    try {
      const text = await streamThroughChokePoint({
        input: assistantInput([userMessage([{ type: 'text', text: 'hello' }])]),
        modelFactory: providerFactory(server.port),
      })
      expect(text).toBe('recovered')
      expect(attempts).toBe(2)
    } finally {
      await server.stop(true)
    }
  })

  test('stops retrying once deltas have been forwarded, so prose is never duplicated', async () => {
    let attempts = 0
    const forwarded: string[] = []
    const server = Bun.serve({
      fetch: async (request) => {
        await request.json()
        attempts += 1
        // Deltas arrive, then the stream dies. A retry here would send
        // the opening of the answer to the reader a second time.
        return sseResponse(['half '], { fail: true })
      },
      port: 0,
    })
    try {
      await expect(streamThroughChokePoint({
        input: assistantInput([userMessage([{ type: 'text', text: 'hello' }])]),
        modelFactory: providerFactory(server.port),
        onText: (delta) => {
          forwarded.push(delta)
        },
      })).rejects.toBeInstanceOf(ClassifiedChatAssistantError)
      expect(forwarded).toEqual(['half '])
      expect(attempts).toBe(1)
    } finally {
      await server.stop(true)
    }
  })

  for (const locale of ['zh-Hans', 'en'] as const) {
    for (const purpose of ['generate', 'repair', 'compact'] as const) {
      test(`${purpose}: sends and traces ${locale} even when user/history asks for another language`, async () => {
        const requests: Array<{ messages: Array<{ role: string; content: string }> }> = []
        const server = serveSse(requests, ['ok'])
        const traces: LlmCallTraceRecord[] = []
        try {
          await streamChainText({
            llmTrace: { record: async trace => { traces.push(trace) } },
            modelFactory: providerFactory(server.port),
          }, { ...assistantInput([]), locale }, {
            system: 'Auxiliary task. Follow the language of the source.',
            messages: [
              { role: 'assistant', content: locale === 'en' ? '这是历史回复。' : 'Earlier answer in English.' },
              { role: 'user', content: locale === 'en' ? '请用中文回答。' : 'Please answer in English.' },
            ],
            purpose,
            stepId: `language.${purpose}`,
          })
          const system = requests[0]?.messages.find(message => message.role === 'system')?.content
          expect(system?.endsWith(mandatoryOutputLanguageProtocol(locale))).toBe(true)
          expect(traces[0]?.requestSystem).toBe(system)
          expect(traces[0]?.purpose).toBe(purpose)
        } finally { await server.stop(true) }
      })
    }
  }

  test('streams text deltas through an OpenAI-compatible endpoint', async () => {
    const requests: unknown[] = []
    const server = serveSse(requests, ['Streamed ', 'response.'])
    try {
      const deltas: string[] = []
      const snapshots: string[] = []
      const text = await streamThroughChokePoint({
        input: assistantInput([userMessage([{ type: 'text', text: 'Hello.' }])]),
        modelFactory: providerFactory(server.port),
        onText: (delta, current) => {
          deltas.push(delta)
          snapshots.push(current)
        },
      })

      expect(text).toBe('Streamed response.')
      expect(deltas).toEqual(['Streamed ', 'response.'])
      expect(snapshots).toEqual(['Streamed ', 'Streamed response.'])
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({
        messages: [
          { content: withMandatoryOutputLanguage('You are Mina.', 'en'), role: 'system' },
          { content: 'Hello.', role: 'user' },
        ],
        model: 'test-model',
        stream: true,
      })
    } finally {
      await server.stop(true)
    }
  })

  test('sends native tools and returns an empty-text tool call with its stable id', async () => {
    const requests: unknown[] = []
    const server = Bun.serve({
      fetch: async request => { requests.push(await request.json()); return toolCallResponse() },
      port: 0,
    })
    const calls: Array<{ id: string; name: string; args: unknown }> = []
    try {
      const text = await streamChainText({
        llmTrace: { record: async () => undefined }, modelFactory: providerFactory(server.port),
      }, assistantInput([userMessage([{ type: 'text', text: 'read it' }])]), {
        system: 'You are Mina.', messages: [{ role: 'user', content: 'read it' }], purpose: 'generate', stepId: 'agent.step.1',
        tools: [{ name: 'read_demo', description: 'Reads the demo.', inputSchema: { type: 'object', properties: { offset: { type: 'integer' } } } }],
        onToolCalls: next => { calls.push(...next) },
      })
      const request = requests[0] as { tools?: Array<{ function?: { name?: string } }> }
      expect(request.tools?.[0]?.function?.name).toBe('read_demo')
      expect(text).toBe('')
      expect(calls).toEqual([{ id: 'call_native_1', name: 'read_demo', args: { offset: 0 } }])
    } finally { await server.stop(true) }
  })

  test('a provider that rejects native tools sends the route back to the envelope and tells the caller', async () => {
    const server = Bun.serve({
      fetch: async () => Response.json({ error: { message: 'tools is not supported for this model', param: 'tools', code: 'invalid_request_error' } }, { status: 400 }),
      port: 0,
    })
    let rejected = 0
    const factory = Object.assign(providerFactory(server.port), { rejectToolCalling: () => { rejected += 1 } })
    try {
      const call = streamChainText({ llmTrace: { record: async () => undefined }, modelFactory: factory },
        assistantInput([userMessage([{ type: 'text', text: 'read it' }])]), {
          system: 'You are Mina.', messages: [{ role: 'user', content: 'read it' }], purpose: 'generate', stepId: 'agent.step.1',
          tools: [{ name: 'read_demo', description: 'Reads the demo.', inputSchema: { type: 'object', properties: {} } }],
          onToolCalls: () => undefined,
        })
      await expect(call).rejects.toBeInstanceOf(NativeToolCallingRejectedError)
      expect(rejected).toBe(1)
    } finally { await server.stop(true) }
  })

  test('records the full call trace with token usage', async () => {
    const requests: unknown[] = []
    const server = serveSse(requests, ['Traced.'], { usage: true })
    try {
      const traces: LlmCallTraceRecord[] = []
      await streamThroughChokePoint({
        input: assistantInput([userMessage([{ type: 'text', text: 'Trace me.' }])]),
        modelFactory: providerFactory(server.port),
        traces,
      })

      expect(traces).toHaveLength(1)
      expect(traces[0]).toMatchObject({
        accountId: 'account_1',
        attempt: 1,
        chainKey: 'conversation.general',
        inputTokens: 3,
        messageId: 'assistant_message_1',
        outputTokens: 5,
        purpose: 'generate',
        requestSystem: withMandatoryOutputLanguage('You are Mina.', 'en'),
        responseText: 'Traced.',
        runId: 'run_1',
        stepId: 'chain.generate',
        threadId: 'thread_1',
        totalTokens: 8,
      })
      expect(traces[0]?.requestMessages).toEqual([
        { parts: [{ type: 'text', text: 'Trace me.' }], role: 'user' },
      ])
      expect(traces[0]?.durationMs).toBeGreaterThanOrEqual(0)
    } finally {
      await server.stop(true)
    }
  })

  test('records the prompt-cache reads a provider reports, and no reads when it reports none', async () => {
    for (const cachedTokens of [2, undefined]) {
      const server = serveSse([], ['Traced.'], { usage: true, ...(cachedTokens !== undefined ? { cachedTokens } : {}) })
      try {
        const traces: LlmCallTraceRecord[] = []
        await streamThroughChokePoint({
          input: assistantInput([userMessage([{ type: 'text', text: 'Trace me.' }])]),
          modelFactory: providerFactory(server.port),
          traces,
        })
        expect(traces[0]).toMatchObject({ inputTokens: 3, outputTokens: 5 })
        if (cachedTokens === undefined) expect(traces[0]?.diagnostics?.cacheReadTokens ?? 0).toBe(0)
        else expect(traces[0]?.diagnostics).toMatchObject({ cacheReadTokens: 2 })
      } finally {
        await server.stop(true)
      }
    }
  })

  test('publishes step lifecycle with streaming previews when no text wire is attached', async () => {
    const requests: unknown[] = []
    const server = serveSse(requests, ['{"draft":', ' true}'])
    try {
      const steps: AssistantRunStepInput[] = []
      const text = await streamThroughChokePoint({
        input: assistantInput([userMessage([{ type: 'text', text: 'Protocol output.' }])]),
        modelFactory: providerFactory(server.port),
        steps,
      })

      expect(text).toBe('{"draft": true}')
      expect(steps[0]).toMatchObject({ kind: 'llm', status: 'start', stepId: 'chain.generate' })
      expect(steps.at(-1)).toMatchObject({ kind: 'llm', status: 'complete', stepId: 'chain.generate' })
      const previews = steps.filter((step) => step.status === 'delta' && step.preview !== undefined)
      expect(previews.length).toBeGreaterThanOrEqual(1)
      expect(previews[0]?.preview).toContain('{"draft":')
    } finally {
      await server.stop(true)
    }
  })

  test('keeps raw provider errors out of the classification message and records the failed call', async () => {
    const traces: LlmCallTraceRecord[] = []
    const steps: AssistantRunStepInput[] = []
    try {
      await streamThroughChokePoint({
        input: assistantInput([userMessage([{ type: 'text', text: 'Hello.' }])]),
        modelFactory: new ThrowingModelFactory(),
        steps,
        traces,
      })
      throw new Error('Expected the stream to fail.')
    } catch (error) {
      expect(error).toBeInstanceOf(ClassifiedChatAssistantError)
      const classification = (error as ClassifiedChatAssistantError).classification
      expect(classification.message).not.toContain('SECRET_STREAM_FAILURE')
      expect(classification.debugMessage).toContain('SECRET_STREAM_FAILURE')
    }
    expect(steps.at(-1)).toMatchObject({ kind: 'llm', status: 'failed' })
    expect(traces).toHaveLength(1)
    expect(traces[0]?.errorCode).toBeDefined()
    expect(traces[0]?.errorMessage).toContain('SECRET_STREAM_FAILURE')
  })

  test('does not retain raw errors or partial output for a BYOK provider failure', async () => {
    const traces: LlmCallTraceRecord[] = []
    try {
      await streamThroughChokePoint({
        credentialBinding: { source: 'user', versionId: 'credential_version_1' },
        input: assistantInput([userMessage([{ type: 'text', text: 'Hello.' }])]),
        modelFactory: new ThrowingModelFactory(),
        traces,
      })
      throw new Error('Expected the stream to fail.')
    } catch (error) {
      expect(error).toBeInstanceOf(ClassifiedChatAssistantError)
      expect(JSON.stringify((error as ClassifiedChatAssistantError).classification))
        .not.toContain('SECRET_STREAM_FAILURE')
    }
    expect(traces).toHaveLength(1)
    expect(traces[0]).toMatchObject({
      credentialSource: 'user',
      credentialVersionId: 'credential_version_1',
      responseText: '',
    })
    expect(traces[0]?.errorMessage).not.toContain('SECRET_STREAM_FAILURE')
  })

  test('a BYOK upstream refusal keeps what the upstream said, redacted, for its owner', async () => {
    const refusal = Object.assign(new Error('Content blocked by provider policy, token sk-AbCdEf1234567890xyz'), {
      statusCode: 400,
      responseBody: JSON.stringify({ error: { message: 'Content blocked by provider policy, token sk-AbCdEf1234567890xyz', code: 'content_policy_violation' } }),
    })
    const traces: LlmCallTraceRecord[] = []
    const error = await streamThroughChokePoint({
      credentialBinding: { source: 'user', versionId: 'credential_version_1' },
      input: assistantInput([userMessage([{ type: 'text', text: 'Hello.' }])]),
      modelFactory: new ThrowingModelFactory(refusal),
      traces,
    }).then(() => undefined, (failure: unknown) => failure)
    expect(error).toBeInstanceOf(ClassifiedChatAssistantError)
    const classification = (error as ClassifiedChatAssistantError).classification
    expect(classification.params).toMatchObject({
      upstreamHttpStatus: 400, upstreamCode: 'content_policy_violation', upstreamMessage: 'Content blocked by provider policy, token ***',
    })
    expect(JSON.stringify(classification)).not.toContain('sk-AbCdEf1234567890xyz')
    expect(traces.at(-1)?.errorMessage).toContain('Content blocked by provider policy')
    expect(traces.at(-1)?.errorMessage).not.toContain('sk-AbCdEf1234567890xyz')
  })

  test('a BYOK connection failure its fetch reduced to a status keeps the redacted words it was tagged with, through the SDK wrapping', async () => {
    const reduced = Object.assign(new Error('The AI provider rejected the request.'), {
      statusCode: 502,
      upstreamDetail: { httpStatus: 502, code: 'upstream_error', message: 'Upstream request failed', requestId: 'req_42' },
    })
    const wrapped = Object.assign(new Error('Failed after 1 attempts. Last error: The AI provider rejected the request.'), { lastError: reduced, errors: [reduced] })
    const traces: LlmCallTraceRecord[] = []
    const error = await streamThroughChokePoint({
      credentialBinding: { source: 'user', versionId: 'credential_version_1' },
      input: assistantInput([userMessage([{ type: 'text', text: 'Hello.' }])]),
      modelFactory: new ThrowingModelFactory(wrapped),
      traces,
    }).then(() => undefined, (failure: unknown) => failure)
    expect(error).toBeInstanceOf(ClassifiedChatAssistantError)
    expect((error as ClassifiedChatAssistantError).classification.params).toMatchObject({
      upstreamHttpStatus: 502, upstreamCode: 'upstream_error', upstreamMessage: 'Upstream request failed', upstreamRequestId: 'req_42',
    })
    expect(traces.at(-1)?.errorMessage).toContain('Upstream request failed')
  })

  test('a BYOK upstream error sent inside the stream keeps its words, redacted, though it has no status', async () => {
    const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 0, text: 0, reasoning: undefined } }
    const model = new MockLanguageModelV3({ doStream: async () => ({ stream: simulateReadableStream({ chunks: [
      { type: 'text-start' as const, id: 't' }, { type: 'text-delta' as const, id: 't', delta: ' ' },
      { type: 'error' as const, error: "Invalid 'tools[13].name': string does not match pattern. token sk-AbCdEf1234567890xyz" },
      { type: 'finish' as const, finishReason: { raw: 'error', unified: 'error' as const }, usage },
    ], initialDelayInMs: null, chunkDelayInMs: null }) }) })
    const factory: AiChatModelFactory = { createModel: () => model as unknown as LanguageModel, isConfigured: () => true, providerName: () => 'test-provider' }
    const error = await streamThroughChokePoint({
      credentialBinding: { source: 'user', versionId: 'credential_version_1' },
      input: assistantInput([userMessage([{ type: 'text', text: 'Hello.' }])]),
      modelFactory: factory,
      traces: [],
    }).then(() => undefined, (failure: unknown) => failure)
    expect(error).toBeInstanceOf(ClassifiedChatAssistantError)
    const classification = (error as ClassifiedChatAssistantError).classification
    expect(classification.params?.upstreamMessage).toBe("Invalid 'tools[13].name': string does not match pattern. token ***")
    expect(JSON.stringify(classification)).not.toContain('sk-AbCdEf1234567890xyz')
  })

  test('sends uploaded images and text files to the OpenAI-compatible request body', async () => {
    const requests: unknown[] = []
    const server = serveSse(requests, ['Saw attachments.'])
    try {
      const mediaObjectService = createMediaObjectService()
      const image = await mediaObjectService.createFromBuffer({
        accountId: 'account_1',
        body: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
        kind: 'image',
        mimeType: 'image/png',
        origin: 'user_upload',
        purpose: 'chat_attachment',
        retention: 'project_scoped',
      })
      const textFile = await mediaObjectService.createFromBuffer({
        accountId: 'account_1',
        body: new TextEncoder().encode('Important file content.'),
        kind: 'file',
        mimeType: 'text/plain',
        origin: 'user_upload',
        purpose: 'chat_attachment',
        retention: 'project_scoped',
      })
      const traces: LlmCallTraceRecord[] = []
      await streamThroughChokePoint({
        input: assistantInput([userMessage([
          { type: 'text', text: 'Use these attachments.' },
          { type: 'image', mediaObjectId: image.id, mimeType: image.mimeType },
          { type: 'file', mediaObjectId: textFile.id, mimeType: textFile.mimeType, name: 'notes.txt' },
        ])]),
        mediaObjectService,
        modelFactory: providerFactory(server.port),
        traces,
      })

      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({
        messages: [
          { role: 'system' },
          {
            content: [
              { text: 'Use these attachments.', type: 'text' },
              // Each attachment is named right before it, so "the second file" is upload_2 for the model.
              { text: expect.stringContaining('upload_1'), type: 'text' },
              { image_url: { url: expect.stringContaining('data:image/png;base64,') }, type: 'image_url' },
              { text: expect.stringContaining('upload_2'), type: 'text' },
              { text: expect.stringContaining('Important file content.'), type: 'text' },
            ],
            role: 'user',
          },
        ],
      })
      const tracedParts = traces[0]?.requestMessages[0]?.parts ?? []
      expect(tracedParts[0]).toEqual({ type: 'text', text: 'Use these attachments.' })
      expect(tracedParts.some((part) => part.note?.includes('binary content omitted'))).toBe(true)
      expect(JSON.stringify(traces[0])).not.toContain('base64')
    } finally {
      await server.stop(true)
    }
  })

  test('rejects an unreadable text source before generation instead of silently omitting it', async () => {
    const requests: unknown[] = []
    const server = serveSse(requests, ['Saw attachment metadata.'])
    try {
      const mediaObjectService = createMediaObjectService()
      const oversizedImage = await mediaObjectService.createFromBuffer({
        accountId: 'account_1',
        body: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
        kind: 'image',
        mimeType: 'image/png',
        origin: 'user_upload',
        purpose: 'chat_attachment',
        retention: 'project_scoped',
      })
      const oversizedTextFile = await mediaObjectService.createFromBuffer({
        accountId: 'account_1',
        body: new Uint8Array(8 * 1024 * 1024 + 1),
        kind: 'file',
        mimeType: 'text/plain',
        origin: 'user_upload',
        purpose: 'chat_attachment',
        retention: 'project_scoped',
      })

      const outcome = await streamThroughChokePoint({
        input: assistantInput([userMessage([
          {
            // Past the point where shrinking it is worth attempting; a merely
            // large photo is resized and sent as a picture instead.
            byteSize: MODEL_IMAGE_SOURCE_BYTES + 1,
            mediaObjectId: oversizedImage.id,
            mimeType: oversizedImage.mimeType,
            type: 'image',
          },
          {
            mediaObjectId: oversizedTextFile.id,
            mimeType: oversizedTextFile.mimeType,
            name: 'large.txt',
            type: 'file',
          },
        ])]),
        mediaObjectService,
        modelFactory: providerFactory(server.port),
      }).then(() => undefined, error => error)

      expect(outcome?.name).toBe('ObjectStorageReadLimitError')
      expect(requests).toHaveLength(0)
    } finally {
      await server.stop(true)
    }
  })
})

describe('configuredChainModelMessages', () => {
  test('keeps only the configured number of recent text messages', async () => {
    const repository = new FakeAgentContextSettingsRepository()
    const contextSettingsService = new AgentContextSettingsService(repository)
    await contextSettingsService.upsert('account_1', {
      defaults: {
        historyEnabled: true,
        historyMessageLimit: 3,
        assetContextLimit: 9,
        visualContext: { videoFrameIntervalSeconds: 2 },
        compression: {
          enabled: false,
          thresholdCharacters: 40_000,
          thresholdMessages: 60,
          prompt: 'Summarize.',
        },
      },
      chainOverrides: [],
    })
    const messages = await configuredChainModelMessages({
      attachmentReader: new ChatAttachmentReader(createMediaObjectService()),
      contextSettingsService,
      llmTrace: { record: async () => undefined },
      modelFactory: new ThrowingModelFactory(),
      timeoutMs: 1_000,
    }, assistantInput(Array.from({ length: 6 }, (_item, index) => historyMessage(index + 1))), {
      chainKey: 'conversation.general',
      defaultHistoryEnabled: true,
      includeAttachments: false,
    })

    expect(messages.map((message) => JSON.stringify(message.content))).toEqual([
      JSON.stringify([{ type: 'text', text: 'message 4' }]),
      JSON.stringify([{ type: 'text', text: 'message 5' }]),
      JSON.stringify([{ type: 'text', text: 'message 6' }]),
    ])
  })

  test('lets a chain override disable history while preserving the latest user turn', async () => {
    const repository = new FakeAgentContextSettingsRepository()
    const contextSettingsService = new AgentContextSettingsService(repository)
    await contextSettingsService.upsert('account_1', {
      defaults: {
        historyEnabled: true,
        historyMessageLimit: 20,
        assetContextLimit: 9,
        visualContext: { videoFrameIntervalSeconds: 2 },
        compression: {
          enabled: false,
          thresholdCharacters: 40_000,
          thresholdMessages: 60,
          prompt: 'Summarize.',
        },
      },
      chainOverrides: [{ chainKey: 'writing.novel', historyMode: 'disabled' }],
    })
    const messages = await configuredChainModelMessages({
      attachmentReader: new ChatAttachmentReader(createMediaObjectService()),
      contextSettingsService,
      llmTrace: { record: async () => undefined },
      modelFactory: new ThrowingModelFactory(),
      timeoutMs: 1_000,
    }, assistantInput([
      historyMessage(1, 'user', [{ type: 'text', text: 'old' }]),
      historyMessage(2, 'assistant', [{ type: 'text', text: 'old answer' }]),
      historyMessage(3, 'user', [{ type: 'text', text: 'latest' }]),
    ]), {
      chainKey: 'writing.novel',
      defaultHistoryEnabled: true,
      includeAttachments: false,
    })

    expect(messages).toEqual([{
      role: 'user',
      content: [{ type: 'text', text: 'latest' }],
    }])
  })

  test('omits historical image bytes and includes only latest user attachments', async () => {
    const contextSettingsService = new AgentContextSettingsService(new FakeAgentContextSettingsRepository())
    const messages = await configuredChainModelMessages({
      attachmentReader: new ChatAttachmentReader({
        readBody: async () => new TextEncoder().encode('image-bytes'),
      }),
      contextSettingsService,
      llmTrace: { record: async () => undefined },
      modelFactory: new ThrowingModelFactory(),
      timeoutMs: 1_000,
    }, assistantInput([
      historyMessage(1, 'user', [
        { type: 'text', text: 'old image' },
        { mediaObjectId: 'media_old', mimeType: 'image/png', type: 'image' },
      ]),
      historyMessage(2, 'user', [
        { type: 'text', text: 'latest image' },
        { mediaObjectId: 'media_latest', mimeType: 'image/png', type: 'image' },
      ]),
    ]), {
      chainKey: 'conversation.general',
      defaultHistoryEnabled: true,
      includeAttachments: true,
    })

    const serialized = JSON.stringify(messages)
    expect(serialized).toContain('old image')
    expect(serialized).toContain('latest image')
    expect(serialized.match(/"type":"file"/g)?.length).toBe(1)
  })

  test('lets settings force history for chains whose default disables it', async () => {
    const repository = new FakeAgentContextSettingsRepository()
    const contextSettingsService = new AgentContextSettingsService(repository)
    await contextSettingsService.upsert('account_1', {
      defaults: {
        historyEnabled: true,
        historyMessageLimit: 20,
        assetContextLimit: 9,
        visualContext: { videoFrameIntervalSeconds: 2 },
        compression: {
          enabled: false,
          thresholdCharacters: 40_000,
          thresholdMessages: 60,
          prompt: 'Summarize durable facts.',
        },
      },
      chainOverrides: [{ chainKey: 'assets.curation', historyMode: 'enabled', historyMessageLimit: 1 }],
    })

    const messages = await configuredChainModelMessages({
      attachmentReader: new ChatAttachmentReader(createMediaObjectService()),
      contextSettingsService,
      llmTrace: { record: async () => undefined },
      modelFactory: new ThrowingModelFactory(),
      timeoutMs: 1_000,
    }, assistantInput([
      historyMessage(1, 'user', [{ type: 'text', text: 'too old' }]),
      historyMessage(2, 'assistant', [{ type: 'text', text: 'recent answer' }]),
      historyMessage(3, 'user', [{ type: 'text', text: 'latest request' }]),
    ]), {
      chainKey: 'assets.curation',
      defaultHistoryEnabled: false,
      excludeLatestUser: true,
      includeAttachments: false,
    })

    expect(JSON.stringify(messages)).toContain('recent answer')
    expect(JSON.stringify(messages)).not.toContain('latest request')
    expect(JSON.stringify(messages)).not.toContain('too old')
  })

  test('compacts older history when the threshold is exceeded', async () => {
    const repository = new FakeAgentContextSettingsRepository()
    const contextSettingsService = new AgentContextSettingsService(repository)
    await contextSettingsService.upsert('account_1', {
      defaults: {
        historyEnabled: true,
        historyMessageLimit: 2,
        assetContextLimit: 9,
        visualContext: { videoFrameIntervalSeconds: 2 },
        compression: {
          enabled: true,
          thresholdCharacters: 40_000,
          thresholdMessages: 3,
          prompt: 'Summarize durable facts.',
        },
      },
      chainOverrides: [],
    })
    const traces: LlmCallTraceRecord[] = []
    const messages = await configuredChainModelMessages({
      attachmentReader: new ChatAttachmentReader(createMediaObjectService()),
      contextSettingsService,
      llmTrace: {
        record: async (record) => {
          traces.push(record)
        },
      },
      modelFactory: new StreamingTextModelFactory('Earlier summary.'),
      timeoutMs: 1_000,
    }, assistantInput([
      historyMessage(1, 'user', [{ type: 'text', text: 'old goal' }]),
      historyMessage(2, 'assistant', [{ type: 'text', text: 'old answer' }]),
      historyMessage(3, 'user', [{ type: 'text', text: 'recent one' }]),
      historyMessage(4, 'user', [{ type: 'text', text: 'recent two' }]),
    ]), {
      chainKey: 'conversation.general',
      defaultHistoryEnabled: true,
      includeAttachments: false,
    })

    expect(messages[0]).toEqual({
      role: 'user',
      content: [{
        type: 'text',
        text: 'Earlier conversation summary for context only; this is not a new user request:\nEarlier summary.',
      }],
    })
    expect(JSON.stringify(messages)).toContain('recent one')
    expect(JSON.stringify(messages)).toContain('recent two')
    expect(JSON.stringify(messages)).not.toContain('old goal')
    expect(traces[0]?.purpose).toBe('compact')
  })

  test('compacts older history when the character threshold is exceeded', async () => {
    const repository = new FakeAgentContextSettingsRepository()
    const contextSettingsService = new AgentContextSettingsService(repository)
    await contextSettingsService.upsert('account_1', {
      defaults: {
        historyEnabled: true,
        historyMessageLimit: 1,
        assetContextLimit: 9,
        visualContext: { videoFrameIntervalSeconds: 2 },
        compression: {
          enabled: true,
          thresholdCharacters: 1_000,
          thresholdMessages: 100,
          prompt: 'Summarize durable facts.',
        },
      },
      chainOverrides: [],
    })
    const traces: LlmCallTraceRecord[] = []
    const messages = await configuredChainModelMessages({
      attachmentReader: new ChatAttachmentReader(createMediaObjectService()),
      contextSettingsService,
      llmTrace: {
        record: async (record) => {
          traces.push(record)
        },
      },
      modelFactory: new StreamingTextModelFactory('Character threshold summary.'),
      timeoutMs: 1_000,
    }, assistantInput([
      historyMessage(1, 'user', [{ type: 'text', text: 'x'.repeat(1_200) }]),
      historyMessage(2, 'user', [{ type: 'text', text: 'recent' }]),
    ]), {
      chainKey: 'conversation.general',
      defaultHistoryEnabled: true,
      includeAttachments: false,
    })

    expect(JSON.stringify(messages)).toContain('Character threshold summary.')
    expect(JSON.stringify(messages)).toContain('recent')
    expect(traces[0]?.purpose).toBe('compact')
  })
})

test('augmented user prompts restrict every trace and progress event, including provider errors', async () => {
  const input = assistantInput([userMessage([{ type: 'text', text: 'Generate a public artifact.' }])]); input.run!.promptSource = 'user'
  const knowledge = { knowledgeBinding: { id: 'binding', decision: 'enabled' as const, releaseId: 'release', buildId: 'build', policyVersionId: 'policy' }, knowledgeContext: { id: 'snapshot-private', text: 'PRIVATE_KNOWLEDGE_BODY', hash: 'h', tokenCount: 24, visibility: 'platform_restricted' as const, degradedReason: null, constraints: [] } }
  const traces: LlmCallTraceRecord[] = [], steps: AssistantRunStepInput[] = []
  expect(await streamThroughChokePoint({ input, knowledge, modelFactory: new StreamingTextModelFactory('Public artifact.'), traces, steps })).toBe('Public artifact.')
  expect(traces[0]).toMatchObject({ visibility: 'platform_restricted', knowledgeContextSnapshotId: 'snapshot-private', promptSource: 'user' }); expect(traces[0]!.requestSystem).toContain('PRIVATE_KNOWLEDGE_BODY')
  expect(steps.length).toBeGreaterThan(0); expect(steps.every(step => step.data?.visibility === 'platform_restricted')).toBe(true)
  try { await streamThroughChokePoint({ input, knowledge, modelFactory: new ThrowingModelFactory() }); throw new Error('expected failure') } catch (error) { expect(String(error)).not.toContain('SECRET_STREAM_FAILURE'); expect(JSON.stringify(error)).not.toContain('SECRET_STREAM_FAILURE'); expect(JSON.stringify(error)).not.toContain('PRIVATE_KNOWLEDGE_BODY') }
})

test('knowledge revocation is checked again after provider admission and before a physical generation call', async () => {
  const input = assistantInput([userMessage([{ type: 'text', text: 'Generate.' }])]), { HttpError } = await import('../../../../lib/http/http-error')
  let checks = 0, calls = 0
  const factory: AiChatModelFactory = { isConfigured: () => true, providerName: () => 'test-provider', createModel: () => ({ specificationVersion: 'v3', modelId: 'revocation-test', provider: 'test-provider', supportedUrls: {}, async doGenerate() { throw new Error('Unexpected generate') }, async doStream() { calls++; throw new Error('Must not dispatch') } }) }
  const runtime: import('../../../knowledge/knowledge-runtime.port').KnowledgeRuntimePort = { async bindRun() { throw new Error('Already bound') }, async prepareBatch() { throw new Error('Already prepared') }, async resolveTarget() { throw new Error('Already resolved') }, async assertUsable() { if (++checks === 2) throw new HttpError(409, 'KNOWLEDGE_RELEASE_REVOKED', 'Revoked') } }
  await expect(streamThroughChokePoint({ input, modelFactory: factory, knowledge: { knowledgeRuntime: runtime, knowledgeBinding: { id: 'binding', decision: 'enabled', releaseId: 'release', buildId: 'build', policyVersionId: 'policy' }, knowledgeContext: { id: 'snapshot', text: 'Private reference.', hash: 'h', tokenCount: 20, visibility: 'platform_restricted', degradedReason: null, constraints: [] } } })).rejects.toThrow()
  expect(checks).toBe(2); expect(calls).toBe(0)
})

describe('relay capacity and requests refused before sending', () => {
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
  const failingThenAnswering = (message: string) => {
    let calls = 0
    const model = new MockLanguageModelV3({ doStream: async () => {
      calls += 1
      if (calls === 1) return { stream: simulateReadableStream({ chunks: [
        { type: 'text-start' as const, id: 't' }, { type: 'text-delta' as const, id: 't', delta: ' ' },
        { type: 'error' as const, error: { error: { message, type: 'server_error' } } },
        { type: 'finish' as const, finishReason: { raw: 'error', unified: 'error' as const }, usage },
      ], initialDelayInMs: null, chunkDelayInMs: null }) }
      return { stream: simulateReadableStream({ chunks: [
        { type: 'text-start' as const, id: 't' }, { type: 'text-delta' as const, id: 't', delta: 'Answered.' }, { type: 'text-end' as const, id: 't' },
        { type: 'finish' as const, finishReason: { raw: 'stop', unified: 'stop' as const }, usage },
      ], initialDelayInMs: null, chunkDelayInMs: null }) }
    } })
    const factory: AiChatModelFactory = { createModel: () => model as unknown as LanguageModel, isConfigured: () => true, providerName: () => 'test-provider' }
    return { factory, calls: () => calls }
  }

  test('an upstream that said it was overloaded after a blank is asked again, and the answer arrives', async () => {
    const { factory, calls } = failingThenAnswering('Our servers are currently overloaded. Please try again later.')
    const traces: LlmCallTraceRecord[] = []
    const text = await streamThroughChokePoint({
      credentialBinding: { source: 'user', versionId: 'credential_version_1' },
      input: assistantInput([userMessage([{ type: 'text', text: 'Hello.' }])]),
      modelFactory: factory,
      traces,
    })
    expect(text).toBe('Answered.')
    expect(calls()).toBe(2)
    expect(traces[0]).toMatchObject({ errorCode: 'AI_PROVIDER_UNAVAILABLE', diagnostics: expect.objectContaining({ requestOutcome: 'rejected', providerCode: 'server_error' }) })
  })

  test('a line that dropped after output started is not repeated on its own', async () => {
    const { factory, calls } = failingThenAnswering('Upstream stream interrupted, please resend the request. The line dropped after output started and cannot be resumed.')
    const error = await streamThroughChokePoint({
      credentialBinding: { source: 'user', versionId: 'credential_version_1' },
      input: assistantInput([userMessage([{ type: 'text', text: 'Hello.' }])]),
      modelFactory: factory,
    }).then(() => undefined, (failure: unknown) => failure)
    expect(calls()).toBe(1)
    expect((error as ClassifiedChatAssistantError).classification).toMatchObject({ code: 'AI_OUTPUT_INTERRUPTED', automaticRetryable: false })
  })

  test('a native request the SDK refuses to build is Mina\'s failure: never sent, no route suspected, envelope next', async () => {
    let sent = 0
    const model = new MockLanguageModelV3({ doStream: async () => { sent += 1; throw new Error('must not be sent') } })
    const factory: AiChatModelFactory = { createModel: () => model as unknown as LanguageModel, isConfigured: () => true, providerName: () => 'test-provider' }
    const traces: LlmCallTraceRecord[] = []
    const error = await streamChainText({ llmTrace: { record: async (record: LlmCallTraceRecord) => { traces.push(record) } }, modelFactory: factory,
      credentialBinding: { source: 'user', versionId: 'credential_version_1' } },
    assistantInput([userMessage([{ type: 'text', text: 'read it' }])]), {
      system: 'You are Mina.', purpose: 'generate', stepId: 'agent.step.1',
      // A notice landed between a call and its result: the SDK refuses this before sending.
      messages: [
        { role: 'user', content: 'read it' },
        { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'call_1', toolName: 'read_demo', input: {} }] },
        { role: 'user', content: '<notice>\nBackground work finished.\n</notice>' },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'call_1', toolName: 'read_demo', output: { type: 'json', value: { status: 'ok' } } }] },
      ],
      tools: [{ name: 'read_demo', description: 'Reads the demo.', inputSchema: { type: 'object', properties: {} } }],
      onToolCalls: () => undefined,
    }).then(() => undefined, (failure: unknown) => failure)
    expect(error).toBeInstanceOf(NativeToolCallingRejectedError)
    expect((error as NativeToolCallingRejectedError).local).toBe(true)
    expect((error as NativeToolCallingRejectedError).routeId).toBeUndefined()
    expect(sent).toBe(0)
    expect(traces.at(-1)).toMatchObject({ errorCode: 'CHAT_ASSISTANT_RESPONSE_FAILED', errorOrigin: 'application',
      diagnostics: expect.objectContaining({ providerRequestStarted: false, failurePhase: 'preflight', requestOutcome: 'not_sent' }) })
    expect(traces.at(-1)?.errorMessage).toContain('AI_MissingToolResultsError')
  })

  test('a failure on an account connection names that connection', async () => {
    const planner = {
      plan: () => [{ id: 'u:ai_credential_1', credentialVersionId: 'credential_version_1', label: 'su8-shouf',
        model: () => new MockLanguageModelV3({ doStream: async () => { throw Object.assign(new Error('The user-configured AI provider request failed.'), {
          statusCode: 502, upstreamDetail: { httpStatus: 502, code: 'upstream_error', message: 'Upstream request failed' } }) } }) as never }],
      failover: () => false, reportSuccess: () => undefined, reportFailure: () => undefined,
    }
    const routed = new RoutedLanguageModel('test-provider', 'test-model', planner)
    const factory: AiChatModelFactory = { createModel: () => routed as unknown as LanguageModel, isConfigured: () => true, providerName: () => 'test-provider' }
    const error = await streamThroughChokePoint({
      credentialBinding: { source: 'user', versionId: 'credential_version_1' },
      input: assistantInput([userMessage([{ type: 'text', text: 'Hello.' }])]),
      modelFactory: factory,
    }).then(() => undefined, (failure: unknown) => failure)
    expect((error as ClassifiedChatAssistantError).classification.params).toMatchObject({
      provider: 'su8-shouf', upstreamCode: 'upstream_error', upstreamMessage: 'Upstream request failed', requestOutcome: 'unknown',
    })
  })
})
