import type { Sql } from 'postgres'

/** Concurrent, additive indexes for growth and user activity analytics. Run outside a transaction. */
export async function upgradeGrowthAnalytics(client: Sql) {
  await client`SET lock_timeout = '5s'`
  try {
    await client`CREATE INDEX CONCURRENTLY IF NOT EXISTS membership_orders_paid_at_idx ON membership_orders (paid_at, id) WHERE status = 'paid'`
    await client`CREATE INDEX CONCURRENTLY IF NOT EXISTS membership_orders_account_paid_idx ON membership_orders (account_id, paid_at, id) WHERE status = 'paid'`
    await client`CREATE INDEX CONCURRENTLY IF NOT EXISTS accounts_membership_expiry_idx ON accounts (membership_expires_at, id) WHERE membership_tier_id IS NOT NULL AND deleted_at IS NULL`
    await client`CREATE INDEX CONCURRENTLY IF NOT EXISTS billing_top_ups_completed_account_idx ON billing_top_ups (completed_at, account_id) WHERE status = 'succeeded'`
    await client`CREATE INDEX CONCURRENTLY IF NOT EXISTS agent_llm_calls_started_account_idx ON agent_llm_calls (started_at, account_id)`
  } finally { await client`RESET lock_timeout` }
}
