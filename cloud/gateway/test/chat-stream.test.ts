import { expect, it } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { BillingSettlements } from '../../api/src/billing/settle.ts'
import type { CloudDatabase } from '../../api/src/db/client.ts'
import { enqueueEvent } from '../../api/src/ops/events.ts'
import { hasPostgres } from '../../api/test/postgres.ts'
import { RedisAdmission } from '../src/admission/redis.ts'
import { createGatewayApp, type GatewayHandlers } from '../src/app.ts'
import { GatewaySettlements } from '../src/billing/settle.ts'
import { ChannelKeyring } from '../src/channels/keyring.ts'
import { PlatformChannels } from '../src/channels/platform.ts'
import { ChannelSelector } from '../src/channels/selection.ts'
import { gatewaySchemas } from '../src/contracts/http.ts'
import { findChatCall } from '../src/llm/lookup.ts'
import { OPENAI_CHAT_FORMAT, type ChatTransport } from '../src/llm/openai.ts'
import { ChatStreams, type StreamLimits } from '../src/llm/stream.ts'
import { withBilling } from './billing-fixture.ts'
import { finalUsage, hello, relay, sse, stopped, text, tools, usage as reported } from './chat-streams.ts'
import { image, pngOf, samples } from './images.ts'
import { hasRedis, withRedis, type LiveRedis } from './redis-fixture.ts'
import { captureLogs, leaks, storedText } from './sensitive.ts'

const live = it.skipIf(!hasPostgres || !hasRedis)
const credential = randomBytes(32).toString('hex')
const encoder = new TextEncoder()
const tool = { type: 'function', function: { name: 'canvas_read' } }
const body = {
  model: 'chat', stream: true, max_tokens: 10, temperature: 0.5, messages: [{ role: 'user', content: 'private prompt' }],
}

type Sent = { host: string; url: string; headers: Headers; body: Record<string, unknown> }
type Part = string | Uint8Array
type Reply = () => Response | Promise<Response>
/** `open` keeps the connection up after the last part. `broken` resets it. */
type End = 'close' | 'open' | 'broken'

/** One request per call, as the gateway must produce. `cancelled` counts connections the gateway closed early. */
function provider() {
  const sent: Sent[] = []
  const replies = new Map<string, Reply>()
  const state = { cancelled: 0, pulled: 0 }
  const transport: ChatTransport = async (url, init) => {
    const { signal } = init
    sent.push({
      host: url.host, url: url.href, headers: new Headers(init.headers), body: JSON.parse(String(init.body)),
    })
    const reply = replies.get(url.host)
    if (!reply) throw new Error('Unexpected channel')
    const aborted = Promise.withResolvers<never>()
    signal?.addEventListener('abort', () => aborted.reject(signal.reason), { once: true })
    return Promise.race([reply(), aborted.promise])
  }
  const stream = (parts: Iterable<Part | Promise<Part>>, end: End = 'close') => () => {
    const source = parts[Symbol.iterator]()
    return new Response(new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = source.next()
        if (!done) {
          state.pulled++
          const part = await value
          controller.enqueue(typeof part === 'string' ? encoder.encode(part) : part)
          return
        }
        if (end === 'close') controller.close()
        if (end === 'broken') controller.error(Object.assign(new Error('reset'), { code: 'ECONNRESET' }))
        if (end === 'open') await new Promise(() => {})
      },
      cancel() { state.cancelled++ },
    }, { highWaterMark: 0 }), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } })
  }
  return { sent, replies, state, transport, stream }
}

