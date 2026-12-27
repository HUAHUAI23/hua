import { expect, it, spyOn } from 'bun:test'
import fs from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import {
  ProviderCallerError,
  VOLCENGINE_ARK_FORMAT,
  createVolcengineArkSeedream55Caller,
  createVolcengineArkSeedreamProCaller,
  type HttpTransport,
  type ProviderOutput,
  type ProviderPoll,
} from '@hua/provider-callers'
import { sql } from 'drizzle-orm'
import { BillingSettlements } from '../../api/src/billing/settle.ts'
import type { CloudDatabase } from '../../api/src/db/client.ts'
import { enqueueEvent } from '../../api/src/ops/events.ts'
import { putPricingRule } from '../../api/src/pricing/admin.ts'
import { hasPostgres } from '../../api/test/postgres.ts'
import { createGatewayAdvanceClient, MediaTaskSchedule } from '../../worker/src/media-tasks.ts'
import { RedisAdmission } from '../src/admission/redis.ts'
import { createGatewayApp } from '../src/app.ts'
import { GatewayReservations } from '../src/billing/reserve.ts'
import { GatewaySettlements } from '../src/billing/settle.ts'
import { ChannelKeyring } from '../src/channels/keyring.ts'
import { PlatformChannels } from '../src/channels/platform.ts'
import { ChannelSelector } from '../src/channels/selection.ts'
import { gatewaySchemas, type MediaTask } from '../src/contracts/http.ts'
import { beginSubmission, claimDueBatch, recordMediaReceipt, type WorkLease } from '../src/db/leases.ts'
import { GatewayMediaDelivery } from '../src/media/delivery.ts'
import { prepareSeedream } from '../src/media/image-caller.ts'
import { GatewayImageTasks } from '../src/media/images.ts'
import { GatewayMediaInputs } from '../src/media/inputs.ts'
import { createMediaTaskPoller, type MediaTaskPoller, type PinnedMediaAttempt } from '../src/media/poller.ts'
import { GatewayMediaPoller } from '../src/media/tasks.ts'
import { images, withBilling } from './billing-fixture.ts'
import { startObjectStore } from './object-store.ts'
import { damaged, playable, png } from './output-fixture.ts'
import { hasRedis, withRedis, type LiveRedis } from './redis-fixture.ts'

const live = it.skipIf(!hasPostgres || !hasRedis)
const { key: proModel } = createVolcengineArkSeedreamProCaller()
const imageParams = {
  prompt: 'confidential studio prompt',
  count: 1,
  layerDecomposition: false,
  background: 'opaque',
  optimizePromptMode: 'standard',
  size: '2K',
  watermark: false,
}
const workerToken = 'w'.repeat(40)
const privateOutputUrl = 'https://upstream-media.example/private/out.png?token=secret-sig'

interface HarnessConfig {
  readonly image?: { model: string; max: number; transport: HttpTransport }
  readonly leaseMs?: number
  readonly pollMs?: number
  readonly timeoutMs?: number
}

