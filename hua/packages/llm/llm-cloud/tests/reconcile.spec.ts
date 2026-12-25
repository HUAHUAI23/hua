import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { type StreamChunk } from '@deepseek-ai/dsh-llm'
import { AccountError, CloudHttpError, createFakeCloudAccess, type CloudOperation } from '@hua/account'
import { FakeConnectionsService } from '@hua/connections'
import type { CloudBillingChangedEvent } from '@hua/entitlement'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import * as llmCloud from '../src/index.ts'
import { CloudLlmAdapter, createFakeCloudLlmSetup, HUA_CLOUD_LLM_PROVIDER } from '../src/index.ts'

const identity = { userId: 'user-1', accountId: 'account-1', environment: 'https://api.hua.example.test' }
const model = 'hua-chat-v1'
const ask = {
  provider: HUA_CLOUD_LLM_PROVIDER, model,
  messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: '你好' }] }],
}
const lookup = { maxAttempts: 4, initialDelayMs: 1_000, maxDelayMs: 2_000 }
const held = {
  id: '019a0000-0000-7000-8000-000000000001', status: 'streaming',
  billing: { state: 'held', held_amount: '500', price_version: '1', charged_amount: null, usage: null },
}
const unknownOutcome = { code: 'HUA_GW_OUTCOME_UNKNOWN' }

async function drain(stream: AsyncIterable<StreamChunk>): Promise<void> {
  for await (const _chunk of stream) { /* 只关心成败 */ }
}

/** 所有查账等待都走完。 */
const settle = () => vi.advanceTimersByTimeAsync(60_000)