async function setup(db: CloudDatabase, billing: Parameters<Parameters<typeof withBilling>[0]>[1], redis: LiveRedis,
  keyPrefix: string, changes: Partial<StreamLimits>) {
  const limits = { leaseMs: 60_000, firstChunkMs: 5000, idleMs: 5000, totalMs: 20_000, drainMs: 5000, ...changes }
  const upstream = provider()
  const channels = new PlatformChannels(db, new ChannelKeyring('first', new Map([['first', randomBytes(32)]])))
  const ledger = new BillingSettlements({ db, enqueueEvent, maxHoldMs: 86_400_000 })
  // Fails the next settlement transactions, before they start or after they commit.
  const faults: ('refused' | 'reply lost')[] = []
  const flaky = new Proxy(db, { get(target, name) {
    if (name !== 'transaction') return Reflect.get(target, name)
    return async (work: Parameters<CloudDatabase['transaction']>[0]) => {
      const fault = faults.shift()
      if (fault === 'refused') throw new Error('Connection refused')
      const result = await target.transaction(work)
      if (fault) throw new Error('Connection lost')
      return result
    }
  } })
  const settlements = new GatewaySettlements({ db: flaky, api: ledger })
  const streams = new ChatStreams({
    db, settlements, limits, reservations: billing.gateway, transport: upstream.transport,
    selector: new ChannelSelector(db, channels, { leaseMs: limits.leaseMs, capacity: () => 50 }),
  })
  const unused = () => { throw new Error('Unexpected media call') }
  const handlers: GatewayHandlers = {
    findChatCall: (account, key) => findChatCall(db, ledger, account, key),
    streamChat: input => streams.open(input),
    findMediaTaskByKey: unused, findMediaTaskById: unused, prepareMediaInput: unused, submitMediaTask: unused, cancelMediaTask: unused,
  }
  const rule = { limit: 1000, windowMs: 60_000 }
  const app = createGatewayApp({
    handlers, retryWindowMs: 600_000, clientIp: () => '192.0.2.1',
    // The token is the account ID.
    api: {
      authenticate: async (accountId, deviceId) => ({ accountId, deviceId }),
      authorize: async () => ({ models: ['chat', 'vision'], tier: 'free', concurrency: 50, priority: 1, entitlementVersion: 1n }),
    },
    admission: new RedisAdmission(redis, {
      rateLimits: { account: rule, device: rule, ip: rule }, globalConcurrency: 50, leaseTtlMs: 30_000,
      maxWaitMs: 1000, pollIntervalMs: 10, maxWaiters: 50, keyPrefix,
    }),
  })
  const device = uuidv7()
  const request = (account: string, path: string, key?: string, payload?: object, signal?: AbortSignal) =>
    app.fetch(new Request('https://gateway.invalid/v1/chat' + path, {
      headers: {
        Authorization: 'Bearer ' + account, 'X-Client-Platform': 'linux', 'X-Client-Version': '1', 'X-Hua-Device-Id': device,
        ...(key && { 'Idempotency-Key': key }),
      },
      ...(payload && { method: 'POST', body: JSON.stringify(payload) }), ...(signal && { signal }),
    }))
  const add = async (name: string, weight = 1n, capabilities: object = { max_output_tokens: 100, tools: true },
    model = 'chat') => {
    const host = name + '.example'
    const { channelId } = await channels.create({
      upstream: `https://${host}/v1/`, format: OPENAI_CHAT_FORMAT, modelAliases: { [model]: 'vendor-model' }, weight,
    }, Buffer.from(credential))
    await db.execute(sql`INSERT INTO gateway.ai_model_capabilities (id, channel_id, model_key, capabilities)
      VALUES (${uuidv7()}, ${channelId}, ${model}, ${JSON.stringify(capabilities)}::jsonb)`)
    return host
  }
  const account = await billing.account('100000')
  const lookup = async (key: string) =>
    gatewaySchemas.ChatCall.parse(await (await request(account, '/calls/' + key)).json())
  return {
    db, upstream, faults, account, settled: () => streams.settled(), other: () => billing.account('1000'), request, add, lookup,
    post: (key: string, payload: object = body, signal?: AbortSignal) =>
      request(account, '/completions', key, payload, signal),
    /** Poll the record until the detached part of the call is over. */
    async ended(key: string, ...statuses: string[]) {
      const timeout = performance.now() + 3000
      while (true) {
        const call = await lookup(key)
        if (statuses.includes(call.status)) return call
        if (performance.now() > timeout) throw new Error('The call is still ' + call.status)
        await Bun.sleep(10)
      }
    },
    row: async (key: string) => (await db.execute(sql`
      SELECT * FROM gateway.gateway_llm_calls WHERE client_call_id = ${key}`))[0]!,
    credits: async () => (await db.execute(sql`
      SELECT b.balance::text, (SELECT coalesce(sum(amount), 0)::text FROM billing.billing_holds
        WHERE account_id = b.account_id AND status = 'held') AS held
      FROM billing.credit_balances b WHERE account_id = ${account}`))[0]!,
    holds: async () => (await db.execute(sql`SELECT id FROM billing.billing_holds`)).length,
    /** The provider slot is freed after the response ends. */
    async slotsFreed() {
      const timeout = performance.now() + 3000
      while ((await db.execute(sql`SELECT id FROM gateway.model_provider_leases WHERE lease_until > clock_timestamp()`)).length) {
        if (performance.now() > timeout) throw new Error('A provider slot is still taken')
        await Bun.sleep(10)
      }
    },
  }
}

