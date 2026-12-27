import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { plan, type Plan } from '../contracts/commerce.ts'
import type { CloudDatabase } from '../db/client.ts'
import { productSettingKey, saleSettings } from '../ops/product-settings.ts'
import type { AdminOperations } from '../ops/admin.ts'
import { putSetting, OpsError, type OpsTransaction } from '../ops/commands.ts'

/** Reserve one version per product key across all kinds, in the admin audit transaction. */
export const putProduct: AdminOperations['putProduct'] = async (tx, key, { expected_version, enabled, product }) => {
  const id = uuidv7()
  const value = product.kind === 'credit_top_up' ? { enabled, product } : { enabled, ref: id }
  const result = await putSetting(tx, productSettingKey(key), expected_version, value)
  if (product.kind === 'credit_top_up') return result

  const status = enabled ? 'enabled' : 'disabled'
  const { version } = result
  const methods = JSON.stringify(product.method_ids)
  if (product.kind === 'membership') {
    const { tier, features, quotas } = product
    await tx.execute(sql`
      INSERT INTO growth.membership_tiers
        (id, product_key, version, tier_key, features_json, monthly_credits, concurrency, bytes)
      VALUES (${uuidv7()}, ${key}, ${version}, ${tier}, ${JSON.stringify(features)}::jsonb,
              ${quotas.monthly_credits}, ${quotas.concurrency}, ${quotas.space_quota_bytes})`)
    await tx.execute(sql`
      INSERT INTO growth.membership_plans
        (id, product_key, version, period_months, price_minor, currency, method_ids, status)
      VALUES (${id}, ${key}, ${version}, ${product.period_months}, ${product.price_minor},
              ${product.currency}, ${methods}::jsonb, ${status})`)
  } else {
    await tx.execute(sql`
      INSERT INTO growth.addon_products
        (id, product_key, version, period_months, price_minor, currency, method_ids, status, bytes)
      VALUES (${id}, ${key}, ${version}, ${product.period_months}, ${product.price_minor},
              ${product.currency}, ${methods}::jsonb, ${status}, ${product.space_quota_bytes})`)
  }
  return result
}

const setting = z.union([
  z.object({ ref: z.uuid() }),
  z.object({ product: plan.options[2].omit({ product_id: true, version: true }) }),
])

type Reader = Pick<CloudDatabase, 'execute'>

/** Batch-load immutable growth references without joining across schemas. */
async function loadReferences(db: Reader, refs: string[], includeDisabled = false) {
  const products = new Map<string, Plan>()
  if (!refs.length) return products
  const rows = await db.execute<{ id: string; product: unknown }>(sql`
    SELECT p.id, jsonb_build_object(
      'kind', 'membership', 'product_id', p.product_key, 'version', p.version::text,
      'price_minor', p.price_minor::text, 'currency', p.currency, 'method_ids', p.method_ids,
      'period_months', p.period_months, 'tier', t.tier_key, 'features', t.features_json,
      'quotas', jsonb_build_object('monthly_credits', t.monthly_credits::text,
        'concurrency', t.concurrency, 'space_quota_bytes', t.bytes::text)
    ) AS product
    FROM growth.membership_plans p JOIN growth.membership_tiers t USING (product_key, version)
    WHERE p.id IN ${refs} AND (${includeDisabled} OR p.status = 'enabled')
    UNION ALL
    SELECT id, jsonb_build_object(
      'kind', 'space_addon', 'product_id', product_key, 'version', version::text,
      'price_minor', price_minor::text, 'currency', currency, 'method_ids', method_ids,
      'period_months', period_months, 'space_quota_bytes', bytes::text)
    FROM growth.addon_products WHERE id IN ${refs} AND (${includeDisabled} OR status = 'enabled')`)
  for (const row of rows) products.set(row.id, plan.parse(row.product))
  return products
}

/** Operator view includes delisted versions, which cannot be requested by the order path. */
export async function productSettings(db: Reader) {
  const rows = await db.execute<{ id: string; version: string; value: { enabled: boolean } }>(sql`
    SELECT DISTINCT ON (setting_key) substr(setting_key, 10) AS id, version::text, value
    FROM ops.platform_settings WHERE starts_with(setting_key, 'products/')
    ORDER BY setting_key, platform_settings.version DESC`)
  const entries = rows.map(({ id, version, value }) => ({ id, version, enabled: value.enabled, ...setting.parse(value) }))
  const refs = await loadReferences(db, entries.flatMap(entry => 'ref' in entry ? [entry.ref] : []), true)
  return entries.map(entry => {
    const { id, version, enabled } = entry
    if ('product' in entry) return { id, version, value: { enabled, product: entry.product } }
    const plan = refs.get(entry.ref)
    if (!plan || plan.product_id !== id || plan.version !== version) throw new Error('Invalid product reference')
    const { product_id: _, version: _version, ...product } = plan
    return { id, version, value: { enabled, product } }
  })
}

/** Read a page in stable product key order or resolve a single item within an order transaction. */
export async function saleProducts(db: Reader, query: Parameters<typeof saleSettings>[1]): Promise<Plan[]> {
  const rows = await saleSettings(db, query)
  const entries = rows.map(({ product_id, version, value }) => ({ product_id, version, ...setting.parse(value) }))
  const products = await loadReferences(db, entries.flatMap(entry => 'ref' in entry ? [entry.ref] : []))
  return entries.map(entry => {
    const { product_id, version } = entry
    if ('product' in entry) return { ...entry.product, product_id, version }
    const product = products.get(entry.ref)
    if (!product || product.product_id !== product_id || product.version !== version) {
      throw new Error('Product reference does not match the configured version')
    }
    return product
  })
}

/** Call after idempotency lookup. An outdated price requires renewed confirmation. */
export async function productForOrder(tx: OpsTransaction, id: string, version: string) {
  const [product] = await saleProducts(tx, { id })
  if (!product) throw new OpsError('HUA_API_BAD_REQUEST')
  if (product.version !== version) throw new OpsError('HUA_PRICING_CHANGED')
  return product
}