async function setupHarness(
  db: CloudDatabase,
  billing: Parameters<Parameters<typeof withBilling>[0]>[1],
  redis: LiveRedis,
  keyPrefix: string,
  store: ReturnType<typeof startObjectStore>,
  config: HarnessConfig = {},
) {
  const imageModel = config.image?.model ?? proModel
  const leaseMs = config.leaseMs ?? 2_000
  const pollMs = config.pollMs ?? 200
  const timeoutMs = config.timeoutMs ?? 2_000
  const account = await billing.account('1000')
  const intruder = await billing.account('1000')
  const device = uuidv7()

  await db.transaction(tx => putPricingRule(tx, 'img-2k', {
    expected_version: '0',
    rule: {
      task_kind: 'image',
      metric: 'images',
      provider: 'fake',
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
    limits: () => ({ maxBytes: 1024, maxInputs: 2, mimes: ['image/png'] }),
  })
  const reservations = new GatewayReservations({
    ...billing.services,
    bindInputs: inputs.bind,
    mediaBilling: (kind, model) => kind === 'video'
      ? billing.services.mediaBilling(kind, model)
      : { provider: 'fake', param: 'count', max: config.image?.max ?? 17, spec: { size: ['1K', '1.5K', '2K'] } },
  })
  const ledger = new BillingSettlements({ db, enqueueEvent, maxHoldMs: 60_000 })
  const settlements = new GatewaySettlements({ db, api: ledger })
  const masterKeys = new Map([['v1', randomBytes(32)], ['v2', randomBytes(32)]])
  const channels = new PlatformChannels(db, new ChannelKeyring('v1', masterKeys))

  const addChannel = async (upstream: string, secret: string, weight = 1n, alias = 'pinned-alias') => {
    const created = await channels.create({
      upstream,
      format: VOLCENGINE_ARK_FORMAT,
      modelAliases: { [imageModel]: alias },
      weight,
    }, Buffer.from(secret, 'utf8'))
    await db.execute(sql`
      INSERT INTO gateway.ai_model_capabilities (id, channel_id, model_key, capabilities)
      VALUES (${uuidv7()}, ${created.channelId}, ${imageModel}, '{"inputs":["image"]}'::jsonb)`)
    return created
  }

  const startCalls: { channelId: string; revision: bigint; providerTaskId: string }[] = []
  const pollCalls: { instance: number; upstream: string; revision: bigint; secret: string; model: string; taskId: string }[] = []
  const cancelCalls: { instance: number; upstream: string; revision: bigint; secret: string; taskId: string }[] = []
  const downloads: string[] = []

  let nextReceiptIndex = 1
  const upstreamBehavior: {
    request?: HttpTransport['request']
    download?: HttpTransport['request']
    onStart?: (attempt: { channelId: string; revision: bigint }) => Promise<{ status: 'running' | 'succeeded'; providerTaskId?: string; outputs?: readonly ProviderOutput[] }>
    onPoll: (attempt: PinnedMediaAttempt, signal: AbortSignal, instance: number) => Promise<ProviderPoll>
    onCancel?: ((attempt: PinnedMediaAttempt, signal: AbortSignal, instance: number) => Promise<void>) | null
    onTransfer?: (lease: WorkLease, outputs: readonly ProviderOutput[], signal: AbortSignal | undefined, instance: number) => Promise<void>
  } = {
    onPoll: async (attempt) => ({
      status: 'running',
      providerTaskId: attempt.providerTaskId,
    }),
    onCancel: async () => {},
  }

  let entitled = true
  const rule = { limit: 500, windowMs: 60_000 }
  const builtinResolve = createMediaTaskPoller()

  function buildInstance(index: number) {
    const { transfer: defaultTransfer, delivered } = new GatewayMediaDelivery({
      db, settlements, storage: store.storage, concurrency: 1, maxBytes: 4096, ttlSeconds: 60, timeoutMs, pollMs,
      origins: new Set([new URL(privateOutputUrl).origin]),
      transport: { async request(url, init) {
        downloads.push(String(url))
        return upstreamBehavior.download ? upstreamBehavior.download(url, init) : new Response(png)
      } },
    })

    const imageSubmitter = new GatewayImageTasks({
      db,
      ledger,
      inputs,
      reservations,
      settlements,
      leaseMs,
      timeoutMs,
      pollMs,
      selector: new ChannelSelector(db, channels, { leaseMs, capacity: () => 10 }),
      prepare(request, verified) {
        const plan = prepareSeedream(request, verified)
        if (config.image) return plan
        return {
          ...plan,
          async start(attempt) {
            if (upstreamBehavior.onStart) {
              return upstreamBehavior.onStart({ channelId: attempt.route.channelId, revision: attempt.route.revision })
            }
            const providerTaskId = `job-${nextReceiptIndex++}`
            startCalls.push({ channelId: attempt.route.channelId, revision: attempt.route.revision, providerTaskId })
            return { status: 'running', providerTaskId }
          },
        }
      },
      transport: config.image?.transport ?? { async request() { throw new Error('Direct HTTP unused when start is stubbed') } },
      transfer: (lease, outputs, usage, signal) => upstreamBehavior.onTransfer
        ? upstreamBehavior.onTransfer(lease, outputs, signal, index)
        : defaultTransfer(lease, outputs, usage, signal),
      delivered,
    })

    const poller = new GatewayMediaPoller({
      db,
      ledger,
      channels,
      settlements,
      leaseMs,
      timeoutMs,
      pollMs,
      maxPollMs: Math.max(pollMs * 10, 5_000),
      transport: {
        async request(input, init) {
          if (!upstreamBehavior.request) throw new Error('Custom poller handles calls')
          return upstreamBehavior.request(input, init)
        },
      },
      resolvePoller(target): MediaTaskPoller | undefined {
        if (target.model !== imageModel) return builtinResolve(target)
        return {
          async poll(attempt, _transport, signal) {
            pollCalls.push({
              instance: index,
              upstream: attempt.route.upstream,
              revision: attempt.route.revision,
              secret: attempt.key.toString('utf8'),
              model: attempt.upstreamModel,
              taskId: attempt.providerTaskId,
            })
            return upstreamBehavior.onPoll(attempt, signal, index)
          },
          ...(upstreamBehavior.onCancel !== null && {
            async cancel(attempt, _transport, signal) {
              cancelCalls.push({
                instance: index,
                upstream: attempt.route.upstream,
                revision: attempt.route.revision,
                secret: attempt.key.toString('utf8'),
                taskId: attempt.providerTaskId,
              })
              if (upstreamBehavior.onCancel) {
                await upstreamBehavior.onCancel(attempt, signal, index)
              }
            },
          }),
        }
      },
      transfer: (lease, outputs, usage, signal) => upstreamBehavior.onTransfer
        ? upstreamBehavior.onTransfer(lease, outputs, signal, index)
        : defaultTransfer(lease, outputs, usage, signal),
      delivered,
    })

    const app = createGatewayApp({
      handlers: {
        findMediaTaskByKey: poller.findMediaTaskByKey,
        findMediaTaskById: poller.findMediaTaskById,
        submitMediaTask: imageSubmitter.submitMediaTask,
        prepareMediaInput: input => inputs.prepare(input),
        cancelMediaTask: poller.cancelMediaTask,
        findChatCall: async () => null,
        streamChat: async () => { throw new Error('Unused') },
      },
      internal: {
        token: workerToken,
        advanceMediaTask: (id, version) => poller.advance(id, version),
      },
      api: {
        authenticate: async (accountId, deviceId) => ({ accountId, deviceId }),
        authorize: async () => {
          if (!entitled) throw new Error('Membership expired')
          return { models: [imageModel], tier: 'free', concurrency: 50, priority: 1, entitlementVersion: 1n }
        },
      },
      admission: new RedisAdmission(redis, {
        rateLimits: { account: rule, device: rule, ip: rule },
        globalConcurrency: 50,
        leaseTtlMs: 30_000,
        maxWaitMs: 3_000,
        pollIntervalMs: 10,
        maxWaiters: 50,
        keyPrefix,
      }),
      retryWindowMs: 600_000,
      clientIp: () => '192.0.2.10',
    })

    const worker = new MediaTaskSchedule(db, {
      leaseMs,
      batchSize: 10,
      advance: createGatewayAdvanceClient({
        gatewayUrl: 'https://gateway.internal.example',
        token: workerToken,
        timeoutMs: timeoutMs * 3,
        fetchImpl: ((input: RequestInfo | URL, init?: RequestInit) =>
          app.fetch(new Request(input, init))) as typeof fetch,
      }),
    })

    return { app, poller, worker, defaultTransfer }
  }

  const instances = [buildInstance(0), buildInstance(1)]

  const sendHttp = (
    path: string,
    options: { method?: 'GET' | 'POST'; body?: object; owner?: string; instance?: number; key?: string } = {},
  ) => {
    const owner = options.owner ?? account
    const target = instances[options.instance ?? 0]!
    const method = options.method ?? (options.body ? 'POST' : 'GET')
    return target.app.fetch(new Request(`https://gateway.example/v1/media/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${owner}`,
        'X-Client-Platform': 'linux',
        'X-Client-Version': '1.0.0',
        'X-Hua-Device-Id': device,
        ...(options.key && { 'Idempotency-Key': options.key }),
        ...(options.body && { 'Content-Type': 'application/json' }),
      },
      ...(options.body && { body: JSON.stringify(options.body) }),
    }))
  }

  const submitTask = async (instance = 0, taskKey = uuidv7()) => {
    const response = await sendHttp('tasks', {
      instance,
      key: taskKey,
      body: { client_task_id: taskKey, kind: 'image', model: imageModel, params: imageParams, inputs: [] },
    })
    expect(response.status).toBe(202)
    return gatewaySchemas.MediaTask.parse(await response.json())
  }

  const makeDueNow = (id: string) => db.execute(sql`
    UPDATE gateway.gateway_tasks
    SET next_check_at = clock_timestamp() - interval '1 millisecond'
    WHERE id = ${id}`)

  const expireLeaseNow = (id: string) => db.execute(sql`
    UPDATE gateway.gateway_tasks
    SET lease_until = clock_timestamp() - interval '1 millisecond',
        next_check_at = clock_timestamp() - interval '1 millisecond'
    WHERE id = ${id}`)

  const readTaskRow = async (id: string) => (await db.execute<{
    status: MediaTask['status']
    error_code: string | null
    channel_id: string | null
    channel_revision: string | null
    provider_task_id: string | null
    cancel_requested_at: string | null
    lease_version: string
    lease_until: string | null
    next_check_at: string | null
  }>(sql`
    SELECT status, error_code, channel_id, channel_revision::text, provider_task_id,
           cancel_requested_at::text, lease_version::text, lease_until::text, next_check_at::text
    FROM gateway.gateway_tasks WHERE id = ${id}`))[0]!

  const readCredits = async (owner = account) => (await db.execute<{ balance: string; held: string }>(sql`
    SELECT b.balance::text,
           (SELECT coalesce(sum(amount), 0)::text FROM billing.billing_holds WHERE account_id = b.account_id AND status = 'held') AS held
    FROM billing.credit_balances b WHERE account_id = ${owner}`))[0]!

  return {
    store,
    downloads,
    account,
    intruder,
    db,
    channels,
    reservations,
    settlements,
    instances,
    addChannel,
    sendHttp,
    submitTask,
    makeDueNow,
    expireLeaseNow,
    readTaskRow,
    readCredits,
    startCalls,
    pollCalls,
    cancelCalls,
    upstreamBehavior,
    setEntitled(value: boolean) { entitled = value },
  }
}