function withChat(run: (fixture: Awaited<ReturnType<typeof setup>>) => Promise<void>, limits: Partial<StreamLimits> = {}) {
  return withBilling((db, billing) => withRedis(async (redis, prefix) => run(await setup(db, billing, redis, prefix, limits))))
}

live('keeps prompts, replies, provider errors and channel keys out of logs, tables and errors', () => withChat(async ({
  upstream: { sent, replies, stream }, add, post, request, account, other, db, settled,
}) => {
  const logs = captureLogs()
  try {
    const host = await add('primary')
    const prompt = 'canary-prompt-7f3a'
    const reply = 'canary-reply-91c2'
    const vendorError = 'canary-vendor-error-5d08'
    const payload = { ...body, messages: [{ role: 'user', content: prompt }] }
    const key = uuidv7()
    replies.set(host, stream([sse(
      { id: 'chatcmpl-Abc123', choices: [{ index: 0, delta: { content: reply }, finish_reason: 'stop' }] },
      finalUsage, '[DONE]')]))
    const answered = await post(key, payload)
    const id = answered.headers.get('X-Hua-Call-Id')!
    expect(await answered.text()).toContain(reply)
    replies.set(host, status(400, { message: `${vendorError} ${prompt}`, code: vendorError }))
    const refused = await post(uuidv7(), payload)
    expect(refused.status).toBeGreaterThanOrEqual(400)
    const foreign = await request(await other(), '/calls/' + key)
    expect(foreign.status).toBe(404)
    const errors = [await refused.text(), await (await post(key, payload)).text()]
    await settled()
    expect(sent).toHaveLength(2)
    const secrets = { prompt, reply, vendorError, channelKey: credential }
    expect(leaks(secrets, {
      logs: logs.lines,
      tables: await storedText(db),
      errors,
      lookup: [await (await request(account, '/calls/' + key)).text()],
    })).toEqual([])
    expect(leaks({ account, call: id }, { 'foreign lookup': [await foreign.text()] })).toEqual([])
  } finally {
    logs.restore()
  }
}))

/** Every frame must match the published contract exactly, so no provider field can pass through. */
function read(raw: string) {
  const events = raw.trimEnd().split('\n\n').map(event => event.replace(/^data: /, ''))
  const done = events.at(-1) === '[DONE]'
  const frames = (done ? events.slice(0, -1) : events).map(event => {
    const frame = JSON.parse(event)
    expect(gatewaySchemas.ChatEvent.parse(frame)).toEqual(frame)
    return gatewaySchemas.ChatEvent.parse(frame)
  })
  return { done, frames, chunks: frames.flatMap(frame => 'choices' in frame ? [frame] : []) }
}

const status = (code: number, error: object = {}, headers = {}) => () => Response.json({ error }, { status: code, headers })

