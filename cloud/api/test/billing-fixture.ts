import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { PricingRule } from '../src/contracts/billing.ts'
import { domainEvent, type DomainEvent } from '../src/contracts/platform.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { accounts, users } from '../src/db/schema.ts'
import { putPricingRule } from '../src/pricing/admin.ts'
import { metrics } from '../src/pricing/quote.ts'

export async function createAccount(db: CloudDatabase) {
  const ownerUserId = uuidv7()
  const id = uuidv7()
  await db.insert(users).values({ id: ownerUserId, email: ownerUserId + '@example.test', displayName: 'Billing' })
  await db.insert(accounts).values({ id, ownerUserId })
  return id
}

export async function seedDefaultRules(db: CloudDatabase, tier = 'free') {
  await db.transaction(async tx => {
    for (const [task_kind, entries] of Object.entries(metrics)) {
      for (const metric of entries) {
        const rule: PricingRule = {
          task_kind,
          metric,
          provider: 'fake',
          model: 'default',
          tier,
          unit: metric === 'milliseconds' ? '1000' : '1',
          unit_price: metric === 'input_tokens' ? '2' : '1',
          starts_at: '1970-01-01T00:00:00.000Z',
          ends_at: null,
        }
        await putPricingRule(tx, `${tier}-${task_kind}-${metric}`, { expected_version: '0', rule })
      }
    }
  })
}

export async function insertPaidTopUp(db: CloudDatabase, account: string, credits: string, orderId = uuidv7()) {
  const snapshot = JSON.stringify({
    kind: 'credit_top_up',
    product_id: 'pack',
    version: '1',
    price_minor: '50',
    currency: 'CNY',
    method_ids: ['alipay'],
    credits,
  })
  await db.execute(sql`
    INSERT INTO billing.billing_top_ups
      (id, account_id, product_id, snapshot, amount_minor, status, idempotency_key, request_digest, expires_at)
    VALUES (${orderId}, ${account}, 'pack', ${snapshot}::jsonb, 50, 'paid', ${orderId}, 'digest', now())`)
  return orderId
}

export async function readEvents(db: CloudDatabase, account: string): Promise<DomainEvent[]> {
  const rows = await db.execute<{ payload: unknown }>(sql`
    SELECT payload FROM ops.domain_events
    WHERE account_id = ${account}
    ORDER BY version ASC`)
  return rows.map(row => domainEvent.parse(row.payload))
}
