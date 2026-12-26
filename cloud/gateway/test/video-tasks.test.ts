import { expect, it } from 'bun:test'
import { createHash, randomBytes } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import {
  createVolcengineArkSeedreamProCaller,
  VOLCENGINE_ARK_FORMAT,
  VOLCENGINE_SEEDANCE_2_0_FAST_KEY,
  VOLCENGINE_SEEDANCE_2_0_KEY,
  type ProviderOutput,
} from '@hua/provider-callers'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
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
import { prepareSeedream } from '../src/media/image-caller.ts'
import { GatewayMediaInputs } from '../src/media/inputs.ts'
import { GatewayCleanup } from '../src/cleanup.ts'
import { GatewayMediaTasks } from '../src/media/tasks.ts'
import { prepareSeedance, type VideoSubmission } from '../src/media/video-caller.ts'
import { GatewayVideoTasks } from '../src/media/videos.ts'
import { withBilling } from './billing-fixture.ts'
import { startObjectStore } from './object-store.ts'
import { hasRedis, withRedis, type LiveRedis } from './redis-fixture.ts'
import { captureLogs, leaks, storedText } from './sensitive.ts'

const live = it.skipIf(!hasPostgres || !hasRedis)
const model = VOLCENGINE_SEEDANCE_2_0_KEY
const fastModel = VOLCENGINE_SEEDANCE_2_0_FAST_KEY
const { key: imageModel } = createVolcengineArkSeedreamProCaller()
const params = {
  prompt: 'private harbor prompt',
  durationSeconds: 6,
  resolution: '1080p',
  ratio: 'adaptive',
  generateAudio: true,
  returnLastFrame: true,
}
const providerReceipt = 'cgt-video-001'
const credential = randomBytes(32).toString('hex')
const mp4Bytes = Uint8Array.from(Buffer.from('\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom', 'latin1'))

