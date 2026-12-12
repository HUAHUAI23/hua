import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleAdminPricingRepository } from './admin-pricing.drizzle-repository'

// Opt in the same way the other PostgreSQL suites do: a dedicated test URL, or
// the dev database when the flag says that is intended.
const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ??
  (process.env.MINA_ADMIN_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `admin_pricing_test_${crypto.randomUUID().replaceAll('-', '')}`

const at = new Date('2026-06-01T00:00:00.000Z')
const day = (offset: number): string => new Date(at.getTime() + offset * 86_400_000).toISOString()

describe.skipIf(!databaseUrl)('admin pricing queries against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let db: MinaDbClient
  let repository: DrizzleAdminPricingRepository

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['pricing_rules'])
    db = drizzle({ client }) as MinaDbClient
    repository = new DrizzleAdminPricingRepository(db)

    await client.unsafe(`
      INSERT INTO pricing_rules (id, task_kind, provider, model, pricing_key, billing_metric,
                                 unit_price, currency, active_from, active_to, priority,
                                 created_at, updated_at)
      VALUES
        ('rule-live-low', 'image_generation', 'volcengine', 'seedream-4', '1k', 'image',
         0.020000, 'CNY', '${day(-30)}', NULL, 0, '${day(-30)}', '${day(-30)}'),
        ('rule-live-high', 'image_generation', 'volcengine', 'seedream-4', '2k', 'image',
         0.060000, 'CNY', '${day(-30)}', '${day(30)}', 10, '${day(-30)}', '${day(-2)}'),
        ('rule-live-video', 'video_generation', 'volcengine', 'seedance-1', NULL, 'duration_second',
         0.500000, 'CNY', '${day(-10)}', NULL, 0, '${day(-10)}', '${day(-1)}'),
        ('rule-scheduled', 'image_generation', 'volcengine', 'seedream-5', NULL, 'image',
         0.030000, 'CNY', '${day(7)}', NULL, 0, '${day(-1)}', '${day(-1)}'),
        ('rule-expired', 'image_generation', 'volcengine', 'seedream-3', NULL, 'image',
         0.010000, 'CNY', '${day(-60)}', '${day(-30)}', 0, '${day(-60)}', '${day(-30)}')
    `)
  })

  afterAll(async () => {
    if (client) {
      await client.end()
    }
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
      await admin.end()
    }
  })

  const listAll = (overrides: Partial<Parameters<DrizzleAdminPricingRepository['listRules']>[0]> = {}) =>
    repository.listRules({ limit: 25, offset: 0, sort: 'model_asc', ...overrides }, at)

  test('counts every rule alongside the ones whose window is open', async () => {
    expect(await repository.countRules(at)).toEqual({ activeRuleCount: 3, ruleCount: 5 })
  })

  test('folds the open rules down to one row per model with its price band', async () => {
    const aggregates = await repository.listModelAggregates(at)

    expect(aggregates.map((item) => item.model).sort()).toEqual(['seedance-1', 'seedream-4'])
    expect(aggregates.find((item) => item.model === 'seedream-4')).toEqual({
      activeRuleCount: 2,
      maxUnitPrice: 0.06,
      minUnitPrice: 0.02,
      model: 'seedream-4',
      provider: 'volcengine',
      taskKind: 'image_generation',
    })
  })

  test('filters rules by where their window sits relative to now', async () => {
    expect((await listAll({ state: 'active' })).items.map((item) => item.rule.id).sort())
      .toEqual(['rule-live-high', 'rule-live-low', 'rule-live-video'])
    expect((await listAll({ state: 'scheduled' })).items.map((item) => item.rule.id))
      .toEqual(['rule-scheduled'])
    expect((await listAll({ state: 'expired' })).items.map((item) => item.rule.id))
      .toEqual(['rule-expired'])
  })

  test('reads a window back as the ISO instants it was written with', async () => {
    const { items, totalCount } = await listAll({ search: 'rule-live-high' })

    expect(totalCount).toBe(1)
    expect(items[0]?.rule).toMatchObject({
      activeFrom: day(-30),
      activeTo: day(30),
      billingMetric: 'image',
      pricingKey: '2k',
      unitPrice: 0.06,
    })
  })

  test('narrows a state filter by task kind and metric together', async () => {
    const { items } = await listAll({ billingMetric: 'duration_second', state: 'active', taskKind: 'video_generation' })
    expect(items.map((item) => item.rule.id)).toEqual(['rule-live-video'])
  })
})
