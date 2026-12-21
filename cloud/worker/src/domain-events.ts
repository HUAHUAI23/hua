import type { CloudDatabase } from '../../api/src/db/client.ts'
import { claimEvent, deliverEvent, failEvent, type Consumer, type Lease } from '../../api/src/ops/events.ts'

interface DeliveryOptions {
  leaseMs: number
  retryMs: number
  maxAttempts: number
  consume: Consumer
  alert(eventId: string): Promise<void>
}

/** Each poll processes at most one event. External consumers must deduplicate by event_id. */
export function createEventWorker(db: CloudDatabase, options: DeliveryOptions) {
  const { leaseMs, retryMs, maxAttempts, consume, alert } = options
  for (const value of [leaseMs, retryMs, maxAttempts]) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error('Invalid event delivery configuration')
  }

  async function recordFailure(lease: Lease) {
    const terminal = lease.attempts >= maxAttempts
    if (!await failEvent(db, lease, retryMs, terminal)) return 'stale'
    if (!terminal) return 'retry'
    await alert(lease.event_id)
    return 'failed'
  }

  return async function poll() {
    const lease = await claimEvent(db, leaseMs)
    if (!lease) return 'idle'
    if (lease.attempts > maxAttempts) return recordFailure(lease)
    try {
      return await deliverEvent(db, lease, consume) ? 'delivered' : 'stale'
    } catch {
      // A failed acknowledgement may have committed. Only the current token can schedule a retry.
      return recordFailure(lease)
    }
  }
}
