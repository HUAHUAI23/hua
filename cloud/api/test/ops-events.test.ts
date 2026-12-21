import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { createEventWorker } from '../../worker/src/domain-events.ts'
import { putSetting } from '../src/ops/commands.ts'
import { claimEvent, deliverEvent, enqueueEvent, failEvent } from '../src/ops/events.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

function change() {
  return {
    event_id: uuidv7(), account_id: uuidv7(), version: '9007199254740993', occurred_at: new Date().toISOString(),
    type: 'billing.changed', ref_id: uuidv7(), change: 'grant',
  } as const
}

const config = { leaseMs: 30000, retryMs: 60000, maxAttempts: 2, async alert() { throw new Error('Unexpected alert') } }

it.skipIf(!hasPostgres)('rolls back unpublished changes and lets two workers deliver one committed event once', () => withDatabase(async db => {
  await upgrade(db)
  const event = change()
  const received: string[] = []
  const start = () => createEventWorker(db, {
    ...config,
    async consume(tx, input) {
      received.push(input.event_id)
      await putSetting(tx, 'effect', '0', input)
    },
  })
  const first = start()
  const second = start()
  await expect(db.transaction(async tx => {
    await enqueueEvent(tx, event)
    expect(await first()).toBe('idle')
    throw new Error('abort')
  })).rejects.toThrow('abort')
  expect(await second()).toBe('idle')
  await db.transaction(tx => enqueueEvent(tx, event))
  expect((await Promise.all([first(), second()])).sort()).toEqual(['delivered', 'idle'])
  await db.transaction(tx => enqueueEvent(tx, event))
  await expect(db.transaction(tx => enqueueEvent(tx, { ...event, change: 'settle' }))).rejects.toThrow('Conflicting')
  expect(await start()()).toBe('idle')
  expect(received).toEqual([event.event_id])
  const [row] = await db.execute(sql`SELECT * FROM ops.domain_events`)
  expect(row).toMatchObject({ account_id: event.account_id, version: event.version, status: 'delivered', attempts: 1 })
  expect((await db.execute(sql`SELECT value FROM ops.platform_settings`))[0]?.value).toEqual(event)
}))

it.skipIf(!hasPostgres)('delivers one canonical ID across mixed-case enqueues and legacy payloads', () => withDatabase(async db => {
  await upgrade(db)
  const event = {
    event_id: '019abcde-1234-7000-8000-abcdef123456', occurred_at: new Date().toISOString(),
    type: 'catalog.published', kind: 'models', version: '1',
  } as const
  const upper = { ...event, event_id: event.event_id.toUpperCase() }
  await db.transaction(tx => enqueueEvent(tx, upper))
  await db.transaction(tx => enqueueEvent(tx, event))
  expect((await db.execute(sql`SELECT payload FROM ops.domain_events`))[0]?.payload).toEqual(event)

  await db.execute(sql`UPDATE ops.domain_events SET payload = ${JSON.stringify(upper)}::jsonb`)
  await db.transaction(tx => enqueueEvent(tx, event))
  const received: string[] = []
  const poll = createEventWorker(db, { ...config, async consume(_, input) { received.push(input.event_id) } })
  expect(await poll()).toBe('delivered')
  expect(await poll()).toBe('idle')
  expect(received).toEqual([event.event_id])
}))

it.skipIf(!hasPostgres)('rejects a different payload ID before consumption', () => withDatabase(async db => {
  await upgrade(db)
  const event = change()
  await db.transaction(tx => enqueueEvent(tx, event))
  await db.execute(sql`UPDATE ops.domain_events SET event_id = ${uuidv7()}`)
  const lease = await claimEvent(db, config.leaseMs)
  if (!lease) throw new Error('Missing lease')
  let calls = 0
  await expect(deliverEvent(db, lease, async () => { calls++ })).rejects.toThrow('Domain event ID mismatch')
  expect(calls).toBe(0)
}))

it.skipIf(!hasPostgres)('reclaims an abandoned event and rejects both old-token completion and retry', () => withDatabase(async db => {
  await upgrade(db)
  await db.transaction(tx => enqueueEvent(tx, change()))
  const old = await claimEvent(db, config.leaseMs)
  if (!old) throw new Error('Missing initial lease')
  expect(await claimEvent(db, config.leaseMs)).toBeUndefined()
  await db.execute(sql`UPDATE ops.domain_events SET lease_until = now()`)
  const next = await claimEvent(db, config.leaseMs)
  if (!next) throw new Error('Missing replacement lease')
  expect(next.lease_token).not.toBe(old.lease_token)
  let calls = 0
  async function consume() { calls++ }
  expect(await deliverEvent(db, old, consume)).toBe(false)
  expect(await failEvent(db, old, config.retryMs, true)).toBe(false)
  expect(await deliverEvent(db, next, consume)).toBe(true)
  expect(calls).toBe(1)
}))