function withMediaHarness(
  run: (fixture: Awaited<ReturnType<typeof setupHarness>>) => Promise<void>,
  config: HarnessConfig = {},
) {
  return withBilling((db, billing) => withRedis(async (redis, prefix) => {
    const store = startObjectStore()
    try {
      const fixture = await setupHarness(db, billing, redis, prefix, store, config)
      try {
        await run(fixture)
      } finally {
        await Promise.all(fixture.instances.map(instance => instance.poller.settled()))
      }
    } finally {
      await store.stop()
    }
  }))
}

live('polls on the original pinned channel revision after rotation and disable, then settles and enforces cross-account 404', () =>
  withMediaHarness(async ({
    addChannel, channels, submitTask, makeDueNow, instances, pollCalls, startCalls,
    upstreamBehavior, sendHttp, intruder, setEntitled, readCredits, readTaskRow,
  }) => {
    const secretV1 = 'secret-channel-v1-key'
    const secretV2 = 'secret-channel-v2-key'
    const primary = await addChannel('https://ark-v1.example/v3', secretV1, 10n, 'alias-v1')
    await addChannel('https://ark-other.example/v3', 'other-channel-key', 1n, 'alias-other')

    const accepted = await submitTask(0)
    expect(accepted.status).toBe('running')
    expect(startCalls).toHaveLength(1)

    // Rotate and then disable the channel that accepted the task; in-flight polling must stay pinned to revision 1.
    const rotated = await channels.rotate(primary, {
      upstream: 'https://ark-v2.example/v3',
      format: VOLCENGINE_ARK_FORMAT,
      modelAliases: { [proModel]: 'alias-v2' },
      weight: 10n,
    }, Buffer.from(secretV2, 'utf8'))
    expect(rotated?.revision).toBe(2n)
    expect(await channels.disable(rotated!)).toBe(true)

    // First worker pass sees `running` with Retry-After and reschedules without re-submitting.
    upstreamBehavior.onPoll = async (attempt) => ({
      status: 'running',
      providerTaskId: attempt.providerTaskId,
      retryAfterMs: 1_500,
    })
    await makeDueNow(accepted.id)
    const firstClaims = await Promise.all([instances[0]!.worker.advance(), instances[1]!.worker.advance()])
    expect(firstClaims.reduce((a, b) => a + b, 0)).toBe(1)
    expect(pollCalls).toEqual([{
      instance: expect.any(Number),
      upstream: 'https://ark-v1.example/v3',
      revision: 1n,
      secret: secretV1,
      model: 'alias-v1',
      taskId: 'job-1',
    }])
    const midRow = await readTaskRow(accepted.id)
    expect(midRow).toMatchObject({ status: 'running', lease_until: null })

    // Second worker pass receives deliverable outputs and settles actual usage once.
    upstreamBehavior.onPoll = async (attempt) => ({
      status: 'succeeded',
      providerTaskId: attempt.providerTaskId,
      outputs: [{ url: privateOutputUrl, mimeType: 'image/png' }],
    })
    await makeDueNow(accepted.id)
    expect(await instances[1]!.worker.advance()).toBe(1)

    // Membership expiration still permits the original owner to query and retrieve results, while other accounts see 404.
    setEntitled(false)
    const ownerRead = await sendHttp(`tasks/${accepted.id}`, { instance: 1 })
    expect(ownerRead.status).toBe(200)
    const delivered = gatewaySchemas.MediaTask.parse(await ownerRead.json())
    expect(delivered).toMatchObject({
      id: accepted.id,
      status: 'succeeded',
      billing: { state: 'settled', held_amount: '7', charged_amount: '7', usage: { images: '1' } },
    })
    expect(delivered.outputs).toHaveLength(1)
    expect(delivered.outputs[0]?.download_url).toContain(accepted.client_task_id)
    for (const secret of [secretV1, secretV2, privateOutputUrl, imageParams.prompt]) {
      expect(JSON.stringify(delivered)).not.toContain(secret)
    }

    expect((await sendHttp(`tasks/${accepted.id}`, { owner: intruder })).status).toBe(404)
    expect((await sendHttp(`tasks/${accepted.id}/cancel`, { method: 'POST', body: {}, owner: intruder })).status).toBe(404)
    expect(await readCredits()).toEqual({ balance: '993', held: '0' })
    expect(startCalls).toHaveLength(1)
  }))

live('consumes a worker lease once when two gateways receive the same version', () =>
  withMediaHarness(async ({
    addChannel, submitTask, makeDueNow, db, instances, upstreamBehavior, pollCalls, readCredits, readTaskRow,
  }) => {
    await addChannel('https://ark.example/v3', 'channel-secret')
    const task = await submitTask()
    await makeDueNow(task.id)
    const [claim] = await claimDueBatch(db, 'media', 10_000, 1)
    const entered = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    let transfers = 0
    upstreamBehavior.onPoll = async (attempt, _signal, instance) => {
      if (instance === 0) {
        entered.resolve()
        await finish.promise
      }
      return {
        status: 'succeeded',
        providerTaskId: attempt.providerTaskId,
        outputs: [{ url: privateOutputUrl, mimeType: 'image/png' }],
      }
    }
    upstreamBehavior.onTransfer = async (lease, outputs, _signal, instance) => {
      transfers++
      await instances[instance]!.defaultTransfer(lease, outputs)
    }
    const first = instances[0]!.poller.advance(task.id, claim!.version)
    try {
      await Promise.race([entered.promise, first])
      expect(pollCalls).toHaveLength(1)
      await instances[1]!.poller.advance(task.id, claim!.version)
      expect(pollCalls).toHaveLength(1)
      expect(transfers).toBe(0)
    } finally {
      finish.resolve()
      await first
    }
    expect(transfers).toBe(1)
    expect((await readTaskRow(task.id)).status).toBe('succeeded')
    expect(await readCredits()).toEqual({ balance: '993', held: '0' })
  }))

async function waitForAbort(signal: AbortSignal) {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(5_000)])
  if (!bounded.aborted) await new Promise<void>(resolve => {
    bounded.addEventListener('abort', () => resolve(), { once: true })
  })
  return signal.aborted
}

