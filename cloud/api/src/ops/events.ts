import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { domainEvent, type DomainEvent } from '../contracts/platform.ts'
import type { CloudDatabase } from '../db/client.ts'
import type { OpsTransaction } from './commands.ts'

function parseEvent(input: unknown) {
  const event = domainEvent.parse(input)
  event.event_id = event.event_id.toLowerCase()
  return event
}

/** Insert in the source transaction. A reused ID must describe the same event. */
export async function enqueueEvent(tx: OpsTransaction, input: DomainEvent) {
  const event = parseEvent(input)
  const payload = JSON.stringify(event)
  const account = 'account_id' in event ? event.account_id : null
  const version = 'version' in event ? event.version : null
  const inserted = await tx.execute(sql`
    INSERT INTO ops.domain_events (event_id, account_id, version, payload)
    VALUES (${event.event_id}, ${account}, ${version}, ${payload}::jsonb)
    ON CONFLICT (event_id) DO NOTHING RETURNING event_id`)
  if (inserted.length) return
  const prior = await tx.execute(sql`
    SELECT event_id FROM ops.domain_events
    WHERE event_id = ${event.event_id} AND lower(payload->>'event_id') = event_id::text
      AND payload - 'event_id' = ${payload}::jsonb - 'event_id'`)
  if (!prior.length) throw new Error('Conflicting domain event')
}

export type Lease = { event_id: string; lease_token: string; attempts: number }

/** Claim one due event, including leases abandoned by another process. */
export async function claimEvent(db: CloudDatabase, leaseMs: number) {
  const [lease] = await db.execute<Lease>(sql`
    WITH due AS (
      SELECT event_id FROM ops.domain_events
      WHERE status = 'pending' AND retry_at <= now() AND (lease_until IS NULL OR lease_until <= now())
      ORDER BY retry_at, event_id LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE ops.domain_events AS e
    SET lease_token = ${uuidv7()}, lease_until = clock_timestamp() + ${leaseMs} * interval '1 millisecond',
        attempts = attempts + 1
    FROM due WHERE e.event_id = due.event_id
    RETURNING e.event_id, e.lease_token, e.attempts`)
  return lease
}

function current(lease: Lease) {
  return sql`event_id = ${lease.event_id} AND status = 'pending'
    AND lease_token = ${lease.lease_token} AND lease_until > clock_timestamp()`
}

export type Consumer = (tx: OpsTransaction, event: DomainEvent) => Promise<void>

/** Commit consumer writes with the acknowledgement. Lost leases cannot commit either. */
export async function deliverEvent(db: CloudDatabase, lease: Lease, consume: Consumer) {
  return db.transaction(async tx => {
    const [row] = await tx.execute<{ payload: unknown }>(sql`
      SELECT payload FROM ops.domain_events WHERE ${current(lease)} FOR UPDATE`)
    if (!row) return false
    const event = parseEvent(row.payload)
    if (event.event_id !== lease.event_id) throw new Error('Domain event ID mismatch')
    await consume(tx, event)
    const ack = await tx.execute(sql`
      UPDATE ops.domain_events SET status = 'delivered', lease_token = NULL, lease_until = NULL, last_error_code = NULL
      WHERE ${current(lease)} RETURNING event_id`)
    if (!ack.length) throw new Error('Event lease expired')
    return true
  })
}

/** Retry only after the failed transaction has rolled back. Never persist exception text. */
export async function failEvent(db: CloudDatabase, lease: Lease, retryMs: number, terminal: boolean) {
  const rows = await db.execute(sql`
    UPDATE ops.domain_events SET status = ${terminal ? 'failed' : 'pending'},
      lease_token = NULL, lease_until = NULL, last_error_code = 'HUA_EVENT_DELIVERY_FAILED',
      retry_at = clock_timestamp() + ${retryMs} * interval '1 millisecond'
    WHERE ${current(lease)} RETURNING event_id`)
  return rows.length > 0
}
