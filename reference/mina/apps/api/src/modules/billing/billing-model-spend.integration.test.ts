import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { BillingTransaction } from '@mina/contracts/modules/billing'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { FakeBillingRepository } from '../../test/doubles'
import { DrizzleBillingRepository } from './billing.drizzle-repository'
import type { BillingRepository } from './billing.repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `billing_model_spend_test_${crypto.randomUUID().replaceAll('-', '')}`

type Entry = Pick<BillingTransaction, 'type' | 'amount'> & Partial<Pick<BillingTransaction, 'taskKind' | 'provider' | 'model' | 'metadata' | 'createdAt'>>

/** One account's month: a video charge refunded in part, two chat calls, an image and a top-up. */
const entries: Entry[] = [
  { type: 'task_hold', amount: -30, taskKind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128' },
  { type: 'task_refund', amount: 10, taskKind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128' },
  { type: 'task_capture', amount: 0, taskKind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128' },
  { type: 'ai_usage', amount: -1.5, taskKind: 'ai_chat', provider: 'platform', model: 'deepseek-v4.1-flash', metadata: { inputTokens: 1000, outputTokens: 250 } },
  { type: 'ai_usage', amount: -0.5, taskKind: 'ai_chat', provider: 'platform', model: 'deepseek-v4.1-flash', metadata: { inputTokens: 400, outputTokens: 50 } },
  { type: 'task_hold', amount: -4, taskKind: 'image_generation', provider: 'volcengine', model: 'doubao-seedream-5-0-260128' },
  { type: 'task_refund', amount: 4, taskKind: 'image_generation', provider: 'volcengine', model: 'doubao-seedream-5-0-260128' },
  { type: 'top_up', amount: 100 },
  // Outside the window.
  { type: 'ai_usage', amount: -9, taskKind: 'ai_chat', provider: 'platform', model: 'deepseek-v4.1-flash', createdAt: '2026-05-01T00:00:00.000Z' },
]

const window = (accountId: string) => ({ accountId, from: '2026-06-01T00:00:00.000Z', to: '2026-06-30T23:59:59.999Z' })

const expected = [
  { taskKind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128', spent: 20, count: 1 },
  { taskKind: 'ai_chat', provider: 'platform', model: 'deepseek-v4.1-flash', spent: 2, count: 2, inputTokens: 1400, outputTokens: 300 },
]

const transaction = (accountId: string, entry: Entry, index: number): BillingTransaction => ({
  id: `txn_${index}`, accountId, idempotencyKey: `key_${index}`, status: 'succeeded', currency: 'credit', balanceAfter: 0,
  sourceType: entry.type === 'ai_usage' ? 'ai_call' : entry.type === 'top_up' ? 'top_up' : 'task', description: entry.type,
  createdAt: entry.createdAt ?? `2026-06-1${index % 9}T08:00:00.000Z`, ...entry,
})

const spendOf = (repository: BillingRepository, accountId: string) => repository.listSpendByModel(window(accountId))

test('model spend nets refunds, counts settled uses, sums chat tokens and leaves out what spent nothing', async () => {
  const repository = new FakeBillingRepository()
  entries.forEach((entry, index) => repository.seedTransaction(transaction('account', entry, index)))
  expect(await spendOf(repository, 'account')).toEqual(expected)
})

describe.skipIf(!databaseUrl)('model spend against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>
  let repository: DrizzleBillingRepository
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 2, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['accounts', 'billing_holds', 'billing_transactions'])
    repository = new DrizzleBillingRepository(drizzle({ client }) as MinaDbClient)
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() }
  })

  test('the SQL agrees with the in-memory ledger', async () => {
    const accountId = crypto.randomUUID()
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix, credit_balance) VALUES (${accountId}, 'owner', 'Test', ${accountId}, 0)`
    for (const [index, entry] of entries.entries()) {
      const row = transaction(accountId, entry, index)
      await client`INSERT INTO billing_transactions (id, account_id, idempotency_key, type, status, amount, balance_after, currency, source_type,
        task_kind, provider, model, description, metadata, created_at)
        VALUES (${`${accountId}_${row.id}`}, ${accountId}, ${row.idempotencyKey}, ${row.type}, ${row.status}, ${row.amount}, 0, 'credit', ${row.sourceType},
        ${row.taskKind ?? null}, ${row.provider ?? null}, ${row.model ?? null}, ${row.description}, ${row.metadata ? JSON.stringify(row.metadata) : null}::jsonb, ${row.createdAt}::timestamptz)`
    }
    expect(await spendOf(repository, accountId)).toEqual(expected)
  })
})
