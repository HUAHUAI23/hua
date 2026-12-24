import { sql } from 'drizzle-orm'
import { OpsError } from '../ops/commands.ts'
import { orderStore } from '../orders/store.ts'
import { planAccountMembership, type GrowthTransaction, type MembershipPlan } from './periods.ts'

/** Membership and space add-on orders. */
export const membershipOrders = orderStore(sql`growth.membership_orders`)

/** Lock the account until commit, then allow one open membership order of a purchasable tier. */
export async function admitMembershipOrder(tx: GrowthTransaction, accountId: string, product: MembershipPlan) {
  await planAccountMembership(tx, accountId, product)
  const open = await tx.execute(sql`
    SELECT id FROM growth.membership_orders
    WHERE account_id = ${accountId} AND snapshot->>'kind' = 'membership' AND status IN ('pending', 'cancel_requested')`)
  if (open.length) throw new OpsError('HUA_ORDER_PENDING')
}