for (const phase of ['poll', 'transfer'] as const) {
  live(`aborts ${phase} and stops writing when PostgreSQL rejects renewal`, () =>
    withMediaHarness(async ({
      addChannel, submitTask, makeDueNow, db, instances, upstreamBehavior, readTaskRow, readCredits,
    }) => {
      await addChannel('https://ark.example/v3', 'channel-secret')
      const task = await submitTask()
      await makeDueNow(task.id)
      if (phase === 'transfer') {
        await db.execute(sql`
          UPDATE gateway.gateway_tasks SET status = 'transferring', provider_task_id = NULL,
            output_object_keys = ARRAY['stored-output'] WHERE id = ${task.id}`)
      }
      const [claim] = await claimDueBatch(db, 'media', 15_000, 1)
      const before = await readTaskRow(task.id)
      await db.execute(sql`
        CREATE FUNCTION reject_renewal() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'renewal unavailable'; END $$`)
      await db.execute(sql`
        CREATE TRIGGER reject_renewal BEFORE UPDATE OF lease_until ON gateway.gateway_tasks
        FOR EACH ROW WHEN (NEW.lease_until IS NOT NULL AND OLD.lease_version = NEW.lease_version)
        EXECUTE FUNCTION reject_renewal()`)
      let aborted = false
      let transfers = 0
      upstreamBehavior.onPoll = async (attempt, signal) => {
        aborted = await waitForAbort(signal)
        return {
          status: 'succeeded',
          providerTaskId: attempt.providerTaskId,
          outputs: [{ url: privateOutputUrl, mimeType: 'image/png' }],
        }
      }
      upstreamBehavior.onTransfer = async (_lease, _outputs, signal) => {
        transfers++
        if (signal) aborted = await waitForAbort(signal)
        throw new Error('Transfer interrupted')
      }
      await instances[0]!.poller.advance(task.id, claim!.version)
      expect(aborted).toBe(true)
      expect(transfers).toBe(phase === 'poll' ? 0 : 1)
      expect(await readTaskRow(task.id)).toEqual({ ...before, lease_version: String(claim!.version + 1n) })
      expect(await readCredits()).toEqual({ balance: '1000', held: '7' })
    }, { leaseMs: 600, timeoutMs: 10_000 }))
}

live('renews live leases across multiple terms, and after lease expiry only one instance takes over while fencing the stale holder', () =>
  withMediaHarness(async ({
    addChannel, submitTask, makeDueNow, expireLeaseNow, instances, upstreamBehavior,
    db, settlements, readTaskRow, readCredits,
  }) => {
    await addChannel('https://ark.example/v3', 'channel-secret')

    // Part A: Active renewal prevents the second worker instance from stealing an in-progress poll exceeding leaseMs.
    const renewedTask = await submitTask(0)
    await makeDueNow(renewedTask.id)
    upstreamBehavior.onPoll = async (attempt, signal) => {
      for (let step = 0; step < 5; step++) {
        await Bun.sleep(160)
        expect(signal.aborted).toBe(false)
        // Peer worker tries to claim while instance 0 renews its 600 ms lease every 200 ms.
        expect(await instances[1]!.worker.advance()).toBe(0)
      }
      return {
        status: 'succeeded',
        providerTaskId: attempt.providerTaskId,
        outputs: [{ url: privateOutputUrl, mimeType: 'image/png' }],
      }
    }
    expect(await instances[0]!.worker.advance()).toBe(1)
    expect((await readTaskRow(renewedTask.id)).status).toBe('succeeded')
    expect((await readTaskRow(renewedTask.id)).lease_version).toBe('3')

    // Part B: Simulated crash / expired lease -> concurrent workers race, exactly one takes over, stale holder is fenced.
    const crashedTask = await submitTask(0)
    await makeDueNow(crashedTask.id)

    const pollEntered = Promise.withResolvers<{ lease: WorkLease; signal: AbortSignal }>()
    const releaseZombie = Promise.withResolvers<void>()
    upstreamBehavior.onPoll = async (attempt, signal, instance) => {
      if (instance === 0) {
        pollEntered.resolve({ lease: attempt.lease, signal })
        await releaseZombie.promise
      }
      return {
        status: 'succeeded',
        providerTaskId: attempt.providerTaskId,
        outputs: [{ url: privateOutputUrl, mimeType: 'image/png' }],
      }
    }

    const zombiePass = instances[0]!.worker.advance()
    try {
      const stale = await Promise.race([pollEntered.promise, zombiePass.then(() => null)])
      if (!stale) throw new Error('The original worker exited before polling')
      expect(stale.lease.version).toBe(3n)
      await expireLeaseNow(crashedTask.id)
      const claims = await Promise.all(
        Array.from({ length: 10 }, () => claimDueBatch(db, 'media', 15_000, 10)),
      )
      const winners = claims.flat()
      expect(winners).toHaveLength(1)
      const takeover = winners[0]!
      expect(takeover).toMatchObject({ id: crashedTask.id, version: 4n })
      expect(await waitForAbort(stale.signal)).toBe(true)
      expect(stale.signal.reason).toHaveProperty('message', 'The media task lease was taken over')
      expect(await settlements.release(stale.lease, { from: 'running', to: 'cancelled' }))
        .toEqual({ outcome: 'lost', status: 'running' })
      await instances[1]!.poller.advance(crashedTask.id, takeover.version)
    } finally {
      releaseZombie.resolve()
      await zombiePass
    }

    const finalRow = await readTaskRow(crashedTask.id)
    expect(finalRow).toMatchObject({ status: 'succeeded', lease_version: '5', lease_until: null, next_check_at: null })
    // Two tasks settled at 7 credits each out of 1000 initial credits.
    expect(await readCredits()).toEqual({ balance: '986', held: '0' })
  }, { leaseMs: 600, pollMs: 100, timeoutMs: 10_000 }))

live('releases the Seedance hold when polling confirms cancellation after the confirmation GET failed', () =>
  withMediaHarness(async ({
    account, addChannel, db, instances, reservations, upstreamBehavior, sendHttp, readTaskRow, readCredits,
  }) => {
    const channel = await addChannel('https://ark.example/v3', 'channel-secret')
    const model = 'video/volcengine/doubao-seedance-2-0-260128'
    const { ref } = await reservations.acceptMedia(images(account, uuidv7(), 1, {
      kind: 'video', model, params: { durationSeconds: 5 },
    }))
    const lease = await beginSubmission(db, ref, {
      channelId: channel.channelId, revision: channel.revision, submissionId: uuidv7(),
    }, 5_000)
    const id = 'cgt-cancelled'
    expect(await recordMediaReceipt(db, lease!, { status: 'running', id, nextCheck: new Date() })).toBe(true)
    expect(await readCredits()).toEqual({ balance: '1000', held: '5' })

    const methods: string[] = []
    const responses = [
      Response.json({ id, status: 'queued' }),
      new Response(null, { status: 204 }),
      new Response(null, { status: 503 }),
      Response.json({ id, status: 'cancelled' }),
    ]
    upstreamBehavior.request = async (_input, init) => {
      methods.push(init?.method ?? 'GET')
      return responses.shift()!
    }
    expect((await sendHttp(`tasks/${ref.id}/cancel`, { body: {} })).status).toBe(202)
    expect(await instances[0]!.worker.advance()).toBe(1)
    expect(methods).toEqual(['GET', 'DELETE', 'GET', 'GET'])
    expect(await readTaskRow(ref.id)).toMatchObject({ status: 'cancelled', error_code: null })
    const task = gatewaySchemas.MediaTask.parse(await (await sendHttp(`tasks/${ref.id}`)).json())
    expect(task).toMatchObject({
      status: 'cancelled', billing: { state: 'released', charged_amount: '0' },
    })
    expect(await readCredits()).toEqual({ balance: '1000', held: '0' })
  }))

