import { sql, type SQL } from 'drizzle-orm'
import { plan, type Order, type Plan } from '../contracts/commerce.ts'
import type { CloudDatabase } from '../db/client.ts'
import type { CommandDigests, OpsTransaction } from '../ops/commands.ts'

type Reader = Pick<CloudDatabase, 'execute'>

export interface NewOrder {
  id: string
  accountId: string
  product: Plan
  digests: CommandDigests
  expiresAt: string
}

export interface StoredOrder {
  id: string
  /** The product as confirmed by the buyer. Fulfilment uses it instead of the current configuration. */
  product: Plan
  amountMinor: string
  status: Order['status']
  grantStatus: Order['grant_status']
  /** UTC with microseconds, so a cursor never skips orders created in the same millisecond. */
  createdAt: string
  expiresAt: string
}

export interface OrderPage {
  after?: { createdAt: string; id: string } | undefined
  status?: Order['status'] | undefined
  limit: number
}

export function utc(column: SQL) {
  return sql`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
}

/** Orders of one domain. Growth and billing own separate tables with the same columns. */
export function orderStore(table: SQL) {
  async function select(db: Reader, filter: SQL): Promise<StoredOrder[]> {
    const rows = await db.execute<{
      id: string; snapshot: unknown; amount_minor: string; status: Order['status']; grant_status: Order['grant_status']
      created: string; expires: string
    }>(sql`
      SELECT id, snapshot, amount_minor::text, status, grant_status,
             ${utc(sql`created_at`)} AS created, ${utc(sql`expires_at`)} AS expires
      FROM ${table} WHERE ${filter}`)
    return rows.map(row => ({
      id: row.id, product: plan.parse(row.snapshot), amountMinor: row.amount_minor,
      status: row.status, grantStatus: row.grant_status, createdAt: row.created, expiresAt: row.expires,
    }))
  }

  return {
    async insert(tx: OpsTransaction, { id, accountId, product, digests, expiresAt }: NewOrder) {
      await tx.execute(sql`
        INSERT INTO ${table}
          (id, account_id, product_id, snapshot, amount_minor, idempotency_key, request_digest, expires_at)
        VALUES (${id}, ${accountId}, ${product.product_id}, ${JSON.stringify(product)}::jsonb, ${product.price_minor},
                ${digests.key}, ${digests.request}, ${expiresAt})`)
    },

    async find(db: Reader, accountId: string, id: string) {
      const [order] = await select(db, sql`account_id = ${accountId} AND id = ${id}`)
      return order
    },

    /** Newest first. */
    list(db: Reader, accountId: string, { after, status, limit }: OrderPage) {
      return select(db, sql`
        account_id = ${accountId}
        ${after ? sql`AND (created_at, id) < (${after.createdAt}::timestamptz, ${after.id}::uuid)` : sql``}
        ${status ? sql`AND status = ${status}` : sql``}
        ORDER BY created_at DESC, id DESC LIMIT ${limit}`)
    },

    /** Returns the confirmed product, or undefined when no unpaid order matches the payment. */
    async pay(tx: OpsTransaction, { id, accountId, amountMinor }: Pick<StoredOrder, 'id' | 'amountMinor'> & { accountId: string }) {
      const [order] = await tx.execute<{ snapshot: unknown }>(sql`
        UPDATE ${table} SET status = 'paid'
        WHERE id = ${id} AND account_id = ${accountId} AND amount_minor = ${amountMinor}
          AND status IN ('pending', 'cancel_requested')
        RETURNING snapshot`)
      return order && plan.parse(order.snapshot)
    },

    /** Call in the transaction that granted the product. */
    async markGranted(tx: OpsTransaction, id: string) {
      await tx.execute(sql`UPDATE ${table} SET grant_status = 'granted' WHERE id = ${id} AND status = 'paid'`)
    },

    /** The order stays payable until the provider confirms that its trade is closed. */
    async requestCancel(tx: OpsTransaction, id: string) {
      await tx.execute(sql`UPDATE ${table} SET status = 'cancel_requested' WHERE id = ${id} AND status = 'pending'`)
    },

    /** Call only once the trade can no longer be paid. */
    async close(tx: OpsTransaction, id: string) {
      await tx.execute(sql`
        UPDATE ${table} SET status = CASE status WHEN 'cancel_requested' THEN 'cancelled' ELSE 'closed' END
        WHERE id = ${id} AND status IN ('pending', 'cancel_requested')`)
    },
  }
}