async function setup(
  db: CloudDatabase,
  billing: Parameters<Parameters<typeof withBilling>[0]>[1],
  redis: LiveRedis,
  keyPrefix: string,
  store: ReturnType<typeof startObjectStore>,
  unified = false,
) {
  const account = await billing.account('1000')
  const device = uuidv7()
  const key = uuidv7()
  for (const [resolution, price] of [['720p', '5'], ['1080p', '8']] as const) {
    await db.transaction(tx => putPricingRule(tx, `video-${resolution}`, {
      expected_version: '0',
      rule: {
        task_kind: 'video',
        metric: 'milliseconds',
        provider: 'volcengine',
        model,
        tier: 'free',
        spec: { resolution },
        unit: '1000',
        unit_price: price,
        starts_at: '1970-01-01T00:00:00.000Z',
        ends_at: null,
      },
    }))
  }
  await db.transaction(tx => putPricingRule(tx, 'image-2k', {
    expected_version: '0',
    rule: {
      task_kind: 'image',
      metric: 'images',
      provider: 'volcengine',
      model: imageModel,
      tier: 'free',
      spec: { size: '2K' },
      unit: '1',
      unit_price: '7',
      starts_at: '1970-01-01T00:00:00.000Z',
      ends_at: null,
    },
  }))

  const inputs = new GatewayMediaInputs({
    db,
    storage: store.storage,
    ttlSeconds: 60,
    unavailableRetryAfterSeconds: 1,
    limits: kind => kind === 'video'
      ? { maxBytes: 4096, maxInputs: 4, mimes: ['image/png', 'video/mp4'] }
      : { maxBytes: 1024, maxInputs: 2, mimes: ['image/png'] },
  })
  const reservations = new GatewayReservations({
    ...billing.services,
    bindInputs: inputs.bind,
    mediaBilling: (kind, requestedModel) => {
      if (kind === 'image' && requestedModel === imageModel) {
        return { provider: 'volcengine', param: 'count', max: 17, spec: { size: ['1K', '2K'] } }
      }
      if (kind === 'video' && (requestedModel === model || requestedModel === fastModel)) {
        return {
          provider: 'volcengine',
          param: 'durationSeconds',
          max: 15,
          spec: { resolution: ['480p', '720p', '1080p'] },
        }
      }
      return undefined
    },
  })
  const ledger = new BillingSettlements({ db, enqueueEvent, maxHoldMs: 60_000 })
  const settlements = new GatewaySettlements({ db, api: ledger })
  const channels = new PlatformChannels(db, new ChannelKeyring('v1', new Map([['v1', randomBytes(32)]])))
  const add = async (weight = 1n, inputKinds: readonly string[] = ['image', 'video']) => {
    const channel = await channels.create({
      upstream: 'https://ark.example/v3',
      format: VOLCENGINE_ARK_FORMAT,
      modelAliases: { [model]: 'ep-seedance-20', [imageModel]: 'ep-seedream-pro' },
      weight,
    }, Buffer.from(credential))
    for (const supportedModel of [model, fastModel, imageModel]) {
      await db.execute(sql`
        INSERT INTO gateway.ai_model_capabilities (id, channel_id, model_key, capabilities)
        VALUES (${uuidv7()}, ${channel.channelId}, ${supportedModel}, ${JSON.stringify({ inputs: inputKinds })}::jsonb)`)
    }
    return channel
  }

  const sent: { url: string; headers: Headers; body: object }[] = []
  const transfers: (readonly ProviderOutput[])[] = []
  const attempts: string[] = []
  const provider: {
    start?: VideoSubmission['start']
    respond: (attemptIndex: number) => Response
    timeoutMs: number
  } = {
    respond: () => Response.json({ id: providerReceipt, status: 'queued' }),
    timeoutMs: 5000,
  }
  const unused = () => { throw new Error('Unexpected handler') }
  const rule = { limit: 500, windowMs: 60_000 }

  function instance() {
    const selector = new ChannelSelector(db, channels, { leaseMs: 30_000, capacity: () => 10 })
    const transport = {
      async request(url: RequestInfo | URL, init?: RequestInit) {
        const index = sent.length
        sent.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) })
        return provider.respond(index)
      },
    }
    const wrapVideo: typeof prepareSeedance = (request, verified) => {
      const plan = prepareSeedance(request, verified)
      return {
        ...plan,
        start(attempt, innerTransport, signal) {
          attempts.push(attempt.submissionId)
          return (provider.start ?? plan.start)(attempt, innerTransport, signal)
        },
      }
    }
    const tasks = unified
      ? new GatewayMediaTasks({
          db, ledger, inputs, reservations, settlements, selector, transport,
          leaseMs: 30_000, pollMs: 2000,
          get timeoutMs() { return provider.timeoutMs },
          image: prepareSeedream,
          video: wrapVideo,
          async transfer(_lease, outputs) { transfers.push(outputs) },
          delivered: unused,
        })
      : new GatewayVideoTasks({
          db, ledger, inputs, reservations, settlements, selector, transport,
          leaseMs: 30_000, pollMs: 2000,
          get timeoutMs() { return provider.timeoutMs },
          prepare: wrapVideo,
          async transfer(_lease, outputs) { transfers.push(outputs) },
          delivered: unused,
        })

    return createGatewayApp({
      handlers: {
        findMediaTaskByKey: tasks.findMediaTaskByKey,
        submitMediaTask: tasks.submitMediaTask,
        prepareMediaInput: input => inputs.prepare(input),
        findMediaTaskById: unused,
        cancelMediaTask: unused,
        findChatCall: unused,
        streamChat: unused,
      },
      api: {
        authenticate: async (accountId, deviceId) => ({ accountId, deviceId }),
        authorize: async () => ({
          models: [model, fastModel, imageModel],
          tier: 'free',
          concurrency: 120,
          priority: 1,
          entitlementVersion: 1n,
        }),
      },
      admission: new RedisAdmission(redis, {
        rateLimits: { account: rule, device: rule, ip: rule },
        globalConcurrency: 120,
        leaseTtlMs: 30_000,
        maxWaitMs: 3000,
        pollIntervalMs: 10,
        maxWaiters: 120,
        keyPrefix,
      }),
      retryWindowMs: 600_000,
      clientIp: () => '192.0.2.1',
    })
  }

  const apps = [instance(), instance()]
  const request = (path: string, body?: object, owner = account, index = 0, taskKey = key) =>
    apps[index]!.fetch(new Request('https://gateway.example/v1/media/' + path, {
      headers: {
        Authorization: `Bearer ${owner}`,
        'X-Client-Platform': 'linux',
        'X-Client-Version': '1',
        'X-Hua-Device-Id': device,
        'Idempotency-Key': taskKey,
        'Content-Type': 'application/json',
      },
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
    }))
  const base = { client_task_id: key, model, kind: 'video' }
  const post = (changes: object = {}, index = 0, taskKey = key) => request('tasks', {
    ...base, client_task_id: taskKey, params, inputs: [], ...changes,
  }, account, index, taskKey)
  const upload = async (slot: string, kind: 'png' | 'mp4' = 'png') => {
    const mime = kind === 'png' ? 'image/png' : 'video/mp4'
    const bytes = kind === 'png'
      ? Uint8Array.from(Buffer.from('\x89PNG\r\n\x1a\n' + slot, 'latin1'))
      : mp4Bytes
    const ticket = gatewaySchemas.MediaInput.parse(await (await request('inputs', {
      ...base,
      slot,
      mime,
      bytes: String(bytes.length),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })).json())
    expect(await store.put(ticket.put_url, bytes, mime)).toBe(200)
    return {
      id: ticket.input_id,
      bytes,
    }
  }
  const rows = () => db.execute(sql`SELECT * FROM gateway.gateway_tasks ORDER BY created_at`)
  const holds = () => db.execute(sql`SELECT * FROM billing.billing_holds ORDER BY created_at`)
  return {
    account, add, attempts, db, holds, key, post, provider, request, rows, sent, store, transfers, upload,
    get: (owner = account, taskKey = key) => request('tasks/by-key/' + taskKey, undefined, owner, 0, taskKey),
  }
}