function setup(options: { createIdempotencyKey?: () => string } = {}) {
  const billing: CloudBillingChangedEvent[] = []
  const env = createFakeCloudLlmSetup({ lookup, onBillingChanged: event => { billing.push(event) }, ...options })
  env.account.bind(identity)
  const send = env.account.request.bind(env.account)
  const request = vi.spyOn(env.account, 'request')
  const sent = (name: CloudOperation['name']) => request.mock.calls.filter(([, operation]) => operation.name === name).length
  onTestFinished(() => env.adapter.dispose())
  return { ...env, billing, request, send, sent }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('reconciling a chat call by its key', () => {
  it('looks up a stream without any frame and refreshes the frozen amount, never resending', async () => {
    const { adapter, gateway, billing, sent } = setup()
    gateway.scenario = { kind: 'drop_before_first_frame' }
    await expect(drain(adapter.stream(ask))).rejects.toMatchObject(unknownOutcome)
    await settle()

    const callId = gateway.submissions[0]?.callId
    expect(sent('getChatCall')).toBe(lookup.maxAttempts)
    expect(billing).toEqual(Array.from({ length: lookup.maxAttempts },
      () => ({ operation: 'chat', reference: callId, status: 'held' })))
    expect(sent('streamChat')).toBe(1)
    expect(gateway.reservationCount).toBe(1)
  })

  it('queries the ledger when the response headers time out after the gateway accepted the call', async () => {
    const { adapter, gateway, billing, request, send, sent } = setup()
    request.mockImplementationOnce(async (binding, operation, signal) => {
      await send(binding, operation, signal)
      throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'timeout', { cause: new DOMException('timeout', 'TimeoutError') })
    })
    await expect(drain(adapter.stream(ask))).rejects.toMatchObject(unknownOutcome)
    await settle()

    expect(billing).toEqual([{ operation: 'chat', reference: gateway.submissions[0]?.callId, status: 'settled' }])
    expect(sent('getChatCall')).toBe(1)
    expect(sent('streamChat')).toBe(1)
  })

  it('keeps querying an interrupted stream until the frozen amount settles', async () => {
    const { adapter, gateway, billing, request, send, sent } = setup()
    gateway.scenario = { kind: 'drop_mid_stream', partialText: '半截' }
    let lookups = 0
    request.mockImplementation((binding, operation, signal) => (
      operation.name === 'getChatCall' && lookups++ === 0
        ? Promise.resolve(Response.json(held))
        : send(binding, operation, signal)
    ))
    await expect(drain(adapter.stream(ask))).rejects.toMatchObject(unknownOutcome)
    await vi.advanceTimersByTimeAsync(999)
    expect(billing.map(event => event.status)).toEqual(['held'])
    await settle()

    expect(billing.map(event => event.status)).toEqual(['held', 'settled'])
    expect(sent('getChatCall')).toBe(2)
    expect(sent('streamChat')).toBe(1)
  })

  it('queries the original call when the gateway refuses to replay a duplicate stream', async () => {
    const { adapter, gateway, billing, sent } = setup({ createIdempotencyKey: () => '019a0000-0000-7000-8000-000000000009' })
    await drain(adapter.stream(ask))
    await expect(drain(adapter.stream(ask))).rejects.toMatchObject({ code: 'HUA_GW_STREAM_NOT_REPLAYABLE' })
    await settle()

    expect(gateway.reservationCount).toBe(1)
    expect(sent('getChatCall')).toBe(1)
    expect(billing.at(-1)).toMatchObject({ reference: gateway.submissions[0]?.callId, status: 'settled' })
  })

  it.each(['the reader leaves', 'the user aborts'])('queries the call when %s before the finish frame', async (how) => {
    const { adapter, sent } = setup()
    const controller = new AbortController()
    const reading = (async () => {
      for await (const chunk of adapter.stream({ ...ask, signal: controller.signal })) {
        if (chunk.type !== 'text-delta') continue
        if (how === 'the reader leaves') break
        controller.abort(new Error('用户取消'))
      }
    })()
    await reading.catch((error: unknown) => { expect(error).toBe(controller.signal.reason) })
    await settle()

    expect(sent('getChatCall')).toBe(1)
    expect(sent('streamChat')).toBe(1)
  })

  it('reports an unknown outcome once the key stays unrecorded, so the balance is still refreshed', async () => {
    const { adapter, billing, request, sent } = setup()
    request.mockImplementationOnce(async () => {
      throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'reset', { cause: new Error('socket hang up') })
    })
    await expect(drain(adapter.stream(ask))).rejects.toMatchObject(unknownOutcome)
    const key = adapter.latestCallKey()
    await settle()

    expect(sent('getChatCall')).toBe(lookup.maxAttempts)
    expect(billing).toEqual([{ operation: 'chat', reference: key, status: 'unknown' }])
  })

  it('waits out Retry-After and stops at once when the login is rejected', async () => {
    const { adapter, gateway, billing, request, send, sent } = setup()
    gateway.scenario = { kind: 'drop_before_first_frame' }
    const failures = [
      new CloudHttpError('HUA_GW_RATE_LIMITED', 429, { retryAfterMs: 30_000 }),
      new CloudHttpError('HUA_GW_AUTH_REQUIRED', 401),
    ]
    request.mockImplementation(async (binding, operation, signal) => {
      if (operation.name !== 'getChatCall') return send(binding, operation, signal)
      throw failures.shift()
    })
    await expect(drain(adapter.stream(ask))).rejects.toMatchObject(unknownOutcome)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(sent('getChatCall')).toBe(1)
    await settle()

    expect(sent('getChatCall')).toBe(2)
    expect(billing.map(event => event.status)).toEqual(['unknown'])
  })

  it.each(['switched', 'signed out'])('stops querying once the account is %s', async (change) => {
    const { account, adapter, gateway, billing, sent } = setup()
    gateway.scenario = { kind: 'drop_before_first_frame' }
    await expect(drain(adapter.stream(ask))).rejects.toMatchObject(unknownOutcome)
    await vi.advanceTimersByTimeAsync(0)
    if (change === 'switched') account.bind({ ...identity, userId: 'user-2', accountId: 'account-2' })
    else account.clear()
    await settle()

    expect(sent('getChatCall')).toBe(1)
    expect(billing.map(event => event.status)).toEqual(['held'])
  })

  it('does not query calls that the gateway refused or that never left the computer', async () => {
    const { adapter, gateway, request, sent } = setup()
    gateway.scenario = { kind: 'http_error', code: 'HUA_GW_INSUFFICIENT_CREDITS', status: 402 }
    await expect(drain(adapter.stream(ask))).rejects.toMatchObject({ code: 'HUA_GW_INSUFFICIENT_CREDITS' })
    request.mockImplementationOnce(async () => { throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'offline') })
    await expect(drain(adapter.stream(ask))).rejects.toMatchObject({ code: 'HUA_ACCOUNT_UNAVAILABLE' })
    await settle()

    expect(sent('getChatCall')).toBe(0)
    expect(sent('streamChat')).toBe(2)
  })

  it.each([
    { label: 'attempts', policy: { maxAttempts: 0 } },
    { label: 'delay order', policy: { initialDelayMs: 2_000, maxDelayMs: 1_000 } },
  ])('rejects invalid lookup $label at load', ({ policy }) => {
    expect(() => createFakeCloudLlmSetup({ lookup: policy })).toThrow(RangeError)
  })

  it('forwards billing to the host and stops querying when the plugin unloads', async () => {
    vi.stubEnv('HUA_MODEL_MODE', 'real')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const account = createFakeCloudAccess(async operation => operation.name === 'getChatCall'
      ? Response.json(held)
      : new Response('<html>', { status: 503 }))
    account.bind(identity)
    const request = vi.spyOn(account, 'request')
    const connections = new FakeConnectionsService()
    connections.registerCloudConnection({ kind: 'llm', gatewayBaseUrl: 'https://gw.example.test', models: [model] })
    connections.setSourceFor('llm', 'cloud')
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await ctx.plugin(LlmRuntime)
    ctx.provide('huaAccount', account as never)
    ctx.provide('connections', connections as never)
    const billing: CloudBillingChangedEvent[] = []
    ctx.on('hua/cloud/billing-changed', event => { billing.push(event) })
    const plugin = ctx.plugin(llmCloud, { catalog: { getState: () => ({ entries: {} }), async *watch() {} }, lookup })
    await plugin

    // 不带网关错误码的 503 来自代理，同样无法确定是否受理。
    const chunks: StreamChunk[] = []
    for await (const chunk of ctx.llm.stream(ask)) chunks.push(chunk)
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'error', failure: unknownOutcome } })
    await vi.advanceTimersByTimeAsync(0)
    expect(billing).toEqual([{ operation: 'chat', reference: held.id, status: 'held' }])

    await plugin.dispose()
    await settle()
    expect(request).toHaveBeenCalledTimes(2)
    expect(billing).toHaveLength(1)
  })

  it('ignores a key that is already being queried', async () => {
    const { adapter, gateway, sent } = setup({ createIdempotencyKey: () => '019a0000-0000-7000-8000-000000000009' })
    gateway.scenario = { kind: 'drop_before_first_frame' }
    await expect(drain(adapter.stream(ask))).rejects.toMatchObject(unknownOutcome)
    await expect(drain(adapter.stream(ask))).rejects.toMatchObject({ code: 'HUA_GW_STREAM_NOT_REPLAYABLE' })
    await settle()

    expect(sent('getChatCall')).toBe(lookup.maxAttempts)
  })

  it('does not start a lookup after disposal', async () => {
    const account = createFakeCloudAccess(async () => new Response('<html>', { status: 502 }))
    account.bind(identity)
    const request = vi.spyOn(account, 'request')
    const connections = new FakeConnectionsService()
    connections.registerCloudConnection({ kind: 'llm', gatewayBaseUrl: 'https://gw.example.test', models: [model] })
    connections.setSourceFor('llm', 'cloud')
    const adapter = new CloudLlmAdapter({ account, connections })
    await adapter.dispose()
    await expect(drain(adapter.stream(ask))).rejects.toMatchObject(unknownOutcome)
    await settle()

    expect(request).toHaveBeenCalledOnce()
  })
})
