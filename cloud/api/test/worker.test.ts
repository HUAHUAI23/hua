import { expect, it } from 'bun:test'
import { sql } from 'drizzle-orm'
import { setupOrders } from './orders-fixture.ts'
import { buy, payment } from './payments-fixture.ts'
import { hasPostgres, withDatabase } from './postgres.ts'

it.skipIf(!hasPostgres)('runs payment checks as a process and stops on SIGTERM', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const { orderId } = await buy(setup, db, 'studio')
  await setup.orders.cancel(setup.accountId, 'cancel', orderId)
  const [row] = await db.execute<{ name: string }>(sql`SELECT current_database() AS name`)
  const url = new URL(process.env.HUA_CLOUD_TEST_DATABASE_URL!)
  url.pathname = '/' + row?.name
  const child = Bun.spawn([process.execPath, new URL('../../worker/src/index.ts', import.meta.url).pathname], {
    env: {
      PATH: process.env.PATH, HUA_CLOUD_ENV: 'development', HUA_CLOUD_DATABASE_URL: url.href, HUA_CLOUD_PUBLIC_URL: 'https://cloud.example.test',
      // Another key than the channel was sealed with, so the check fails before it could reach the provider.
      HUA_CLOUD_PAYMENT_KEYS: JSON.stringify({ active: '1', keys: { 1: Buffer.alloc(32, 7).toString('base64') } }),
    },
    stdout: 'ignore', stderr: 'ignore',
  })
  try {
    while (child.exitCode === null && !(await payment(db, orderId)).last_error_code) await Bun.sleep(20)
    expect(await payment(db, orderId)).toMatchObject({ status: 'pending', last_error_code: 'HUA_PAYMENT_UNAVAILABLE' })
    child.kill('SIGTERM')
    expect(await child.exited).toBe(0)
  } finally {
    child.kill('SIGKILL')
    await child.exited
  }
}))
