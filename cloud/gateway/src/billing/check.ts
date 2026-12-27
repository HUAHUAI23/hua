/** Answers CLD-API's patrol of overdue holds from the gateway's own records. */
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import type { CallCheck, CallRef } from '../contracts/cloud-api.ts'
import { table } from '../db/leases.ts'
import type { RecordStatus } from './reserve.ts'
import type { GatewaySettlements } from './settle.ts'

type Row = { status: RecordStatus; unsent: boolean; active: boolean; leased: boolean; cancelled: boolean; pending: boolean }

/** A due poll remains recoverable while it waits for a worker to claim it. */
export function pendingProviderCheck(kind: CallRef['kind']) {
  return kind === 'media' ? sql`c.provider_task_id IS NOT NULL AND c.next_check_at IS NOT NULL` : sql`false`
}

/**
 * A call that no sender ever claimed cannot have been charged, so it ends here and frees its hold.
 * With no writer this is a read-only check before expiry.
 * @param db - Gateway database.
 * @param settlements - Supply the terminal writer only for checks after expiry.
 * @returns The check to call once a hold's deadline has passed.
 */
export function createCallCheck(db: CloudDatabase, settlements?: Pick<GatewaySettlements, 'releaseUnsent' | 'resolveUnverified'>): CallCheck {
  const read = async (accountId: string, ref: CallRef) => {
    const cancelled = ref.kind === 'media' ? sql`cancel_requested_at IS NOT NULL` : sql`false`
    const [row] = await db.execute<Row>(sql`
      SELECT status, status = 'held' AND lease_version = 0 AS unsent, ${cancelled} AS cancelled,
        ${pendingProviderCheck(ref.kind)} AS pending,
        coalesce(lease_until > clock_timestamp(), false) AS leased,
        coalesce(lease_until > clock_timestamp() OR next_check_at > clock_timestamp(), false) AS active
      FROM ${table(ref.kind)} c WHERE id = ${ref.id} AND account_id = ${accountId}`)
    return row
  }
  return async (accountId, ref) => {
    let row = await read(accountId, ref)
    if (settlements && row?.unsent) {
      const { outcome } = await settlements.releaseUnsent(ref,
        row.cancelled ? { to: 'cancelled' } : { to: 'failed', errorCode: 'HUA_GW_DELIVERY_FAILED' })
      if (outcome === 'closed') return 'closed'
      // A sender claimed the call first.
      row = await read(accountId, ref)
    }
    if (!row) return 'unverified'
    if (row.unsent) return 'unsent'
    if (settlements && (row.status === 'reconciling' || row.status === 'submitting' || row.status === 'streaming')
      && await settlements.resolveUnverified(ref, { action: 'expire', accountId })) return 'closed'
    switch (row.status) {
      case 'succeeded':
      case 'interrupted':
      case 'failed':
      case 'cancelled': return 'closed'
      case 'held':
      case 'running':
      case 'transferring': return row.active ? 'running' : 'unverified'
      case 'submitting':
      case 'streaming':
      case 'reconciling': return row.leased || row.pending ? 'running' : 'review'
      default: return row.status satisfies never
    }
  }
}
