import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { migrateGateway } from '../../gateway/src/db/migrate.ts'
import { grantMembershipPeriod } from '../src/growth/periods.ts'
import { productForOrder } from '../src/growth/products.ts'
import type { OperatorAlert } from '../src/ops/alerts.ts'
import { setupOrders } from './orders-fixture.ts'
import { buy, granted, payment } from './payments-fixture.ts'
import { hasPostgres, withDatabase } from './postgres.ts'

it.skipIf(!hasPostgres)('runs payment checks and due grants as a process and stops on SIGTERM', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  await migrateGateway(db)
  const { orderId } = await buy(setup, db, 'studio')
  await setup.orders.cancel(setup.accountId, 'cancel', orderId)
  // A membership that started before the worker did, with its first month still to post.
  await db.transaction(async tx => {
    const product = await productForOrder(tx, 'studio', '1')
    if (product.kind !== 'membership') throw new Error('Unexpected product kind')
    const source = { kind: 'order' as const, orderId: uuidv7() }
    await grantMembershipPeriod(tx, { accountId: setup.otherId, product, source, now: new Date(Date.now() - 86_400_000) })
  })
  const [row] = await db.execute<{ name: string }>(sql`SELECT current_database() AS name`)
  const url = new URL(process.env.HUA_CLOUD_TEST_DATABASE_URL!)
  url.pathname = '/' + row?.name
  const child = Bun.spawn([process.execPath, new URL('../../worker/src/index.ts', import.meta.url).pathname], {
    env: {
      PATH: process.env.PATH, HUA_CLOUD_ENV: 'development', HUA_CLOUD_DATABASE_URL: url.href, HUA_CLOUD_PUBLIC_URL: 'https://cloud.example.test',
      HUA_CLOUD_WORKER_HOST: '127.0.0.1', HUA_CLOUD_WORKER_PORT: '0',
      // Another key than the channel was sealed with, so the check fails before it could reach the provider.
      HUA_CLOUD_PAYMENT_KEYS: JSON.stringify({ active: '1', keys: { 1: Buffer.alloc(32, 7).toString('base64') } }),
    },
    stdout: 'ignore', stderr: 'ignore',
  })
  try {
    while (child.exitCode === null
      && (!(await payment(db, orderId)).last_error_code || (await granted(db))?.balance === '0')) await Bun.sleep(20)
    expect(await payment(db, orderId)).toMatchObject({ status: 'pending', last_error_code: 'HUA_PAYMENT_UNAVAILABLE' })
    expect(await granted(db)).toMatchObject({ transactions: 1, balance: '1000' })
    child.kill('SIGTERM')
    expect(await child.exited).toBe(0)
  } finally {
    child.kill('SIGKILL')
    await child.exited
  }
}))

it.skipIf(!hasPostgres)('delivers payment and daily reconciliation alerts over a configured webhook channel', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  await migrateGateway(db)
  const { orderId, paymentId } = await buy(setup, db, 'studio')
  // Pre-position the payment at five unanswered checks so the next failure crosses MAX_ATTEMPTS (6).
  await db.execute(sql`
    UPDATE payments.payments SET check_count = 5, next_check_at = clock_timestamp() WHERE id = ${paymentId}`)
  // Inject a tampered account balance without ledger transactions so daily reconciliation flags it.
  await db.execute(sql`
    INSERT INTO billing.credit_balances (account_id, balance, version) VALUES (${setup.otherId}, 77, 1)`)

  const received: { auth: string | null; key: string | null; alert: OperatorAlert }[] = []
  const receiver = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const alert = await req.json() as OperatorAlert
      received.push({
        auth: req.headers.get('authorization'),
        key: req.headers.get('idempotency-key'),
        alert,
      })
      return new Response('accepted', { status: 202 })
    },
  })

  const [row] = await db.execute<{ name: string }>(sql`SELECT current_database() AS name`)
  const url = new URL(process.env.HUA_CLOUD_TEST_DATABASE_URL!)
  url.pathname = '/' + row?.name
  const child = Bun.spawn([process.execPath, new URL('../../worker/src/index.ts', import.meta.url).pathname], {
    env: {
      PATH: process.env.PATH,
      HUA_CLOUD_ENV: 'development',
      HUA_CLOUD_DATABASE_URL: url.href,
      HUA_CLOUD_PUBLIC_URL: 'https://cloud.example.test',
      HUA_CLOUD_WORKER_HOST: '127.0.0.1',
      HUA_CLOUD_WORKER_PORT: '0',
      HUA_CLOUD_PAYMENT_KEYS: JSON.stringify({ active: '1', keys: { 1: Buffer.alloc(32, 7).toString('base64') } }),
      HUA_CLOUD_ALERT_CHANNEL: 'webhook',
      HUA_CLOUD_ALERT_WEBHOOK_URL: `http://127.0.0.1:${receiver.port}/alerts`,
      HUA_CLOUD_ALERT_WEBHOOK_BEARER_TOKEN: 'private-worker-webhook-token',
    },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  try {
    while (
      child.exitCode === null
      && (!received.some(item => item.alert.kind === 'payment')
        || !received.some(item => item.alert.kind === 'reconciliation'))
    ) {
      await Bun.sleep(20)
    }
    expect(await payment(db, orderId)).toMatchObject({ status: 'pending', last_error_code: 'HUA_PAYMENT_UNAVAILABLE' })
    const paymentAlert = received.find(item => item.alert.kind === 'payment')
    expect(paymentAlert).toEqual({
      auth: 'Bearer private-worker-webhook-token',
      key: 'payment:' + paymentId,
      alert: {
        kind: 'payment',
        dedupe_key: 'payment:' + paymentId,
        occurred_at: expect.any(String),
        payment_id: paymentId,
        code: 'HUA_PAYMENT_UNAVAILABLE',
      },
    })
    const reconciliationAlert = received.find(item => item.alert.kind === 'reconciliation')
    expect(reconciliationAlert?.auth).toBe('Bearer private-worker-webhook-token')
    expect(reconciliationAlert?.key).toBe(reconciliationAlert?.alert.dedupe_key)
    if (reconciliationAlert?.alert.kind !== 'reconciliation') throw new Error('Expected reconciliation alert')
    expect(reconciliationAlert.alert.findings).toContainEqual({
      category: 'ledger',
      code: 'balance_mismatch',
      account_id: setup.otherId,
      expected: '0',
      actual: '77',
    })
    // Daily reconciliation never overwrites the ledger.
    const [balanceRow] = await db.execute<{ balance: string }>(sql`
      SELECT balance::text FROM billing.credit_balances WHERE account_id = ${setup.otherId}`)
    expect(balanceRow?.balance).toBe('77')

    child.kill('SIGTERM')
    expect(await child.exited).toBe(0)
  } finally {
    child.kill('SIGKILL')
    await child.exited
    await receiver.stop(true)
  }
}))