function withVideos(
  run: (fixture: Awaited<ReturnType<typeof setup>>) => Promise<void>,
  unified = false,
) {
  return withBilling((db, fixture) => withRedis(async (redis, prefix) => {
    const store = startObjectStore()
    try {
      await run(await setup(db, fixture, redis, prefix, store, unified))
    } finally {
      await store.stop()
    }
  }))
}

async function snapshot(response: Response) {
  const body: unknown = await response.json()
  expect({ status: response.status, body }).toMatchObject({ status: 202 })
  return gatewaySchemas.MediaTask.parse(body)
}

live('routes multi-kind inputs to capable channels, saves provider_task_id and recovers lost 202 by key', () =>
  withVideos(async ({ account, add, upload, post, sent, store, rows, holds, attempts, get, key }) => {
    await add(9n, ['image'])
    const route = await add(1n, ['image', 'video'])
    const image = await upload('ref-image', 'png')
    const clip = await upload('ref-video', 'mp4')
    const desktopConfig = {
      model,
      params,
      media: {
        referenceImages: [{ mediaObjectId: uuidv7(), kind: 'image', role: 'reference' }],
        referenceVideos: [{ mediaObjectId: uuidv7(), kind: 'video', role: 'reference' }],
        referenceAudios: [],
      },
    }
    const before = Date.now()
    const body = { params: desktopConfig, inputs: [image.id, clip.id] }
    const task = await snapshot(await post(body))
    expect(task).toMatchObject({
      kind: 'video',
      model,
      status: 'running',
      outputs: [],
      billing: { state: 'held', held_amount: '48' },
    })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.url).toBe('https://ark.example/v3/contents/generations/tasks')
    expect(sent[0]?.headers.get('Authorization')).toBe(`Bearer ${credential}`)
    const imageUrl = `data:image/png;base64,${Buffer.from(image.bytes).toString('base64')}`
    const { content } = z.object({ content: z.array(z.unknown()) }).parse(sent[0]?.body)
    const { video_url: { url: clipUrl } } = z.object({ video_url: z.object({ url: z.string() }) }).parse(content[2])
    expect(clipUrl).toStartWith(`https://upload.example.test/temporary/gateway/${account}/${key}/input/${clip.id}?`)
    store.state.now = () => Date.now() + 48 * 60 * 60 * 1000
    expect(await (await store.get(clipUrl)).bytes()).toEqual(clip.bytes)
    expect(sent[0]?.body).toMatchObject({
      model: 'ep-seedance-20',
      duration: 6,
      resolution: '1080p',
      ratio: 'adaptive',
      return_last_frame: true,
      generate_audio: true,
      content: [
        { type: 'text', text: params.prompt },
        { type: 'image_url', image_url: { url: imageUrl }, role: 'reference_image' },
        { type: 'video_url', video_url: { url: clipUrl }, role: 'reference_video' },
      ],
    })
    const stored = await rows()
    expect(stored).toMatchObject([{
      id: task.id,
      kind: 'video',
      channel_id: route.channelId,
      channel_revision: '1',
      submission_id: attempts[0],
      provider_task_id: providerReceipt,
      prompt_len: String(params.prompt.length),
      status: 'running',
      lease_until: null,
    }])
    expect(Date.parse(String(stored[0]!.next_check_at))).toBeGreaterThanOrEqual(before + 2000)

    for (const secret of [credential, params.prompt, imageUrl, clipUrl, 'X-Amz-Signature']) {
      expect(JSON.stringify([stored, task])).not.toContain(secret)
    }
    expect(JSON.stringify(task)).not.toContain(providerReceipt)

    // Lost-202 recovery by original account & key, unsent 404 without freezing, and cross-account 404 isolation.
    const recovered = await get()
    expect(recovered.status).toBe(200)
    expect(await recovered.json()).toEqual(task)
    expect((await get(undefined, uuidv7())).status).toBe(404)
    expect((await get(uuidv7())).status).toBe(404)
    expect(await snapshot(await post(body))).toEqual(task)
    expect((await post({ ...body, inputs: [clip.id, image.id] })).status).toBe(409)
    expect(attempts).toHaveLength(1)
    expect(await holds()).toHaveLength(1)
  }))

