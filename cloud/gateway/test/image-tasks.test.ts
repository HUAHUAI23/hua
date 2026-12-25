import { expect, it } from 'bun:test'
import { createHash, randomBytes } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { createVolcengineArkSeedreamProCaller, type ProviderOutput } from '@hua/provider-callers'
import { sql } from 'drizzle-orm'
import { BillingSettlements } from '../../api/src/billing/settle.ts'
import type { CloudDatabase } from '../../api/src/db/client.ts'
import { enqueueEvent } from '../../api/src/ops/events.ts'
import { putPricingRule } from '../../api/src/pricing/admin.ts'
import { hasPostgres } from '../../api/test/postgres.ts'
import { RedisAdmission } from '../src/admission/redis.ts'
import { createGatewayApp } from '../src/app.ts'
import { GatewayReservations } from '../src/billing/reserve.ts'
import { GatewaySettlements } from '../src/billing/settle.ts'
import { ChannelKeyring } from '../src/channels/keyring.ts'
import { PlatformChannels } from '../src/channels/platform.ts'
import { ChannelSelector } from '../src/channels/selection.ts'
import { gatewaySchemas } from '../src/contracts/http.ts'
import { claimDue } from '../src/db/leases.ts'
import { prepareSeedream, type ImageSubmission } from '../src/media/image-caller.ts'
import { GatewayImageTasks } from '../src/media/images.ts'
import { GatewayMediaInputs } from '../src/media/inputs.ts'
import { withBilling } from './billing-fixture.ts'
import { startObjectStore } from './object-store.ts'
import { hasRedis, withRedis, type LiveRedis } from './redis-fixture.ts'

const live = it.skipIf(!hasPostgres || !hasRedis)
const { key: model, format } = createVolcengineArkSeedreamProCaller()
const params = {
  prompt: 'private prompt', count: 1, layerDecomposition: false, background: 'opaque',
  optimizePromptMode: 'standard', size: '2K', watermark: false,
}
const output = 'https://images.example/result.png?signature=private'
const credential = randomBytes(32).toString('hex')

