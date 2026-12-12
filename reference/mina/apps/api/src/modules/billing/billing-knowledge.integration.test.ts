import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleBillingRepository } from './billing.drizzle-repository'
import { InsufficientCreditsError } from './billing.repository'
import { BillingService } from './billing.service'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `knowledge_billing_test_${crypto.randomUUID().replaceAll('-', '')}`

describe.skipIf(!databaseUrl)('knowledge credit reservations against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>
  let repository: DrizzleBillingRepository, service: BillingService
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['accounts', 'billing_holds', 'billing_transactions', 'chat_assistant_runs', 'agent_llm_calls', 'agent_llm_call_payloads', 'agent_llm_call_results'])
    repository = new DrizzleBillingRepository(drizzle({ client }) as MinaDbClient)
    service = new BillingService(repository, { getStorageOverview: async () => ({ planName: 'Free', quotaBytes: 1024, usedBytes: 0 }) })
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() }
  })
  const account = async () => {
    const id = crypto.randomUUID()
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix, credit_balance) VALUES (${id}, 'owner', 'Test', ${id}, 1)`
    return id
  }
  const reserve = (accountId: string, operationKey: string, amount: number) => service.reserveCredits({
    accountId, operationKey, amount, description: 'Knowledge reservation', reason: 'knowledge_model_call',
    sourceType: 'ai_call', sourceId: operationKey, taskKind: 'ai_chat', billingMetric: 'token', provider: 'knowledge-platform', model: 'embedding-model',
  })

  test('concurrent calls cannot spend the same credits; the rejected call has no hold', async () => {
    const id = await account()
    const results = await Promise.allSettled([reserve(id, 'first', 0.75), reserve(id, 'second', 0.75)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: expect.any(InsufficientCreditsError) })
    expect((await repository.getAccountSnapshot(id))?.creditBalance).toBe(0.25)
    const holds = await client`SELECT * FROM billing_holds WHERE account_id = ${id}`
    expect(holds).toHaveLength(1)
    await service.releaseHold({ holdId: holds[0]!.id, reason: 'provider_failed', description: 'Refund' })
    expect((await repository.getAccountSnapshot(id))?.creditBalance).toBe(1)
  })

  test('full-balance reservations settle exact usage atomically and duplicate receipts never charge twice', async () => {
    const id = await account()
    const holds = await Promise.all([reserve(id, 'same-call', 1), reserve(id, 'same-call', 1)])
    expect(holds[0]!.id).toBe(holds[1]!.id)
    expect((await repository.getAccountSnapshot(id))?.creditBalance).toBe(0)
    const settlement = { holdId: holds[0]!.id, actualAmount: 0.3, description: 'Query embedding tokens', billingMetric: 'token', provider: 'knowledge-platform', model: 'embedding-model', taskKind: 'ai_chat' }
    await Promise.all([service.captureUsageHold(settlement), service.captureUsageHold(settlement)])
    expect((await repository.getAccountSnapshot(id))?.creditBalance).toBe(0.7)
    const bill = await service.listTransactions({ accountId: id, limit: 10, type: 'ai_usage' })
    expect(bill.items).toHaveLength(1)
    expect(bill.items[0]).toMatchObject({ amount: -0.3, balanceAfter: 0.7, provider: 'knowledge-platform', sourceType: 'ai_call' })
    expect(await repository.findHoldById(holds[0]!.id)).toMatchObject({ status: 'captured', capturedAmount: 0.3, refundedAmount: 0.7 })
    const trend = await service.getTrend(id, '7d')
    expect(trend.summary.spent).toBe(0.3)
  })

  test('failed and over-bound calls preserve held funds until a single full refund', async () => {
    const id = await account(), hold = await reserve(id, 'failed-call', 0.5)
    await expect(service.captureUsageHold({ holdId: hold.id, actualAmount: 0.6, description: 'Invalid usage' })).rejects.toThrow('reserved credit bound')
    expect((await repository.getAccountSnapshot(id))?.creditBalance).toBe(0.5)
    await Promise.all([1, 2].map(() => service.releaseHold({ holdId: hold.id, reason: 'failed', description: 'Refund' })))
    expect((await repository.getAccountSnapshot(id))?.creditBalance).toBe(1)
    expect((await service.listTransactions({ accountId: id, limit: 10, type: 'ai_usage' })).items).toHaveLength(0)
  })

  test('restart recovery settles saved usage, refunds unknown calls and leaves active runs untouched', async () => {
    const before = new Date(Date.now() + 60_000)
    for (const status of ['running', 'failed', 'deleted']) for (const known of [false, true]) {
      const id = await account(), runId = crypto.randomUUID(), callId = crypto.randomUUID()
      if (status !== 'deleted') {
        await client`INSERT INTO chat_assistant_runs (id, account_id, thread_id, user_id, user_message_id, assistant_message_id, status) VALUES (${runId}, ${id}, ${runId}, 'user', 'user-message', 'reply', ${status})`
        if (known) await client`INSERT INTO agent_llm_calls (id, run_id, thread_id, account_id, message_id, step_id, purpose, request_system, request_messages, response_text, finish_reason, total_tokens, duration_ms, started_at, finished_at)
          VALUES (${callId}, ${runId}, ${runId}, ${id}, 'reply', 'query', 'knowledge_embedding', '', '[]', '[1,0,0]', 'stop', 10, 1, now(), now())`
      }
      const hold = await service.reserveCredits({ accountId: id, operationKey: runId, sourceId: runId, sourceType: 'ai_call', amount: 1, description: 'Pending', reason: 'knowledge_model_call', metadata: { runId, llmTraceId: callId, unitPrice: 0.03, provider: 'knowledge-platform', model: 'embedding-model', billingMetric: 'token', taskKind: 'ai_chat' } })
      await Promise.all([service.reconcileKnowledgeUsageHolds(before), service.reconcileKnowledgeUsageHolds(before)])
      expect((await repository.getAccountSnapshot(id))?.creditBalance).toBe(status === 'running' ? 0 : status === 'failed' && known ? 0.7 : 1)
      expect((await repository.findHoldById(hold.id))?.status).toBe(status === 'running' ? 'held' : status === 'failed' && known ? 'captured' : 'released')
      // The real scheduler's grace period must never refund the active runs.
      await service.reconcileKnowledgeUsageHolds()
      if (status === 'running') expect((await repository.findHoldById(hold.id))?.status).toBe('held')
    }
  })
})
