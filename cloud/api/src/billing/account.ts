import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../db/client.ts'

export type BillingTransaction = Parameters<Parameters<CloudDatabase['transaction']>[0]>[0]

/** Lock before reading grants, orders or holds. The caller keeps the lock until commit or rollback. */
export async function lockBillingAccount(tx: BillingTransaction, accountId: string) {
  await tx.execute(sql`
    INSERT INTO billing.credit_balances (account_id) VALUES (${accountId})
    ON CONFLICT (account_id) DO NOTHING`)
  const [row] = await tx.execute<{ account_id: string; balance: string; version: string }>(sql`
    SELECT account_id, balance::text, version::text FROM billing.credit_balances
    WHERE account_id = ${accountId} FOR UPDATE`)
  if (!row) throw new Error('Missing billing account')
  return { accountId: row.account_id, balance: BigInt(row.balance), version: BigInt(row.version) }
}