live('forwards text and tool fragments in order, hides the provider and answers repeats with the status only', () => withChat(async ({
  upstream: { sent, replies, stream }, add, post, lookup, request, account, other, row, holds, slotsFreed,
}) => {
  const host = await add('primary')
  // Single bytes split both the frames and the multi-byte characters.
  replies.set(host, stream(Array.from(encoder.encode(text), byte => Uint8Array.of(byte))))
  const key = uuidv7()
  const response = await post(key)
  expect(response.status).toBe(200)
  expect(response.headers.get('Content-Type')).toBe('text/event-stream')
  const id = response.headers.get('X-Hua-Call-Id')!
  const raw = await response.text()
  const { done, chunks } = read(raw)
  expect(done).toBe(true)
  expect(chunks.map(chunk => [chunk.id, chunk.model])).toEqual(chunks.map(() => [id, 'chat']))
  expect(chunks.map(chunk => chunk.choices)).toEqual([
    [{ index: 0, finish_reason: null, delta: { role: 'assistant', content: '你好' } }],
    [{ index: 0, finish_reason: null, delta: { content: '，画布🎬' } }],
    [{ index: 0, finish_reason: 'stop', delta: {} }],
    [],
  ])
  expect(chunks.map(chunk => chunk.usage)).toEqual([
    undefined, undefined, undefined, { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
  ])
  for (const secret of ['vendor', 'chatcmpl', 'fp_']) expect(raw).not.toContain(secret)

  expect(sent).toHaveLength(1)
  expect(sent[0]!.url).toBe('https://primary.example/v1/chat/completions')
  expect(sent[0]!.body).toEqual({ ...body, model: 'vendor-model', stream_options: { include_usage: true } })
  expect(sent[0]!.headers.get('Authorization')).toBe('Bearer ' + credential)
  const stored = await row(key)
  expect(sent[0]!.headers.get('Idempotency-Key')).toBe(String(stored.submission_id))
  expect(stored).toMatchObject({ id, status: 'succeeded', provider_request_id: 'chatcmpl-Abc123' })

  expect(await lookup(key)).toMatchObject({ id, status: 'succeeded', billing: {
    state: 'settled', charged_amount: '27', usage: { input_tokens: '12', cached_tokens: '4', output_tokens: '7' },
  } })
  const replay = await post(key)
  expect(replay.status).toBe(409)
  expect(await replay.json()).toMatchObject({ code: 'HUA_GW_STREAM_NOT_REPLAYABLE', details: { id, status: 'succeeded' } })
  expect((await post(key, { ...body, max_tokens: 9 })).status).toBe(409)
  expect((await request(await other(), '/calls/' + key)).status).toBe(404)
  expect((await request(account, '/calls/' + uuidv7())).status).toBe(404)
  expect(sent).toHaveLength(1)
  expect(await holds()).toBe(1)

  replies.set(host, stream([tools]))
  const calls = read(await (await post(uuidv7(), { ...body, tools: [tool] })).text())
  expect(calls.chunks.flatMap(chunk => chunk.choices.flatMap(choice => choice.delta.tool_calls ?? []))).toEqual([
    { index: 0, id: 'call_a', type: 'function', function: { name: 'canvas_read', arguments: '' } },
    { index: 0, function: { arguments: '{"canvas":' } },
    { index: 1, id: 'call_b', type: 'function', function: { name: 'canvas_list', arguments: '{}' } },
    { index: 0, function: { arguments: '"主"}' } },
  ])
  expect(calls.chunks.at(-2)!.choices[0]!.finish_reason).toBe('tool_calls')
  expect(sent[1]!.body.tools).toEqual([tool])

  // A relay dialect: the charge uses the total sent with the finish reason, not the earlier running totals.
  replies.set(host, stream([relay]))
  const relayed = await (await post(uuidv7())).text()
  expect(relayed).not.toContain('secret plan')
  expect(read(relayed)).toMatchObject({ done: true })
  expect(read(relayed).chunks.at(-1)!.usage).toEqual({ prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 })
  await slotsFreed()
}))

live('charges cached and uncached input once and matches the balance, the ledger and the record', () => withChat(async ({
  db, upstream: { replies, stream }, add, post, lookup, row, credits,
}) => {
  const host = await add('primary')
  const last = (usage: object) => sse(hello, stopped, { ...finalUsage, usage })
  const refusal = { id: 'chatcmpl-Abc123', choices: [{ index: 0, delta: {}, finish_reason: 'content_filter' }] }
  const answers: [string, string[], string][] = [
    ['cached input', [text], '27'],
    ['another cache field', [last({ prompt_tokens: 12, completion_tokens: 7, prompt_cache_hit_tokens: 12 })], '19'],
    ['no cache', [last({ prompt_tokens: 12, completion_tokens: 7 })], '31'],
    ['usage without choices', [sse(hello, stopped, { id: 'chatcmpl-Abc123', usage: reported })], '27'],
    ['last frame without a blank line', [last(reported).trimEnd()], '27'],
    ['nothing generated', [sse({ ...refusal, usage: { prompt_tokens: 0, completion_tokens: 0 } })], '0'],
  ]
  let balance = 100000n
  for (const [name, parts, charged] of answers) {
    replies.set(host, stream(parts))
    const key = uuidv7()
    const { done } = read(await (await post(key)).text())
    const call = await lookup(key)
    expect({ name, done, status: call.status, charged: call.billing.charged_amount })
      .toEqual({ name, done: true, status: 'succeeded', charged })
    balance -= BigInt(charged)
    expect(await credits()).toEqual({ balance: String(balance), held: '0' })
    const { usage, input_tokens, cached_tokens, output_tokens } = await row(key)
    expect(usage).toEqual({ input_tokens, cached_tokens, output_tokens })
    expect<unknown>(call.billing.usage).toEqual(usage)
  }
  const [total] = await db.execute(sql`
    SELECT sum(delta)::text AS delta, count(*)::int AS entries FROM billing.billing_transactions WHERE type = 'settle'`)
  expect(total).toEqual({ delta: String(balance - 100000n), entries: answers.length })
}))

live('a settlement that fails once is repeated without a second charge, and a longer failure waits for reconciliation', () => withChat(async ({
  upstream: { sent, replies, stream }, faults, add, post, lookup, ended, credits,
}) => {
  replies.set(await add('primary'), stream([text]))
  for (const [fault, balance] of [['refused', '99973'], ['reply lost', '99946']] as const) {
    const key = uuidv7()
    faults.push(fault)
    expect(read(await (await post(key)).text()).done).toBe(true)
    expect(await lookup(key)).toMatchObject({ status: 'succeeded', billing: { charged_amount: '27' } })
    expect(await credits()).toEqual({ balance, held: '0' })
  }
  const key = uuidv7()
  faults.push('refused', 'refused')
  expect(read(await (await post(key)).text())).toMatchObject({ done: false, frames: { length: 4 } })
  const call = await ended(key, 'reconciling')
  expect(call).toMatchObject({ error_code: 'HUA_GW_OUTCOME_UNKNOWN', billing: { state: 'held', charged_amount: null } })
  expect(await credits()).toEqual({ balance: '99946', held: call.billing.held_amount })
  expect(sent).toHaveLength(3)
}))

live('sends images unchanged to a channel that reads them and charges no more than the hold', () => withChat(async ({
  upstream: { sent, replies, stream }, add, post, lookup, holds,
}) => {
  await add('textual', 9n, { max_output_tokens: 100, tools: true }, 'vision')
  const host = await add('visual', 1n, { max_output_tokens: 100, inputs: ['image'] }, 'vision')
  const usage = { prompt_tokens: 230, completion_tokens: 7, total_tokens: 237 }
  replies.set(host, stream([sse(hello, stopped, { ...finalUsage, usage }, '[DONE]')]))
  const ask = (...urls: string[]) => ({
    ...body, model: 'vision', messages: [{ role: 'user', content: [{ type: 'text', text: '比较' }, ...urls.map(image)] }],
  })
  const key = uuidv7()
  const response = await post(key, ask(samples.webp, samples.png))
  expect(response.status).toBe(200)
  expect(read(await response.text()).done).toBe(true)
  expect(sent.map(request => [request.host, request.body.messages])).toEqual([[host, ask(samples.webp, samples.png).messages]])

  // Two images at 100 tokens, one token per byte of the rest, 10 output tokens.
  const text = Buffer.byteLength(JSON.stringify({ messages: ask('', '').messages }))
  const { billing } = await lookup(key)
  expect(billing).toMatchObject({ state: 'settled', held_amount: String((200 + text) * 2 + 10), charged_amount: '467' })
  expect(BigInt(billing.charged_amount!)).toBeLessThanOrEqual(BigInt(billing.held_amount))

  const refused: [number, object][] = [
    [413, ask(samples.png, samples.png, samples.png)], [413, ask(pngOf(4, 2))], [400, ask('https://example.com/a.png')],
    [400, { ...ask(samples.png), model: 'chat' }],
  ]
  for (const [code, payload] of refused) {
    const refusedKey = uuidv7()
    expect((await post(refusedKey, payload)).status).toBe(code)
    expect((await post(refusedKey, payload)).status).toBe(code)
  }
  expect(sent).toHaveLength(1)
  expect(await holds()).toBe(1)
}))

live('simultaneous requests with one key reach the provider once', () => withChat(async ({
  upstream: { sent, replies, stream }, add, post, holds,
}) => {
  replies.set(await add('primary'), stream([text]))
  const key = uuidv7()
  const responses = await Promise.all(Array.from({ length: 20 }, () => post(key)))
  expect(responses.map(({ status }) => status).sort()).toEqual([200, ...Array(19).fill(409)])
  await Promise.all(responses.map(response => response.text()))
  expect(sent).toHaveLength(1)
  expect(await holds()).toBe(1)
}))

live('a stream that fails after its first chunk is never sent again and waits for reconciliation', () => withChat(async ({
  db, upstream: { sent, replies, stream, state }, add, post, ended, row, credits, slotsFreed,
}) => {
  const primary = await add('primary')
  await add('backup', 0n)
  let held = 0n
  const failures: Record<string, Reply> = {
    'reset connection': stream([sse(hello)], 'broken'),
    'end without usage': stream([sse(hello, stopped)]),
    'reset after the finish reason': stream([sse(hello, stopped)], 'broken'),
    'last frame cut off': stream([sse(hello, stopped, finalUsage).trimEnd().slice(0, -20)]),
    'zero usage for an answer': stream([sse(hello, stopped, { ...finalUsage, usage: { prompt_tokens: 0, completion_tokens: 0 } })]),
    'more cache hits than input': stream([sse(hello, stopped, {
      ...finalUsage, usage: { prompt_tokens: 12, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 13 } },
    })]),
    'total above its parts': stream([sse(hello, stopped, { ...finalUsage, usage: { ...reported, total_tokens: 40 } })]),
    'error frame without choices': stream([sse(hello, { message: 'private prompt' })], 'open'),
    'running total without a finish reason': stream([sse({ ...hello, usage: finalUsage.usage })]),
    'invalid frame': stream([sse(hello, '{"choices":"private output"}')], 'open'),
    'provider error frame': stream([sse(hello, { error: { message: 'private prompt', code: 'rate_limit' }, choices: [] })], 'open'),
    'oversized frame': stream([sse(hello), 'data: ', 'x'.repeat(2 * 1024 * 1024)], 'open'),
    'silence': stream([sse(hello)], 'open'),
  }
  for (const [name, reply] of Object.entries(failures)) {
    sent.length = 0
    state.cancelled = 0
    replies.set(primary, reply)
    const key = uuidv7()
    const response = await post(key)
    expect(response.status).toBe(200)
    const id = response.headers.get('X-Hua-Call-Id')!
    const raw = await response.text()
    const { done, frames } = read(raw)
    expect({ name, done, last: frames.at(-1) }).toEqual({
      name, done: false, last: { code: 'HUA_GW_OUTCOME_UNKNOWN', retryable: false, call_id: id },
    })
    expect(raw).not.toContain('private')
    const { error_code, billing } = await ended(key, 'reconciling')
    expect({ error_code, billing }).toMatchObject({
      error_code: 'HUA_GW_OUTCOME_UNKNOWN', billing: { state: 'held', charged_amount: null, usage: null },
    })
    held += BigInt(billing.held_amount)
    expect(await credits()).toEqual({ balance: '100000', held: String(held) })
    expect(await row(key)).toMatchObject({ lease_until: null, next_check_at: expect.anything() })
    expect((await post(key)).status).toBe(409)
    expect(sent.map(({ host }) => host)).toEqual([primary])
    if (name === 'silence' || name.endsWith(' frame')) expect(state.cancelled).toBe(1)
    await slotsFreed()
  }
  expect(await db.execute(sql`SELECT id FROM billing.billing_transactions WHERE type = 'settle'`)).toHaveLength(0)
}, { idleMs: 150 }))

