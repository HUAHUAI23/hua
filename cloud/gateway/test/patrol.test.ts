import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { HoldPatrol } from '../../api/src/billing/patrol.ts'
import { BillingSettlements } from '../../api/src/billing/settle.ts'
import type { CloudDatabase } from '../../api/src/db/client.ts'
import { enqueueEvent } from '../../api/src/ops/events.ts'
import { hasPostgres } from '../../api/test/postgres.ts'
import { createCallCheck } from '../src/billing/check.ts'
import { runReview } from '../src/billing/review.ts'
import { GatewaySettlements } from '../src/billing/settle.ts'
import type { CallRef } from '../src/contracts/cloud-api.ts'
import { beginReconciliation, beginSubmission, reschedule, table } from '../src/db/leases.ts'
import { chat, images, withBilling } from './billing-fixture.ts'
import { insertChannel } from './gateway-db.ts'

const postgres = it.skipIf(!hasPostgres)
const ttl = 60_000

function withCalls(run: (fixture: ReturnType<typeof setup>) => Promise<void>) {
  return withBilling(async (db, billing) => {
    const channelId = uuidv7()
    await db.execute(insertChannel(channelId))
    await run(setup(db, billing, channelId))
  })
}

function setup(db: CloudDatabase, { account, gateway }: Parameters<Parameters<typeof withBilling>[0]>[1], channelId: string) {
  const ledger = new BillingSettlements({ db, enqueueEvent, maxHoldMs: 86_400_000 })
  const settlements = new GatewaySettlements({ db, api: ledger })
  const check = createCallCheck(db, settlements)
  const patrol = new HoldPatrol(db, { check, ledger, renewMs: ttl, reviewMs: 3_600_000, alertAfterMs: 0, alert: async () => {} })
  const accept = async (input: ReturnType<typeof images> | ReturnType<typeof chat>) => {
    const result = 'idempotencyKey' in input ? await gateway.acceptChat(input) : await gateway.acceptMedia(input)
    if (result.outcome !== 'accepted') throw new Error('Expected a new record')
    return result.ref
  }
  const send = async (ref: CallRef, status: string) => {
    const lease = await beginSubmission(db, ref, { channelId, revision: 1n, submissionId: uuidv7() }, ttl)
    if (!lease) throw new Error('Expected to send')
    await db.execute(sql`UPDATE ${table(ref.kind)} SET status = ${status} WHERE id = ${ref.id}`)
    return lease
  }
  /** The process that held the call stopped a while ago. */
  const abandon = (ref: CallRef) => db.execute(sql`
    UPDATE ${table(ref.kind)} SET lease_until = now() - interval '1 second', next_check_at = now() - interval '1 second'
    WHERE id = ${ref.id}`)
  const row = async (ref: CallRef) => (await db.execute(sql`SELECT * FROM ${table(ref.kind)} WHERE id = ${ref.id}`))[0]!
  const hold = async (ref: CallRef) => (await db.execute(sql`
    SELECT status, review_reason, outcome, expires_at > now() + interval '90 seconds' AS renewed
    FROM billing.billing_holds WHERE call_id = ${ref.id}`))[0]!
  // Two minutes ahead, so every hold reserved by this test is past its deadline.
  const advance = () => patrol.advance(new Date(Date.now() + 120_000))
  return { db, account, ledger, settlements, check, accept, send, abandon, row, hold, advance }
}

postgres('frees calls that were never sent, so nothing was charged', () => withCalls(async fixture => {
  const { db, account, accept, row, hold, advance } = fixture
  const owner = await account('100')
  const call = await accept(chat(owner, uuidv7()))
  const task = await accept(images(owner, uuidv7(), 10))
  const withdrawn = await accept(images(owner, uuidv7(), 10))
  await db.execute(sql`UPDATE gateway.gateway_tasks SET cancel_requested_at = now() WHERE id = ${withdrawn.id}`)

  expect(await advance()).toBe(3)
  for (const ref of [call, task]) {
    expect(await row(ref)).toMatchObject({ status: 'failed', error_code: 'HUA_GW_DELIVERY_FAILED' })
    expect(await hold(ref)).toMatchObject({ status: 'released', outcome: { reason: 'failed_unbilled' } })
  }
  expect(await row(withdrawn)).toMatchObject({ status: 'cancelled', error_code: null })
  expect(await hold(withdrawn)).toMatchObject({ status: 'released', outcome: { reason: 'cancelled_unbilled' } })
}))

