import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import type { billingSchemas, Transaction, transactionQuery } from '../contracts/billing.ts'
import type { CloudDatabase } from '../db/client.ts'
import { encodeCursor, parseCursor } from '../db/cursor.ts'
import { OpsError } from '../ops/commands.ts'
import { utc } from '../orders/store.ts'
import type { BillingTransaction } from './account.ts'
import { heldCredits } from './reserve.ts'
import { monthlyCredits } from './settle.ts'

type TransactionRow = {
  id: string
  occurred: string
  type: Transaction['type']
  ref_id: string
  model: string | null
  provider: string | null
  usage: Transaction['usage']
  delta: string
  balance_after: string
}

/** Rejects filter text that PostgreSQL cannot read, so it is reported as a bad request. */
function filterable(value: string | undefined, field: string, valid: (value: string) => boolean) {
  if (value !== undefined && !valid(value)) throw new OpsError('HUA_API_BAD_REQUEST', field)
  return value
}

function view(row: TransactionRow): Transaction {
  return {
    transaction_id: row.id, occurred_at: new Date(row.occurred).toISOString(), type: row.type, ref_id: row.ref_id,
    ...(row.model !== null && { model: row.model }),
    ...(row.provider !== null && { provider: row.provider }),
    usage: row.usage, delta: row.delta, balance_after: row.balance_after,
  }
}

/** Read-only balance and ledger views of the authenticated account. No call here locks or creates a row. */
export class BillingQueries {
  constructor(private readonly db: CloudDatabase, private readonly clock: () => number = Date.now) {}

  /**
   * Read the balance, open holds and the current UTC month's charges from one snapshot.
   * @param accountId - Verified account UUID.
   * @returns Zeros for an account that never received a grant.
   */
  overview(accountId: string): Promise<z.infer<typeof billingSchemas.BillingOverview>> {
    return this.db.transaction(async (tx: BillingTransaction) => {
      const [row] = await tx.execute<{ balance: string }>(sql`
        SELECT balance::text FROM billing.credit_balances WHERE account_id = ${accountId}`)
      const balance = BigInt(row?.balance ?? '0')
      const held = await heldCredits(tx, accountId)
      const usage = await monthlyCredits(tx, accountId, new Date(this.clock()))
      return {
        balance: String(balance), held: String(held), available: String(balance - held), monthly_usage: String(usage),
      }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  }

  /**
   * List ledger entries, newest first. `from` is inclusive and `to` exclusive.
   * Adding `delta` over every page gives the balance, whatever the order of entries written in the same millisecond.
   * @param accountId - Verified account UUID. Every page is limited to it, whatever the cursor says.
   * @param query - Validated filters and page position. A page holds 20 entries by default and at most 100.
   * @returns The page and the cursor of the next one, or null after the oldest entry.
   * @throws OpsError `HUA_API_BAD_REQUEST` for an unreadable cursor or filter.
   */
  async transactions(
    accountId: string, query: z.infer<typeof transactionQuery>,
  ): Promise<z.infer<typeof billingSchemas.BillingTransactions>> {
    const limit = Math.min(Number(query.limit ?? 20), 100)
    const after = query.cursor ? parseCursor(query.cursor) : undefined
    const notYearZero = (value: string) => !value.startsWith('0000')
    const from = filterable(query.from, 'from', notYearZero)
    const to = filterable(query.to, 'to', notYearZero)
    const model = filterable(query.model, 'model', value => !value.includes('\0'))
    const rows = await this.db.execute<TransactionRow>(sql`
      SELECT id, ${utc(sql`occurred_at`)} AS occurred, type, ref_id, model, provider, usage,
             delta::text, balance_after::text
      FROM billing.billing_transactions
      WHERE account_id = ${accountId}
        ${after ? sql`AND (occurred_at, id) < (${after.createdAt}::timestamptz, ${after.id}::uuid)` : sql``}
        ${from ? sql`AND occurred_at >= ${from}::timestamptz` : sql``}
        ${to ? sql`AND occurred_at < ${to}::timestamptz` : sql``}
        ${model ? sql`AND model = ${model}` : sql``}
        ${query.type ? sql`AND type = ${query.type}` : sql``}
      ORDER BY occurred_at DESC, id DESC LIMIT ${limit + 1}`)
    const items = rows.slice(0, limit)
    const last = items.at(-1)
    return {
      items: items.map(view),
      next_cursor: rows.length > limit && last ? encodeCursor(last.occurred, last.id) : null,
    }
  }
}
