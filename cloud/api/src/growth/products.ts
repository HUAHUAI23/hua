import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { AdminOperations } from '../ops/admin.ts'
import { putSetting } from '../ops/commands.ts'

/** Reserve one version per product key across all kinds, in the admin audit transaction. */
export const putProduct: AdminOperations['putProduct'] = async (tx, key, { expected_version, enabled, product }) => {
  const id = uuidv7()
  const value = product.kind === 'credit_top_up' ? { enabled, product } : { enabled, ref: id }
  const result = await putSetting(tx, 'products/' + key, expected_version, value)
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
