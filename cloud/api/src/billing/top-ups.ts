import { sql } from 'drizzle-orm'
import { orderStore } from '../orders/store.ts'

/** Credit top-up orders. `BillingGrants` reads the paid snapshot from the same rows. */
export const topUpOrders = orderStore(sql`billing.billing_top_ups`)