it.skipIf(!hasPostgres)('rolls back consumer changes on lease loss before acknowledgement', () => withDatabase(async db => {
  await upgrade(db)
  await db.transaction(tx => enqueueEvent(tx, change()))
  const worker = createEventWorker(db, {
    ...config,
    async consume(tx) {
      await putSetting(tx, 'effect', '0', {})
      await tx.execute(sql`UPDATE ops.domain_events SET lease_until = now()`)
    },
  })
  expect(await worker()).toBe('retry')
  expect(await db.execute(sql`SELECT * FROM ops.platform_settings`)).toHaveLength(0)
}))

it.skipIf(!hasPostgres)('delays failed delivery, rolls back partial effects and alerts once at the limit', () => withDatabase(async db => {
  await upgrade(db)
  const event = change()
  await db.transaction(tx => enqueueEvent(tx, event))
  const alerts: string[] = []
  const start = () => createEventWorker(db, {
    ...config,
    async consume(tx) {
      await putSetting(tx, 'partial', '0', {})
      throw new Error('sensitive details')
    },
    async alert(id) { alerts.push(id) },
  })
  const worker = start()
  expect(await worker()).toBe('retry')
  expect(await worker()).toBe('idle')
  expect(alerts).toEqual([])
  await db.execute(sql`UPDATE ops.domain_events SET retry_at = now()`)
  expect(await start()()).toBe('failed')
  expect(await worker()).toBe('idle')
  expect(alerts).toEqual([event.event_id])
  const [row] = await db.execute(sql`SELECT * FROM ops.domain_events`)
  expect(row).toMatchObject({ status: 'failed', last_error_code: 'HUA_EVENT_DELIVERY_FAILED', attempts: 2, lease_token: null })
  expect(await db.execute(sql`SELECT * FROM ops.platform_settings`)).toHaveLength(0)
}))

it.skipIf(!hasPostgres)('retries only the alert after restart and acknowledges it once across workers', () => withDatabase(async db => {
  await upgrade(db)
  const event = change()
  await db.transaction(tx => enqueueEvent(tx, event))
  let calls = 0
  const alerts: string[] = []
  const start = () => createEventWorker(db, {
    ...config,
    maxAttempts: 1,
    async consume() {
      calls++
      throw new Error('Delivery failed')
    },
    async alert(id) {
      alerts.push(id)
      if (alerts.length === 1) throw new Error('Alert unavailable')
    },
  })
  expect(await start()()).toBe('retry')
  expect(await start()()).toBe('idle')
  await db.execute(sql`UPDATE ops.domain_events SET retry_at = now()`)
  expect((await Promise.all([start()(), start()()])).sort()).toEqual(['failed', 'idle'])
  expect(await start()()).toBe('idle')
  expect(calls).toBe(1)
  expect(alerts).toEqual([event.event_id, event.event_id])
  const [row] = await db.execute(sql`SELECT * FROM ops.domain_events`)
  expect(row).toMatchObject({ status: 'failed', attempts: 1, lease_token: null })
}))

it.skipIf(!hasPostgres)('recovers a crash between terminal failure and alert without resuming consumption', () => withDatabase(async db => {
  await upgrade(db)
  const event = change()
  await db.transaction(tx => enqueueEvent(tx, event))
  const lease = await claimEvent(db, config.leaseMs)
  if (!lease) throw new Error('Missing lease')
  expect(await failEvent(db, lease, config.retryMs, true)).toBe(true)
  const alerts: string[] = []
  let calls = 0
  const poll = createEventWorker(db, {
    ...config,
    async consume() { calls++ },
    async alert(id) { alerts.push(id) },
  })
  expect(await poll()).toBe('idle')
  await db.execute(sql`UPDATE ops.domain_events SET lease_until = now()`)
  expect(await poll()).toBe('failed')
  expect(await poll()).toBe('idle')
  expect(alerts).toEqual([event.event_id])
  expect(calls).toBe(0)
}))

it.skipIf(!hasPostgres)('reuses the alert key when the lease expires after sending but before acknowledgement', () => withDatabase(async db => {
  await upgrade(db)
  const event = change()
  await db.transaction(tx => enqueueEvent(tx, event))
  const sent: string[] = []
  const start = () => createEventWorker(db, {
    ...config,
    maxAttempts: 1,
    async consume() { throw new Error('Delivery failed') },
    async alert(id) {
      sent.push(id)
      if (sent.length === 1) await db.execute(sql`UPDATE ops.domain_events SET lease_until = now()`)
    },
  })
  expect(await start()()).toBe('stale')
  expect(await start()()).toBe('failed')
  expect(await start()()).toBe('idle')
  expect(sent).toEqual([event.event_id, event.event_id])
}))
