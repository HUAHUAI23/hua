/** AI gateway process. Any number of instances may run, and none holds state. */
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
import { GatewaySettlements } from './billing/settle.ts'
import { ChannelKeyring } from './channels/keyring.ts'
import { PlatformChannels } from './channels/platform.ts'
import { ChannelSelector } from './channels/selection.ts'
import { loadGatewayConfig } from './config.ts'
import { findChatCall } from './llm/lookup.ts'
import { ChatStreams } from './llm/stream.ts'

/** Longest life of a hold. Every process that settles or renews holds must use the same value. */
const MAX_HOLD_MS = 24 * 60 * 60_000

const config = loadGatewayConfig()
const listen = loadListen('GATEWAY', 3101)
const { db, close } = createDatabase(config.api.databaseUrl)
const redis = createClient({ url: config.api.redisUrl })
redis.on('error', () => console.error('Cloud gateway Redis connection error'))
await redis.connect()

const access = new ModelAccess(db, config.models)
const ledger = new BillingSettlements({ db, enqueueEvent, maxHoldMs: MAX_HOLD_MS })

/** Media tasks are not served yet. `access` refuses new ones, so no record can exist. */
const unsupported = async () => { throw new GatewayHttpError('HUA_GW_NOT_ENTITLED', 'Media models are not available') }

const streams = new ChatStreams({
  db,
  reservations: new GatewayReservations({
    db,
    api: new BillingReserves({ entitlement: access.entitlement, enqueueEvent }),
    llmBilling: model => config.models.get(model),
    mediaBilling: () => undefined,
    bindInputs: unsupported,
  }),
  settlements: new GatewaySettlements({ db, api: ledger }),
  selector: new ChannelSelector(
    db, new PlatformChannels(db, new ChannelKeyring(config.channelKeys.active, config.channelKeys.keys)),
    { leaseMs: config.stream.leaseMs, capacity: () => config.channelConcurrency },
  ),
  transport: (url, init) => fetch(url, init),
  limits: config.stream,
})

const app = createGatewayApp({
  api: {
    authenticate: createOnlineAuthenticator(new AuthService(new PostgresAuthRepository(db), bunPasswordHasher, config.api)),
    authorize: access.authorize,
  },
  admission: new RedisAdmission(redis, config.admission),
  retryWindowMs: config.retryWindowMs,
  clientIp: clientIpResolver(config.api.trustedProxies),
  handlers: {
    findChatCall: (account, key) => findChatCall(db, ledger, account, key),
    streamChat: input => streams.open(input),
    findMediaTaskByKey: async () => null,
    findMediaTaskById: async () => null,
    prepareMediaInput: unsupported,
    submitMediaTask: unsupported,
    cancelMediaTask: unsupported,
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
