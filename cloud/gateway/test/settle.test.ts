import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { BillingSettlements } from '../../api/src/billing/settle.ts'
import type { CloudDatabase } from '../../api/src/db/client.ts'
import { enqueueEvent } from '../../api/src/ops/events.ts'
import { hasPostgres } from '../../api/test/postgres.ts'
import { GatewaySettlements, type ChargedEnd, type FreeEnd } from '../src/billing/settle.ts'
import type { CallRef } from '../src/contracts/cloud-api.ts'
import { beginSubmission, claimDue, renewLease, table, type WorkLease } from '../src/db/leases.ts'
import { chat, images, withBilling } from './billing-fixture.ts'
import { insertChannel } from './gateway-db.ts'

const postgres = it.skipIf(!hasPostgres)
const ttl = 60_000
const delivered = { from: 'transferring', to: 'succeeded' } as const
const cancelled = { from: 'transferring', to: 'cancelled' } as const

function withCalls(run: (fixture: ReturnType<typeof setup>) => Promise<void>) {
  return withBilling(async (db, billing) => {
    const channelId = uuidv7()
    await db.execute(insertChannel(channelId))
    await run(setup(db, billing, channelId))
  })
}

function setup(db: CloudDatabase, { account, gateway }: Parameters<Parameters<typeof withBilling>[0]>[1], channelId: string) {
  const time = { offset: 0 }
  const ledger = new BillingSettlements({ db, enqueueEvent, clock: () => Date.now() + time.offset, maxHoldMs: 86_400_000 })
  const route = () => ({ channelId, revision: 1n, submissionId: uuidv7() })
  const accept = async (input: ReturnType<typeof images> | ReturnType<typeof chat>) => {
    const result = 'idempotencyKey' in input ? await gateway.acceptChat(input) : await gateway.acceptMedia(input)
    if (result.outcome !== 'accepted') throw new Error('Expected a new record')
    return result.ref
  }
  const setStatus = (ref: CallRef, status: string) =>
    db.execute(sql`UPDATE ${table(ref.kind)} SET status = ${status} WHERE id = ${ref.id}`)
  const send = async (ref: CallRef, status: string) => {
    const lease = await beginSubmission(db, ref, route(), ttl)
    if (!lease) throw new Error('Expected to send')
    await setStatus(ref, status)
    return lease
  }
  return {
    db, account, ledger, time, accept, send, route, setStatus,
    settlements: new GatewaySettlements({ db, api: ledger }),
    task: async (owner: string, n: number) => send(await accept(images(owner, uuidv7(), n)), 'transferring'),
    call: async (owner: string) => send(await accept(chat(owner, uuidv7())), 'streaming'),
    row: async (ref: CallRef) => (await db.execute(sql`SELECT * FROM ${table(ref.kind)} WHERE id = ${ref.id}`))[0]!,
    credits: async (owner: string) => (await db.execute(sql`
      SELECT b.balance::text, (SELECT coalesce(sum(amount), 0)::text FROM billing.billing_holds
        WHERE account_id = b.account_id AND status = 'held') AS held
      FROM billing.credit_balances b WHERE account_id = ${owner}`))[0]!,
    charges: (owner: string) => db.execute(sql`
      SELECT ref_id, delta::text FROM billing.billing_transactions WHERE account_id = ${owner} AND type = 'settle'`),
  }
}

postgres('settles actual usage, frees the rest and answers repeated receipts without charging again', () => withCalls(async fixture => {
  const { settlements, row, credits, charges } = fixture
  const owner = await fixture.account('150')
  const task = await fixture.task(owner, 100)
  await fixture.db.execute(sql`UPDATE gateway.gateway_tasks SET provider_task_id = 'provider-1'`)
  const closings = await Promise.all(Array.from({ length: 20 }, () => settlements.settle(task, delivered, { images: 63n })))
  expect(closings[0]).toEqual({ outcome: 'closed', receipt: {
    status: 'settled', transactionId: expect.any(String), C: 63n, releasedAmount: 37n,
  } })
  for (const closing of closings) expect(closing).toEqual(closings[0]!)
  expect(await charges(owner)).toMatchObject([{ ref_id: task.id, delta: '-63' }])
  expect(await credits(owner)).toEqual({ balance: '87', held: '0' })
  expect(await row(task)).toMatchObject({
    status: 'succeeded', usage: { images: '63' }, error_code: null, lease_until: null, next_check_at: null, settled_at: expect.anything(),
  })
  expect(await fixture.db.execute(sql`SELECT outcome FROM billing.billing_holds`))
    .toMatchObject([{ outcome: { provider_ref: 'provider-1' } }])

  // Different usage or a different ending cannot replace the receipt.
  expect(await settlements.settle(task, delivered, { images: 62n })).toEqual({ outcome: 'lost', status: 'succeeded' })
  expect(await settlements.release(task, cancelled)).toEqual({ outcome: 'lost', status: 'succeeded' })

  // Cache hits are part of the input: 8 uncached at 2, 4 cached at 1 and 3 output at 1.
  const call = await fixture.call(owner)
  const usage = { input_tokens: 12n, cached_tokens: 4n, output_tokens: 3n }
  const interrupted = { from: 'streaming', to: 'interrupted', errorCode: 'HUA_GW_UPSTREAM_REJECTED' } as const
  const closed = await settlements.settle(call, interrupted, usage)
  expect(closed).toMatchObject({ outcome: 'closed', receipt: { C: 23n, releasedAmount: 27n } })
  expect(await settlements.settle(call, interrupted, usage)).toEqual(closed)
  expect(await row(call)).toMatchObject({
    status: 'interrupted', error_code: 'HUA_GW_UPSTREAM_REJECTED', input_tokens: '12', cached_tokens: '4', output_tokens: '3',
    usage: { input_tokens: '12', cached_tokens: '4', output_tokens: '3' },
  })
  expect(await credits(owner)).toEqual({ balance: '64', held: '0' })
}))

