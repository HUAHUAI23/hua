import { uuidv7 } from '@hua/ids'
import { sql, type SQL } from 'drizzle-orm'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import type { CallRef } from '../contracts/cloud-api.ts'

type Connection = Pick<CloudDatabase, 'execute'>
type Transaction = Parameters<Parameters<CloudDatabase['transaction']>[0]>[0]
type Dispatch = { channelId: string; revision: bigint; submissionId: string }

export type WorkLease = CallRef & { version: bigint }
export type ProviderLease = { kind: 'provider'; id: string; holderId: string; version: bigint }
type Lease = WorkLease | ProviderLease

function table(kind: Lease['kind']) {
  switch (kind) {
    case 'llm': return sql`gateway.gateway_llm_calls`
    case 'media': return sql`gateway.gateway_tasks`
    case 'provider': return sql`gateway.model_provider_leases`
  }
}

function deadline(ttlMs: number) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new RangeError('Lease duration must be positive integer milliseconds')
  return sql`clock_timestamp() + ${ttlMs} * interval '1 millisecond'`
}

async function claim(db: Connection, ref: CallRef, ttlMs: number, changes: SQL, condition: SQL): Promise<WorkLease | null> {
  // Lock the eligible row before evaluating SET so lock waits cannot consume the new lease.
  const target = table(ref.kind)
  const [row] = await db.execute<{ version: string }>(sql`
    WITH locked AS MATERIALIZED (
      SELECT id FROM ${target}
      WHERE id = ${ref.id} AND (lease_until IS NULL OR lease_until <= clock_timestamp()) AND ${condition}
      FOR UPDATE
    )
    UPDATE ${target}
    SET ${changes} lease_version = lease_version + 1, lease_until = ${deadline(ttlMs)}, updated_at = clock_timestamp()
    WHERE id IN (SELECT id FROM locked)
    RETURNING lease_version::text AS version`)
  return row ? { ...ref, version: BigInt(row.version) } : null
}

/** Only the first sender can bind the route. Recovery must inspect the existing receipt. */
export function beginSubmission(db: Connection, ref: CallRef, route: Dispatch, ttlMs: number) {
  const uncancelled = ref.kind === 'media' ? sql`AND cancel_requested_at IS NULL` : sql.empty()
  return claim(db, ref, ttlMs, sql`
    status = 'submitting', channel_id = ${route.channelId}, channel_revision = ${route.revision},
    submission_id = ${route.submissionId}, next_check_at = clock_timestamp(),`,
  sql`status = 'held' AND lease_version = 0 ${uncancelled}
    AND EXISTS (
      SELECT FROM gateway.platform_ai_channels
      WHERE channel_id = ${route.channelId} AND revision = ${route.revision} AND enabled
      FOR SHARE
    )`)
}

/** Claim a scheduled check by id. An expired submission lease never grants permission to resend. */
export function claimDue(db: Connection, ref: CallRef, ttlMs: number) {
  return claim(db, ref, ttlMs, sql.empty(), sql`
    next_check_at <= clock_timestamp()
    AND status IN ('held', 'submitting', 'streaming', 'running', 'transferring', 'reconciling')`)
}

/** The channel scheduler supplies a slot within its configured capacity. Reuse keeps the version monotonic. */
export async function claimProvider(db: Connection, channelId: string, slot: bigint, holderId: string,
  ttlMs: number): Promise<ProviderLease | null> {
  const until = deadline(ttlMs)
  const [row] = await db.execute<{ id: string; version: string }>(sql`
    INSERT INTO gateway.model_provider_leases AS current (id, channel_id, slot, holder_id, lease_version, lease_until)
    VALUES (${uuidv7()}, ${channelId}, ${slot}, ${holderId}, 1, ${until})
    ON CONFLICT (channel_id, slot) DO UPDATE
    SET holder_id = excluded.holder_id, lease_version = current.lease_version + 1,
        lease_until = ${until}, updated_at = clock_timestamp()
    WHERE current.lease_until <= clock_timestamp()
    RETURNING id, lease_version::text AS version`)
  return row ? { kind: 'provider', id: row.id, holderId, version: BigInt(row.version) } : null
}

// Check wall time after taking the row lock, even when a transaction started before expiry.
async function updateLive(db: Connection, lease: Lease, changes: SQL, condition = sql`true`) {
  const target = table(lease.kind)
  const holder = lease.kind === 'provider' ? sql`AND holder_id = ${lease.holderId}` : sql.empty()
  const rows = await db.execute(sql`
    WITH locked AS MATERIALIZED (
      SELECT id, lease_until FROM ${target}
      WHERE id = ${lease.id} AND lease_version = ${lease.version} ${holder} AND ${condition} FOR UPDATE
    )
    UPDATE ${target} SET ${changes}, updated_at = clock_timestamp()
    WHERE id IN (SELECT id FROM locked WHERE lease_until > clock_timestamp())
    RETURNING id`)
  return rows.length === 1
}

/** False means the caller must stop writing. A shorter renewal cannot reduce the existing term. */
export function renewLease(db: Connection, lease: Lease, ttlMs: number) {
  return updateLive(db, lease, sql`lease_until = greatest(lease_until, ${deadline(ttlMs)})`)
}

/** Release without deleting the version counter. */
export function releaseProvider(db: Connection, lease: ProviderLease) {
  return updateLive(db, lease, sql`lease_until = clock_timestamp()`)
}

/** Yield the current lease until the next poll, keeping the original submission identity. */
export function reschedule(db: Connection, lease: WorkLease, nextCheck: Date) {
  return updateLive(db, lease, sql`lease_until = NULL, next_check_at = ${nextCheck.toISOString()}`)
}

type Completion =
  | { from: 'held' | 'submitting' | 'streaming' | 'running' | 'transferring' | 'reconciling'; to: 'failed' }
  | { from: 'held' | 'submitting' | 'running' | 'transferring' | 'reconciling'; to: 'cancelled' }
  | { from: 'submitting' | 'streaming' | 'reconciling'; to: 'interrupted' }
  | { from: 'streaming' | 'transferring' | 'reconciling'; to: 'succeeded' }

/** Win the terminal update before calling settle/release in the same transaction. A loser must skip billing. */
export function finishWork(tx: Transaction, lease: WorkLease, change: Completion) {
  return updateLive(tx, lease, sql`
    status = ${change.to}, settled_at = clock_timestamp(), lease_until = NULL, next_check_at = NULL`,
  sql`status = ${change.from}`)
}