live('keeps the sent URL readable when another submission renews the input during verification', () =>
  withVideos(async ({ add, db, post, sent, store, upload }) => {
    await add()
    const clip = await upload('ref-video', 'mp4')
    const written = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const write = store.storage.write.bind(store.storage)
    store.storage.write = async (...args) => {
      store.storage.write = write
      await write(...args)
      written.resolve()
      await resume.promise
    }
    const first = post({ inputs: [clip.id] })
    await written.promise
    await db.execute(sql`UPDATE gateway.gateway_temp_objects SET expires_at = clock_timestamp()`)
    await upload('ref-video', 'mp4')
    // Verifies the new round, then fails before any task exists.
    expect((await post({ inputs: [clip.id], params: { ...params, durationSeconds: 99 } }, 1)).status).toBe(400)
    resume.resolve()
    await snapshot(await first)

    const { content } = z.object({ content: z.array(z.unknown()) }).parse(sent[0]?.body)
    const { video_url: { url } } = z.object({ video_url: z.object({ url: z.string() }) }).parse(content[1])
    const cleanup = new GatewayCleanup({
      db, storage: store.storage, alert: async () => {}, clock: () => new Date(Date.now() + 6 * 60_000),
      limits: { intervalMs: 60_000, retryMs: 60_000, graceMs: 5 * 60_000, alertAfterMs: 60_000, batchSize: 10 },
    })
    // The retired round goes; the object the running task was given stays.
    expect(await cleanup.removeObjects()).toBe(1)
    expect((await store.get(url)).status).toBe(200)
  }))

live('keeps signed video URLs out of errors and task records when Ark echoes the request', () =>
  withVideos(async ({ add, get, post, provider, rows, sent, upload }) => {
    await add()
    const clip = await upload('ref-video', 'mp4')
    provider.respond = index => Response.json({
      error: { code: 'InvalidParameter', message: JSON.stringify(sent[index]!.body) },
    }, { status: 400 })
    const response = await post({ inputs: [clip.id] })
    expect(response.status).toBe(502)
    expect(JSON.stringify(sent[0]!.body)).toContain('X-Amz-Signature')
    expect(await response.text()).not.toContain('X-Amz-Signature')
    expect(await (await get()).text()).not.toContain('X-Amz-Signature')
    expect(JSON.stringify(await rows())).not.toContain('X-Amz-Signature')
  }))