live('only a refusal before the first chunk moves the hold to another channel', () => withChat(async ({
  db, upstream: { sent, replies, stream }, add, post, lookup, ended, holds,
}) => {
  const primary = await add('primary')
  const backup = await add('backup', 0n)
  replies.set(backup, stream([text]))
  const hosts = () => sent.splice(0).map(({ host }) => host)
  const recover = () => db.execute(sql`UPDATE gateway.ai_route_protocol_stats SET cooldown_until = NULL`)

  replies.set(primary, status(429, { code: 'rate_limit' }, { 'Retry-After': '40' }))
  expect(read(await (await post(uuidv7())).text()).done).toBe(true)
  expect(hosts()).toEqual([primary, backup])
  expect(await holds()).toBe(1)

  // The status alone states the refusal when its body never ends.
  await recover()
  replies.set(primary, () => new Response(new ReadableStream({ pull: () => new Promise(() => {}) }), { status: 429 }))
  expect(read(await (await post(uuidv7())).text()).done).toBe(true)
  expect(hosts()).toEqual([primary, backup])
  expect(await holds()).toBe(2)

  // Neither channel accepts, so nothing was charged and the credits are free again.
  await recover()
  replies.set(backup, status(429, {}, { 'Retry-After': '20' }))
  const busy = uuidv7()
  const refused = await post(busy)
  expect(refused.status).toBe(503)
  expect(Number(refused.headers.get('Retry-After'))).toBeWithin(10, 21)
  expect(await refused.json()).toMatchObject({ code: 'HUA_GW_NO_CHANNEL', retryable: false, details: { status: 'failed' } })
  expect(await lookup(busy)).toMatchObject({ status: 'failed', error_code: 'HUA_GW_NO_CHANNEL', billing: { state: 'released' } })
  expect(hosts()).toEqual([primary, backup])
  const cooling = uuidv7()
  expect((await post(cooling)).status).toBe(503)
  expect(await lookup(cooling)).toMatchObject({ status: 'failed', billing: { state: 'released' } })
  expect(hosts()).toEqual([])

  await recover()
  replies.set(backup, stream([text]))
  replies.set(primary, status(400, { message: 'private prompt', code: 'content_filter' }))
  const rejected = uuidv7()
  const answer = await post(rejected)
  expect(answer.status).toBe(502)
  const reason = await answer.text()
  expect(reason).toContain('HUA_GW_UPSTREAM_REJECTED')
  expect(reason).not.toContain('private')
  expect(await lookup(rejected)).toMatchObject({ status: 'failed', billing: { state: 'released' } })
  expect(hosts()).toEqual([primary])

  const unknown: Record<string, Reply> = {
    'server error': status(500),
    'web page': () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }),
    'empty stream': stream([]),
    'no first chunk': stream([': keep-alive\n\n', ': keep-alive\n\n'], 'open'),
    'no response': () => new Promise(() => {}),
  }
  for (const [name, reply] of Object.entries(unknown)) {
    await recover()
    replies.set(primary, reply)
    const key = uuidv7()
    const response = await post(key)
    expect({ name, status: response.status, body: await response.json() }).toMatchObject({
      name, status: 503, body: { code: 'HUA_GW_OUTCOME_UNKNOWN', retryable: false },
    })
    expect(await ended(key, 'reconciling')).toMatchObject({ billing: { state: 'held' } })
    expect(hosts()).toEqual([primary])
  }
}, { firstChunkMs: 400 }))

