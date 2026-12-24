import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { BillingSettlements } from '../../api/src/billing/settle.ts'
import { createDatabase, type CloudDatabase } from '../../api/src/db/client.ts'
import { enqueueEvent } from '../../api/src/ops/events.ts'
import { putPricingRule } from '../../api/src/pricing/admin.ts'
import { hasPostgres } from '../../api/test/postgres.ts'
import type { AdmittedMediaTaskInput } from '../src/app.ts'
import { GatewayReservations } from '../src/billing/reserve.ts'
import { claimDue } from '../src/db/leases.ts'
import { chat, images, withBilling } from './billing-fixture.ts'

const postgres = it.skipIf(!hasPostgres)

/** Everything a rejected call must leave unchanged. */
async function state(db: CloudDatabase) {
  return {
    calls: await db.execute(sql`SELECT * FROM gateway.gateway_llm_calls`),
    tasks: await db.execute(sql`SELECT * FROM gateway.gateway_tasks`),
    holds: await db.execute(sql`SELECT * FROM billing.billing_holds`),
    balances: await db.execute(sql`SELECT * FROM billing.credit_balances ORDER BY account_id`),
    events: await db.execute(sql`SELECT event_id FROM ops.domain_events ORDER BY event_id`),
  }
}

postgres('100 concurrent calls with one key from two instances freeze once, even when credits cover only one', () => withBilling(async (db, { account, topUp, services }) => {
  const url = new URL(process.env.HUA_CLOUD_TEST_DATABASE_URL!)
  const [{ name } = { name: '' }] = await db.execute<{ name: string }>(sql`SELECT current_database() AS name`)
  url.pathname = '/' + name
  const second = createDatabase(url.href)
  try {
    const gateways = [new GatewayReservations(services), new GatewayReservations({ ...services, db: second.db })]
    // One image costs 1 credit. A chat costs 20 input tokens at 2 credits plus 10 output tokens at 1.
    const owner = await account('50')
    const key = uuidv7()
    const chats = await Promise.allSettled(Array.from({ length: 100 }, (_, i) => gateways[i % 2]!.acceptChat(chat(owner, key))))
    const accepted = chats.filter(result => result.status === 'fulfilled').map(result => result.value)
    expect(accepted).toHaveLength(1)
    const { ref, reservation } = accepted[0]!
    expect(reservation.H).toBe(50n)
    for (const result of chats) {
      if (result.status === 'rejected') {
        expect(result.reason).toMatchObject({ code: 'HUA_GW_STREAM_NOT_REPLAYABLE', details: { id: ref.id, status: 'held' } })
      }
    }

    await topUp(owner, '50')
    const media = await Promise.all(Array.from({ length: 100 }, (_, i) => gateways[i % 2]!.acceptMedia(images(owner, key, 50))))
    const [winner, ...others] = media.filter(result => result.outcome === 'accepted')
    expect(others).toHaveLength(0)
    expect(new Set(media.map(result => result.ref.id))).toEqual(new Set([winner!.ref.id]))

    const { calls, tasks, holds } = await state(db)
    expect(calls).toHaveLength(1)
    expect(tasks).toHaveLength(1)
    expect(holds).toHaveLength(2)
    expect(calls[0]).toMatchObject({
      id: ref.id, hold_id: reservation.holdId, price_version: String(reservation.priceVersion), status: 'held', lease_version: '0',
    })
    expect(new Date(String(calls[0]!.next_check_at))).toEqual(reservation.expiresAt)
    expect(tasks[0]).toMatchObject({ id: winner!.ref.id, hold_id: winner!.reservation.holdId, prompt_len: '14' })
    expect(JSON.stringify([calls, tasks, holds])).not.toContain('private prompt')

    await expect(gateways[0]!.acceptChat(chat(owner, key, 9))).rejects.toMatchObject({ code: 'HUA_GW_KEY_CONFLICT' })
    await expect(gateways[0]!.acceptMedia(images(owner, key, 49))).rejects.toMatchObject({ code: 'HUA_GW_KEY_CONFLICT' })
    // Keys belong to an account.
    const other = await account('50')
    expect(await gateways[0]!.acceptMedia(images(other, key, 50))).toMatchObject({ outcome: 'accepted' })
  } finally {
    await second.close()
  }
}))

