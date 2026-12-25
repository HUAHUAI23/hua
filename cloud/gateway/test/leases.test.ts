import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { hasPostgres } from '../../api/test/postgres.ts'
import {
  beginSubmission, claimDue, claimProvider, finishWork, recordMediaReceipt, releaseProvider, renewLease, reschedule,
} from '../src/db/leases.ts'
import { insertCall, insertChannel, insertTask, record, waitForBlockedClaim, withGateway } from './gateway-db.ts'

const postgres = it.skipIf(!hasPostgres)
const ttl = 60_000

function winner<T>(results: (T | null)[]) {
  const winners = results.filter(lease => lease !== null)
  expect(winners).toHaveLength(1)
  return winners[0]!
}

for (const action of ['beginSubmission', 'claimDue'] as const) {
  postgres(`${action} grants a live lease after waiting longer than its duration for a row lock`, () => withGateway(async db => {
    const task = record()
    const ref = { kind: 'media', id: task.id } as const
    const route = { channelId: uuidv7(), revision: 1n, submissionId: uuidv7() }
    const duration = 400
    await db.execute(insertChannel(route.channelId))
    await db.execute(insertTask(task))

    const { pending } = await db.transaction(async tx => {
      await tx.execute(sql`SELECT id FROM gateway.gateway_tasks WHERE id = ${task.id} FOR UPDATE`)
      const pending = action === 'beginSubmission'
        ? beginSubmission(db, ref, route, duration)
        : claimDue(db, ref, duration)
      // Start the delay only once the other connection is blocked by this transaction.
      await waitForBlockedClaim(tx)
      await tx.execute(sql`SELECT pg_sleep(${duration / 1000 + 0.1})`)
      return { pending }
    })

    expect(await pending).toEqual({ ...ref, version: 1n })
    expect(await db.execute(sql`
      SELECT lease_until > clock_timestamp() AS live FROM gateway.gateway_tasks WHERE id = ${task.id}`))
      .toMatchObject([{ live: true }])
    expect(await claimDue(db, ref, ttl)).toBeNull()
  }))
}

postgres('100 concurrent submissions bind one route, recovery cannot resend or accept the old sender', () => withGateway(async db => {
  const call = record()
  const admit = async () => {
    const attempt = { ...record(), account: call.account, client: call.client }
    const [row] = await db.execute<{ id: string }>(sql`
      ${insertCall(attempt)} ON CONFLICT (account_id, client_call_id) DO NOTHING RETURNING id`)
    return row ?? null
  }
  const admitted = winner(await Promise.all(Array.from({ length: 100 }, admit)))
  const ref = { kind: 'llm', id: admitted.id } as const
  const channelId = uuidv7()
  await db.execute(insertChannel(channelId))
  const send = () => beginSubmission(db, ref, { channelId, revision: 1n, submissionId: uuidv7() }, ttl)
  const sender = winner(await Promise.all(Array.from({ length: 100 }, send)))
  expect(sender.version).toBe(1n)
  const receipt = () => db.execute(sql`SELECT channel_id, channel_revision, submission_id, status FROM gateway.gateway_llm_calls`)
  const first = await receipt()
  expect(first).toMatchObject([{ channel_id: channelId, submission_id: expect.any(String), status: 'submitting' }])
  expect(await claimDue(db, ref, ttl)).toBeNull()
  await db.execute(sql`UPDATE gateway.gateway_llm_calls SET lease_until = clock_timestamp()`)
  expect(await renewLease(db, sender, ttl)).toBe(false)
  expect(await send()).toBeNull()
  const next = winner(await Promise.all([claimDue(db, ref, ttl), claimDue(db, ref, ttl)]))
  expect(next.version).toBe(2n)
  expect(await renewLease(db, sender, ttl)).toBe(false)
  expect(await reschedule(db, sender, new Date())).toBe(false)
  expect(await db.transaction(tx => finishWork(tx, sender, { from: 'submitting', to: 'failed' }))).toBe(false)
  expect(await receipt()).toEqual(first)
  expect(await renewLease(db, next, ttl)).toBe(true)
  expect(await reschedule(db, next, new Date('2100-01-01'))).toBe(true)
  expect(await claimDue(db, ref, ttl)).toBeNull()
  expect(await renewLease(db, next, ttl)).toBe(false)
}))