live('a channel must declare the output limit and tools a request needs', () => withChat(async ({
  upstream: { sent, replies, stream }, add, post,
}) => {
  await add('short', 9n, { max_output_tokens: 9, tools: true })
  replies.set(await add('plain', 9n, { max_output_tokens: 10 }), stream([text]))
  replies.set(await add('capable', 0n), stream([text]))
  for (const payload of [body, { ...body, tools: [tool] }]) await (await post(uuidv7(), payload)).text()
  expect(sent.map(({ host }) => host)).toEqual(['plain.example', 'capable.example'])
}))

live('a call the client left is read to its usage for a limited time, then closed without another request', () => withChat(async ({
  upstream: { sent, replies, stream, state }, add, post, ended, lookup, settled, slotsFreed,
}) => {
  const host = await add('primary')
  const rest = sse(stopped, finalUsage, '[DONE]')
  const thinking = Promise.withResolvers<string>()
  replies.set(host, stream([thinking.promise, rest]))
  // Leaving while the provider is still thinking.
  const leaving = new AbortController()
  const early = uuidv7()
  const pending = post(early, body, leaving.signal)
  while (!sent.length) await Bun.sleep(5)
  leaving.abort()
  thinking.resolve(sse(hello))
  await Promise.resolve(pending).then(response => response.text()).catch((left: unknown) => { void left })
  expect(await ended(early, 'interrupted')).toMatchObject({ billing: {
    state: 'settled', charged_amount: '27', usage: { input_tokens: '12', cached_tokens: '4', output_tokens: '7' },
  } })

  // Leaving in the middle of the answer.
  const answering = Promise.withResolvers<string>()
  replies.set(host, stream([sse(hello), answering.promise]))
  const middle = uuidv7()
  const reader = (await post(middle)).body!.getReader()
  await reader.read()
  await reader.cancel()
  // A stopping process waits for the call, although no response is open any more.
  const drained = settled()
  expect(await Promise.race([drained.then(() => 'settled'), lookup(middle)])).toMatchObject({ status: 'streaming' })
  answering.resolve(rest)
  await drained
  expect(await lookup(middle)).toMatchObject({ billing: {
    state: 'settled', charged_amount: '27', usage: { input_tokens: '12', cached_tokens: '4', output_tokens: '7' },
  }, status: 'interrupted' })

  // The provider confirms that it generated nothing.
  const refusing = Promise.withResolvers<string>()
  replies.set(host, stream([sse({ choices: [{ delta: { role: 'assistant' } }] }), refusing.promise]))
  const nothing = uuidv7()
  const unanswered = (await post(nothing)).body!.getReader()
  await unanswered.read()
  await unanswered.cancel()
  refusing.resolve(sse({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 0, completion_tokens: 0 } }))
  expect(await ended(nothing, 'interrupted')).toMatchObject({ billing: { state: 'released', charged_amount: '0' } })

  // The provider never finishes.
  state.cancelled = 0
  replies.set(host, stream([sse(hello)], 'open'))
  const stuck = uuidv7()
  const abandoned = (await post(stuck)).body!.getReader()
  await abandoned.read()
  await abandoned.cancel()
  expect(await ended(stuck, 'reconciling')).toMatchObject({ billing: { state: 'held' } })
  expect(state.cancelled).toBe(1)
  expect(sent).toHaveLength(4)
  await slotsFreed()
}, { drainMs: 600 }))