postgres('success and cancellation compete for one ending and one billing result', () => withCalls(async fixture => {
  const { settlements } = fixture
  const owner = await fixture.account('100')
  let balance = 100n
  for (let round = 0; round < 10; round++) {
    const task = await fixture.task(owner, 5)
    const settle = () => settlements.settle(task, delivered, { images: 3n })
    const release = () => settlements.release(task, cancelled)
    // Alternate the order so neither ending always starts first.
    const results = await Promise.all(round % 2 ? [settle(), release()] : [release(), settle()])
    const { status } = await fixture.row(task)
    const closed = results.flatMap(result => result.outcome === 'closed' ? [result.receipt.status] : [])
    expect(closed).toEqual([status === 'succeeded' ? 'settled' : 'released'])
    expect(results.filter(result => result.outcome === 'lost')).toMatchObject([{ status }])
    if (status === 'succeeded') balance -= 3n
    expect(await fixture.credits(owner)).toEqual({ balance: String(balance), held: '0' })
  }
}))

postgres('unusable usage charges nothing and waits for reconciliation, which can still settle', () => withCalls(async fixture => {
  const { settlements, credits, charges, row } = fixture
  const owner = await fixture.account('50')
  const good = { input_tokens: 5n, cached_tokens: 0n, output_tokens: 5n }
  const call = await fixture.call(owner)
  for (const [from, usage] of [
    ['streaming', { input_tokens: 5n, output_tokens: 5n }],
    ['reconciling', { ...good, cached_tokens: 6n }],
    ['reconciling', { ...good, output_tokens: 11n }],
    ['reconciling', { ...good, output_tokens: -1n }],
  ] as const) {
    expect(await settlements.settle(call, { from, to: 'succeeded' }, usage)).toEqual({ outcome: 'reconciling' })
    expect(await row(call)).toMatchObject({ status: 'reconciling', usage: null, settled_at: null })
    expect(await credits(owner)).toEqual({ balance: '50', held: '50' })
  }
  expect(await charges(owner)).toHaveLength(0)
  expect(await renewLease(fixture.db, call, ttl)).toBe(true)
  expect(await settlements.settle(call, { from: 'reconciling', to: 'succeeded' }, good))
    .toMatchObject({ outcome: 'closed', receipt: { C: 15n, releasedAmount: 35n } })
}))

postgres('a ledger failure rolls back the ending, and a lost commit reply is answered from the stored receipt', () => withCalls(async fixture => {
  const { db, ledger, settlements, row, credits } = fixture
  const owner = await fixture.account('100')
  const failing = new GatewaySettlements({ db, api: {
    settle: async (...args) => {
      await ledger.settle(...args)
      throw new Error('Connection lost')
    },
    release: async (...args) => {
      await ledger.release(...args)
      throw new Error('Connection lost')
    },
    lookup: (...args) => ledger.lookup(...args),
  } })
  const failed = { from: 'transferring', to: 'failed', errorCode: 'HUA_GW_DELIVERY_FAILED' } as const
  const endings: [ChargedEnd | FreeEnd, (target: GatewaySettlements, lease: WorkLease) => ReturnType<GatewaySettlements['settle']>][] = [
    [delivered, (target, lease) => target.settle(lease, delivered, { images: 4n })],
    [failed, (target, lease) => target.release(lease, failed)],
  ]
  for (const [end, run] of endings) {
    const task = await fixture.task(owner, 10)
    const before = [await row(task), await credits(owner)]
    await expect(run(failing, task)).rejects.toThrow('Connection lost')
    expect([await row(task), await credits(owner)]).toEqual(before)

    const lossy = new GatewaySettlements({ api: ledger, db: new Proxy(db, { get(target, key) {
      if (key !== 'transaction') return Reflect.get(target, key)
      return async (work: Parameters<CloudDatabase['transaction']>[0]) => {
        await target.transaction(work)
        throw new Error('Reply lost')
      }
    } }) })
    await expect(run(lossy, task)).rejects.toThrow('Reply lost')
    const after = [await row(task), await credits(owner)]
    expect(after[0]).toMatchObject({ status: end.to })
    expect(await run(settlements, task)).toMatchObject({ outcome: 'closed' })
    expect([await row(task), await credits(owner)]).toEqual(after)
  }
  expect(await credits(owner)).toEqual({ balance: '96', held: '0' })
}))