postgres('competing keys cannot overdraw, and a refused key works after a top-up', () => withBilling(async (db, fixture) => {
  const { gateway } = fixture
  const owner = await fixture.account('100')
  const keys = [uuidv7(), uuidv7(), uuidv7()]
  const results = await Promise.allSettled(keys.map(key => gateway.acceptMedia(images(owner, key, 70))))
  const refused = results.flatMap((result, i) => result.status === 'rejected' ? [{ key: keys[i]!, error: result.reason }] : [])
  expect(refused).toHaveLength(2)
  for (const { error } of refused) expect(error).toMatchObject({ code: 'HUA_GW_INSUFFICIENT_CREDITS', status: 402 })
  const { tasks, holds } = await state(db)
  expect(tasks).toHaveLength(1)
  expect(holds).toHaveLength(1)

  // The remaining 30 credits can be frozen exactly, and not one more.
  await expect(gateway.acceptMedia(images(owner, uuidv7(), 31))).rejects.toMatchObject({ code: 'HUA_GW_INSUFFICIENT_CREDITS' })
  expect(await gateway.acceptMedia(images(owner, uuidv7(), 30))).toMatchObject({ reservation: { H: 30n } })
  await fixture.topUp(owner, '70')
  expect(await gateway.acceptMedia(images(owner, refused[0]!.key, 70))).toMatchObject({ outcome: 'accepted', reservation: { H: 70n } })
}))

postgres('a missing price, changed access, failed input binding or late failure leaves no record or hold', () => withBilling(async (db, fixture) => {
  const { gateway, services, access } = fixture
  const owner = await fixture.account('100')
  const before = await state(db)
  const key = uuidv7()
  const attempt = (changes: Partial<AdmittedMediaTaskInput['request']> = {}, target = gateway) =>
    target.acceptMedia(images(owner, key, 10, changes))
  const unchanged = async (run: Promise<unknown>, error: object) => {
    await expect(run).rejects.toMatchObject(error)
    expect(await state(db)).toEqual(before)
  }

  await unchanged(attempt({ model: 'unlisted' }), { code: 'HUA_GW_PRICE_UNAVAILABLE', status: 503 })
  await unchanged(attempt({ model: 'unpriced' }), { code: 'HUA_GW_PRICE_UNAVAILABLE', status: 503 })
  await unchanged(gateway.acceptChat({ ...chat(owner, key), request: { ...chat(owner, key).request, model: 'unlisted' } }),
    { code: 'HUA_GW_PRICE_UNAVAILABLE' })
  await unchanged(attempt({ params: { n: 101 } }), { code: 'HUA_GW_INVALID_REQUEST', status: 400 })
  access.version = 2n
  await unchanged(attempt(), { code: 'HUA_GW_NOT_ENTITLED', retryable: true })
  access.version = 1n
  await unchanged(gateway.acceptMedia({ ...images(owner, key, 10), signal: AbortSignal.abort() }), { name: 'GatewayClientDisconnectedError' })

  const unbound = new GatewayReservations({ ...services, bindInputs: async () => { throw new Error('Expired input') } })
  await unchanged(attempt({ inputs: [uuidv7()] }, unbound), { message: 'Expired input' })
  const interrupted = new GatewayReservations({ ...services, api: {
    reserve: async (...args) => {
      await services.api.reserve(...args)
      throw new Error('Connection lost')
    },
  } })
  await unchanged(attempt({}, interrupted), { message: 'Connection lost' })

  const bound: string[] = []
  const binding = new GatewayReservations({ ...services, bindInputs: async (tx, { request }, taskId) => {
    expect(await tx.execute(sql`SELECT id FROM gateway.gateway_tasks WHERE id = ${taskId}`)).toHaveLength(1)
    bound.push(...request.inputs)
  } })
  const inputs = [uuidv7(), uuidv7()]
  expect(await attempt({ inputs }, binding)).toMatchObject({ outcome: 'accepted', reservation: { H: 10n } })
  expect(await attempt({ inputs }, binding)).toMatchObject({ outcome: 'replayed', status: 'held' })
  expect(bound).toEqual(inputs)
}))

