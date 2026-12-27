import { uuidv7 } from '@hua/ids'
import { sql, type SQL } from 'drizzle-orm'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import type { CallRef } from '../contracts/cloud-api.ts'

type Connection = Pick<CloudDatabase, 'execute'>
type Transaction = Parameters<Parameters<CloudDatabase['transaction']>[0]>[0]
type Dispatch = { channelId: string; revision: bigint; submissionId: string }

export type WorkLease = CallRef & { version: bigint }
export type ClaimedLease = WorkLease & { expiresAt: Date }
export type ProviderLease = { kind: 'provider'; id: string; holderId: string; version: bigint }
type Lease = WorkLease | ProviderLease

/** Table holding the record or slot a lease protects. */
export function table(kind: Lease['kind']) {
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

function uncancelled(ref: CallRef) {
  return ref.kind === 'media' ? sql`AND cancel_requested_at IS NULL` : sql.empty()
}

/** Holds a share lock so a concurrent rotation or disable cannot slip past the binding. */
function routeEnabled({ channelId, revision }: Dispatch) {
  return sql`EXISTS (
    SELECT FROM gateway.platform_ai_channels
    WHERE channel_id = ${channelId} AND revision = ${revision} AND enabled
    FOR SHARE
  )`
}

/** Only the first sender can bind the route. Recovery must inspect the existing receipt. */
export function beginSubmission(db: Connection, ref: CallRef, route: Dispatch, ttlMs: number) {
  return claim(db, ref, ttlMs, sql`
    status = 'submitting', channel_id = ${route.channelId}, channel_revision = ${route.revision},
    submission_id = ${route.submissionId}, next_check_at = clock_timestamp(),`,
  sql`status = 'held' AND lease_version = 0 ${uncancelled(ref)} AND ${routeEnabled(route)}`)
}

/** True while no sender has bound the record. */
export async function isUnsent(db: Connection, ref: CallRef) {
  const rows = await db.execute(sql`
    SELECT id FROM ${table(ref.kind)} WHERE id = ${ref.id} AND status = 'held' AND lease_version = 0`)
  return rows.length === 1
}

/**
 * Move a live submission to another route under the same hold. The caller must have confirmed that
 * the provider did not accept `previousId`. A recovered lease or a stored receipt never matches.
 */
export async function rebindSubmission(db: Connection, lease: WorkLease, previousId: string, route: Dispatch,
  ttlMs: number): Promise<WorkLease | null> {
  const receipt = lease.kind === 'llm' ? sql`provider_request_id` : sql`provider_task_id`
  const moved = await updateLive(db, lease, sql`
    channel_id = ${route.channelId}, channel_revision = ${route.revision}, submission_id = ${route.submissionId},
    lease_until = greatest(lease_until, ${deadline(ttlMs)})`,
  sql`status = 'submitting' AND submission_id = ${previousId} AND ${receipt} IS NULL
    ${uncancelled(lease)} AND ${routeEnabled(route)}`)
  return moved ? lease : null
}

/** Record the first output. The provider has accepted the call, so it can no longer move to another channel. */
export function beginStreaming(db: Connection, lease: WorkLease, requestId: string | null, latencyMs: number) {
  return updateLive(db, lease, sql`
    status = 'streaming', provider_request_id = ${requestId}, latency_ms = ${latencyMs}`, sql`status = 'submitting'`)
}

/** Claim a scheduled check by id. An expired submission lease never grants permission to resend. */
export function claimDue(db: Connection, ref: CallRef, ttlMs: number) {
  return claim(db, ref, ttlMs, sql.empty(), sql`
    next_check_at <= clock_timestamp()
    AND status IN ('held', 'submitting', 'streaming', 'running', 'transferring', 'reconciling')`)
}

/**
 * Claim up to `limit` due active records without waiting on rows locked by another worker instance.
 * @param db - Gateway database connection.
 * @param kind - Record table selector (`llm` or `media`).
 * @param ttlMs - New lease duration in positive integer milliseconds.
 * @param limit - Maximum number of rows to claim in one batch.
 * @returns Newly claimed work leases with incremented `version` and fresh `expiresAt`.
 */
export async function claimDueBatch(
  db: Connection,
  kind: CallRef['kind'],
  ttlMs: number,
  limit: number,
): Promise<ClaimedLease[]> {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError('Batch size must be a positive integer')
  const until = deadline(ttlMs)
  const target = table(kind)
  const rows = await db.execute<{ id: string; version: string; expires_at: Date | string }>(sql`
    WITH locked AS MATERIALIZED (
      SELECT id FROM ${target}
      WHERE status IN ('held', 'submitting', 'streaming', 'running', 'transferring', 'reconciling')
        AND next_check_at <= clock_timestamp()
        AND (lease_until IS NULL OR lease_until <= clock_timestamp())
      ORDER BY next_check_at, id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE ${target} AS t
    SET lease_version = t.lease_version + 1, lease_until = ${until}, updated_at = clock_timestamp()
    FROM locked
    WHERE t.id = locked.id
    RETURNING t.id, t.lease_version::text AS version, t.lease_until AS expires_at`)
  return rows.map(row => ({ kind, id: row.id, version: BigInt(row.version), expiresAt: new Date(row.expires_at) }))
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

/** Take any free slot below the capacity, or null when the channel is full. */
export async function claimFreeProvider(db: Connection, channelId: string, capacity: number, holderId: string, ttlMs: number) {
  // Random order keeps concurrent claimers from racing for the same slot.
  const free = await db.execute<{ slot: string }>(sql`
    SELECT s.slot::text FROM generate_series(0, ${capacity}::bigint - 1) AS s (slot)
    WHERE NOT EXISTS (
      SELECT FROM gateway.model_provider_leases l
      WHERE l.channel_id = ${channelId} AND l.slot = s.slot AND l.lease_until > clock_timestamp()
    ) ORDER BY random()`)
  for (const { slot } of free) {
    const lease = await claimProvider(db, channelId, BigInt(slot), holderId, ttlMs)
    if (lease) return lease
  }
  return null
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

/**
 * Yield a media work lease until `nextCheck`, waking immediately when an unseen cancellation request arrived mid-poll.
 * @param db - Gateway database connection.
 * @param lease - Live media work lease.
 * @param nextCheck - Next scheduled poll timestamp when no unseen cancellation arrived.
 * @param sawCancel - Whether `cancel_requested_at` was already observed at the start of this pass.
 * @param running - A fresh poll confirmed the task is queued or running again.
 * @returns True when this lease still owned the active record and yielded it.
 */
export function rescheduleMedia(db: Connection, lease: WorkLease, nextCheck: Date, sawCancel = false, running = false) {
  if (lease.kind !== 'media') throw new TypeError('Expected a media task')
  const due = sawCancel
    ? sql`${nextCheck.toISOString()}::timestamptz`
    : sql`CASE WHEN cancel_requested_at IS NOT NULL THEN clock_timestamp() ELSE ${nextCheck.toISOString()}::timestamptz END`
  const status = running ? sql`status = 'running',` : sql.empty()
  return updateLive(db, lease, sql`${status} lease_until = NULL, next_check_at = ${due}`)
}

/**
 * Transition a polled media task into `transferring` while keeping its live lease for output verification and settlement.
 * @param db - Gateway database connection.
 * @param lease - Live media work lease.
 * @returns True when this lease still owns the record and entered (or re-entered) `transferring`.
 */
export function beginMediaTransfer(db: Connection, lease: WorkLease) {
  if (lease.kind !== 'media') throw new TypeError('Expected a media task')
  return updateLive(db, lease, sql`status = 'transferring'`, sql`status IN ('running', 'reconciling', 'transferring')`)
}

export type Completion =
  | { from: 'held' | 'submitting' | 'streaming' | 'running' | 'transferring' | 'reconciling'; to: 'failed' }
  | { from: 'held' | 'submitting' | 'running' | 'transferring' | 'reconciling'; to: 'cancelled' }
  | { from: 'held' | 'submitting' | 'streaming' | 'reconciling'; to: 'interrupted' }
  | { from: 'streaming' | 'transferring' | 'reconciling'; to: 'succeeded' }

/** Terminal fields shared by leased work, unsent calls and unverified outcomes. */
export function terminal(status: Completion['to']) {
  return sql`status = ${status}, settled_at = clock_timestamp(), lease_until = NULL, next_check_at = NULL`
}

/** Win the terminal update before calling settle/release in the same transaction. A loser must skip billing. */
export function finishWork(tx: Transaction, lease: WorkLease, change: Completion) {
  return updateLive(tx, lease, terminal(change.to), sql`status = ${change.from}`)
}

/** Terminal update for a record no sender or worker has claimed. It competes with `beginSubmission`. */
export async function finishUnsent(tx: Transaction, ref: CallRef, to: Exclude<Completion['to'], 'succeeded'>) {
  const rows = await tx.execute(sql`
    UPDATE ${table(ref.kind)} SET ${terminal(to)}, updated_at = clock_timestamp()
    WHERE id = ${ref.id} AND status = 'held' AND lease_version = 0 RETURNING id`)
  return rows.length === 1
}

/** Mark a billing result that needs verification. The caller keeps the lease and must reschedule the next check. */
export function beginReconciliation(db: Connection, lease: WorkLease, from: Completion['from']) {
  return updateLive(db, lease, sql`status = 'reconciling'`, sql`status = ${from}`)
}

type MediaReceipt =
  | { status: 'running'; id: string; nextCheck: Date }
  | { status: 'reconciling' | 'transferring'; id: string | null }

/** Yield to polling or reconciliation atomically with the receipt. Synchronous transfer keeps its lease. */
export function recordMediaReceipt(db: Connection, lease: WorkLease, receipt: MediaReceipt) {
  if (lease.kind !== 'media') throw new TypeError('Expected a media task')
  const schedule = receipt.status === 'transferring' ? sql.empty()
    : sql`, lease_until = NULL, next_check_at = ${receipt.status === 'running'
      ? receipt.nextCheck.toISOString() : sql`clock_timestamp()`}`
  return updateLive(db, lease, sql`status = ${receipt.status}, provider_task_id = ${receipt.id} ${schedule}`,
    sql`status = 'submitting'`)
}