live('a client that stops reading holds back the provider until the total limit', () => withChat(async ({
  upstream: { replies, stream, state }, add, post, ended,
}) => {
  function* endless() { while (true) yield sse(hello) }
  replies.set(await add('primary'), stream(endless()))
  const key = uuidv7()
  const response = await post(key)
  await Bun.sleep(150)
  const buffered = state.pulled
  expect(buffered).toBeLessThan(40)
  await Bun.sleep(100)
  expect(state.pulled).toBe(buffered)
  await ended(key, 'reconciling')
  expect(state.cancelled).toBe(1)
  expect(read(await response.text()).frames.at(-1)).toMatchObject({ code: 'HUA_GW_OUTCOME_UNKNOWN' })
}, { totalMs: 1500 }))

live('refused usage and a lost lease never look like success', () => withChat(async ({
  db, upstream: { sent, replies, stream }, add, post, ended, row,
}) => {
  const host = await add('primary')
  const excessive = { ...finalUsage, usage: { prompt_tokens: 12, completion_tokens: 11 } }
  replies.set(host, stream([sse(hello, stopped, excessive, '[DONE]')]))
  const refused = uuidv7()
  expect(read(await (await post(refused)).text())).toMatchObject({ done: false })
  expect(await ended(refused, 'reconciling')).toMatchObject({ billing: { state: 'held' } })
  expect(await row(refused)).toMatchObject({ lease_until: null })

  // Renewals keep a call alive past its lease term, until another holder takes it.
  replies.set(host, stream([sse(hello)], 'open'))
  const taken = uuidv7()
  const response = await post(taken)
  await Bun.sleep(1200)
  expect(await row(taken)).toMatchObject({ status: 'streaming' })
  expect(await db.execute(sql`SELECT id FROM gateway.gateway_llm_calls
    WHERE client_call_id = ${taken} AND lease_until > clock_timestamp()`)).toHaveLength(1)
  await db.execute(sql`UPDATE gateway.gateway_llm_calls SET lease_version = lease_version + 1 WHERE client_call_id = ${taken}`)
  expect(read(await response.text())).toMatchObject({ done: false })
  expect(await row(taken)).toMatchObject({ status: 'streaming', lease_version: '2' })
  expect(sent).toHaveLength(2)
}, { leaseMs: 900 }))
