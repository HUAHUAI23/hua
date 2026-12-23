import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

it.skipIf(!hasPostgres)('keeps trades, business orders and provider receipts unique and events append-only', () => withDatabase(async db => {
  await upgrade(db)
  const method = uuidv7()
  await db.execute(sql`
    INSERT INTO payments.payment_methods (id, method_key, version, provider, merchant_id, key_version, config_ciphertext, enabled)
    VALUES (${method}, 'main', 1, 'alipay', 'merchant', '1', '\\x00', true)`)
  async function pay(trade: string, subject = uuidv7(), provider = 'alipay', amount = '9007199254740993') {
    const id = uuidv7()
    await db.execute(sql`
      INSERT INTO payments.payments
        (id, trade_no, account_id, subject_type, subject_id, method_id, provider, amount_minor, currency, description, expires_at)
      VALUES (${id}, ${trade}, ${uuidv7()}, 'credit_top_up', ${subject}, ${method}, ${provider}, ${amount}, 'CNY', 'Credits', now())`)
    return id
  }
  const subject = uuidv7()
  const first = await pay('trade-1', subject)
  const second = await pay('trade-2')
  await expect(pay('trade-1')).rejects.toThrow()
  await expect(pay('trade-3', subject)).rejects.toThrow()
  await expect(pay('trade-3', uuidv7(), 'wechat')).rejects.toThrow()
  await expect(pay('trade-3', uuidv7(), 'alipay', '0')).rejects.toThrow()

  const settle = async (id: string, receipt: string | null, paid = '9007199254740993') => db.execute(sql`
    UPDATE payments.payments SET status = 'succeeded', provider_trade_id = ${receipt}, paid_amount_minor = ${paid}, paid_at = now()
    WHERE id = ${id}`)
  await expect(settle(first, null)).rejects.toThrow()
  await expect(settle(first, 'receipt', '1')).rejects.toThrow()
  await settle(first, 'receipt')
  await expect(settle(second, 'receipt')).rejects.toThrow()

  const notify = async (event: string, kind = 'notified') => db.execute(sql`
    INSERT INTO payments.payment_events (id, payment_id, provider, event_id, kind, source)
    VALUES (${uuidv7()}, ${first}, 'alipay', ${event}, ${kind}, 'notify')`)
  await notify('n-1')
  await notify('n-1', 'succeeded')
  await expect(notify('n-1')).rejects.toThrow()
  await expect(db.execute(sql`UPDATE payments.payment_events SET kind = 'closed'`).execute()).rejects.toThrow()
  await expect(db.execute(sql`DELETE FROM payments.payment_events`).execute()).rejects.toThrow()
  await upgrade(db)
  expect(await db.execute(sql`SELECT * FROM payments.payment_events`)).toHaveLength(2)
}))