live('handles unsent and submitted cancellations, wakes mid-poll cancellations, and arbitrates cancel-vs-complete races to one terminal state', () =>
  withMediaHarness(async ({
    account, addChannel, db, reservations, settlements, submitTask, makeDueNow,
    instances, sendHttp, cancelCalls, upstreamBehavior, readTaskRow, readCredits,
  }) => {
    const channel = await addChannel('https://ark.example/v3', 'channel-secret')

    // 1. Unsent `held` task cancelled before any sender claims it: closes immediately with 200 and full refund.
    const unsentKey = uuidv7()
    const acceptedUnsent = await reservations.acceptMedia(
      images(account, unsentKey, 1, { model: proModel, params: imageParams }),
    )
    expect(acceptedUnsent.outcome).toBe('accepted')
    const unsentCancelRes = await sendHttp(`tasks/${acceptedUnsent.ref.id}/cancel`, { method: 'POST', body: {} })
    expect(unsentCancelRes.status).toBe(200)
    expect(gatewaySchemas.MediaTask.parse(await unsentCancelRes.json())).toMatchObject({
      id: acceptedUnsent.ref.id,
      status: 'cancelled',
      billing: { state: 'released', charged_amount: '0' },
    })
    expect(await beginSubmission(db, acceptedUnsent.ref, {
      channelId: channel.channelId, revision: 1n, submissionId: uuidv7(),
    }, 5_000)).toBeNull()

    // 2. Submitted `running` task: repeated POST /cancel returns 202 and sends one upstream cancel; mid-poll cancel wakes immediately.
    const runningTask = await submitTask(0)
    await makeDueNow(runningTask.id)
    const midPollStarted = Promise.withResolvers<void>()
    const finishMidPoll = Promise.withResolvers<void>()
    upstreamBehavior.onPoll = async (attempt) => {
      midPollStarted.resolve()
      await finishMidPoll.promise
      return { status: 'running', providerTaskId: attempt.providerTaskId, retryAfterMs: 60_000 }
    }
    const inFlightPoll = instances[0]!.worker.advance()
    await midPollStarted.promise

    // Client requests cancellation twice while the poll is in flight.
    const firstCancel = await sendHttp(`tasks/${runningTask.id}/cancel`, { method: 'POST', body: {}, instance: 1 })
    const secondCancel = await sendHttp(`tasks/${runningTask.id}/cancel`, { method: 'POST', body: {}, instance: 0 })
    expect(firstCancel.status).toBe(202)
    expect(secondCancel.status).toBe(202)
    finishMidPoll.resolve()
    await inFlightPoll

    // Because cancellation arrived mid-poll, `rescheduleMedia` made the task immediately due instead of waiting 60s.
    upstreamBehavior.onCancel = async () => {}
    expect(await instances[1]!.worker.advance()).toBe(1)
    expect(cancelCalls).toHaveLength(1)

    const terminalCancel = await sendHttp(`tasks/${runningTask.id}/cancel`, { method: 'POST', body: {} })
    expect(terminalCancel.status).toBe(200)
    expect(gatewaySchemas.MediaTask.parse(await terminalCancel.json())).toMatchObject({
      id: runningTask.id,
      status: 'cancelled',
      billing: { state: 'released', charged_amount: '0' },
    })

    // 3. Provider rejects cancel because generation already finished -> falls back to poll and settles deliverable output.
    const finishedUpstreamTask = await submitTask(0)
    const preCancel = await sendHttp(`tasks/${finishedUpstreamTask.id}/cancel`, { method: 'POST', body: {} })
    expect(preCancel.status).toBe(202)
    upstreamBehavior.onCancel = async () => {
      throw new ProviderCallerError('Task already completed upstream', 'HUA_GEN_UNSUPPORTED')
    }
    upstreamBehavior.onPoll = async (attempt) => ({
      status: 'succeeded',
      providerTaskId: attempt.providerTaskId,
      outputs: [{ url: privateOutputUrl, mimeType: 'image/png' }],
    })
    expect(await instances[0]!.worker.advance()).toBe(1)
    const postDeliverCancel = await sendHttp(`tasks/${finishedUpstreamTask.id}/cancel`, { method: 'POST', body: {} })
    expect(postDeliverCancel.status).toBe(200)
    expect(gatewaySchemas.MediaTask.parse(await postDeliverCancel.json())).toMatchObject({
      id: finishedUpstreamTask.id,
      status: 'succeeded',
      billing: { state: 'settled', charged_amount: '7', usage: { images: '1' } },
    })

    // 4. Direct concurrent terminal race across 8 rounds: completion vs cancellation produces strictly one terminal state.
    let expectedBalance = 993n
    for (let round = 0; round < 8; round++) {
      const raceTask = await submitTask(round % 2)
      await makeDueNow(raceTask.id)
      const [claimed] = await claimDueBatch(db, 'media', 5_000, 1)
      expect(claimed?.id).toBe(raceTask.id)

      // Move to `transferring` under the live lease, then race settle(succeeded) against release(cancelled) and HTTP cancel.
      const execution = Promise.withResolvers<WorkLease>()
      upstreamBehavior.onTransfer = async lease => execution.resolve(lease)
      upstreamBehavior.onCancel = null
      upstreamBehavior.onPoll = async (attempt) => ({
        status: 'succeeded',
        providerTaskId: attempt.providerTaskId,
        outputs: [{ url: privateOutputUrl, mimeType: 'image/png' }],
      })
      await instances[0]!.poller.advance(raceTask.id, claimed!.version)
      expect((await readTaskRow(raceTask.id)).status).toBe('transferring')

      const lease = await execution.promise
      const settleEnd = () => settlements.settle(lease, { from: 'transferring', to: 'succeeded' }, { images: 1n })
      const cancelEnd = () => settlements.release(lease, { from: 'transferring', to: 'cancelled' })
      const httpCancel = () => sendHttp(`tasks/${raceTask.id}/cancel`, { method: 'POST', body: {}, instance: 1 })

      const [firstOutcome, secondOutcome, cancelRes] = round % 2 === 0
        ? await Promise.all([settleEnd(), cancelEnd(), httpCancel()])
        : await Promise.all([cancelEnd(), settleEnd(), httpCancel()])
      expect([200, 202]).toContain(cancelRes.status)

      const outcomes = [firstOutcome, secondOutcome]
      expect(outcomes.filter(item => item.outcome === 'closed')).toHaveLength(1)
      expect(outcomes.filter(item => item.outcome === 'lost')).toHaveLength(1)

      const row = await readTaskRow(raceTask.id)
      expect(['succeeded', 'cancelled']).toContain(row.status)
      if (row.status === 'succeeded') expectedBalance -= 7n
      expect(await readCredits()).toEqual({ balance: String(expectedBalance), held: '0' })

      const afterRace = await sendHttp(`tasks/${raceTask.id}/cancel`, { method: 'POST', body: {} })
      expect(afterRace.status).toBe(200)
      expect(gatewaySchemas.MediaTask.parse(await afterRace.json()).status).toBe(row.status)
    }
  }))

