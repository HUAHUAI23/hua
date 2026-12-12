import type postgres from 'postgres'
import { CreditTopUpConfigSchema } from '@mina/contracts/modules/billing'
import { MarketPolicySchema } from '@mina/contracts/modules/market'

import { createDefaultPricingRules } from '../modules/pricing/pricing.repository'

export const CREDIT_UNIT_VERSION = 2
const CREDIT_UNIT_MARKER = 'billing.credit-unit'
const MAX_PRICING_UNIT_PRICE = 9_999_999_999.999999
const MAX_MARKET_PRICE = 1_000_000

type SqlClient = ReturnType<typeof postgres>
type JsonValue = null | string | number | boolean | JsonValue[] | JsonRecord
type JsonRecord = { [key: string]: JsonValue | undefined }

const numberOr = (value: JsonValue | undefined, fallback: number): number => typeof value === 'number' && Number.isFinite(value) ? value : fallback

export const scaleCreditTopUpConfig = (config: JsonRecord): JsonRecord => ({
  ...config,
  packs: Array.isArray(config.packs) ? config.packs.map(item => {
    if (!item || typeof item !== 'object') return item
    const pack = item as JsonRecord
    return { ...pack, credits: numberOr(pack.credits, 0) * 10, bonusCredits: numberOr(pack.bonusCredits, 0) * 10 }
  }) : config.packs,
})

export const scaleMarketPolicyConfig = (config: JsonRecord): JsonRecord => ({
  ...config,
  priceMin: numberOr(config.priceMin, 0) * 10,
  priceMax: numberOr(config.priceMax, 0) * 10,
  priceSteps: Array.isArray(config.priceSteps) ? config.priceSteps.map(value => typeof value === 'number' ? value * 10 : value) : config.priceSteps,
})

const defaultPriceById = new Map(createDefaultPricingRules().map(rule => [rule.id, rule.unitPrice]))

/** Seeded defaults may already be in the new unit after a deploy; custom rules still need scaling. */
export const isConvertedDefaultPricingRule = (row: { id: string; unit_price: string | number }): boolean => {
  const expected = defaultPriceById.get(row.id)
  return expected !== undefined && Math.abs(Number(row.unit_price) - expected) <= 0.000001
}

export const pricingRulesNeedingCreditScale = <T extends { id: string; unit_price: string | number }>(rows: readonly T[]): T[] =>
  rows.filter(row => !isConvertedDefaultPricingRule(row))

export const scaleMarketDraftPrice = (draft: JsonValue): JsonValue => {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return draft
  const record = draft as JsonRecord
  const price = record.price
  return typeof price === 'number' && Number.isFinite(price) ? { ...record, price: price * 10 } : record
}

/**
 * Converts live configuration only. Balances, ledgers, orders, tasks and historical snapshots
 * are deliberately outside this migration: they retain their original accounting unit.
 */
export async function upgradeCreditUnit(client: SqlClient, execute: boolean): Promise<{ changed: string[]; scaledRuleCount: number; scaledListingCount: number; skipped: boolean }> {
  const [marker] = await client`SELECT config FROM system_settings WHERE key = ${CREDIT_UNIT_MARKER}`
  if ((marker?.config as JsonRecord | null)?.version === CREDIT_UNIT_VERSION) return { changed: [], scaledRuleCount: 0, scaledListingCount: 0, skipped: true }

  const settings = await client`SELECT key, config FROM system_settings WHERE key IN ('billing.credit-top-up', 'market.policy')`
  const convertedSettings = settings.flatMap(row => {
    if (!row.config || typeof row.config !== 'object') return []
    const config = row.key === 'billing.credit-top-up' ? scaleCreditTopUpConfig(row.config as JsonRecord) : scaleMarketPolicyConfig(row.config as JsonRecord)
    const schema = row.key === 'billing.credit-top-up' ? CreditTopUpConfigSchema : MarketPolicySchema
    const parsed = schema.safeParse(config)
    if (!parsed.success) throw new Error(`The ${String(row.key)} setting exceeds the supported limits after conversion. Resolve its validation issues before switching units.`)
    return [{ key: String(row.key), config: parsed.data as JsonRecord }]
  })
  const rules = await client`SELECT id, unit_price FROM pricing_rules WHERE currency = 'credit'` as Array<{ id: string; unit_price: string | number }>
  const rulesToScale = pricingRulesNeedingCreditScale(rules)
  const oversized = rulesToScale.find(row => Number(row.unit_price) * 10 > MAX_PRICING_UNIT_PRICE)
  if (oversized) throw new Error(`Pricing rule ${oversized.id} exceeds the supported unit price after conversion.`)
  const listings = await client`SELECT id, price_credits, draft FROM market_listings WHERE price_credits > 0 OR (draft ? 'price')` as Array<{ id: string; price_credits: number; draft: JsonValue }>
  const listingsToScale = listings.filter(row => row.price_credits > 0 || (row.draft && typeof row.draft === 'object' && !Array.isArray(row.draft) && typeof (row.draft as JsonRecord).price === 'number'))
  const oversizedListing = listingsToScale.find(row => row.price_credits * 10 > MAX_MARKET_PRICE || (() => {
    const price = row.draft && typeof row.draft === 'object' && !Array.isArray(row.draft) ? (row.draft as JsonRecord).price : undefined
    return typeof price === 'number' && price * 10 > MAX_MARKET_PRICE
  })())
  if (oversizedListing) throw new Error(`Market listing ${oversizedListing.id} exceeds the supported price after conversion.`)
  const changed = [...convertedSettings.map(row => row.key), ...(rulesToScale.length ? ['pricing_rules'] : []), ...(listingsToScale.length ? ['market_listings'] : [])]
  if (!execute) return { changed, scaledRuleCount: rulesToScale.length, scaledListingCount: listingsToScale.length, skipped: false }

  await client.begin(async transaction => {
    for (const row of convertedSettings) {
      await transaction`UPDATE system_settings SET config = ${transaction.json(row.config)}, revision = revision + 1, updated_at = now() WHERE key = ${row.key}`
    }
    for (const row of rulesToScale) {
      await transaction`UPDATE pricing_rules SET unit_price = unit_price * 10, updated_at = now() WHERE id = ${row.id} AND currency = 'credit'`
    }
    for (const row of listingsToScale) {
      await transaction`UPDATE market_listings SET price_credits = price_credits * 10, draft = ${transaction.json(scaleMarketDraftPrice(row.draft))}, updated_at = now() WHERE id = ${row.id}`
    }
    await transaction`INSERT INTO system_settings(key, config, secret, revision, updated_at) VALUES (${CREDIT_UNIT_MARKER}, ${transaction.json({ version: CREDIT_UNIT_VERSION })}, NULL, 1, now()) ON CONFLICT (key) DO UPDATE SET config = excluded.config, revision = system_settings.revision + 1, updated_at = now()`
  })
  return { changed, scaledRuleCount: rulesToScale.length, scaledListingCount: listingsToScale.length, skipped: false }
}