postgres('renews calls with a live lease or a pending poll, which then settle once', () => withCalls(async fixture => {
  const { db, account, accept, send, settlements, hold, advance } = fixture
  const owner = await account('100')
  const call = await accept(chat(owner, uuidv7()))
  const streaming = await send(call, 'streaming')
  const task = await accept(images(owner, uuidv7(), 10))
  const polled = await send(task, 'running')
  await reschedule(db, polled, new Date(Date.now() + 60_000))

  expect(await advance()).toBe(2)
  for (const ref of [call, task]) expect(await hold(ref)).toMatchObject({ status: 'held', review_reason: null, renewed: true })

  const closed = await settlements.settle(streaming, { from: 'streaming', to: 'succeeded' },
    { input_tokens: 5n, cached_tokens: 0n, output_tokens: 3n })
  expect(closed).toMatchObject({ outcome: 'closed', receipt: { status: 'settled', C: 13n } })
}))

postgres('renews reconciling media across hold expiry while its provider poll is scheduled or due', () =>
  withCalls(async ({ db, account, accept, send, hold, row, ledger, check, settlements }) => {
    const owner = await account('100')
    const task = await accept(images(owner, uuidv7(), 2))
    await send(task, 'reconciling')
    await db.execute(sql`UPDATE gateway.gateway_tasks SET provider_task_id = 'p-1', lease_until = NULL,
      next_check_at = now() + interval '5 minutes'`)
    await db.execute(sql`UPDATE billing.billing_holds SET expires_at = now() - interval '1 second', review_reason = 'unverified'`)
    expect(await settlements.resolveUnverified(task, { action: 'expire', accountId: owner })).toBe(false)
    const patrol = new HoldPatrol(db, { check, ledger, renewMs: ttl, reviewMs: 3_600_000, alertAfterMs: 0, alert: async () => {} })
    expect(await patrol.advance()).toBe(1)
    expect(await row(task)).toMatchObject({ status: 'reconciling', provider_task_id: 'p-1' })
    expect(await hold(task)).toMatchObject({ status: 'held', review_reason: null })
    expect(await patrol.advance()).toBe(0)
    await db.execute(sql`UPDATE gateway.gateway_tasks SET next_check_at = now() - interval '1 second'`)
    expect(await createCallCheck(db)(owner, task)).toBe('running')
    expect(await settlements.resolveUnverified(task, {
      action: 'release', holdId: String((await row(task)).hold_id), actorId: uuidv7(),
    })).toBe(false)
  }))

postgres('releases idle reconciling media at the 24 hour limit even with a pending provider poll', () =>
  withCalls(async ({ db, account, accept, send, row, hold, advance }) => {
    const task = await accept(images(await account('100'), uuidv7(), 2))
    await send(task, 'reconciling')
    await db.execute(sql`UPDATE gateway.gateway_tasks SET provider_task_id = 'p-1', lease_until = NULL,
      next_check_at = now() + interval '5 minutes'`)
    await db.execute(sql`UPDATE billing.billing_holds SET created_at = now() - interval '24 hours', expires_at = now()`)
    expect(await advance()).toBe(1)
    expect(await row(task)).toMatchObject({ status: 'failed', error_code: 'HUA_GW_OUTCOME_UNKNOWN' })
    expect(await hold(task)).toMatchObject({ status: 'released', outcome: { reason: 'expired_unverified' } })
    expect(await advance()).toBe(0)
  }))

postgres('extends review for idle sent calls without closing a stalled running task', () => withCalls(async fixture => {
  const { db, account, accept, send, abandon, row, hold, advance } = fixture
  const owner = await account('100')
  const dead = await accept(chat(owner, uuidv7()))
  await send(dead, 'submitting')
  await abandon(dead)
  const reconciling = await accept(images(owner, uuidv7(), 10))
  const lease = await send(reconciling, 'running')
  expect(await beginReconciliation(db, lease, 'running')).toBe(true)
  await abandon(reconciling)
  const overdue = await accept(images(owner, uuidv7(), 10))
  await send(overdue, 'running')
  await abandon(overdue)

  expect(await advance()).toBe(3)
  for (const ref of [dead, reconciling]) {
    expect(await hold(ref)).toMatchObject({ status: 'held', review_reason: 'unverified', renewed: true })
  }
  expect(await hold(overdue)).toMatchObject({ status: 'held', review_reason: 'unverified', renewed: false })
  expect(await row(dead)).toMatchObject({ status: 'submitting' })
  expect(await row(reconciling)).toMatchObject({ status: 'reconciling' })
}))

