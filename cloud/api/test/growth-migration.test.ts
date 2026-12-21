import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

it.skipIf(!hasPostgres)('keeps membership intervals disjoint per account and accepts adjacent renewals', () => withDatabase(async db => {
  await upgrade(db)
  const account = uuidv7()
  const tier = uuidv7()
  await db.execute(sql`
    INSERT INTO growth.membership_tiers
      (id, product_key, version, tier_key, features_json, monthly_credits, concurrency, bytes)
    VALUES (${tier}, 'annual', 1, 'pro', '[]', 100, 1, 0)`)
  const add = async (owner: string, start: string, end: string, order = uuidv7()) => db.execute(sql`
    INSERT INTO growth.membership_periods
      (id, account_id, tier_id, source, source_id, order_id, starts_at, ends_at, snapshot)
    VALUES (${uuidv7()}, ${owner}, ${tier}, 'order', ${order}, ${order}, ${start}, ${end}, '{}')`)
  const order = uuidv7()
  await add(account, '2028-01-31', '2028-02-29', order)
  await add(account, '2028-02-29', '2028-03-31')
  await add(uuidv7(), '2028-01-31', '2028-02-29')
  await expect(add(account, '2028-02-28', '2028-03-01')).rejects.toThrow()
  await expect(add(account, '2028-03-31', '2028-04-30', order)).rejects.toThrow()
  await expect(add(account, '2028-03-31', '2028-03-31')).rejects.toThrow()
}))

it.skipIf(!hasPostgres)('allows overlapping capacity purchases but grants each source only once', () => withDatabase(async db => {
  await upgrade(db)
  const account = uuidv7()
  const product = uuidv7()
  const insert = async (price: number) => db.execute(sql`
    INSERT INTO growth.addon_products
      (id, product_key, version, period_months, bytes, price_minor, currency, method_ids, status)
    VALUES (${product}, 'extra', 1, 1, 1000, ${price}, 'CNY', '["alipay"]', 'enabled')`)
  await expect(insert(0)).rejects.toThrow()
  await insert(100)
  const grant = async (source: string) => db.execute(sql`
    INSERT INTO growth.account_addons
      (id, account_id, product_id, source, source_id, starts_at, ends_at, snapshot)
    VALUES (${uuidv7()}, ${account}, ${product}, 'grant', ${source}, '2028-01-31', '2028-02-29', '{}')`)
  const source = uuidv7()
  await grant(source)
  await grant(uuidv7())
  await expect(grant(source)).rejects.toThrow()
}))
