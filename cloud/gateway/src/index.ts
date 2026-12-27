/** AI gateway process. Any number of instances may run, and none holds state. */
import type { HttpTransport } from '@hua/provider-callers'
import { sql } from 'drizzle-orm'
import { createClient } from 'redis'
import { bunPasswordHasher } from '../../api/src/auth/passwords.ts'
import { PostgresAuthRepository } from '../../api/src/auth/postgres-repository.ts'
import { AuthService } from '../../api/src/auth/service.ts'
import { BillingReserves } from '../../api/src/billing/reserve.ts'
import { BillingSettlements } from '../../api/src/billing/settle.ts'
import { clientIpResolver } from '../../api/src/client-ip.ts'
import { createDatabase } from '../../api/src/db/client.ts'
import { enqueueEvent } from '../../api/src/ops/events.ts'
import { loadListen, serve } from '../../api/src/serve.ts'
import { ModelAccess } from './admission/access.ts'
import { GatewayHttpError } from './admission/errors.ts'
import { createOnlineAuthenticator } from './admission/identity.ts'
import { RedisAdmission } from './admission/redis.ts'
import { createGatewayApp } from './app.ts'
import { GatewayReservations } from './billing/reserve.ts'
import { GatewaySettlements, MAX_HOLD_MS } from './billing/settle.ts'
import { ChannelKeyring } from './channels/keyring.ts'
import { PlatformChannels } from './channels/platform.ts'
import { ChannelSelector } from './channels/selection.ts'
import { loadGatewayConfig } from './config.ts'
import { findChatCall } from './llm/lookup.ts'
import { ChatStreams } from './llm/stream.ts'
import { GatewayMediaDelivery } from './media/delivery.ts'
import { prepareSeedream } from './media/image-caller.ts'
import { GatewayMediaInputs } from './media/inputs.ts'
import { createMediaTaskPoller } from './media/poller.ts'
import { S3TemporaryStorage } from './media/storage.ts'
import { GatewayMediaPoller, GatewayMediaTasks } from './media/tasks.ts'
import { prepareSeedance } from './media/video-caller.ts'

const config = loadGatewayConfig()
const listen = loadListen('GATEWAY', 3101)
const { db, close } = createDatabase(config.api.databaseUrl)
const access = new ModelAccess(db, config)
if (Bun.argv[2] === 'models') {
  try {
    console.info(JSON.stringify({ models: await access.listModels() }))
  } finally {
    await close()
  }
  process.exit(0)
}
const redis = createClient({ url: config.api.redisUrl })
redis.on('error', () => console.error('Cloud gateway Redis connection error'))
await redis.connect()

const ledger = new BillingSettlements({ db, enqueueEvent, maxHoldMs: MAX_HOLD_MS })

const settlements = new GatewaySettlements({ db, api: ledger })
const channels = new PlatformChannels(db, new ChannelKeyring(config.channelKeys.active, config.channelKeys.keys))
const leaseMs = config.stream.leaseMs
const selector = new ChannelSelector(db, channels, { leaseMs, capacity: () => config.channelConcurrency })
const transport: HttpTransport = { request: (url, init) => fetch(url, { ...init, redirect: 'manual' }) }
const storage = config.bucket && new S3TemporaryStorage(config.bucket)
const inputs = storage && new GatewayMediaInputs({
  db, storage, ttlSeconds: 900, unavailableRetryAfterSeconds: 5,
  limits(kind, model) {
    const entry = config.media.get(model)
    if (entry?.kind !== kind) return undefined
    const images = ['image/jpeg', 'image/png', 'image/webp'] as const
    return { ...entry.limits, mimes: kind === 'image' ? images : [...images, 'video/mp4', 'audio/mpeg', 'audio/wav'] }
  },
})
const timing = { pollMs: 2_000, timeoutMs: 30_000 }
const delivery = storage && new GatewayMediaDelivery({
  db, settlements, storage, transport, ...timing, ...config.delivery,
  origins: config.origins, maxOutputs: 17, ttlSeconds: 900,
})

function requireStorage<T>(service: T | undefined): T {
  if (!service) throw new GatewayHttpError('HUA_GW_NO_CHANNEL', 'Media storage is not configured')
  return service
}

const reservations = new GatewayReservations({
  db,
  api: new BillingReserves({ entitlement: access.entitlement, enqueueEvent }),
  llmBilling: model => config.models.get(model),
  mediaBilling: (kind, model) => {
    const entry = config.media.get(model)
    return entry?.kind === kind ? entry.billing : undefined
  },
  bindInputs: (...args) => requireStorage(inputs).bind(...args),
})
const shared = { db, settlements, ledger, leaseMs, transport, ...timing }
const tasks = inputs && delivery && new GatewayMediaTasks({
  ...shared, selector, inputs, reservations, image: prepareSeedream, video: prepareSeedance,
  transfer: delivery.transfer, delivered: delivery.delivered,
})
const poller = new GatewayMediaPoller({
  ...shared, channels, resolvePoller: createMediaTaskPoller(),
  transfer: (...args) => requireStorage(delivery).transfer(...args),
  delivered: id => requireStorage(delivery).delivered(id),
})

const streams = new ChatStreams({
  db, reservations, settlements, selector,
  transport: (url, init) => fetch(url, init),
  limits: config.stream,
})

const app = createGatewayApp({
  api: {
    authenticate: createOnlineAuthenticator(new AuthService(new PostgresAuthRepository(db), bunPasswordHasher, config.api)),
    authorize: access.authorize,
  },
  ...(config.workerToken && delivery && { internal: {
    token: config.workerToken,
    advanceMediaTask: (id, version) => poller.advance(id, version),
  } }),
  admission: new RedisAdmission(redis, config.admission),
  retryWindowMs: config.retryWindowMs,
  clientIp: clientIpResolver(config.api.trustedProxies),
  handlers: {
    findChatCall: (account, key) => findChatCall(db, ledger, account, key),
    streamChat: input => streams.open(input),
    findMediaTaskByKey: poller.findMediaTaskByKey,
    findMediaTaskById: poller.findMediaTaskById,
    prepareMediaInput: input => requireStorage(inputs).prepare(input),
    submitMediaTask: input => requireStorage(tasks).submitMediaTask(input),
    cancelMediaTask: poller.cancelMediaTask,
  },
})

serve({
  name: 'Cloud gateway',
  listen,
  ready: () => Promise.all([db.execute(sql`SELECT 1`), redis.ping()]),
  fetch: app.fetch,
  settled: () => streams.settled(),
  close: () => Promise.all([redis.quit(), close()]),
})