async function setup(db: CloudDatabase, billing: Parameters<Parameters<typeof withBilling>[0]>[1],
  redis: LiveRedis, keyPrefix: string, store: ReturnType<typeof startObjectStore>) {
  const account = await billing.account('1000')
  const device = uuidv7()
  const key = uuidv7()
  for (const [size, price] of [['1K', '2'], ['2K', '7']] as const) {
    await db.transaction(tx => putPricingRule(tx, size, { expected_version: '0', rule: {
      task_kind: 'image', metric: 'images', provider: 'fake', model, tier: 'free', spec: { size },
      unit: '1', unit_price: price, starts_at: '1970-01-01T00:00:00.000Z', ends_at: null,
    } }))
  }
  const inputs = new GatewayMediaInputs({
    db, storage: store.storage, ttlSeconds: 60, unavailableRetryAfterSeconds: 1,
    limits: () => ({ maxBytes: 1024, maxInputs: 2, mimes: ['image/png'] }),
  })
  const reservations = new GatewayReservations({
    ...billing.services, bindInputs: inputs.bind,
    mediaBilling: () => ({ provider: 'fake', param: 'count', max: 17, spec: { size: ['1K', '1.5K', '2K'] } }),
  })
  const ledger = new BillingSettlements({ db, enqueueEvent, maxHoldMs: 60_000 })
  const settlements = new GatewaySettlements({ db, api: ledger })
  const channels = new PlatformChannels(db, new ChannelKeyring('v1', new Map([['v1', randomBytes(32)]])))
  const add = async (weight = 1n) => {
    const channel = await channels.create({
      upstream: 'https://ark.example/v3', format, modelAliases: { [model]: 'alias' }, weight,
    }, Buffer.from(credential))
    await db.execute(sql`INSERT INTO gateway.ai_model_capabilities (id, channel_id, model_key, capabilities)
      VALUES (${uuidv7()}, ${channel.channelId}, ${model}, '{"inputs":["image"]}'::jsonb)`)
    return channel
  }
  const sent: { url: string; headers: Headers; body: object }[] = []
  const transfers: (readonly ProviderOutput[])[] = []
  const attempts: string[] = []
  const provider: {
    start?: ImageSubmission['start']
    respond: () => Response
    timeoutMs: number
  } = { respond: () => Response.json({ data: [{ url: output }] }), timeoutMs: 5000 }
  const unused = () => { throw new Error('Unexpected handler') }
  const rule = { limit: 500, windowMs: 60_000 }
  function instance() {
    const tasks = new GatewayImageTasks({
      db, ledger, inputs, reservations, settlements, leaseMs: 30_000, pollMs: 1000,
      get timeoutMs() { return provider.timeoutMs },
      selector: new ChannelSelector(db, channels, { leaseMs: 30_000, capacity: () => 10 }),
      prepare(request, verified) {
        const plan = prepareSeedream(request, verified)
        return { ...plan, start(attempt, transport, signal) {
          attempts.push(attempt.submissionId)
          return (provider.start ?? plan.start)(attempt, transport, signal)
        } }
      },
      transport: { async request(url, init) {
        sent.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) })
        return provider.respond()
      } },
      async transfer(lease, outputs) {
        transfers.push(outputs)
        expect(await db.execute(sql`SELECT status FROM gateway.gateway_tasks WHERE id = ${lease.id}`))
          .toMatchObject([{ status: 'transferring' }])
      },
      delivered: unused,
    })
    return createGatewayApp({
      handlers: {
        findMediaTaskByKey: tasks.findMediaTaskByKey, submitMediaTask: tasks.submitMediaTask,
        prepareMediaInput: input => inputs.prepare(input), findMediaTaskById: unused, cancelMediaTask: unused,
        findChatCall: unused, streamChat: unused,
      },
      api: {
        authenticate: async (accountId, deviceId) => ({ accountId, deviceId }),
        authorize: async () => ({ models: [model], tier: 'free', concurrency: 120, priority: 1, entitlementVersion: 1n }),
      },
      admission: new RedisAdmission(redis, {
        rateLimits: { account: rule, device: rule, ip: rule }, globalConcurrency: 120, leaseTtlMs: 30_000,
        maxWaitMs: 3000, pollIntervalMs: 10, maxWaiters: 120, keyPrefix,
      }),
      retryWindowMs: 600_000, clientIp: () => '192.0.2.1',
    })
  }
  const apps = [instance(), instance()]
  const request = (path: string, body?: object, owner = account, index = 0, taskKey = key) =>
    apps[index]!.fetch(new Request('https://gateway.example/v1/media/' + path, {
      headers: {
        Authorization: `Bearer ${owner}`, 'X-Client-Platform': 'linux', 'X-Client-Version': '1',
        'X-Hua-Device-Id': device, 'Idempotency-Key': taskKey, 'Content-Type': 'application/json',
      },
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
    }))
  const base = { client_task_id: key, model, kind: 'image' }
  const post = (changes: object = {}, index = 0, taskKey = key) => request('tasks', {
    ...base, client_task_id: taskKey, params, inputs: [], ...changes,
  }, account, index, taskKey)
  const upload = async (slot: string) => {
    const bytes = Uint8Array.from(Buffer.from('\x89PNG\r\n\x1a\n' + slot, 'latin1'))
    const ticket = gatewaySchemas.MediaInput.parse(await (await request('inputs', {
      ...base, slot, mime: 'image/png', bytes: String(bytes.length), sha256: createHash('sha256').update(bytes).digest('hex'),
    })).json())
    expect(await store.put(ticket.put_url, bytes, 'image/png')).toBe(200)
    return { id: ticket.input_id, url: 'data:image/png;base64,' + Buffer.from(bytes).toString('base64') }
  }
  const rows = () => db.execute(sql`SELECT * FROM gateway.gateway_tasks`)
  const holds = () => db.execute(sql`SELECT * FROM billing.billing_holds`)
  return { add, attempts, db, holds, key, post, provider, rows, sent, transfers, upload,
    get: (owner = account) => request('tasks/by-key/' + key, undefined, owner) }
}