postgres('an unsent record is released at once or lost to its sender, never both', () => withCalls(async fixture => {
  const { db, settlements, accept, row, credits } = fixture
  const owner = await fixture.account('100')
  for (let round = 0; round < 6; round++) {
    const ref = await accept(images(owner, uuidv7(), 10))
    const release = () => settlements.releaseUnsent(ref, { to: 'cancelled' })
    const send = () => beginSubmission(db, ref, fixture.route(), ttl)
    // Alternate which side starts first.
    const early = round % 2 ? release() : undefined
    const sending = send()
    const [closing, lease] = await Promise.all([early ?? release(), sending])
    if (lease) {
      expect(closing).toEqual({ outcome: 'lost', status: 'submitting' })
      expect(await settlements.release(lease, { from: 'submitting', to: 'cancelled' })).toMatchObject({ outcome: 'closed' })
    } else {
      expect(closing).toEqual({ outcome: 'closed', receipt: { status: 'released', releasedAmount: 10n } })
      expect(await release()).toEqual(closing)
    }
    expect(await row(ref)).toMatchObject({ status: 'cancelled', usage: null })
    expect(await credits(owner)).toEqual({ balance: '100', held: '0' })
  }
  const stopped = await accept(chat(owner, uuidv7()))
  expect(await settlements.releaseUnsent(stopped, { to: 'interrupted' })).toMatchObject({ receipt: { releasedAmount: 50n } })
}))

postgres('a stale lease cannot close, and an unknown result is released only after the hold expires', () => withCalls(async fixture => {
  const { db, settlements, time, credits } = fixture
  const owner = await fixture.account('100')
  const stale = await fixture.task(owner, 10)
  await db.execute(sql`UPDATE gateway.gateway_tasks SET lease_until = clock_timestamp()`)
  expect(await settlements.settle(stale, delivered, { images: 10n })).toEqual({ outcome: 'lost', status: 'transferring' })
  const lease = (await claimDue(db, { kind: stale.kind, id: stale.id }, ttl))!
  expect(await settlements.release(stale, cancelled)).toEqual({ outcome: 'lost', status: 'transferring' })

  const unknown = (from: 'transferring' | 'reconciling') =>
    settlements.release(lease, { from, to: 'failed', errorCode: 'HUA_GW_OUTCOME_UNKNOWN' })
  expect(await unknown('transferring')).toEqual({ outcome: 'reconciling' })
  expect(await credits(owner)).toEqual({ balance: '100', held: '10' })
  time.offset = 86_400_000
  expect(await unknown('reconciling')).toEqual({ outcome: 'closed', receipt: { status: 'released', releasedAmount: 10n } })
  expect(await unknown('reconciling')).toMatchObject({ outcome: 'closed' })
  expect(await credits(owner)).toEqual({ balance: '100', held: '0' })
}))

postgres('ending a task keeps inputs for 24 hours, expires unverified outputs and leaves other tasks alone', () => withCalls(async fixture => {
  const { db, settlements } = fixture
  const owner = await fixture.account('100')
  const ended = await fixture.task(owner, 1)
  const running = await fixture.task(owner, 1)
  const insert = (ref: CallRef, purpose: string) => db.execute(sql`
    INSERT INTO gateway.gateway_temp_objects
      (id, account_id, client_task_id, task_id, purpose, slot, object_key, mime, sha256, bytes, expires_at)
    SELECT ${uuidv7()}, account_id, client_task_id, id, ${purpose}, 'first', ${ref.id + purpose}, 'image/png', 'digest', 1, 'infinity'
    FROM gateway.gateway_tasks WHERE id = ${ref.id}`)
  await insert(ended, 'input')
  await insert(ended, 'output')
  await insert(running, 'input')
  expect(await settlements.settle(ended, delivered, { images: 1n })).toMatchObject({ outcome: 'closed' })
  const rows = await db.execute(sql`
    SELECT object_key, CASE WHEN isfinite(expires_at) THEN
      round(extract(epoch FROM expires_at - clock_timestamp()) / 3600)::int END AS hours
    FROM gateway.gateway_temp_objects`)
  expect(new Map(rows.map(row => [row.object_key, row.hours]))).toEqual(new Map([
    [ended.id + 'input', 24], [ended.id + 'output', 0], [running.id + 'input', null],
  ]))
}))