live('keeps prompts, provider errors, keys and signed URLs out of media logs, tables and errors', () =>
  withVideos(async ({ add, db, get, post, provider, sent, upload }) => {
    const logs = captureLogs()
    try {
      await add()
      const clip = await upload('ref-video', 'mp4')
      const vendorError = 'canary-vendor-error-5d08'
      provider.respond = index => Response.json({
        error: { code: vendorError, message: `${vendorError} ${JSON.stringify(sent[index]!.body)}` },
      }, { status: 400 })
      const response = await post({ inputs: [clip.id] })
      expect(response.status).toBe(502)
      expect(JSON.stringify(sent[0]!.body)).toContain(params.prompt)
      expect(leaks({ prompt: params.prompt, vendorError, channelKey: credential, signature: 'X-Amz-Signature' }, {
        logs: logs.lines,
        tables: await storedText(db),
        errors: [await response.text(), await (await get()).text()],
      })).toEqual([])
    } finally {
      logs.restore()
    }
  }))

live('two gateway instances accept 100 identical video submissions once and persist the provider receipt', () =>
  withVideos(async ({ add, post, provider, attempts, rows, holds, get }) => {
    const route = await add()
    provider.start = async () => ({ status: 'running', providerTaskId: 'cgt-concurrent-77', retryAfterMs: 45_000 })
    const before = Date.now()
    const tasks = await Promise.all(Array.from({ length: 100 }, async (_, index) => snapshot(await post({}, index % 2))))
    const task = gatewaySchemas.MediaTask.parse(await (await get()).json())
    expect(new Set(tasks.map(item => item.id))).toEqual(new Set([task.id]))
    expect(task).toMatchObject({ status: 'running', billing: { state: 'held', held_amount: '48' } })
    expect(attempts).toHaveLength(1)
    expect(await holds()).toHaveLength(1)
    const stored = await rows()
    expect(stored).toMatchObject([{
      channel_id: route.channelId,
      channel_revision: '1',
      submission_id: attempts[0],
      provider_task_id: 'cgt-concurrent-77',
      status: 'running',
      lease_until: null,
    }])
    expect(Date.parse(String(stored[0]!.next_check_at))).toBeGreaterThanOrEqual(before + 45_000)
  }))

live('validates duration and resolution before calling a channel and freezes by #712 specification rules', () =>
  withVideos(async ({ add, attempts, holds, rows, post }) => {
    await add()
    for (const bad of [
      { params: { ...params, durationSeconds: 3 } },
      { params: { ...params, durationSeconds: 16 } },
      { params: { ...params, durationSeconds: 0 } },
      { params: { ...params, resolution: '4K' } },
      { params: { ...params, resolution: undefined } },
      { params: { ...params, prompt: '' } },
      { params: { ...params, priceTier: 'cheap' } },
      { model: fastModel, params: { ...params, resolution: '1080p' } },
      { kind: 'image' },
    ]) {
      expect((await post(bad)).status).toBe(400)
    }
    const unpriced = await post({ params: { ...params, resolution: '480p' } })
    expect(unpriced.status).toBe(503)
    expect(await unpriced.json()).toMatchObject({ code: 'HUA_GW_PRICE_UNAVAILABLE' })
    expect(attempts).toHaveLength(0)
    expect(await holds()).toHaveLength(0)
    expect(await rows()).toHaveLength(0)

    expect((await snapshot(await post({ params: { ...params, durationSeconds: 6, resolution: '720p' } }))).billing.held_amount).toBe('30')
    expect((await snapshot(await post({ params: { ...params, durationSeconds: 6, resolution: '1080p' } }, 0, uuidv7()))).billing.held_amount).toBe('48')
    expect((await snapshot(await post({ params: { ...params, durationSeconds: -1, resolution: '1080p' } }, 0, uuidv7()))).billing.held_amount).toBe('120')
  }))

