import { beforeAll, afterAll, describe, expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { createAuthApp, RouteRepository } from '../../api/test/auth-fixture.ts'
import { clientHeaders, device, signIn } from '../../api/test/auth-contract.ts'
import type { DeviceInfo } from '../../api/src/auth/contracts.ts'
import {
  createGatewayApp,
  digestGatewayRequest,
  type GatewayHandlers,
  type OwnedChatCall,
  type OwnedMediaTask,
} from '../src/app.ts'
import { GatewayHttpError } from '../src/admission/errors.ts'
import { createOnlineAuthenticator } from '../src/admission/identity.ts'
import { RedisAdmission, type AdmissionConfig, type RedisEvalClient } from '../src/admission/redis.ts'
import type { GatewayKind, Reservation } from '../src/contracts/cloud-api.ts'
import type { ChatCall, MediaTask } from '../src/contracts/http.ts'
import { FakeCloudApi } from './fake-cloud-api.ts'
import { readJson, recoveryContract, video, type Client } from './http-contract.ts'
import { hasRedis, withRedis, type LiveRedis } from './redis-fixture.ts'

const redisDescribe = describe.skipIf(!hasRedis)

function heldBilling(reservation: Reservation) {
  return {
    state: 'held' as const,
    held_amount: String(reservation.H),
    price_version: String(reservation.priceVersion),
    charged_amount: null,
    usage: null,
  }
}

type StoredInput = {
  id: string
  accountId: string
  clientTaskId: string
  kind: 'image' | 'video'
  model: string
  slot: string
  paramsHash: string
  verified: boolean
  expiresAtMs: number
}

class MultiUserRepository extends RouteRepository {
  readonly credentials = new Map<string, string>()

  ensureUser(email: string, nowMs: number) {
    const normalized = email.trim().toLowerCase()
    const existing = this.credentials.get(normalized)
    if (existing) return
    const nextUserId = uuidv7(nowMs)
    const nextAccountId = uuidv7(nowMs)
    this.credentials.set(normalized, nextUserId)
    this.profiles.set(nextUserId, {
      userId: nextUserId,
      accountId: nextAccountId,
      displayName: normalized,
      avatarUrl: null,
      membershipTier: 'free',
    })
  }

  override async findCredential(username: string) {
    const foundUser = this.credentials.get(username)
    if (foundUser) return { userId: foundUser, passwordHash: 'test-password-hash' }
    return super.findCredential(username)
  }
}

function buildHarness(options: {
  redis: RedisEvalClient
  keyPrefix: string
  nowMs?: number
  admissionOverrides?: Partial<AdmissionConfig>
  onStreamStart?: () => { stream: ReadableStream<Uint8Array> } | undefined
}) {
  let baseMs = options.nowMs ?? Date.parse('2026-12-31T23:59:45Z')
  const startedPerf = performance.now()
  const readNowMs = () => baseMs + Math.floor(performance.now() - startedPerf)
  const nowDate = new Date(baseMs)
  const advance = (ms: number) => {
    baseMs += ms
    nowDate.setTime(readNowMs())
  }

  const cloudApi = new FakeCloudApi(nowDate)
  const baseRules = [...cloudApi.pricing.rules]
  for (const tier of ['pro', 'studio']) {
    for (const [metric, rule] of baseRules) {
      cloudApi.pricing.rules.set(`${tier}:${metric}`, { ...rule, tier })
    }
  }
  const repository = new MultiUserRepository()
  const authFixture = createAuthApp(repository, nowDate)
  const authenticate = createOnlineAuthenticator(authFixture.auth)

  let redisHealthy = true
  const switchableRedis: RedisEvalClient = {
    eval(script, evalOptions) {
      if (!redisHealthy) return Promise.reject(new Error('Redis connection lost'))
      return options.redis.eval(script, evalOptions)
    },
  }

  const admission = new RedisAdmission(switchableRedis, {
    rateLimits: {
      account: { limit: 20, windowMs: 60_000 },
      device: { limit: 15, windowMs: 60_000 },
      ip: { limit: 25, windowMs: 60_000 },
    },
    globalConcurrency: 8,
    leaseTtlMs: 5_000,
    renewIntervalMs: 1_000,
    maxWaitMs: 300,
    pollIntervalMs: 25,
    maxWaiters: 8,
    unavailableRetryAfterSeconds: 4,
    keyPrefix: options.keyPrefix,
    now: () => readNowMs(),
    ...options.admissionOverrides,
  })

  const calls = new Map<string, OwnedChatCall>()
  const tasksById = new Map<string, OwnedMediaTask & { holdId: string; cancelRequested: boolean }>()
  const inputs = new Map<string, StoredInput>()
  const submissions: string[] = []
  const submittedOrder: string[] = []
  let reservations = 0
  let streamHook = options.onStreamStart

  const handlers: GatewayHandlers = {
    async findChatCall(accountId, clientCallId) {
      return calls.get(`${accountId}/${clientCallId}`) ?? null
    },
    async findMediaTaskByKey(accountId, clientTaskId) {
      for (const task of tasksById.values()) {
        if (task.accountId === accountId && task.snapshot.client_task_id === clientTaskId) {
          return { accountId: task.accountId, paramsHash: task.paramsHash, snapshot: refreshOutputs(task.snapshot) }
        }
      }
      return null
    },
    async findMediaTaskById(id) {
      const task = tasksById.get(id)
      if (!task) return null
      return { accountId: task.accountId, paramsHash: task.paramsHash, snapshot: refreshOutputs(task.snapshot) }
    },
    async streamChat({ client, authorization, idempotencyKey, paramsHash, request }) {
      const callId = uuidv7(readNowMs())
      let hold: Reservation
      try {
        reservations++
        hold = await cloudApi.transact(tx => cloudApi.reserve(
          tx,
          client.accountId,
          { kind: 'llm', id: callId },
          authorization.entitlementVersion,
          { taskKind: 'llm', model: request.model, provider: 'fake' },
          { input_tokens: 3n, output_tokens: BigInt(request.max_tokens) },
        ))
      } catch (error) {
        reservations--
        if (error instanceof Error && error.message === 'Insufficient credits') {
          throw new GatewayHttpError('HUA_GW_INSUFFICIENT_CREDITS', 'Insufficient credits')
        }
        throw error
      }
      submissions.push(callId)
      const custom = streamHook?.()
      if (custom) {
        const snapshot: ChatCall = { id: callId, status: 'streaming', billing: heldBilling(hold) }
        calls.set(`${client.accountId}/${idempotencyKey}`, { accountId: client.accountId, paramsHash, snapshot })
        return new Response(custom.stream, {
          headers: { 'Content-Type': 'text/event-stream', 'X-Hua-Call-Id': callId },
        })
      }

      const usage = { input_tokens: 3n, cached_tokens: 1n, output_tokens: 1n }
      const settled = await cloudApi.transact(tx => cloudApi.settle(tx, hold.holdId, usage, 'fake'))
      const snapshot: ChatCall = {
        id: callId,
        status: 'succeeded',
        billing: {
          ...heldBilling(hold),
          state: 'settled',
          charged_amount: String(settled.C),
          usage: { input_tokens: '3', cached_tokens: '1', output_tokens: '1' },
        },
      }
      calls.set(`${client.accountId}/${idempotencyKey}`, { accountId: client.accountId, paramsHash, snapshot })
      const base = {
        id: callId,
        object: 'chat.completion.chunk' as const,
        created: Math.floor(readNowMs() / 1000),
        model: request.model,
      }
      const events = [
        `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }] })}\n\n`,
        `data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } })}\n\n`,
        'data: [DONE]\n\n',
      ]
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const event of events) controller.enqueue(encoder.encode(event))
          controller.close()
        },
      })
      return new Response(stream, {
        headers: { 'Content-Type': 'text/event-stream', 'X-Hua-Call-Id': callId },
      })
    },
    async prepareMediaInput({ client, paramsHash, request }) {
      const existing = [...inputs.values()].find(item =>
        item.accountId === client.accountId
        && item.clientTaskId === request.client_task_id
        && item.slot === request.slot)
      if (existing && existing.paramsHash !== paramsHash) {
        throw new GatewayHttpError('HUA_GW_KEY_CONFLICT', 'Input slot already bound to different content')
      }
      const id = existing?.id ?? uuidv7(readNowMs())
      const expiresAtMs = readNowMs() + 60_000
      inputs.set(id, {
        id,
        accountId: client.accountId,
        clientTaskId: request.client_task_id,
        kind: request.kind,
        model: request.model,
        slot: request.slot,
        paramsHash,
        verified: existing?.verified ?? false,
        expiresAtMs,
      })
      return {
        input_id: id,
        put_url: `https://upload.invalid/${id}`,
        expires_at: new Date(expiresAtMs).toISOString(),
      }
    },
    async submitMediaTask({ client, authorization, paramsHash, request }) {
      for (const inputId of request.inputs) {
        const input = inputs.get(inputId)
        if (
          !input?.verified
          || input.accountId !== client.accountId
          || input.clientTaskId !== request.client_task_id
          || input.kind !== request.kind
          || input.model !== request.model
        ) {
          throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'Invalid or unauthorized media input reference')
        }
        if (input.expiresAtMs <= readNowMs()) {
          throw new GatewayHttpError('HUA_GW_EXPIRED', 'Media input has expired')
        }
      }
      const id = uuidv7(readNowMs())
      const limits = request.kind === 'image' ? { images: 1n } : { milliseconds: 5000n }
      let hold: Reservation
      try {
        reservations++
        hold = await cloudApi.transact(tx => cloudApi.reserve(
          tx,
          client.accountId,
          { kind: 'media', id },
          authorization.entitlementVersion,
          { taskKind: request.kind, model: request.model, provider: 'fake' },
          limits,
        ))
      } catch (error) {
        reservations--
        if (error instanceof Error && error.message === 'Insufficient credits') {
          throw new GatewayHttpError('HUA_GW_INSUFFICIENT_CREDITS', 'Insufficient credits')
        }
        throw error
      }
      const snapshot: MediaTask = {
        id,
        client_task_id: request.client_task_id,
        kind: request.kind,
        model: request.model,
        status: 'running',
        billing: heldBilling(hold),
        outputs: [],
      }
      tasksById.set(id, {
        accountId: client.accountId,
        paramsHash,
        holdId: hold.holdId,
        cancelRequested: false,
        snapshot,
      })
      submissions.push(id)
      submittedOrder.push(client.accountId)
      return snapshot
    },
    async cancelMediaTask(record) {
      const stored = tasksById.get(record.snapshot.id)
      if (!stored) throw new GatewayHttpError('HUA_GW_NOT_FOUND', 'Resource not found')
      if (stored.snapshot.billing.state === 'held') {
        stored.cancelRequested = true
        return { status: 202, snapshot: refreshOutputs(stored.snapshot) }
      }
      return { status: 200, snapshot: refreshOutputs(stored.snapshot) }
    },
  }

  function refreshOutputs(snapshot: MediaTask): MediaTask {
    return {
      ...snapshot,
      outputs: snapshot.outputs.map(output =>
        Date.parse(output.expires_at) <= readNowMs()
          ? output
          : { ...output, download_url: `https://download.invalid/${snapshot.id}` }),
    }
  }

  const app = createGatewayApp({
    api: {
      authenticate,
      authorize: (accountId, kind, model) => cloudApi.authorize(accountId, kind, model),
    },
    admission,
    handlers,
    retryWindowMs: 60_000,
    now: () => readNowMs(),
    clientIp: context => context.req.header('X-Test-Client-Ip') ?? '198.51.100.10',
  })

  function grantAccess(
    accountId: string,
    config: { tier?: string; concurrency?: number; priority?: number; credits?: bigint } = {},
  ) {
    const expiresAt = new Date('2027-02-01T00:00:00Z')
    const models: Partial<Record<GatewayKind, readonly string[]>> = {
      llm: ['chat'],
      image: ['sample'],
      video: ['movie'],
    }
    cloudApi.access.set(accountId, {
      expiresAt,
      tier: config.tier ?? 'pro',
      concurrency: config.concurrency ?? 2,
      priority: config.priority ?? 1,
      entitlementVersion: 1n,
      models,
    })
    cloudApi.credits.set(accountId, config.credits ?? 100n)
  }

  async function issueClient(options: {
    email?: string
    targetDevice?: DeviceInfo
    tier?: string
    concurrency?: number
    priority?: number
    credits?: bigint
    ip?: string
  } = {}) {
    const target = options.targetDevice ?? { ...device, device_id: uuidv7(readNowMs()) }
    if (options.email) {
      repository.ensureUser(options.email, readNowMs())
    }
    const tokens = options.email
      ? await signInAs(authFixture.app, options.email, 'correct-password', target)
      : await signIn(authFixture.app, target)
    const meRes = await authFixture.app.request('/v1/me', {
      headers: {
        ...clientHeaders,
        'X-Hua-Device-Id': target.device_id,
        Authorization: `Bearer ${tokens.access_token}`,
      },
    })
    const me = (await meRes.json()) as { account: { id: string } }
    grantAccess(me.account.id, options)

    const send = (
      path: string,
      body?: object,
      idempotencyKey?: string,
      extra?: { signal?: AbortSignal; ip?: string; headers?: Record<string, string> },
    ) => {
      const effectiveIp = extra?.ip ?? options.ip
      return app.fetch(new Request('https://gateway.invalid' + path, {
        headers: {
          ...clientHeaders,
          'X-Hua-Device-Id': target.device_id,
          Authorization: `Bearer ${tokens.access_token}`,
          'Content-Type': 'application/json',
          ...(effectiveIp !== undefined && { 'X-Test-Client-Ip': effectiveIp }),
          ...(idempotencyKey !== undefined && { 'Idempotency-Key': idempotencyKey }),
          ...extra?.headers,
        },
        ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
        ...(extra?.signal && { signal: extra.signal }),
      }))
    }

    return {
      accountId: me.account.id,
      deviceId: target.device_id,
      tokens,
      send,
      asContractClient: ((path, body, key) => send(path, body, key)) as Client,
    }
  }

  async function deliver(id: string) {
    const task = tasksById.get(id)
    if (!task) throw new Error('Unknown task')
    const usage = task.snapshot.kind === 'image' ? { images: 1n } : { milliseconds: 5000n }
    const receipt = await cloudApi.transact(tx => cloudApi.settle(tx, task.holdId, usage, 'fake'))
    tasksById.set(id, {
      ...task,
      snapshot: {
        ...task.snapshot,
        status: 'succeeded',
        billing: {
          ...task.snapshot.billing,
          state: 'settled',
          charged_amount: String(receipt.C),
          usage: task.snapshot.kind === 'image' ? { images: '1' } : { milliseconds: '5000' },
        },
        outputs: [{
          mime: task.snapshot.kind === 'image' ? 'image/png' : 'video/mp4',
          bytes: '1024',
          sha256: 'a'.repeat(64),
          expires_at: new Date(readNowMs() + 72 * 3600_000).toISOString(),
        }],
      },
    })
  }

  function verifyInput(id: string) {
    const item = inputs.get(id)
    if (!item) throw new Error('Missing input')
    item.verified = true
  }

  return {
    app,
    authApp: authFixture.app,
    cloudApi,
    advance,
    now: () => readNowMs(),
    setRedisHealthy: (healthy: boolean) => { redisHealthy = healthy },
    setStreamHook: (hook: typeof streamHook) => { streamHook = hook },
    issueClient,
    deliver,
    verifyInput,
    isCancelRequested: (id: string) => tasksById.get(id)?.cancelRequested ?? false,
    submittedOrder,
    counts: () => ({ reservations, submissions: submissions.length }),
  }
}