live('queues synchronous transfers across lease terms without a second worker taking over', () =>
  withMediaHarness(async ({ addChannel, submitTask, upstreamBehavior, downloads, instances, readCredits }) => {
    await addChannel('https://ark.example/v3', 'channel-secret')
    upstreamBehavior.onStart = async () => ({ status: 'succeeded', outputs: [{ url: privateOutputUrl }] })
    const entered = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    upstreamBehavior.download = async () => {
      entered.resolve()
      await finish.promise
      return new Response(png)
    }
    const first = submitTask()
    await entered.promise
    const second = submitTask()
    try {
      await Bun.sleep(1000)
      expect(await readCredits()).toEqual({ balance: '1000', held: '14' })
      expect(await instances[1]!.worker.advance()).toBe(0)
      expect(downloads).toHaveLength(1)
    } finally {
      finish.resolve()
      await Promise.all([first, second])
    }
    expect((await first).status).toBe('succeeded')
    expect((await second).status).toBe('succeeded')
    expect(downloads).toHaveLength(2)
    expect(await readCredits()).toEqual({ balance: '986', held: '0' })
  }, { leaseMs: 600, timeoutMs: 5000 }))

live('retries a full decoder volume without charging or losing the synchronous result', () =>
  withMediaHarness(async ({ addChannel, submitTask, upstreamBehavior, downloads, readCredits }) => {
    await addChannel('https://ark.example/v3', 'channel-secret')
    upstreamBehavior.onStart = async () => ({ status: 'succeeded', outputs: [{ url: privateOutputUrl }] })
    const write = spyOn(fs, 'writeFile').mockImplementationOnce(async () => {
      expect(await readCredits()).toEqual({ balance: '1000', held: '7' })
      throw Object.assign(new Error('No space'), { code: 'ENOSPC' })
    })
    try {
      expect((await submitTask()).status).toBe('succeeded')
      expect(write).toHaveBeenCalledTimes(2)
      expect(downloads).toHaveLength(1)
      expect(await readCredits()).toEqual({ balance: '993', held: '0' })
    } finally {
      write.mockRestore()
    }
  }))

live('recovers interrupted async transfers from the receipt without regenerating, fails lost sync transfers, and reconciles lost submissions', () =>
  withMediaHarness(async ({
    account, addChannel, db, reservations, submitTask, makeDueNow, expireLeaseNow,
    instances, upstreamBehavior, startCalls, readTaskRow, readCredits, sendHttp,
  }) => {
    const channel = await addChannel('https://ark.example/v3', 'channel-secret')

    // 1. Transient transfer failure on an async task yields and recovers via pinned poll without another `start`.
    upstreamBehavior.onCancel = async () => {}
    let failTransferOnce = true
    upstreamBehavior.onTransfer = async (lease, outputs, _signal, instance) => {
      if (failTransferOnce) {
        failTransferOnce = false
        throw new Error('Temporary object store timeout')
      }
      await instances[instance]!.defaultTransfer(lease, outputs)
    }
    upstreamBehavior.onPoll = async (attempt) => ({
      status: 'succeeded',
      providerTaskId: attempt.providerTaskId,
      outputs: [{ url: privateOutputUrl, mimeType: 'image/png' }],
    })
    const recoverable = await submitTask(0)
    const startsBefore = startCalls.length
    await makeDueNow(recoverable.id)
    expect(await instances[0]!.worker.advance()).toBe(1)
    expect(await readTaskRow(recoverable.id)).toMatchObject({ status: 'transferring', lease_until: null })

    await makeDueNow(recoverable.id)
    expect(await instances[1]!.worker.advance()).toBe(1)
    expect((await readTaskRow(recoverable.id)).status).toBe('succeeded')
    expect(startCalls.length).toBe(startsBefore)

    // 2. Lost synchronous transfer (no provider_task_id and zero persisted outputs) closes as failed with full release.
    upstreamBehavior.onStart = async () => ({
      status: 'succeeded',
      outputs: [{ url: privateOutputUrl, mimeType: 'image/png' }],
    })
    upstreamBehavior.onTransfer = async () => {
      // Simulate process crash leaving the synchronous task in `transferring` with an active lease and no stored objects.
    }
    const lostSync = await submitTask(0)
    expect((await readTaskRow(lostSync.id)).status).toBe('transferring')
    await expireLeaseNow(lostSync.id)
    expect(await instances[1]!.worker.advance()).toBe(1)
    const failedSync = gatewaySchemas.MediaTask.parse(await (await sendHttp(`tasks/${lostSync.id}`)).json())
    expect(failedSync).toMatchObject({
      status: 'failed',
      error_code: 'HUA_GW_DELIVERY_FAILED',
      billing: { state: 'released', charged_amount: '0' },
    })

    // 3. Interrupted `submitting` task without a persisted receipt transitions to `reconciling` and keeps its hold.
    const stuckKey = uuidv7()
    const accepted = await reservations.acceptMedia(
      images(account, stuckKey, 1, { model: proModel, params: imageParams }),
    )
    expect(accepted.outcome).toBe('accepted')
    expect(await beginSubmission(db, accepted.ref, {
      channelId: channel.channelId, revision: 1n, submissionId: uuidv7(),
    }, 1_000)).not.toBeNull()
    await expireLeaseNow(accepted.ref.id)
    expect(await instances[0]!.worker.advance()).toBe(1)
    const reconcilingSnap = gatewaySchemas.MediaTask.parse(await (await sendHttp(`tasks/${accepted.ref.id}`)).json())
    expect(reconcilingSnap).toMatchObject({
      status: 'reconciling',
      error_code: 'HUA_GW_OUTCOME_UNKNOWN',
      billing: { state: 'held', held_amount: '7' },
    })
    // 1000 - 7 (recoverable settled) = 993 balance, with 7 held on reconciling task.
    expect(await readCredits()).toEqual({ balance: '993', held: '7' })
  }))

live('delivers all 22 Seedream 5.5 layers after another gateway takes over before settlement', async () => {
  const { key: model } = createVolcengineArkSeedream55Caller()
  const maxImages = 22
  const requests: unknown[] = []
  const transport: HttpTransport = {
    async request(_url, init) {
      requests.push(JSON.parse(String(init?.body)))
      return Response.json({
        data: Array.from({ length: maxImages }, (_, index) => ({
          url: privateOutputUrl + '&layer=' + index, z_index: index,
          bounding_box: { absolute: [0, 0, 1, 1], normalized: [0, 0, 1, 1] },
        })),
      })
    },
  }
  await withMediaHarness(async ({
    addChannel, sendHttp, store, settlements, makeDueNow, instances, downloads, readCredits,
  }) => {
    await addChannel('https://ark.example/v3', 'channel-secret')
    const key = uuidv7()
    const base = { client_task_id: key, kind: 'image', model }
    const ticket = gatewaySchemas.MediaInput.parse(await (await sendHttp('inputs', { key, body: {
      ...base, slot: 'source', mime: 'image/png', bytes: String(png.length), sha256: createHash('sha256').update(png).digest('hex'),
    } })).json())
    expect(await store.put(ticket.put_url, png, 'image/png')).toBe(200)
    const params = {
      ...imageParams, layerDecomposition: true, maxImages, background: 'auto', textRecognition: false, outputFormat: 'png',
    }
    const settle = settlements.settle.bind(settlements)
    settlements.settle = async () => { throw new Error('Stopped before settlement') }
    const response = await sendHttp('tasks', { key, body: { ...base, params, inputs: [ticket.input_id] } })
    const task = gatewaySchemas.MediaTask.parse(await response.json())
    expect(requests).toMatchObject([{ layer_decomposition_options: { max_images: maxImages } }])
    expect(task).toMatchObject({ status: 'transferring', billing: { state: 'held', held_amount: '154' } })
    expect(downloads).toHaveLength(maxImages)
    settlements.settle = settle
    await makeDueNow(task.id)
    expect(await instances[1]!.worker.advance()).toBe(1)
    const result = gatewaySchemas.MediaTask.parse(await (await sendHttp(`tasks/${task.id}`, { instance: 1 })).json())
    expect(result).toMatchObject({ status: 'succeeded', billing: { state: 'settled', charged_amount: '154', usage: { images: '22' } } })
    expect(result.outputs).toHaveLength(maxImages)
    expect(result.outputs.every(file => file.download_url)).toBe(true)
    expect(await readCredits()).toEqual({ balance: '846', held: '0' })
    expect(requests).toHaveLength(1)
    expect(downloads).toHaveLength(maxImages)
  }, { image: { model, max: maxImages, transport }, timeoutMs: 15_000 })
}, 30_000)

