/** Background process of the Cloud API. Any number of instances may run, and none holds state. */
import { HoldPatrol } from '../../api/src/billing/patrol.ts'
import { BillingSettlements } from '../../api/src/billing/settle.ts'
import { loadWorkerConfig } from '../../api/src/config.ts'
import { createDatabase } from '../../api/src/db/client.ts'
import { GrowthSchedule } from '../../api/src/growth/schedule.ts'
import { createAlertChannel, createOperatorAlerts } from '../../api/src/ops/alerts.ts'
import { enqueueEvent } from '../../api/src/ops/events.ts'
import { createMethodTradeQuery, DailyReconciliation } from '../../api/src/ops/reconciliation.ts'
import { createPayments } from '../../api/src/orders/payments.ts'
import { PaymentChecks } from '../../api/src/payments/checks.ts'
import { loadListen, serve } from '../../api/src/serve.ts'
import { auditGateway } from '../../gateway/src/billing/audit.ts'
import { createCallCheck } from '../../gateway/src/billing/check.ts'
import { runReview } from '../../gateway/src/billing/review.ts'
import { GatewaySettlements } from '../../gateway/src/billing/settle.ts'
import { GatewayCleanup } from '../../gateway/src/cleanup.ts'
import { loadTemporaryBucket, S3TemporaryStorage } from '../../gateway/src/media/storage.ts'
import { createGatewayAdvanceClient, loadMediaWorkerConfig, MediaTaskSchedule } from './media-tasks.ts'

const IDLE_MS = 1000
/** About eight minutes of failures with the backoff in `PaymentChecks` and `GrowthSchedule`. */
const MAX_ATTEMPTS = 6
/** Longest life of a hold. The gateway's ledger must use the same value. */
const MAX_HOLD_MS = 24 * 60 * 60_000
const HOLD_RENEW_MS = 60_000
const HOLD_ALERT_AFTER_MS = 5 * 60_000
/** A pass can wait for several slow provider calls, but not this long. */
const STALLED_MS = 10 * 60_000
/** The grace covers a write that started just before an object expired. */
const CLEANUP = {
  intervalMs: 60_000, retryMs: 5 * 60_000, graceMs: 5 * 60_000, alertAfterMs: 60 * 60_000, batchSize: 50,
}

// The worker image contains this entry point only. Maintenance commands never start the server.
if (Bun.argv[2] === 'review') {
  if (!Bun.argv[3] || Bun.argv[3] === '--help') {
    console.info(`review list
review release <llm|media> <call_id> <hold_id> <operator_uuid>
review settle llm <call_id> <hold_id> <operator_uuid> <input_tokens> <cached_tokens> <output_tokens>

Use release only after confirming no charge. Use final provider counts, including cache hits in input_tokens.
Media settlement requires verified delivery through the original polling channel.
Only idle unknown calls with an open, unexpired hold accept a decision. List again after a conflict.`)
    process.exit(Bun.argv[3] ? 0 : 1)
  }
  const url = process.env.HUA_CLOUD_DATABASE_URL
  if (!url) throw new Error('HUA_CLOUD_DATABASE_URL is required')
  const store = createDatabase(url)
  try {
    const api = new BillingSettlements({ db: store.db, enqueueEvent, maxHoldMs: MAX_HOLD_MS })
    const result = await runReview(store.db, new GatewaySettlements({ db: store.db, api }), Bun.argv.slice(3))
    console.info(JSON.stringify(result))
    if ('changed' in result && !result.changed) process.exitCode = 1
  } catch {
    // Database and parser errors may include credentials or command arguments.
    console.error('Gateway review failed. Check the arguments and list current findings before retrying.')
    process.exitCode = 1
  } finally {
    await store.close()
  }
  process.exit(process.exitCode ?? 0)
}

const config = loadWorkerConfig()
const mediaConfig = loadMediaWorkerConfig()
const bucket = loadTemporaryBucket()
const listen = loadListen('WORKER', 3102)
const database = createDatabase(config.databaseUrl)
const alerts = createOperatorAlerts(createAlertChannel(config.alerts))
const { methods, settlement } = createPayments(database.db, config, {
  alert: alerts.payment,
})
const checks = new PaymentChecks(database.db, settlement, {
  maxAttempts: MAX_ATTEMPTS,
  alert: alerts.payment,
})

const growth = new GrowthSchedule(database.db, {
  maxAttempts: MAX_ATTEMPTS,
  alert: alerts.growth,
})

const ledger = new BillingSettlements({ db: database.db, enqueueEvent, maxHoldMs: MAX_HOLD_MS })
const holds = new HoldPatrol(database.db, {
  beforeExpiry: { leadMs: 15_000, inspect: createCallCheck(database.db) },
  check: createCallCheck(database.db, new GatewaySettlements({ db: database.db, api: ledger })),
  ledger,
  renewMs: HOLD_RENEW_MS,
  alertAfterMs: HOLD_ALERT_AFTER_MS,
  alert: alerts.hold,
})

const reconciliation = new DailyReconciliation(database.db, {
  auditGateway,
  maxAttempts: MAX_ATTEMPTS,
  queryTrade: createMethodTradeQuery(database.db, methods),
  alerts,
})

const media = mediaConfig && new MediaTaskSchedule(database.db, {
  leaseMs: mediaConfig.leaseMs,
  advance: createGatewayAdvanceClient({ gatewayUrl: mediaConfig.gatewayUrl, token: mediaConfig.token }),
})

if (!bucket) console.info('Cloud worker: temporary media removal is off without HUA_CLOUD_TEMP_BUCKET')
const cleanup = new GatewayCleanup({
  db: database.db,
  storage: bucket && new S3TemporaryStorage(bucket),
  alert: alerts.cleanup,
  limits: CLEANUP,
})

const stop = new AbortController()
const stopped = new Promise<void>(resolve => { stop.signal.addEventListener('abort', () => { resolve() }) })
/** End of the last pass that reached the database. */
let passedAt: number | undefined

async function run() {
  while (!stop.signal.aborted) {
    let claimed = 0
    try {
      claimed = await checks.advance()
      claimed += await growth.advance()
      claimed += await holds.advance()
      if (media) claimed += await media.advance()
      passedAt = performance.now()
    } catch {
      // The error may quote the connection. Every pass reads its work from the database again.
      passedAt = undefined
      console.error('Cloud worker could not reach the database')
    }
    if (!claimed) await Promise.race([Bun.sleep(IDLE_MS), stopped])
  }
}

/** Retention has its own loop, because a batch of removals from slow storage can take many minutes. */
async function clean() {
  while (!stop.signal.aborted) {
    const more = await cleanup.advance(stop.signal).catch(() => {
      console.error('Cloud worker could not clean up gateway data')
      return 0
    })
    if (!more) await Promise.race([Bun.sleep(IDLE_MS), stopped])
  }
}

/** Daily audits must progress under sustained load without blocking the next hold renewal. */
async function audit() {
  while (!stop.signal.aborted) {
    const more = await reconciliation.advance().catch(() => {
      console.error('Cloud worker could not run daily reconciliation')
      return 0
    })
    if (!more) await Promise.race([Bun.sleep(IDLE_MS), stopped])
  }
}

const running = Promise.all([run(), clean(), audit()])
serve({
  name: 'Cloud worker',
  listen,
  async ready() {
    if (passedAt === undefined || performance.now() - passedAt > STALLED_MS) throw new Error('No recent pass')
  },
  // The current batch and object removal still finish. After a timeout, the leases hand its work to another instance.
  settled() {
    stop.abort()
    return running
  },
  close: database.close,
})