async function signInAs(
  app: ReturnType<typeof createAuthApp>['app'],
  username: string,
  password: string,
  target: DeviceInfo,
) {
  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
  const challengeBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  const challenge = Buffer.from(challengeBytes).toString('base64url')
  const headers = { ...clientHeaders, 'X-Hua-Device-Id': target.device_id, 'Content-Type': 'application/json' }
  const devRes = await app.request('/v1/auth/device', {
    method: 'POST',
    headers,
    body: JSON.stringify({ pkce_challenge: challenge }),
  })
  const authz = (await devRes.json()) as { user_code: string }
  const loginRes = await app.request('/auth/login', {
    method: 'POST',
    headers: { Origin: 'https://cloud.example.test', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username, password, user_code: authz.user_code }),
  })
  const cookie = loginRes.headers.get('set-cookie')!.split(';', 1)[0]!
  const consentRes = await app.request('/auth/authorize', {
    method: 'POST',
    headers: {
      Origin: 'https://cloud.example.test',
      Cookie: cookie,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ user_code: authz.user_code }),
  })
  const code = new URL(consentRes.headers.get('location')!).searchParams.get('code')!
  const tokenRes = await app.request('/v1/auth/token', {
    method: 'POST',
    headers,
    body: JSON.stringify({ code, pkce_verifier: verifier, device_info: target }),
  })
  return (await tokenRes.json()) as { access_token: string; refresh_token: string }
}

