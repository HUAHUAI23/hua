import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, {
  createUserMessage,
  type ImageBlock,
  type MessageId,
  type RequestMessage,
  type StreamChunk,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { CloudBillingChangedEvent } from '@hua/entitlement'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  createFakeCloudLlmSetup,
  HUA_CLOUD_LLM_PROVIDER,
  NO_PAID_CALL_RETRY_POLICY,
  parseCloudChatSse,
} from '../src/index.ts'

async function collectChunks(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) {
    chunks.push(chunk)
  }
  return chunks
}

const image: ImageBlock = {
  type: 'image',
  attachment: {
    attachmentId: brandString<ImageBlock['attachment']['attachmentId']>(`sha256:${'a'.repeat(64)}`),
    mediaType: 'image/png',
    bytes: 3,
    width: 1,
    height: 1,
  },
}

function sseOf(...frames: readonly object[]): ReadableStream<Uint8Array> {
  const base = { id: 'call-1', object: 'chat.completion.chunk', created: 1, model: 'hua-chat-v1' }
  const text = frames.map(frame => `data: ${JSON.stringify({ ...base, ...frame })}\n\n`).join('')
  return new Blob([`${text}data: [DONE]\n\n`]).stream()
}

describe('image input', () => {
  it('lets ctx.llm replace images with text before the paid request is sent', async () => {
    const { account, gateway, adapter } = createFakeCloudLlmSetup()
    account.bind({ userId: 'user-1', accountId: 'account-1', environment: 'https://api.hua.example.test' })
    const request = vi.spyOn(account, 'request')
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter([HUA_CLOUD_LLM_PROVIDER], adapter)

    const chunks = await collectChunks(ctx.llm.stream({
      provider: HUA_CLOUD_LLM_PROVIDER,
      model: 'hua-chat-v1',
      messages: [createUserMessage({
        content: [{ type: 'text', text: '看图' }, image],
        source: { kind: 'user' },
      })],
    }))

    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(gateway.reservationCount).toBe(1)
    expect(request.mock.calls[0]?.[1]).toMatchObject({
      name: 'streamChat',
      body: { messages: [{ role: 'user', content: expect.stringMatching(/^看图\n\[image omitted/u) as string }] },
    })
  })

  const unprojected: { role: string; message: RequestMessage }[] = [
    { role: 'user', message: { role: 'user', content: [{ type: 'text', text: '看图' }, image] } },
    {
      role: 'tool',
      message: {
        id: brandString<MessageId>('message-1'),
        role: 'tool',
        toolCallId: brandString<ToolCallId>('call-1'),
        source: { kind: 'tool', callId: brandString<ToolCallId>('call-1') },
        content: [{ type: 'text', text: '截图' }, image],
      },
    },
  ]
  it.each(unprojected)('rejects an unprojected image in a $role message without a call key or a charge', async ({ message }) => {
    const { account, gateway, adapter } = createFakeCloudLlmSetup()
    account.bind({ userId: 'user-1', accountId: 'account-1', environment: 'https://api.hua.example.test' })

    await expect(collectChunks(adapter.stream({
      provider: HUA_CLOUD_LLM_PROVIDER,
      model: 'hua-chat-v1',
      messages: [message],
    }))).rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT' })
    expect(gateway.reservationCount).toBe(0)
    expect(adapter.latestCallKey()).toBeNull()
  })
})

describe('tool-call continuation deltas', () => {
  it.each([
    { label: 'an empty id', id: '', fn: {} },
    { label: 'an empty name', fn: { name: '' } },
    { label: 'a null name', fn: { name: null } },
    { label: 'a null id', id: null, fn: {} },
  ])('keeps the first id and name when a continuation has $label', async ({ id, fn }) => {
    const toolFrame = (call: object) => ({
      choices: [{ index: 0, finish_reason: null, delta: { tool_calls: [{ index: 0, ...call }] } }],
    })
    const chunks = await collectChunks(parseCloudChatSse(sseOf(
      toolFrame({ id: 'call_canvas_1', type: 'function', function: { name: 'canvas_read', arguments: '{"canvas' } }),
      toolFrame({ ...(id === undefined ? {} : { id }), function: { ...fn, arguments: 'Id":"c-1"}' } }),
      { choices: [{ index: 0, finish_reason: 'tool_calls', delta: {} }] },
    ), undefined))

    expect(chunks).toContainEqual({
      type: 'tool-call-delta', index: 0, id: 'call_canvas_1', argumentsDelta: 'Id":"c-1"}',
    })
    expect(chunks.at(-2)).toEqual({
      type: 'block-end',
      index: 0,
      block: { type: 'tool-call', id: 'call_canvas_1', name: 'canvas_read', arguments: '{"canvasId":"c-1"}' },
    })
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'tool-calls' } })
  })
})