function withImages(run: (fixture: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  return withBilling((db, fixture) => withRedis(async (redis, prefix) => {
    const store = startObjectStore()
    try {
      await run(await setup(db, fixture, redis, prefix, store))
    } finally {
      await store.stop()
    }
  }))
}

async function snapshot(response: Response) {
  expect(response.status).toBe(202)
  return gatewaySchemas.MediaTask.parse(await response.json())
}

live('submits verified inputs in desktop order and only hands private synchronous outputs to transfer', () =>
  withImages(async ({ add, upload, post, sent, transfers, rows, attempts, get }) => {
    const route = await add()
    const first = await upload('first')
    const second = await upload('second')
    const inputImages = [first, second].map(() => ({ mediaObjectId: uuidv7(), kind: 'image' }))
    const body = { params: { model, params, media: { inputImages } }, inputs: [second.id, first.id] }
    const task = await snapshot(await post(body))
    expect(task).toMatchObject({ status: 'transferring', outputs: [], billing: { state: 'held', held_amount: '7' } })
    expect(sent[0]?.url).toBe('https://ark.example/v3/images/generations')
    expect(sent[0]?.headers.get('Authorization')).toBe(`Bearer ${credential}`)
    expect(sent[0]?.body).toMatchObject({ model: 'alias', prompt: params.prompt, size: '2K', image: [second.url, first.url] })
    expect(transfers).toEqual([[{ url: output, mimeType: 'image/png' }]])
    const stored = await rows()
    expect(stored).toMatchObject([{
      channel_id: route.channelId, channel_revision: '1', submission_id: attempts[0], prompt_len: String(params.prompt.length),
    }])
    for (const secret of [credential, output, params.prompt, first.url]) {
      expect(JSON.stringify([stored, task])).not.toContain(secret)
    }
    expect(await snapshot(await post(body))).toEqual(task)
    expect(await (await get()).json()).toEqual(task)
    expect((await get(uuidv7())).status).toBe(404)
    expect((await post({ ...body, inputs: [first.id, second.id] })).status).toBe(409)
    expect(attempts).toHaveLength(1)
  }))

live('two gateway instances accept 100 identical requests once and retain the asynchronous receipt', () =>
  withImages(async ({ add, post, provider, attempts, rows, holds, transfers, get }) => {
    const route = await add()
    provider.start = async () => ({ status: 'running', providerTaskId: 'job-123', retryAfterMs: 60_000 })
    const before = Date.now()
    const tasks = await Promise.all(Array.from({ length: 100 }, async (_, index) => snapshot(await post({}, index % 2))))
    const task = gatewaySchemas.MediaTask.parse(await (await get()).json())
    expect(new Set(tasks.map(item => item.id))).toEqual(new Set([task.id]))
    expect(task).toMatchObject({ status: 'running', billing: { state: 'held', held_amount: '7' } })
    expect(attempts).toHaveLength(1)
    expect(transfers).toHaveLength(0)
    expect(await holds()).toHaveLength(1)
    const stored = await rows()
    expect(stored).toMatchObject([{
      channel_id: route.channelId, channel_revision: '1', submission_id: attempts[0],
      provider_task_id: 'job-123', status: 'running', lease_until: null,
    }])
    expect(Date.parse(String(stored[0]!.next_check_at))).toBeGreaterThanOrEqual(before + 60_000)
    expect(JSON.stringify(task)).not.toContain('job-123')
  }))

live('refuses invalid requests and missing prices before calling a channel and freezes the validated size', () =>
  withImages(async ({ add, attempts, holds, rows, post }) => {
    await add()
    for (const patch of [{ size: '4K' }, { size: undefined }, { prompt: '' }, { priceTier: 'cheap' }]) {
      expect((await post({ params: { ...params, ...patch } })).status).toBe(400)
    }
    const unpriced = await post({ params: { ...params, size: '1.5K' } })
    expect(unpriced.status).toBe(503)
    expect(await unpriced.json()).toMatchObject({ code: 'HUA_GW_PRICE_UNAVAILABLE' })
    expect(attempts).toHaveLength(0)
    expect(await holds()).toHaveLength(0)
    expect(await rows()).toHaveLength(0)
    expect((await snapshot(await post({ params: { ...params, size: '1K' } }))).billing.held_amount).toBe('2')
    expect((await snapshot(await post({}, 0, uuidv7()))).billing.held_amount).toBe('7')
  }))

for (const failure of ['timeout', '5xx', 'missing ID', 'malformed receipt'] as const) {
  live(`${failure} keeps the original route and hold without trying the spare channel`, () =>
    withImages(async ({ add, attempts, db, post, provider, rows }) => {
      const route = await add()
      await add(0n)
      if (failure === 'timeout') {
        provider.timeoutMs = 30
        provider.start = (_attempt, _transport, signal) => new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      } else if (failure === '5xx') {
        provider.respond = () => new Response('busy', { status: 503 })
      } else {
        provider.start = async () => ({ status: 'running', ...(failure === 'missing ID' ? {} : { providerTaskId: output }) })
      }
      const task = await snapshot(await post())
      expect(task).toMatchObject({ status: 'reconciling', error_code: 'HUA_GW_OUTCOME_UNKNOWN', billing: { state: 'held' } })
      expect(await rows()).toMatchObject([{
        status: 'reconciling', channel_id: route.channelId, submission_id: attempts[0], provider_task_id: null,
      }])
      expect(await claimDue(db, { kind: 'media', id: task.id }, 30_000)).not.toBeNull()
      expect(await snapshot(await post())).toEqual(task)
      expect(attempts).toHaveLength(1)
    }))
}

live('releases the hold on a definite refusal and never retries invalid content', () =>
  withImages(async ({ add, attempts, get, post, provider }) => {
    expect((await post({}, 0, uuidv7())).status).toBe(503)
    await add()
    await add(0n)
    provider.respond = () => new Response('refused', { status: 400 })
    expect((await post()).status).toBe(502)
    expect(await (await get()).json()).toMatchObject({
      status: 'failed', error_code: 'HUA_GW_UPSTREAM_REJECTED', billing: { state: 'released', charged_amount: '0' },
    })
    expect(attempts).toHaveLength(1)
  }))

live('keeps a usable receipt for reconciliation when the reported success contains no outputs', () =>
  withImages(async ({ add, attempts, provider, rows, post }) => {
    await add()
    await add(0n)
    provider.start = async () => ({ status: 'succeeded', providerTaskId: 'job-42', outputs: [] })
    const task = await snapshot(await post())
    expect(task.status).toBe('reconciling')
    expect(await rows()).toMatchObject([{ provider_task_id: 'job-42', lease_until: null }])
    expect(attempts).toHaveLength(1)
  }))