live('rejects more images than the task reserved before downloading any output', () =>
  withMediaHarness(async ({ addChannel, submitTask, upstreamBehavior, downloads, readCredits }) => {
    await addChannel('https://ark.example/v3', 'channel-secret')
    upstreamBehavior.onStart = async () => ({
      status: 'succeeded', outputs: [{ url: privateOutputUrl }, { url: privateOutputUrl + '&extra' }],
    })
    expect(await submitTask()).toMatchObject({
      status: 'failed', error_code: 'HUA_GW_DELIVERY_FAILED', outputs: [], billing: { state: 'released' },
    })
    expect(downloads).toHaveLength(0)
    expect(await readCredits()).toEqual({ balance: '1000', held: '0' })
  }))

live('recovers a synchronous image after a lost storage reply and signs only for the original account for 72 hours', () =>
  withMediaHarness(async ({
    addChannel, submitTask, upstreamBehavior, store, db, makeDueNow, instances, sendHttp,
    intruder, readCredits, downloads, setEntitled,
  }) => {
    await addChannel('https://ark.example/v3', 'channel-secret')
    let starts = 0
    upstreamBehavior.onStart = async () => {
      starts++
      return { status: 'succeeded', outputs: [{ url: privateOutputUrl }] }
    }
    const write = store.storage.write.bind(store.storage)
    store.storage.write = async (...args) => {
      await write(...args)
      throw new Error('Lost PUT reply')
    }
    const task = await submitTask()
    expect(task).toMatchObject({ status: 'transferring', outputs: [], billing: { state: 'held' } })
    expect(store.objects.size).toBe(1)
    store.storage.write = write
    await makeDueNow(task.id)
    expect(await instances[1]!.worker.advance()).toBe(1)
    const replay = await submitTask(1, task.client_task_id)
    expect(replay).toMatchObject({ status: 'succeeded', billing: { charged_amount: '7', usage: { images: '1' } } })
    const [output] = replay.outputs
    expect(output!.bytes).toBe(String(png.length))
    expect(Buffer.from(await (await store.get(output!.download_url!)).arrayBuffer())).toEqual(png)
    store.state.now = () => Date.now() + 61_000
    expect((await store.get(output!.download_url!)).status).toBe(403)
    expect(await db.execute(sql`
      SELECT o.expires_at - t.settled_at = interval '72 hours' AS retained
      FROM gateway.gateway_temp_objects o JOIN gateway.gateway_tasks t ON o.task_id = t.id WHERE t.id = ${task.id}`))
      .toMatchObject([{ retained: true }])
    setEntitled(false)
    const path = `tasks/by-key/${task.client_task_id}`
    expect((await sendHttp(path, { owner: intruder })).status).toBe(404)
    expect((await sendHttp(`tasks/${task.id}`, { owner: intruder })).status).toBe(404)
    const read = async () => gatewaySchemas.MediaTask.parse(await (await sendHttp(path)).json())
    expect((await read()).outputs[0]).toMatchObject({ expires_at: output!.expires_at, download_url: expect.any(String) })
    await db.execute(sql`UPDATE gateway.gateway_temp_objects SET expires_at = now() + interval '15 seconds'`)
    const ttl = new URL((await read()).outputs[0]!.download_url!).searchParams.get('X-Amz-Expires')
    expect(Number(ttl)).toBeGreaterThan(0)
    expect(Number(ttl)).toBeLessThanOrEqual(15)
    await db.execute(sql`UPDATE gateway.gateway_temp_objects SET expires_at = now()`)
    const expired = await read()
    expect(expired.outputs[0]?.download_url).toBeUndefined()
    expect(expired.billing).toEqual(replay.billing)
    expect(starts).toBe(1)
    expect(downloads).toEqual([privateOutputUrl])
    expect(await readCredits()).toEqual({ balance: '993', held: '0' })
  }))

live('resumes the missing slot on the original receipt and charges only actual images at the frozen specification', () =>
  withMediaHarness(async ({
    account, addChannel, db, instances, reservations, upstreamBehavior, makeDueNow, sendHttp,
    downloads, readCredits, readTaskRow, store, pollCalls,
  }) => {
    const { channelId } = await addChannel('https://ark.example/v3', 'channel-secret')
    const { ref } = await reservations.acceptMedia(images(account, uuidv7(), 3, {
      model: proModel, params: { size: '2K', count: 3 },
    }))
    const lease = await beginSubmission(db, ref, { channelId, revision: 1n, submissionId: uuidv7() }, 5_000)
    await recordMediaReceipt(db, lease!, { status: 'running', id: 'img-123', nextCheck: new Date() })
    const second = privateOutputUrl.replace('out.png', 'second.png')
    upstreamBehavior.onPoll = async attempt => ({
      providerTaskId: attempt.providerTaskId, status: 'succeeded',
      outputs: [{ url: privateOutputUrl }, { url: second }], usage: { images: 3 },
    })
    upstreamBehavior.download = async () => downloads.length === 2 ? new Response(null, { status: 503 }) : new Response(png)
    expect(await instances[0]!.worker.advance()).toBe(1)
    expect(await readTaskRow(ref.id)).toMatchObject({ status: 'transferring', lease_until: null })
    expect(store.objects.size).toBe(1)
    expect(await readCredits()).toEqual({ balance: '1000', held: '21' })
    await makeDueNow(ref.id)
    expect(await instances[1]!.worker.advance()).toBe(1)
    const snapshot = gatewaySchemas.MediaTask.parse(await (await sendHttp(`tasks/${ref.id}`)).json())
    expect(snapshot).toMatchObject({ status: 'succeeded', billing: { charged_amount: '14', usage: { images: '2' } } })
    expect(snapshot.outputs).toHaveLength(2)
    expect(pollCalls.map(call => call.taskId)).toEqual(['img-123', 'img-123'])
    expect(downloads).toEqual([privateOutputUrl, second, second])
    expect(JSON.stringify(snapshot)).not.toContain('secret-sig')
    expect(await readCredits()).toEqual({ balance: '986', held: '0' })
  }))

