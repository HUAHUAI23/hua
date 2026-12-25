import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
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
import sharp from 'sharp'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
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

function sseOf(...frames: readonly object[]): ReadableStream<BufferSource> {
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

describe('vision models', () => {
  const vision = { id: 'hua-vision', name: 'Hua Vision', images: { maxImages: 2, maxEdge: 64, maxBytes: 20_000 } }

  async function visionHost() {
    const dshHome = await mkdtemp(join(tmpdir(), 'hua-llm-cloud-'))
    const ctx = new Context()
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      await rm(dshHome, { recursive: true, force: true })
    })
    await ctx.plugin(LlmRuntime)
    const attachments = new LocalAttachmentStore(new Context(), { dshHome })
    const setup = createFakeCloudLlmSetup({
      models: [vision, { id: 'hua-text', name: 'Hua Text' }],
      resolveAttachments: () => attachments,
    })
    setup.account.bind({ userId: 'user-1', accountId: 'account-1', environment: 'https://api.hua.example.test' })
    ctx.llm.registerAdapter([HUA_CLOUD_LLM_PROVIDER], setup.adapter)
    const request = vi.spyOn(setup.account, 'request')
    const save = async (width: number, height: number): Promise<ImageBlock> => ({
      type: 'image',
      attachment: await attachments.saveImage({
        mediaType: 'image/png',
        data: await sharp({ create: { width, height, channels: 3, background: 'teal' } }).png().toBuffer(),
      }),
    })
    const send = (messages: RequestMessage[]) =>
      collectChunks(ctx.llm.stream({ provider: HUA_CLOUD_LLM_PROVIDER, model: vision.id, messages }))
    const sent = () => {
      const operation = request.mock.calls[0]?.[1]
      if (operation?.name !== 'streamChat') throw new Error('Expected a chat request')
      return operation.body.messages
    }
    return { ...setup, attachments, save, send, sent }
  }

  const url = z.object({ image_url: z.object({ url: z.string() }) })
  async function sizeOf(part: unknown) {
    const data = /^data:image\/(?:png|jpeg|webp);base64,(.+)$/u.exec(url.parse(part).image_url.url)?.[1]
    const { width, height } = await sharp(Buffer.from(data ?? '', 'base64')).metadata()
    return { width, height }
  }

  it('declares image input only for models with image limits and labels the others in the selector', async () => {
    const { adapter } = await visionHost()
    const models = await adapter.listModels(HUA_CLOUD_LLM_PROVIDER)
    expect(models.map(({ id, inputModalities, badge }) => ({ id, inputModalities, badge }))).toEqual([
      { id: 'hua-vision', inputModalities: ['text', 'image'], badge: undefined },
      { id: 'hua-text', inputModalities: ['text'], badge: { text: { en: 'No image input', zh: '不支持看图' }, tone: 'neutral' } },
    ])
    for (const [model, inputModalities] of [['hua-vision', ['text', 'image']], ['hua-text', ['text']], ['unknown', ['text']]] as const) {
      expect((await adapter.resolveModel(HUA_CLOUD_LLM_PROVIDER, model)).inputModalities).toEqual(inputModalities)
    }
  })

  it('sends images scaled to the model limit in their original position', async () => {
    const { adapter, gateway, save, send, sent } = await visionHost()
    const wide = await save(128, 32)
    expect(adapter.imageRequestTarget(HUA_CLOUD_LLM_PROVIDER, vision.id, wide.attachment)).toMatchObject({ width: 64, height: 16 })

    const chunks = await send([createUserMessage({
      content: [{ type: 'text', text: '第一张' }, wide, { type: 'text', text: '说明它' }],
      source: { kind: 'user' },
    })])

    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(gateway.reservationCount).toBe(1)
    const [message] = sent()
    expect(message).toEqual({ role: 'user', content: [
      { type: 'text', text: '第一张' },
      { type: 'text', text: expect.stringContaining('request preview 64x16px') as string },
      { type: 'image_url', image_url: { url: expect.any(String) as string } },
      { type: 'text', text: '说明它' },
    ] })
    expect(await sizeOf(message?.content?.[2])).toEqual({ width: 64, height: 16 })
  })

  it('sends tool result images in one user message after the results', async () => {
    const { save, send, sent } = await visionHost()
    const call = (id: string) => brandString<ToolCallId>(id)
    const result = (id: string, content: RequestMessage['content']): RequestMessage => ({
      id: brandString<MessageId>(`message-${id}`), role: 'tool', toolCallId: call(id), source: { kind: 'tool', callId: call(id) }, content,
    })
    await send([
      { role: 'user', content: [{ type: 'text', text: '看画布' }] },
      result('a', [{ type: 'text', text: '截图' }, await save(8, 8)]),
      result('b', [await save(8, 4)]),
      { role: 'user', content: [{ type: 'text', text: '继续' }] },
    ])
    const handle = expect.stringContaining('request preview 8x') as string
    const imagePart = { type: 'image_url', image_url: { url: expect.stringMatching(/^data:image\//u) as string } }
    expect(sent()).toEqual([
      { role: 'user', content: '看画布' },
      { role: 'tool', tool_call_id: 'a', content: expect.stringMatching(/^截图\nImage .* request preview 8x8px/u) as string },
      { role: 'tool', tool_call_id: 'b', content: handle },
      { role: 'user', content: [
        { type: 'text', text: 'Images from the tool results above:' },
        { type: 'text', text: handle }, imagePart, { type: 'text', text: handle }, imagePart,
      ] },
      { role: 'user', content: '继续' },
    ])
  })

  it('asks for the oldest images to be offloaded before the paid request when there are too many', async () => {
    const { adapter, gateway, save, send, sent } = await visionHost()
    const images = [await save(8, 8), await save(8, 4), await save(4, 8)]
    const ask = (content: ImageBlock[]): RequestMessage[] => [{ role: 'user', content }]
    expect((await send(ask(images))).at(-1)).toMatchObject({
      reason: { kind: 'error', failure: { code: 'IMAGE_OFFLOAD_REQUIRED', offloadImages: 1 } },
    })
    expect(gateway.reservationCount).toBe(0)
    expect(adapter.latestCallKey()).toBeNull()

    await send(ask(images.map((block, index) => index === 0 ? { ...block, offloaded: true } : block)))
    const content = sent()[0]?.content
    expect(content?.[0]).toEqual({ type: 'text', text: expect.stringMatching(/^\[image omitted to fit request image limits/u) as string })
    expect(JSON.stringify(content).match(/"image_url":\{/gu)).toHaveLength(2)
  })

  it('sends nothing when the account changes while images are read or no attachment service exists', async () => {
    const { account, adapter, attachments, gateway, save } = await visionHost()
    const options = { provider: HUA_CLOUD_LLM_PROVIDER, model: vision.id, messages: [{ role: 'user' as const, content: [await save(8, 8)] }] }
    const read = attachments.readImageRequest.bind(attachments)
    vi.spyOn(attachments, 'readImageRequest').mockImplementationOnce(async (...args) => {
      const version = await read(...args)
      account.bind({ userId: 'user-2', accountId: 'account-2', environment: 'https://api.hua.example.test' })
      return version
    })
    await expect(collectChunks(adapter.stream(options))).rejects.toMatchObject({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN' })
    expect(gateway.reservationCount).toBe(0)

    const bare = createFakeCloudLlmSetup({ models: [vision] })
    bare.account.bind({ userId: 'user-1', accountId: 'account-1', environment: 'https://api.hua.example.test' })
    await expect(collectChunks(bare.adapter.stream(options))).rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT' })
    expect(bare.gateway.reservationCount).toBe(0)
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
      badge: { text: { en: 'No image input', zh: '不支持看图' }, tone: 'neutral' },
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
    onTestFinished(() => adapter.dispose())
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