describe('@hua/llm-cloud contract and FakeCloudChatGateway', () => {
  it('disables outer paid-call retries, advertises catalog models and parses split-packet SSE with tool-call deltas and usage', async () => {
    const billingEvents: CloudBillingChangedEvent[] = []
    const { account, gateway, adapter } = createFakeCloudLlmSetup({
      models: [{ id: 'hua-chat-v1', name: 'Hua Chat v1', contextWindow: 64_000 }],
      onBillingChanged: event => { billingEvents.push(event) },
    })
    account.bind({ userId: 'user-1', accountId: 'account-1', environment: 'https://api.hua.example.test' })

    expect(adapter.providerRetryPolicy(HUA_CLOUD_LLM_PROVIDER)).toEqual(NO_PAID_CALL_RETRY_POLICY)
    expect(adapter.providerRetryPolicy(HUA_CLOUD_LLM_PROVIDER)).toMatchObject({ mode: 'normal', maxRetries: 0 })

    const models = await adapter.listModels(HUA_CLOUD_LLM_PROVIDER)
    expect(models).toEqual([{
      provider: 'hua-cloud',
      id: 'hua-chat-v1',
      name: 'Hua Chat v1',
      inputModalities: ['text'],
    }])

    gateway.scenario = {
      kind: 'succeeded',
      textPackets: ['先查询', '画布状态。'],
      toolCall: {
        id: 'call_canvas_1',
        name: 'canvas_read',
        argumentPackets: ['{"canvas', 'Id":"c-1"}'],
      },
      inputTokens: 20,
      cachedTokens: 5,
      outputTokens: 8,
      splitEveryBytes: 17,
    }

    const prepared = await adapter.prepareCall(HUA_CLOUD_LLM_PROVIDER, 'hua-chat-v1')
    expect(prepared.model.context?.contextWindow).toBe(64_000)

    const chunks = await collectChunks(prepared.stream({
      provider: HUA_CLOUD_LLM_PROVIDER,
      model: 'hua-chat-v1',
      messages: [{ role: 'user', content: [{ type: 'text', text: '帮我看一下画布' }] }],
      tools: [{ name: 'canvas_read', description: 'Read canvas', parameters: { type: 'object' } }],
    }))

    expect(chunks[0]).toEqual({ type: 'block-start', index: 0, blockType: 'text' })
    expect(chunks).toContainEqual({
      type: 'block-end',
      index: 0,
      block: { type: 'text', text: '先查询画布状态。' },
    })
    expect(chunks).toContainEqual({
      type: 'block-end',
      index: 1,
      block: {
        type: 'tool-call',
        id: 'call_canvas_1',
        name: 'canvas_read',
        arguments: '{"canvasId":"c-1"}',
      },
    })
    expect(chunks).toContainEqual({
      type: 'usage',
      usage: {
        inputTokens: 15,
        cacheReadTokens: 5,
        outputTokens: 8,
        totalTokens: 28,
      },
    })
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'tool-calls' } })

    const key = adapter.latestCallKey()
    if (!key) throw new Error('Expected tracked idempotency key')
    expect(adapter.trackedCall(key)?.callId).toBeTruthy()
    expect(gateway.receivedHeaders[0]?.['user-agent']).toContain('hua-desktop/')
    expect(gateway.receivedHeaders[0]?.['user-agent']?.toLowerCase()).not.toContain('deepseek')
    expect(billingEvents).toHaveLength(1)
  })

  it('reconciles interrupted or zero-frame streams via GET /chat/calls/:key without replaying messages and enforces source/account isolation', async () => {
    const billingEvents: CloudBillingChangedEvent[] = []
    const { account, connections, gateway, adapter } = createFakeCloudLlmSetup({
      onBillingChanged: event => { billingEvents.push(event) },
    })
    const bindingA = account.bind({ userId: 'user-a', accountId: 'account-a', environment: 'https://api.hua.example.test' })
    const signal = new AbortController().signal

    // Case 1: Disconnected before the first SSE frame -> stream fails with HUA_GW_OUTCOME_UNKNOWN, inspectCall reconciles by key.
    gateway.scenario = { kind: 'drop_before_first_frame', statusOnLookup: 'reconciling' }
    await expect(collectChunks(adapter.stream({
      provider: HUA_CLOUD_LLM_PROVIDER,
      model: 'hua-chat-v1',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'first prompt' }] }],
    }))).rejects.toMatchObject({ code: 'HUA_GW_OUTCOME_UNKNOWN' })
    expect(gateway.reservationCount).toBe(1)

    const firstKey = adapter.latestCallKey()!
    const callReceipt = await adapter.inspectCall(firstKey, signal)
    expect(callReceipt).toMatchObject({
      status: 'reconciling',
      billing: { state: 'held', heldAmount: '500' },
      errorCode: 'HUA_GW_OUTCOME_UNKNOWN',
    })
    expect(JSON.stringify(callReceipt)).not.toContain('first prompt')
    expect(gateway.reservationCount).toBe(1)

    // Replaying the exact same key to streamChat is rejected with 409 HUA_GW_STREAM_NOT_REPLAYABLE; different body -> HUA_GW_KEY_CONFLICT.
    const sameKeyReplay = await account.request(bindingA, {
      name: 'streamChat',
      idempotencyKey: firstKey,
      body: {
        model: 'hua-chat-v1',
        messages: [{ role: 'user', content: 'first prompt' }],
        stream: true,
        max_tokens: 4096,
      },
    }, signal)
    expect(sameKeyReplay.status).toBe(409)
    expect(await sameKeyReplay.json()).toMatchObject({ code: 'HUA_GW_STREAM_NOT_REPLAYABLE' })

    const conflictReplay = await account.request(bindingA, {
      name: 'streamChat',
      idempotencyKey: firstKey,
      body: {
        model: 'hua-chat-v1',
        messages: [{ role: 'user', content: 'mutated prompt' }],
        stream: true,
        max_tokens: 4096,
      },
    }, signal)
    expect(conflictReplay.status).toBe(409)
    expect(await conflictReplay.json()).toMatchObject({ code: 'HUA_GW_KEY_CONFLICT' })
    expect(gateway.reservationCount).toBe(1)

    // Case 2: Mid-stream disconnect without [DONE] -> settles via inspectCall without re-submitting.
    gateway.scenario = { kind: 'drop_mid_stream', partialText: '半截回复', statusOnLookup: 'interrupted' }
    await expect(collectChunks(adapter.stream({
      provider: HUA_CLOUD_LLM_PROVIDER,
      model: 'hua-chat-v1',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'second prompt' }] }],
    }))).rejects.toMatchObject({ code: 'HUA_GW_OUTCOME_UNKNOWN' })
    const secondKey = adapter.latestCallKey()!
    expect(secondKey).not.toBe(firstKey)
    const settledInterrupted = await adapter.inspectCall(secondKey, signal)
    expect(settledInterrupted).toMatchObject({
      status: 'interrupted',
      billing: { state: 'settled', chargedAmount: '120' },
    })

    // Switching LLM source to BYOK immediately blocks new cloud calls without touching gateway.
    const countBeforeByok = gateway.reservationCount
    connections.setSourceFor('llm', 'byok')
    await expect(adapter.prepareCall(HUA_CLOUD_LLM_PROVIDER, 'hua-chat-v1'))
      .rejects.toMatchObject({ code: 'HUA_GEN_CONNECTION_MISSING' })
    expect(gateway.reservationCount).toBe(countBeforeByok)

    // Switching account clears in-memory call keys and returns 404 for the previous account's key.
    connections.setSourceFor('llm', 'cloud')
    account.bind({ userId: 'user-b', accountId: 'account-b', environment: 'https://api.hua.example.test' })
    expect(adapter.latestCallKey()).toBeNull()
    await expect(adapter.inspectCall(firstKey, signal))
      .rejects.toMatchObject({ code: 'HUA_GW_NOT_FOUND', status: 404 })
    expect(billingEvents.length).toBeGreaterThanOrEqual(2)
  })
})