async function startVideo(harness: Awaited<ReturnType<typeof setupHarness>>, bytes: Buffer<ArrayBuffer>) {
  const { account, addChannel, db, reservations, upstreamBehavior } = harness
  const { channelId } = await addChannel('https://ark.example/v3', 'channel-secret')
  const model = 'video/volcengine/doubao-seedance-2-0-260128'
  const { ref } = await reservations.acceptMedia(images(account, uuidv7(), 1, {
    kind: 'video', model, params: { durationSeconds: 6 },
  }))
  const lease = await beginSubmission(db, ref, { channelId, revision: 1n, submissionId: uuidv7() }, 5_000)
  const id = 'cgt-video'
  await recordMediaReceipt(db, lease!, { status: 'running', id, nextCheck: new Date() })
  const video = privateOutputUrl.replace('out.png', 'movie.mp4')
  const receipt = {
    id, status: 'succeeded', duration: 4.123, content: { video_url: video, last_frame_url: privateOutputUrl },
  }
  upstreamBehavior.request = async () => Response.json(receipt)
  upstreamBehavior.download = async url => new Response(String(url) === video ? bytes : png)
  return { ref, receipt }
}

live('checks Seedance video duration against its receipt and delivers the last frame without billing another video', () =>
  withMediaHarness(async harness => {
    const { instances, makeDueNow, readTaskRow, sendHttp, readCredits } = harness
    const { ref, receipt } = await startVideo(harness, playable)
    for (const duration of [undefined, 5]) {
      harness.upstreamBehavior.request = async () => Response.json({ ...receipt, duration })
      await makeDueNow(ref.id)
      expect(await instances[0]!.worker.advance()).toBe(1)
      expect(await readTaskRow(ref.id)).toMatchObject({ status: 'reconciling', lease_until: null })
      expect(await readCredits()).toEqual({ balance: '1000', held: '6' })
    }
    harness.upstreamBehavior.request = async () => Response.json(receipt)
    await makeDueNow(ref.id)
    expect(await instances[1]!.worker.advance()).toBe(1)
    const snapshot = gatewaySchemas.MediaTask.parse(await (await sendHttp(`tasks/${ref.id}`)).json())
    expect(snapshot).toMatchObject({ status: 'succeeded', billing: { charged_amount: '5', usage: { milliseconds: '4123' } } })
    expect(snapshot.outputs.map(file => file.mime)).toEqual(['video/mp4', 'image/png'])
    expect(await readCredits()).toEqual({ balance: '995', held: '0' })
  }))

for (const type of ['mdat', 'IDAT'] as const) {
  live(`releases the hold without verifying or publishing an output with zeroed ${type}`, () =>
    withMediaHarness(async harness => {
      const { addChannel, db, instances, readCredits, sendHttp, submitTask, upstreamBehavior } = harness
      let id: string
      if (type === 'mdat') {
        const { ref } = await startVideo(harness, damaged(playable, type))
        id = ref.id
        expect(await instances[0]!.worker.advance()).toBe(1)
      } else {
        await addChannel('https://ark.example/v3', 'channel-secret')
        upstreamBehavior.onStart = async () => ({ status: 'succeeded', outputs: [{ url: privateOutputUrl }] })
        upstreamBehavior.download = async () => new Response(damaged(png, type))
        id = (await submitTask()).id
      }
      const task = gatewaySchemas.MediaTask.parse(await (await sendHttp(`tasks/${id}`)).json())
      expect(task).toMatchObject({
        status: 'failed', error_code: 'HUA_GW_DELIVERY_FAILED', outputs: [], billing: { state: 'released', charged_amount: '0' },
      })
      expect(await readCredits()).toEqual({ balance: '1000', held: '0' })
      expect(await db.execute(sql`SELECT id FROM gateway.gateway_temp_objects WHERE verified_at IS NOT NULL`)).toHaveLength(0)
    }))
}

live('fails without charging or publishing when storage returns different bytes', () =>
  withMediaHarness(async ({ addChannel, submitTask, upstreamBehavior, db, store, readCredits }) => {
    await addChannel('https://ark.example/v3', 'channel-secret')
    upstreamBehavior.onStart = async () => ({
      status: 'succeeded', outputs: [{ url: 'data:image/png;base64,' + png.toString('base64') }],
    })
    const write = store.storage.write.bind(store.storage)
    store.storage.write = (key, data, mime) => write(key, new Uint8Array(data.length), mime)
    expect(await submitTask()).toMatchObject({
      status: 'failed', error_code: 'HUA_GW_DELIVERY_FAILED', outputs: [], billing: { state: 'released', charged_amount: '0' },
    })
    expect(await readCredits()).toEqual({ balance: '1000', held: '0' })
    expect(await db.execute(sql`SELECT expires_at <= now() AS expired FROM gateway.gateway_temp_objects`))
      .toMatchObject([{ expired: true }])
  }))

live('takes over verified outputs without polling again and charges once despite a lost settlement reply', () =>
  withMediaHarness(async ({
    addChannel, submitTask, upstreamBehavior, db, makeDueNow, instances, sendHttp, settlements,
    startCalls, pollCalls, downloads, readCredits,
  }) => {
    await addChannel('https://ark.example/v3', 'channel-secret')
    const task = await submitTask()
    upstreamBehavior.onPoll = async attempt => ({
      status: 'succeeded', providerTaskId: attempt.providerTaskId, outputs: [{ url: privateOutputUrl }],
    })
    const settle = settlements.settle.bind(settlements)
    settlements.settle = async () => { throw new Error('Stopped before settlement') }
    await makeDueNow(task.id)
    expect(await instances[0]!.worker.advance()).toBe(1)
    const read = async () => gatewaySchemas.MediaTask.parse(await (await sendHttp(`tasks/${task.id}`)).json())
    expect(await read()).toMatchObject({ status: 'transferring', outputs: [], billing: { state: 'held' } })
    settlements.settle = async (...args) => {
      await settle(...args)
      throw new Error('Lost settlement reply')
    }
    await makeDueNow(task.id)
    expect(await instances[1]!.worker.advance()).toBe(1)
    expect(await instances[0]!.worker.advance()).toBe(0)
    expect(await read()).toMatchObject({ status: 'succeeded', billing: { state: 'settled', charged_amount: '7' } })
    expect(startCalls).toHaveLength(1)
    expect(pollCalls).toHaveLength(1)
    expect(downloads).toHaveLength(1)
    expect(await readCredits()).toEqual({ balance: '993', held: '0' })
    const charges = await db.execute(sql`
      SELECT delta::text FROM billing.billing_transactions WHERE type = 'settle' AND ref_id = ${task.id}`)
    expect(charges.map(row => row.delta)).toEqual(['-7'])
  }))

live('a fresh running receipt takes a task out of reconciliation before the next hold patrol', () =>
  withMediaHarness(async ({ addChannel, submitTask, db, instances, makeDueNow, readTaskRow, readCredits }) => {
    await addChannel('https://ark.example/v3', 'channel-secret')
    const task = await submitTask(0)
    await db.execute(sql`UPDATE gateway.gateway_tasks SET status = 'reconciling' WHERE id = ${task.id}`)
    await makeDueNow(task.id)
    expect(await instances[0]!.worker.advance()).toBe(1)
    expect(await readTaskRow(task.id)).toMatchObject({ status: 'running', lease_until: null })
    expect(await readCredits()).toEqual({ balance: '1000', held: '7' })
  }))
