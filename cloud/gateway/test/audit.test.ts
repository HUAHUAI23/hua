import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { BillingSettlements } from '../../api/src/billing/settle.ts'
import type { ReconciliationAlertInput } from '../../api/src/ops/alerts.ts'
import { enqueueEvent } from '../../api/src/ops/events.ts'
import { DailyReconciliation } from '../../api/src/ops/reconciliation.ts'
import { hasPostgres } from '../../api/test/postgres.ts'
import { auditGateway } from '../src/billing/audit.ts'
import { GatewaySettlements } from '../src/billing/settle.ts'
import { beginSubmission } from '../src/db/leases.ts'
import { chat, images, withBilling } from './billing-fixture.ts'
import { insertChannel } from './gateway-db.ts'

const postgres = it.skipIf(!hasPostgres)

postgres('daily reports locate both debits, missing settlements and orphan holds without provider data', () =>
  withBilling(async (db, { gateway, account }) => {
    const owner = await account('1000')
    const channelId = uuidv7()
    await db.execute(insertChannel(channelId))
    const api = new BillingSettlements({ db, enqueueEvent, maxHoldMs: 86_400_000 })
    const settlements = new GatewaySettlements({ db, api })
    const sent = async () => {
      const result = await gateway.acceptChat(chat(owner, uuidv7()))
      if (result.outcome !== 'accepted') throw new Error('Expected a call')
      const lease = await beginSubmission(db, result.ref, { channelId, revision: 1n, submissionId: uuidv7() }, 60_000)
      if (!lease) throw new Error('Expected to send')
      await db.execute(sql`UPDATE gateway.gateway_llm_calls SET status = 'streaming',
        provider_request_id = 'private-receipt' WHERE id = ${lease.id}`)
      const closed = await settlements.settle(lease, { from: 'streaming', to: 'succeeded' },
        { input_tokens: 5n, cached_tokens: 2n, output_tokens: 3n })
      if (closed.outcome !== 'closed' || closed.receipt.status !== 'settled') throw new Error('Expected a charge')
      return { call_id: lease.id, transaction_id: closed.receipt.transactionId }
    }
    const alerts: ReconciliationAlertInput[] = []
    const daily = new DailyReconciliation(db, {
      maxAttempts: 1, auditGateway,
      alerts: { reconciliation: async alert => { alerts.push(alert) }, reconciliationFailed: async () => {} },
    })
    const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
    const first = await sent()
    expect((await daily.reconcile(day)).findings).toEqual([])
    expect(alerts).toHaveLength(0)

    const second = await sent()
    const task = await gateway.acceptMedia(images(owner, uuidv7(), 2))
    if (task.outcome !== 'accepted') throw new Error('Expected a task')
    const [orphan] = await db.execute(sql`DELETE FROM gateway.gateway_tasks WHERE id = ${task.ref.id} RETURNING hold_id`)
    await daily.reconcile(day)
    expect(alerts[0]?.findings).toEqual(expect.arrayContaining([
      ...[first, second].map(ids => expect.objectContaining({ code: 'gateway_duplicate_settlement', ...ids })),
      expect.objectContaining({ code: 'gateway_orphan_hold', call_id: task.ref.id, hold_id: orphan!.hold_id }),
    ]))
    expect(JSON.stringify(alerts)).not.toContain('private-receipt')

    const missing = await gateway.acceptMedia(images(owner, uuidv7(), 1))
    if (missing.outcome !== 'accepted') throw new Error('Expected a task')
    await db.execute(sql`UPDATE gateway.gateway_tasks SET status = 'succeeded' WHERE id = ${missing.ref.id}`)
    await db.execute(sql`UPDATE gateway.gateway_llm_calls SET provider_request_id = 'other' WHERE id = ${second.call_id}`)
    await db.execute(sql`UPDATE gateway.gateway_llm_calls SET usage = '{"input_tokens":"1"}' WHERE id = ${first.call_id}`)
    await daily.reconcile(day)
    expect(alerts[1]?.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'gateway_missing_settlement', call_id: missing.ref.id }),
      expect.objectContaining({ code: 'gateway_outcome_mismatch', ...first }),
    ]))
  }))

postgres('distinguishes pending review, long holds and overdue calls from normal work', () =>
  withBilling(async (db, { gateway, account }) => {
    const owner = await account('100')
    const task = await gateway.acceptMedia(images(owner, uuidv7(), 2))
    if (task.outcome !== 'accepted') throw new Error('Expected a task')
    const now = new Date()
    expect(await auditGateway(db, now)).toEqual([])
    await db.execute(sql`UPDATE billing.billing_holds SET created_at = now() - interval '25 hours'`)
    expect(await auditGateway(db, now)).toMatchObject([{ code: 'gateway_long_hold' }])
    await db.execute(sql`UPDATE gateway.gateway_tasks SET status = 'reconciling'`)
    expect(await auditGateway(db, now)).toMatchObject([{ code: 'gateway_unverified', call_id: task.ref.id }])
    expect(await auditGateway(db, new Date(now.getTime() + 120_000))).toMatchObject([{ code: 'gateway_overdue' }])
    await db.execute(sql`DELETE FROM billing.billing_holds`)
    expect(await auditGateway(db, now)).toMatchObject([{ code: 'gateway_missing_hold' }])
  }))