for (const failure of ['timeout', '5xx', 'missing ID', 'malformed receipt', 'duplicate receipt'] as const) {
  live(`${failure} marks the video task reconciling without switching channels or resending`, () =>
    withVideos(async ({ add, attempts, db, post, provider, rows }) => {
      const route = await add()
      await add(0n)
      if (failure === 'duplicate receipt') {
        await snapshot(await post({}, 0, uuidv7()))
      }
      const baselineAttempts = attempts.length
      if (failure === 'timeout') {
        provider.timeoutMs = 30
        provider.start = (_attempt, _transport, signal) => new Promise((_, reject) => {
          signal.addEventListener('abort', () => { reject(signal.reason) }, { once: true })
        })
      } else if (failure === '5xx') {
        provider.respond = () => new Response('upstream overload', { status: 503 })
      } else if (failure === 'missing ID') {
        provider.respond = () => Response.json({ status: 'queued' })
      } else if (failure === 'malformed receipt') {
        provider.start = async () => ({ status: 'running', providerTaskId: 'https://ark.example/tasks/1' })
      }
      const task = await snapshot(await post())
      expect(task).toMatchObject({
        status: 'reconciling',
        error_code: 'HUA_GW_OUTCOME_UNKNOWN',
        billing: { state: 'held', held_amount: '48' },
      })
      const stored = (await rows()).filter(row => row.id === task.id)
      expect(stored).toMatchObject([{
        status: 'reconciling',
        channel_id: route.channelId,
        submission_id: attempts[baselineAttempts],
        provider_task_id: null,
      }])
      expect(await claimDue(db, { kind: 'media', id: task.id }, 30_000)).not.toBeNull()
      expect(await snapshot(await post())).toEqual(task)
      expect(attempts).toHaveLength(baselineAttempts + 1)
    }))
}

live('fails over once on an unpaid channel 429 and releases the hold on a definite refusal', () =>
  withVideos(async ({ add, attempts, get, holds, post, provider, rows }) => {
    expect((await post({}, 0, uuidv7())).status).toBe(503)
    await add(5n)
    const spare = await add(1n)
    provider.respond = index => index === 0
      ? new Response(JSON.stringify({ error: { code: 'RateLimitExceeded' } }), { status: 429, headers: { 'Retry-After': '5' } })
      : Response.json({ id: 'cgt-spare-09', status: 'queued' })
    const failoverKey = uuidv7()
    const accepted = await snapshot(await post({}, 0, failoverKey))
    expect(accepted).toMatchObject({ status: 'running', billing: { state: 'held', held_amount: '48' } })
    expect(attempts).toHaveLength(2)
    expect(await holds()).toMatchObject([
      { status: 'released' },
      { status: 'held', amount: '48' },
    ])
    expect((await rows()).filter(row => row.id === accepted.id)).toMatchObject([{
      id: accepted.id,
      channel_id: spare.channelId,
      provider_task_id: 'cgt-spare-09',
    }])

    provider.respond = () => Response.json(
      { error: { code: 'InputVideoSensitiveContentDetected', message: 'blocked' } },
      { status: 400 },
    )
    expect((await post()).status).toBe(502)
    expect(await (await get()).json()).toMatchObject({
      status: 'failed',
      error_code: 'HUA_GW_UPSTREAM_REJECTED',
      billing: { state: 'released', charged_amount: '0' },
    })
    expect(attempts).toHaveLength(3)
  }))

live('unified GatewayMediaTasks dispatches both image and video requests on the same endpoint', () =>
  withVideos(async ({ add, post, provider, request }) => {
    await add()
    const videoKey = uuidv7()
    const video = await snapshot(await post({}, 0, videoKey))
    expect(video).toMatchObject({ kind: 'video', status: 'running', billing: { held_amount: '48' } })

    provider.respond = () => Response.json({ data: [{ url: 'https://images.example/out.png' }] })
    const imgKey = uuidv7()
    const image = await snapshot(await request('tasks', {
      client_task_id: imgKey,
      kind: 'image',
      model: imageModel,
      params: {
        prompt: 'harbor',
        count: 1,
        layerDecomposition: false,
        background: 'opaque',
        optimizePromptMode: 'standard',
        size: '2K',
        watermark: false,
      },
      inputs: [],
    }, undefined, 0, imgKey))
    expect(image).toMatchObject({ kind: 'image', status: 'transferring', billing: { held_amount: '7' } })
  }, true))