redisDescribe('Gateway HTTP admission and account isolation contract', () => {
  let sharedRedis: LiveRedis
  let sharedPrefix: string
  let releaseSharedRedis: (() => Promise<void>) | undefined

  beforeAll(async () => {
    await new Promise<void>((resolve, reject) => {
      withRedis(async (redis, prefix) => {
        sharedRedis = redis
        sharedPrefix = prefix
        await new Promise<void>(done => {
          releaseSharedRedis = async () => done()
          resolve()
        })
      }).catch(reject)
    })
  })

  afterAll(async () => {
    await releaseSharedRedis?.()
  })

  let counter = 0
  let currentHarness: ReturnType<typeof buildHarness>
  let ownerClient: Client
  let otherClient: Client
  let currentKey: string

  // Prepare synchronous scenario wrapper for recoveryContract using fresh isolated accounts per test.
  function prepareScenario() {
    counter++
    currentHarness = buildHarness({
      redis: sharedRedis,
      keyPrefix: `${sharedPrefix}-${counter}`,
    })
    currentKey = uuidv7(currentHarness.now())
    const ownerReady = currentHarness.issueClient({ email: `owner-${counter}@example.com`, ip: '198.51.100.11' })
    const otherReady = currentHarness.issueClient({ email: `other-${counter}@example.com`, ip: '198.51.100.12' })
    ownerClient = async (path, body, key) => (await ownerReady).asContractClient(path, body, key)
    otherClient = async (path, body, key) => (await otherReady).asContractClient(path, body, key)
    return {
      owner: ownerClient,
      other: otherClient,
      key: currentKey,
      counts: () => currentHarness.counts(),
      deliver: (id: string) => currentHarness.deliver(id),
    }
  }

  recoveryContract('createGatewayApp with online AuthService and Redis admission', prepareScenario)

  it('rejects cross-account reads, cancels, input bindings, spoofed devices, and revoked device sessions while allowing post-expiry owner reads', () => withRedis(async (redis, prefix) => {
    const harness = buildHarness({ redis, keyPrefix: prefix })
    const desktopDevice: DeviceInfo = { ...device, device_id: uuidv7(harness.now()), name: 'Desktop' }
    const laptopDevice: DeviceInfo = { ...device, device_id: uuidv7(harness.now()), name: 'Laptop' }
    const ownerDesktop = await harness.issueClient({ email: 'alice@example.com', targetDevice: desktopDevice })
    const ownerLaptop = await harness.issueClient({ email: 'alice@example.com', targetDevice: laptopDevice })
    const intruder = await harness.issueClient({ email: 'mallory@example.com', ip: '198.51.100.55' })

    expect(ownerDesktop.accountId).toBe(ownerLaptop.accountId)
    expect(intruder.accountId).not.toBe(ownerDesktop.accountId)

    // Owner submits one chat call, one verified media input, and one media task.
    const chatKey = uuidv7(harness.now())
    const chatReq = {
      model: 'chat',
      stream: true as const,
      max_tokens: 4,
      messages: [{ role: 'user' as const, content: 'secret storyboard' }],
    }
    const chatRes = await ownerDesktop.send('/v1/chat/completions', chatReq, chatKey)
    expect(chatRes.status).toBe(200)
    await chatRes.text()

    const taskKey = uuidv7(harness.now())
    const inputReq = {
      client_task_id: taskKey,
      kind: 'image' as const,
      model: 'sample',
      slot: 'ref',
      mime: 'image/png',
      bytes: '128',
      sha256: 'b'.repeat(64),
    }
    const prepared = await readJson(await ownerDesktop.send('/v1/media/inputs', inputReq), 200, 'MediaInput')
    harness.verifyInput(prepared.input_id)

    // Intruder cannot bind owner's verified input even with the same client_task_id.
    const stolenTask = {
      client_task_id: taskKey,
      kind: 'image' as const,
      model: 'sample',
      params: { prompt: 'intruder' },
      inputs: [prepared.input_id],
    }
    const rejectedInput = await readJson(await intruder.send('/v1/media/tasks', stolenTask, taskKey), 400, 'GatewayError')
    expect(rejectedInput.code).toBe('HUA_GW_INVALID_REQUEST')

    // Injecting account_id in request body is rejected by strict validation.
    await readJson(
      await intruder.send('/v1/media/tasks', { ...stolenTask, inputs: [], account_id: ownerDesktop.accountId }, taskKey),
      400,
      'GatewayError',
    )

    const acceptedTask = await readJson(
      await ownerDesktop.send('/v1/media/tasks', { ...stolenTask, params: { prompt: 'owner secret' } }, taskKey),
      202,
      'MediaTask',
    )

    // Missing vs cross-account responses are indistinguishable 404 GatewayErrors with zero leaked identifiers.
    const baseline404 = await readJson(
      await intruder.send('/v1/media/tasks/by-key/' + uuidv7(harness.now())),
      404,
      'GatewayError',
    )
    for (const crossRes of [
      await intruder.send('/v1/chat/calls/' + chatKey),
      await intruder.send('/v1/media/tasks/by-key/' + taskKey),
      await intruder.send('/v1/media/tasks/' + acceptedTask.id),
      await intruder.send('/v1/media/tasks/' + acceptedTask.id + '/cancel', {}),
    ]) {
      const err = await readJson(crossRes, 404, 'GatewayError')
      expect(err).toEqual(baseline404)
      expect(JSON.stringify(err)).not.toContain(ownerDesktop.accountId)
      expect(JSON.stringify(err)).not.toContain(acceptedTask.id)
      expect(JSON.stringify(err)).not.toContain('owner secret')
    }
    expect(harness.isCancelRequested(acceptedTask.id)).toBe(false)

    // Spoofing another device ID with owner's access token is rejected with 401.
    const spoofed = await ownerDesktop.send('/v1/chat/calls/' + chatKey, undefined, undefined, {
      headers: { 'X-Hua-Device-Id': intruder.deviceId },
    })
    expect((await readJson(spoofed, 401, 'GatewayError')).code).toBe('HUA_GW_AUTH_REQUIRED')

    // Owner's second device can read the task until that device is revoked in CLD-API.
    expect((await readJson(await ownerLaptop.send('/v1/media/tasks/' + acceptedTask.id), 200, 'MediaTask')).id)
      .toBe(acceptedTask.id)
    const revokeRes = await harness.authApp.request(`/v1/devices/${laptopDevice.device_id}/revoke`, {
      method: 'POST',
      headers: {
        ...clientHeaders,
        'X-Hua-Device-Id': desktopDevice.device_id,
        Authorization: `Bearer ${ownerDesktop.tokens.access_token}`,
      },
    })
    expect(revokeRes.status).toBe(204)

    // Revoked laptop's still-unexpired JWT immediately fails online authentication on reads and writes.
    await readJson(await ownerLaptop.send('/v1/media/tasks/' + acceptedTask.id), 401, 'GatewayError')
    const freshKey = uuidv7(harness.now())
    await readJson(await ownerLaptop.send('/v1/chat/completions', chatReq, freshKey), 401, 'GatewayError')

    // Expire owner's membership: new calls return 403, while owner's active desktop still reads, replays, and cancels!
    harness.cloudApi.access.delete(ownerDesktop.accountId)
    await readJson(await ownerDesktop.send('/v1/chat/completions', chatReq, freshKey), 403, 'GatewayError')
    expect((await readJson(await ownerDesktop.send('/v1/chat/calls/' + chatKey), 200, 'ChatCall')).status)
      .toBe('succeeded')
    expect((await readJson(
      await ownerDesktop.send('/v1/media/tasks', { ...stolenTask, params: { prompt: 'owner secret' } }, taskKey),
      202,
      'MediaTask',
    )).id).toBe(acceptedTask.id)
    expect((await readJson(
      await ownerDesktop.send('/v1/media/tasks/' + acceptedTask.id + '/cancel', {}),
      202,
      'MediaTask',
    )).id).toBe(acceptedTask.id)
    expect(harness.isCancelRequested(acceptedTask.id)).toBe(true)
  }))

  it('enforces HTTP concurrency caps, priority queueing, rate limits, SSE disconnect release, and Redis outage survival for accepted records', () => withRedis(async (redis, prefix) => {
    const harness = buildHarness({
      redis,
      keyPrefix: prefix,
      admissionOverrides: {
        globalConcurrency: 1,
        leaseTtlMs: 4_000,
        renewIntervalMs: 250,
        maxWaitMs: 300,
        pollIntervalMs: 20,
        maxWaiters: 4,
        rateLimits: {
          account: { limit: 10, windowMs: 60_000 },
          device: { limit: 10, windowMs: 60_000 },
          ip: { limit: 3, windowMs: 60_000 },
        },
      },
    })

    const proUser = await harness.issueClient({
      email: 'pro@example.com',
      tier: 'pro',
      concurrency: 1,
      priority: 1,
      credits: 0n,
      ip: '198.51.100.21',
    })
    const studioUser = await harness.issueClient({
      email: 'studio@example.com',
      tier: 'studio',
      concurrency: 2,
      priority: 5,
      credits: 100n,
      ip: '198.51.100.22',
    })

    const chatReq = {
      model: 'chat',
      stream: true as const,
      max_tokens: 4,
      messages: [{ role: 'user' as const, content: 'hello' }],
    }

    // 1. Downstream 402 rejection immediately releases the Redis concurrency slot.
    const failed402 = await proUser.send('/v1/chat/completions', chatReq, uuidv7(harness.now()))
    expect((await readJson(failed402, 402, 'GatewayError')).code).toBe('HUA_GW_INSUFFICIENT_CREDITS')
    harness.cloudApi.credits.set(proUser.accountId, 100n)

    // 2. Open a live SSE stream that holds the single global slot until client disconnects or closes.
    let closeUpstreamStream!: () => void
    const encoder = new TextEncoder()
    harness.setStreamHook(() => ({
      stream: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"id":"chunk","object":"chat.completion.chunk","created":1,"model":"chat","choices":[]}\n\n'))
          closeUpstreamStream = () => controller.close()
        },
      }),
    }))

    const liveAbort = new AbortController()
    const liveChatKey = uuidv7(harness.now())
    const liveStreamRes = await proUser.send('/v1/chat/completions', chatReq, liveChatKey, { signal: liveAbort.signal })
    expect(liveStreamRes.status).toBe(200)
    const liveReader = liveStreamRes.body!.getReader()
    expect((await liveReader.read()).done).toBe(false)

    // While liveStreamRes holds the concurrency=1 slot, a competing call times out with 429 + Retry-After.
    const competingRes = await proUser.send('/v1/chat/completions', chatReq, uuidv7(harness.now()))
    const competingErr = await readJson(competingRes, 429, 'GatewayError')
    expect(competingErr).toMatchObject({ code: 'HUA_GW_RATE_LIMITED', retryable: true })
    expect(Number(competingRes.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1)

    // 3. Priority admission over HTTP: start pro waiter first, studio waiter second, then disconnect liveAbort!
    harness.setStreamHook(undefined)
    const proKey = uuidv7(harness.now())
    const studioKey = uuidv7(harness.now())

    const proPending = proUser.send('/v1/media/tasks', video(proKey), proKey, { ip: '198.51.100.31' })
    await Bun.sleep(25)
    const studioPending = studioUser.send('/v1/media/tasks', video(studioKey), studioKey)
    await Bun.sleep(25)

    // Client disconnect on the live SSE stream immediately frees the Redis slot without waiting for 4,000ms TTL!
    liveAbort.abort()
    void closeUpstreamStream
    const [proRes, studioRes] = await Promise.all([proPending, studioPending])
    const studioTask = await readJson(studioRes, 202, 'MediaTask')
    expect(proRes.status).toBe(202)
    expect(harness.submittedOrder).toEqual([studioUser.accountId, proUser.accountId])

    // 4. Per-IP rate limit (ip limit = 3): shared noisy IP hits 429 on the 4th new admission call.
    const noisyIp = '203.0.113.200'
    for (let i = 0; i < 3; i++) {
      const k = uuidv7(harness.now())
      const r = await studioUser.send('/v1/media/inputs', {
        client_task_id: k,
        kind: 'image',
        model: 'sample',
        slot: 's',
        mime: 'image/png',
        bytes: '10',
        sha256: 'c'.repeat(64),
      }, undefined, { ip: noisyIp })
      expect(r.status).toBe(200)
    }
    const ipLimitedRes = await proUser.send('/v1/media/inputs', {
      client_task_id: uuidv7(harness.now()),
      kind: 'image',
      model: 'sample',
      slot: 's',
      mime: 'image/png',
      bytes: '10',
      sha256: 'c'.repeat(64),
    }, undefined, { ip: noisyIp })
    const ipLimitedErr = await readJson(ipLimitedRes, 429, 'GatewayError')
    expect(ipLimitedErr).toMatchObject({ code: 'HUA_GW_RATE_LIMITED', retryable: true })
    expect(Number(ipLimitedRes.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1)

    // 5. Redis outage rejects brand-new calls with 503 + Retry-After, while accepted records keep reconciling/reading/replaying!
    harness.setRedisHealthy(false)
    const outageNewKey = uuidv7(harness.now())
    const outageRes = await studioUser.send('/v1/media/tasks', video(outageNewKey), outageNewKey)
    const outageErr = await readJson(outageRes, 503, 'GatewayError')
    expect(outageErr).toMatchObject({ code: 'HUA_GW_ADMISSION_UNAVAILABLE', retryable: true })
    expect(outageRes.headers.get('Retry-After')).toBe('4')

    // Accepted records continue working for reads, idempotent replays, and cancellations during Redis outage!
    expect((await readJson(await proUser.send('/v1/chat/calls/' + liveChatKey), 200, 'ChatCall')).status)
      .toBe('streaming')
    const chatReplay = await readJson(
      await proUser.send('/v1/chat/completions', chatReq, liveChatKey),
      409,
      'GatewayError',
    )
    expect(chatReplay.code).toBe('HUA_GW_STREAM_NOT_REPLAYABLE')
    expect((await readJson(await studioUser.send('/v1/media/tasks/by-key/' + studioKey), 200, 'MediaTask')).id)
      .toBe(studioTask.id)
    expect((await readJson(await studioUser.send('/v1/media/tasks/' + studioTask.id), 200, 'MediaTask')).id)
      .toBe(studioTask.id)
    expect((await readJson(await studioUser.send('/v1/media/tasks', video(studioKey), studioKey), 202, 'MediaTask')).id)
      .toBe(studioTask.id)
    expect((await readJson(
      await studioUser.send('/v1/media/tasks/' + studioTask.id + '/cancel', {}),
      202,
      'MediaTask',
    )).id).toBe(studioTask.id)
    expect(digestGatewayRequest({ b: 1, a: 2 })).toBe(digestGatewayRequest({ a: 2, b: 1 }))
  }))
})
