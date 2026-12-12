import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'

import { createDefaultPricingRules } from '../modules/pricing/pricing.repository'
import { upgradeCreditUnit } from './upgrade-credit-unit'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schema = `credit_unit_${crypto.randomUUID().replaceAll('-', '')}`

describe.skipIf(!databaseUrl)('credit unit conversion against isolated PostgreSQL', () => {
  let control: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>

  beforeAll(async () => {
    control = postgres(databaseUrl!, { max: 1, prepare: false, onnotice() {} })
    await control.unsafe(`CREATE SCHEMA "${schema}"`)
    const scopedUrl = new URL(databaseUrl!)
    scopedUrl.searchParams.set('search_path', schema)
    client = postgres(scopedUrl.toString(), { max: 2, prepare: false, onnotice() {} })
    await client.unsafe(`
      CREATE TABLE system_settings (
        key text PRIMARY KEY,
        config jsonb,
        secret jsonb,
        revision integer NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE pricing_rules (
        id text PRIMARY KEY,
        unit_price numeric(16, 6) NOT NULL,
        currency text NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE market_listings (
        id text PRIMARY KEY,
        price_credits integer NOT NULL DEFAULT 0,
        draft jsonb NOT NULL DEFAULT '{}'::jsonb,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
    `)
  })

  afterAll(async () => {
    if (client) await client.end()
    if (control) {
      await control.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
      await control.end()
    }
  })

  test('dry run is read-only and the committed conversion is atomic and idempotent', async () => {
    const defaultRule = createDefaultPricingRules().find(rule => rule.id === 'price_volcengine_seedance_20_480p_duration')!
    await client`INSERT INTO system_settings (key, config) VALUES
      ('billing.credit-top-up', ${client.json({ enabled: true, packs: [{ id: 'pack-10', amountMinor: 1_000, credits: 100, bonusCredits: 5 }] })}),
      ('market.policy', ${client.json({ enabled: false, listingEligibility: 'members', priceMin: 0, priceMax: 50, priceSteps: [0, 1, 3, 5, 10, 20, 50], commissionBps: 2_000, settlementDays: 7, trialTurnLimit: 10, trialRetentionDays: 7 })})`
    await client`INSERT INTO pricing_rules (id, unit_price, currency) VALUES
      (${defaultRule.id}, 5, 'credit'),
      ('price_custom_model', 0.025, 'credit'),
      ('cost_vendor_model', 0.12, 'usd')`
    await client`INSERT INTO market_listings (id, price_credits, draft) VALUES ('listing_1', 30, ${client.json({ title: 'A draft', price: 40 })})`

    const preview = await upgradeCreditUnit(client, false)
    expect(preview).toMatchObject({ skipped: false, scaledRuleCount: 2, scaledListingCount: 1 })
    expect(await client`SELECT config FROM system_settings WHERE key = 'billing.credit-top-up'`).toMatchObject([
      { config: { packs: [{ credits: 100, bonusCredits: 5 }] } },
    ])
    expect((await client`SELECT unit_price FROM pricing_rules WHERE id = ${defaultRule.id}`)[0]?.unit_price).toBe('5.000000')

    const applied = await upgradeCreditUnit(client, true)
    expect(applied).toMatchObject({ skipped: false, scaledRuleCount: 2, scaledListingCount: 1 })
    expect(await client`SELECT config FROM system_settings WHERE key = 'billing.credit-top-up'`).toMatchObject([
      { config: { packs: [{ credits: 1_000, bonusCredits: 50, amountMinor: 1_000 }] } },
    ])
    expect(await client`SELECT config FROM system_settings WHERE key = 'market.policy'`).toMatchObject([
      { config: { priceMax: 500, priceSteps: [0, 10, 30, 50, 100, 200, 500], commissionBps: 2_000 } },
    ])
    expect([...(await client`SELECT id, unit_price, currency FROM pricing_rules ORDER BY id`)]).toEqual([
      { id: 'cost_vendor_model', unit_price: '0.120000', currency: 'usd' },
      { id: 'price_custom_model', unit_price: '0.250000', currency: 'credit' },
      { id: defaultRule.id, unit_price: '50.000000', currency: 'credit' },
    ])
    expect(await client`SELECT price_credits, draft FROM market_listings WHERE id = 'listing_1'`).toMatchObject([
      { price_credits: 300, draft: { title: 'A draft', price: 400 } },
    ])
    expect(await upgradeCreditUnit(client, true)).toMatchObject({ skipped: true })
    expect((await client`SELECT price_credits FROM market_listings WHERE id = 'listing_1'`)[0]?.price_credits).toBe(300)
  })
})