postgres('reports missing, foreign and finished records without touching them', () => withCalls(async fixture => {
  const { db, account, accept, send, check, settlements, row } = fixture
  const owner = await account('100')
  const call = await accept(chat(owner, uuidv7()))
  expect(await check(await account('1'), call)).toBe('unverified')
  expect(await row(call)).toMatchObject({ status: 'held' })
  expect(await check(owner, { kind: 'media', id: uuidv7() })).toBe('unverified')

  const lease = await send(call, 'streaming')
  await settlements.release(lease, { from: 'streaming', to: 'interrupted' })
  expect(await check(owner, call)).toBe('closed')

  // A worker claimed the unsent record, so it is that worker's to end.
  const claimed = await accept(images(owner, uuidv7(), 10))
  await db.execute(sql`
    UPDATE gateway.gateway_tasks SET lease_version = 1, lease_until = now() + interval '1 minute' WHERE id = ${claimed.id}`)
  expect(await check(owner, claimed)).toBe('running')
  expect(await row(claimed)).toMatchObject({ status: 'held' })
}))

postgres('follows a sender that claims the call during the check', () => withCalls(async fixture => {
  const { db, account, accept, send } = fixture
  const owner = await account('100')
  const call = await accept(chat(owner, uuidv7()))
  const check = createCallCheck(db, {
    resolveUnverified: async () => false,
    async releaseUnsent(ref) {
      await send(ref, 'submitting')
      return { outcome: 'lost', status: 'submitting' }
    },
  })
  expect(await check(owner, call)).toBe('running')
}))

postgres('two patrols close expired unknown calls once and leave live leases and running media untouched', () =>
  withCalls(async ({ db, account, accept, send, abandon, row, hold, check, ledger }) => {
    const owner = await account('500')
    const unknown = await accept(chat(owner, uuidv7()))
    const media = await accept(images(owner, uuidv7(), 2))
    const running = await accept(images(owner, uuidv7(), 2))
    const active = await accept(chat(owner, uuidv7()))
    await send(unknown, 'streaming')
    await send(media, 'reconciling')
    await send(running, 'running')
    await send(active, 'streaming')
    for (const ref of [unknown, media, running]) await abandon(ref)
    await db.execute(sql`UPDATE billing.billing_holds SET expires_at = now() - interval '2 seconds',
      review_reason = 'unverified' WHERE call_id IN (${unknown.id}, ${media.id})`)
    await db.execute(sql`UPDATE billing.billing_holds SET expires_at = now() - interval '2 seconds'
      WHERE call_id IN (${active.id}, ${running.id})`)
    const advance = () => new HoldPatrol(db, {
      check, ledger, renewMs: ttl, reviewMs: 3_600_000, alertAfterMs: 0, alert: async () => {},
    }).advance()
    const counts = await Promise.all([advance(), advance()])
    expect(counts[0]! + counts[1]!).toBe(4)
    expect(await advance()).toBe(0)
    for (const ref of [unknown, media]) {
      expect(await row(ref)).toMatchObject({ status: 'failed', error_code: 'HUA_GW_OUTCOME_UNKNOWN' })
      expect(await hold(ref)).toMatchObject({ status: 'released', outcome: { reason: 'expired_unverified' } })
      expect(await check(owner, ref)).toBe('closed')
    }
    for (const ref of [running, active]) expect(await hold(ref)).toMatchObject({ status: 'held' })
    expect(await db.execute(sql`SELECT id FROM billing.billing_transactions WHERE type = 'settle'`)).toHaveLength(0)
  }))

postgres('renews before expiry, alerts once for unknown usage and defers release until the deadline', () =>
  withCalls(async ({ db, account, accept, send, abandon, row, hold, check, ledger }) => {
    const owner = await account('500')
    const unsent = await accept(chat(owner, uuidv7()))
    const live = await accept(chat(owner, uuidv7()))
    const unknown = await accept(images(owner, uuidv7(), 2))
    await send(live, 'streaming')
    await send(unknown, 'reconciling')
    await abandon(unknown)
    const notices: string[] = []
    const patrol = new HoldPatrol(db, {
      check, ledger, renewMs: ttl, reviewMs: 3_600_000, alertAfterMs: 300_000,
      beforeExpiry: { leadMs: 15_000, inspect: createCallCheck(db) },
      alert: async item => { notices.push(item.ref.id) },
    })
    const early = new Date(Date.now() + 50_000)
    expect(await patrol.advance(early)).toBe(3)
    expect(await patrol.advance(early)).toBe(0)
    expect(await hold(unsent)).toMatchObject({ status: 'held', review_reason: null, renewed: false })
    expect(notices).toEqual([unknown.id])
    expect(await hold(live)).toMatchObject({ status: 'held', renewed: true })
    expect(await hold(unknown)).toMatchObject({ status: 'held', review_reason: 'unverified', renewed: true })
    expect(await row(unknown)).toMatchObject({ status: 'reconciling' })
  }))

