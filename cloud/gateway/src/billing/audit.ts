/** Cross-check the two gateway record types against the CLD-API ledger without exposing provider IDs. */
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import type { ReconciliationFinding } from '../../../api/src/ops/alerts.ts'
import { METADATA_RETENTION } from '../cleanup.ts'

type Difference = {
  code: ReconciliationFinding['code']
  account_id: string
  call_kind: 'llm' | 'media'
  call_id: string
  hold_id: string
  transaction_id: string | null
  actual: string
}

/**
 * Include every open hold even after metadata retention. Closed holds can outlive the gateway record.
 * @param tx - The daily report's repeatable-read transaction or the operator's connection.
 * @param at - Time at which deadlines and retention are evaluated.
 * @returns One locator per affected transaction, including both sides of a duplicate charge.
 */
export async function auditGateway(tx: Pick<CloudDatabase, 'execute'>, at: Date): Promise<ReconciliationFinding[]> {
  const now = at.toISOString()
  const rows = await tx.execute<Difference>(sql`
    WITH calls AS (
      SELECT 'llm' AS kind, id, account_id, hold_id, status, usage, channel_id,
        coalesce(provider_request_id, submission_id) AS receipt
      FROM gateway.gateway_llm_calls
      UNION ALL
      SELECT 'media', id, account_id, hold_id, status, usage, channel_id,
        coalesce(provider_task_id, submission_id)
      FROM gateway.gateway_tasks
    ), paired AS (
      SELECT coalesce(c.kind, h.call_kind) AS call_kind, coalesce(c.id, h.call_id) AS call_id,
        coalesce(c.account_id, h.account_id) AS account_id, coalesce(c.hold_id, h.id) AS hold_id,
        c.channel_id, c.receipt, c.status, c.usage, h.status AS billing, h.outcome, h.created_at, h.expires_at, h.review_reason,
        CASE WHEN c.status = 'succeeded' OR (c.status = 'interrupted' AND c.usage IS NOT NULL) THEN 'settled'
          WHEN c.status IN ('failed', 'cancelled', 'interrupted') THEN 'released'
          ELSE 'held' END AS expected
      FROM calls c FULL JOIN billing.billing_holds h
        ON h.id = c.hold_id AND h.account_id = c.account_id AND h.call_kind = c.kind AND h.call_id = c.id
      WHERE c.id IS NOT NULL OR h.status = 'held'
        OR h.created_at > ${now}::timestamptz - ${METADATA_RETENTION}::interval
    ), entries AS (
      SELECT p.*, t.id AS transaction_id,
        count(t.id) OVER (PARTITION BY p.call_kind, p.call_id) AS charges,
        count(t.id) OVER (PARTITION BY p.call_kind, p.channel_id, p.receipt) AS receipt_charges
      FROM paired p LEFT JOIN billing.billing_transactions t ON t.account_id = p.account_id
        AND t.type = 'settle' AND t.ref_kind = p.call_kind AND t.ref_id = p.call_id
    ), differences AS (
      SELECT *, CASE
        WHEN status IS NULL THEN 'gateway_orphan_hold'
        WHEN billing IS NULL THEN 'gateway_missing_hold'
        WHEN charges > 1 OR (receipt IS NOT NULL AND receipt_charges > 1) THEN 'gateway_duplicate_settlement'
        WHEN expected = 'settled' AND transaction_id IS NULL THEN 'gateway_missing_settlement'
        WHEN expected <> billing OR (expected <> 'settled' AND (transaction_id IS NOT NULL OR usage IS NOT NULL))
          OR (expected = 'settled' AND (usage IS NULL OR receipt IS NULL
            OR usage IS DISTINCT FROM outcome->'usage' OR receipt IS DISTINCT FROM outcome->>'provider_ref'))
          THEN 'gateway_outcome_mismatch'
        WHEN billing = 'held' AND expires_at <= ${now} THEN 'gateway_overdue'
        WHEN status = 'reconciling' OR (billing = 'held' AND review_reason IS NOT NULL) THEN 'gateway_unverified'
        WHEN billing = 'held' AND created_at <= ${now}::timestamptz - interval '24 hours' THEN 'gateway_long_hold'
      END AS code FROM entries
    )
    SELECT code, account_id, call_kind, call_id, hold_id, transaction_id,
      concat_ws('/', status, billing) AS actual
    FROM differences WHERE code IS NOT NULL ORDER BY call_kind, call_id, transaction_id`)
  return rows.map(({ transaction_id, ...row }) => ({
    category: 'ledger', ...row, ...(transaction_id && { transaction_id }),
  }))
}