postgres('an accepted call keeps its price and becomes due for release when its hold expires', () => withBilling(async (db, fixture) => {
  const { gateway } = fixture
  const owner = await fixture.account('100')
  const key = uuidv7()
  const accepted = await gateway.acceptMedia(images(owner, key, 10))
  if (accepted.outcome !== 'accepted') throw new Error('Expected a new task')
  const before = await state(db)
  await db.transaction(tx => putPricingRule(tx, 'free-image-images', { expected_version: '1', rule: {
    task_kind: 'image', metric: 'images', provider: 'fake', model: 'default', tier: 'free',
    unit: '1', unit_price: '3', starts_at: '1970-01-01T00:00:00.000Z', ends_at: null,
  } }))
  expect(await gateway.acceptMedia(images(owner, key, 10))).toEqual({ outcome: 'replayed', ref: accepted.ref, status: 'held' })
  expect(await state(db)).toEqual(before)
  const next = await gateway.acceptMedia(images(owner, uuidv7(), 10))
  expect(next).toMatchObject({ outcome: 'accepted', reservation: { H: 30n } })

  expect(await claimDue(db, accepted.ref, 1000)).toBeNull()
  await db.execute(sql`UPDATE gateway.gateway_tasks SET next_check_at = now() WHERE id = ${accepted.ref.id}`)
  expect(await claimDue(db, accepted.ref, 1000)).toMatchObject({ version: 1n })
}))

postgres('image specifications of one model freeze and settle at their own price', () => withBilling(async (db, fixture) => {
  const { gateway } = fixture
  const owner = await fixture.account('100')
  const put = (id: string, spec: Record<string, string>, unit_price: string, expected_version = '0') =>
    db.transaction(tx => putPricingRule(tx, id, { expected_version, rule: {
      task_kind: 'image', metric: 'images', provider: 'fake', model: 'tiered', tier: 'free', spec,
      unit: '1', unit_price, starts_at: '1970-01-01T00:00:00.000Z', ends_at: null,
    } }))
  await put('low', { size: '1K', quality: 'low' }, '2')
  await put('high', { size: '4K', quality: 'high' }, '7')
  const submit = (params: Record<string, unknown>) =>
    gateway.acceptMedia(images(owner, uuidv7(), 2, { model: 'tiered', params: { prompt: 'private prompt', n: 2, ...params } }))

  const low = await submit({ size: '1K', quality: 'low' })
  const high = await submit({ size: '4K', quality: 'high' })
  expect(low).toMatchObject({ outcome: 'accepted', reservation: { H: 4n } })
  if (high.outcome !== 'accepted') throw new Error('Expected a new task')
  expect(high.reservation.H).toBe(14n)
  const before = await state(db)
  expect(JSON.stringify(before.holds)).not.toContain('private prompt')

  // Both values are accepted, but nobody priced the combination.
  await expect(submit({ size: '4K', quality: 'low' })).rejects.toMatchObject({ code: 'HUA_GW_PRICE_UNAVAILABLE', status: 503 })
  await expect(submit({ size: '4K' })).rejects.toMatchObject({ code: 'HUA_GW_INVALID_REQUEST', status: 400 })
  expect(await state(db)).toEqual(before)

  await put('high', { size: '4K', quality: 'high' }, '9', '1')
  expect(await submit({ size: '4K', quality: 'high' })).toMatchObject({ reservation: { H: 18n } })
  const settlements = new BillingSettlements({ db, enqueueEvent, maxHoldMs: 600_000 })
  expect(await db.transaction(tx => settlements.settle(tx, high.reservation.holdId, { images: 1n }, 'receipt')))
    .toMatchObject({ C: 7n, releasedAmount: 7n })
}))