postgres('opens one review window on a late first pass, alerts immediately and accepts a verified settlement', () =>
  withCalls(async ({ db, account, accept, send, abandon, check, ledger, settlements, hold, row }) => {
    const owner = await account('500')
    const call = await accept(chat(owner, uuidv7()))
    const task = await accept(images(owner, uuidv7(), 2))
    await send(call, 'streaming')
    await send(task, 'reconciling')
    for (const ref of [call, task]) await abandon(ref)
    await db.execute(sql`UPDATE billing.billing_holds SET expires_at = now() - interval '1 second'`)
    const notices: string[] = []
    const patrol = new HoldPatrol(db, {
      check, ledger, renewMs: ttl, reviewMs: 3_600_000, alertAfterMs: 300_000,
      beforeExpiry: { leadMs: 15_000, inspect: createCallCheck(db) },
      alert: async item => { notices.push(item.ref.id) },
    })
    const at = new Date()
    expect(await Promise.all([patrol.advance(at), patrol.advance(at)]).then(counts => counts[0] + counts[1])).toBe(2)
    expect(notices.sort()).toEqual([call.id, task.id].sort())
    expect(await patrol.advance(new Date(at.getTime() + 3_599_000))).toBe(0)
    expect(await db.execute(sql`SELECT id FROM billing.billing_holds
      WHERE review_reason = 'unverified' AND expires_at = ${new Date(at.getTime() + 3_600_000).toISOString()}
        AND patrol_at = expires_at`)).toHaveLength(2)
    expect(await runReview(db, settlements, ['list'])).toHaveLength(2)
    expect(await runReview(db, settlements, ['settle', 'llm', call.id, String((await row(call)).hold_id),
      uuidv7(), '3', '1', '2'])).toEqual({ changed: true })
    expect(await hold(call)).toMatchObject({ status: 'settled' })
    const deadline = sql`date_trunc('milliseconds', now())`
    await db.execute(sql`UPDATE billing.billing_holds SET expires_at = ${deadline}, patrol_at = ${deadline} WHERE call_id = ${task.id}`)
    expect(await patrol.advance()).toBe(1)
    expect(await hold(task)).toMatchObject({ status: 'released', outcome: { reason: 'expired_unverified' } })
    expect(notices).toHaveLength(2)
  }))

postgres('operator decisions close and audit once, even on retries, and refused usage rolls back the audit', () =>
  withCalls(async ({ db, account, accept, send, abandon, settlements, hold, row }) => {
    const owner = await account('500')
    const actor = uuidv7()
    const call = await accept(chat(owner, uuidv7()))
    const task = await accept(images(owner, uuidv7(), 2))
    const review = (...args: string[]) => runReview(db, settlements, args)
    await send(call, 'reconciling')
    await send(task, 'reconciling')
    const chatHold = String((await row(call)).hold_id)
    const mediaHold = String((await row(task)).hold_id)
    expect(await review('list')).toMatchObject([
      { call_id: call.id, hold_id: chatHold }, { call_id: task.id, hold_id: mediaHold },
    ])
    const settle = ['settle', 'llm', call.id, chatHold, actor]
    const release = ['release', 'media', task.id, mediaHold, actor]
    expect(await review(...release)).toEqual({ changed: false })
    await abandon(call)
    await abandon(task)
    expect(await review('release', 'media', task.id, chatHold, actor)).toEqual({ changed: false })
    await expect(review(...settle, '3', '4', '1')).rejects.toThrow()
    await expect(review(...settle, '3', '1', '999')).rejects.toThrow()
    expect(await db.execute(sql`SELECT id FROM ops.admin_audit_events`)).toHaveLength(0)
    expect(await hold(call)).toMatchObject({ status: 'held' })
    const charge = () => review(...settle, '3', '1', '2')
    expect(await Promise.all([charge(), charge()])).toEqual(expect.arrayContaining([{ changed: true }, { changed: false }]))
    expect(await review(...release)).toEqual({ changed: true })
    expect(await review(...release)).toEqual({ changed: false })
    expect(await review('list')).toEqual([])
    expect(await hold(call)).toMatchObject({ status: 'settled' })
    expect(await hold(task)).toMatchObject({ status: 'released', outcome: { reason: 'failed_unbilled' } })
    expect(await db.execute(sql`SELECT ref_id FROM billing.billing_transactions WHERE type = 'settle'`))
      .toMatchObject([{ ref_id: call.id }])
    expect(await db.execute(sql`SELECT actor_id, operation, target, fields FROM ops.admin_audit_events ORDER BY operation`))
      .toMatchObject([
        { actor_id: actor, operation: 'gateway.release', target: 'media/' + task.id, fields: { hold_id: mediaHold } },
        { actor_id: actor, operation: 'gateway.settle', target: 'llm/' + call.id,
          fields: { hold_id: chatHold, usage: { input_tokens: '3', cached_tokens: '1', output_tokens: '2' } } },
      ])
  }))