postgres('expired media owners cannot finish, rollback preserves the lease and only one terminal update wins', () => withGateway(async db => {
  const task = record()
  const ref = { kind: 'media', id: task.id } as const
  await db.execute(insertTask(task))
  await db.execute(sql`UPDATE gateway.gateway_tasks SET status = 'transferring', lease_version = 9007199254740992`)
  const old = winner([await claimDue(db, ref, ttl)])
  expect(old.version).toBe(9007199254740993n)
  const success = { from: 'transferring', to: 'succeeded' } as const
  await db.transaction(async tx => {
    await tx.execute(sql`UPDATE gateway.gateway_tasks SET lease_until = clock_timestamp()`)
    expect(await finishWork(tx, old, success)).toBe(false)
  })
  const current = winner([await claimDue(db, ref, ttl)])
  expect(current.version).toBe(old.version + 1n)
  expect(await db.transaction(tx => finishWork(tx, old, success))).toBe(false)
  expect(await db.transaction(tx => finishWork(tx, current, { from: 'held', to: 'failed' }))).toBe(false)
  await expect(db.transaction(async tx => {
    expect(await finishWork(tx, current, success)).toBe(true)
    throw new Error('ledger rollback')
  })).rejects.toThrow('ledger rollback')
  const results = await Promise.all([
    db.transaction(tx => finishWork(tx, current, success)),
    db.transaction(tx => finishWork(tx, current, { from: 'transferring', to: 'cancelled' })),
  ])
  expect(results.filter(Boolean)).toHaveLength(1)
  expect(await db.transaction(tx => finishWork(tx, current, success))).toBe(false)
  expect(await claimDue(db, ref, ttl)).toBeNull()
  expect(await db.execute(sql`SELECT status, lease_until, next_check_at FROM gateway.gateway_tasks`))
    .toMatchObject([{ status: results[0] ? 'succeeded' : 'cancelled', lease_until: null, next_check_at: null }])
}))

postgres('a cancellation request prevents first submission and permits conditional closure', () => withGateway(async db => {
  const task = record()
  const ref = { kind: 'media', id: task.id } as const
  const route = { channelId: uuidv7(), revision: 1n, submissionId: uuidv7() }
  await db.execute(insertChannel(route.channelId))
  await db.execute(insertTask(task))
  await db.execute(sql`UPDATE gateway.gateway_tasks SET cancel_requested_at = now()`)
  expect(await beginSubmission(db, ref, route, ttl)).toBeNull()
  const lease = winner([await claimDue(db, ref, ttl)])
  expect(await db.transaction(tx => finishWork(tx, lease, { from: 'held', to: 'cancelled' }))).toBe(true)
  expect(await beginSubmission(db, ref, route, ttl)).toBeNull()
}))

postgres('provider capacity is exclusive per channel slot and cannot be renewed or released by a previous holder', () => withGateway(async db => {
  const channel = uuidv7()
  const claim = () => claimProvider(db, channel, 0n, uuidv7(), ttl)
  const first = winner(await Promise.all([claim(), claim(), claim()]))
  expect(first.version).toBe(1n)
  expect(await claimProvider(db, channel, 1n, uuidv7(), ttl)).not.toBeNull()
  expect(await claimProvider(db, uuidv7(), 0n, uuidv7(), ttl)).not.toBeNull()
  expect(await releaseProvider(db, { ...first, holderId: uuidv7() })).toBe(false)
  expect(await renewLease(db, first, ttl)).toBe(true)
  await db.execute(sql`UPDATE gateway.model_provider_leases SET lease_until = clock_timestamp() WHERE id = ${first.id}`)
  expect(await renewLease(db, first, ttl)).toBe(false)
  expect(await releaseProvider(db, first)).toBe(false)
  const second = winner(await Promise.all([claim(), claim()]))
  expect(second).toMatchObject({ id: first.id, version: 2n })
  expect(await releaseProvider(db, first)).toBe(false)
  expect(await releaseProvider(db, second)).toBe(true)
  expect(await releaseProvider(db, second)).toBe(false)
  const third = await claimProvider(db, channel, 0n, second.holderId, ttl)
  expect(third).toMatchObject({ ...second, version: 3n })
  expect(await renewLease(db, second, ttl)).toBe(false)
  expect(await releaseProvider(db, second)).toBe(false)
  await expect(claimProvider(db, channel, 2n, uuidv7(), 0)).rejects.toThrow(RangeError)
}))

postgres('a recovered submission rejects late receipts and yields once with the original route', () => withGateway(async db => {
  const task = record()
  const ref = { kind: 'media', id: task.id } as const
  const route = { channelId: uuidv7(), revision: 1n, submissionId: uuidv7() }
  await db.execute(insertTask(task))
  await db.execute(insertChannel(route.channelId))
  const sender = winner([await beginSubmission(db, ref, route, ttl)])
  await db.execute(sql`UPDATE gateway.gateway_tasks SET lease_until = clock_timestamp()`)
  const worker = winner([await claimDue(db, ref, ttl)])
  expect(await recordMediaReceipt(db, sender, { status: 'running', id: 'late', nextCheck: new Date() })).toBe(false)
  expect(await recordMediaReceipt(db, worker, { status: 'running', id: 'receipt', nextCheck: new Date() })).toBe(true)
  expect(await recordMediaReceipt(db, worker, { status: 'transferring', id: null })).toBe(false)
  expect(await db.execute(sql`SELECT * FROM gateway.gateway_tasks`)).toMatchObject([{
    channel_id: route.channelId, submission_id: route.submissionId, provider_task_id: 'receipt',
    status: 'running', lease_until: null,
  }])
}))
