/** Private media staging, crash recovery and time-limited delivery of settled tasks. */
import { setTimeout as delay } from 'node:timers/promises'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import type { GatewaySettlements } from '../billing/settle.ts'
import { beginReconciliation, rescheduleMedia, type WorkLease } from '../db/leases.ts'
import { isSpaceError, digest, downloadOutput, inspectOutput, InvalidOutput, type OutputSource } from './output.ts'
import type { TemporaryStorage } from './storage.ts'
import type { MediaPollServices } from './tasks.ts'

export interface DeliveryServices extends OutputSource {
  readonly db: CloudDatabase
  readonly settlements: Pick<GatewaySettlements, 'settle' | 'release'>
  readonly storage: Pick<TemporaryStorage, 'read' | 'write' | 'signDownload'>
  readonly concurrency: number
  readonly ttlSeconds: number
  readonly pollMs: number
}

// Bound allocation before loading the hold. Seedream 5.5 supports up to 100 layers.
const MAX_OUTPUTS = 100
type Manifest = { kind: 'image' | 'video'; synchronous: boolean; keys: string[]; image_limit: string | null }
type Stored = { object_key: string; mime: string; bytes: string; sha256: string }
type Download = Stored & { expires_at: string; deleted: boolean }

function owner(lease: WorkLease) {
  return sql`SELECT id, lease_until FROM gateway.gateway_tasks
    WHERE id = ${lease.id} AND lease_version = ${lease.version} AND status = 'transferring' FOR UPDATE`
}

/** Persist the promised order before any upload. Provider URLs never enter the database. */
async function manifest(db: CloudDatabase, lease: WorkLease, count: number) {
  const ids = Array.from({ length: count }, () => uuidv7())
  const [task] = await db.execute<Manifest>(sql`
    WITH locked AS MATERIALIZED (${owner(lease)})
    UPDATE gateway.gateway_tasks t SET output_object_keys =
      CASE WHEN cardinality(output_object_keys) > 0 THEN output_object_keys ELSE ARRAY(
        SELECT 'gateway/' || t.account_id || '/' || t.client_task_id || '/output/' || object_id
        FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) AS object_id
      ) END, updated_at = clock_timestamp()
    FROM billing.billing_holds h
    WHERE t.hold_id = h.id AND t.id IN (SELECT id FROM locked WHERE lease_until > clock_timestamp())
    RETURNING t.kind, t.provider_task_id IS NULL AS synchronous, to_json(t.output_object_keys) AS keys,
      h.request #>> '{limits,images}' AS image_limit`)
  return task
}

/** Pin each digest before writing, so even an expired in-flight writer can only write the same bytes. */
async function pin(
  db: CloudDatabase, lease: WorkLease, index: number, key: string, file: Awaited<ReturnType<typeof inspectOutput>>,
) {
  const rows = await db.execute(sql`
    WITH locked AS MATERIALIZED (${owner(lease)})
    INSERT INTO gateway.gateway_temp_objects AS o
      (id, account_id, client_task_id, task_id, purpose, slot, object_key, mime, sha256, bytes, expires_at)
    SELECT ${key.slice(key.lastIndexOf('/') + 1)}, account_id, client_task_id, id, 'output', ${String(index)},
      ${key}, ${file.mime}, ${file.sha256}, ${file.bytes}, 'infinity'
    FROM gateway.gateway_tasks WHERE id IN (SELECT id FROM locked WHERE lease_until > clock_timestamp())
    ON CONFLICT (object_key) DO UPDATE SET updated_at = clock_timestamp()
      WHERE o.sha256 = excluded.sha256 AND o.bytes = excluded.bytes AND o.mime = excluded.mime
    RETURNING id`)
  return rows.length === 1
}

/** Implements both submission and worker transfer hooks, plus the account-scoped lookup's signer. */
export class GatewayMediaDelivery {
  #active = 0
  readonly #waiting = new Set<() => void>()

  constructor(private readonly services: DeliveryServices) {
    const { maxBytes, timeoutMs, ttlSeconds, pollMs } = services
    if (![services.concurrency, maxBytes, timeoutMs, ttlSeconds, pollMs].every(n => Number.isSafeInteger(n) && n > 0)) {
      throw new RangeError('Expected positive media delivery limits')
    }
  }

  // Both callers keep renewing the lease until transfer returns, including time in this FIFO.
  async #acquire(signal: AbortSignal) {
    if (signal.aborted) return false
    if (this.#active < this.services.concurrency) {
      this.#active++
      return true
    }
    return new Promise<boolean>(resolve => {
      const admit = () => {
        signal.removeEventListener('abort', cancel)
        resolve(true)
      }
      const cancel = () => {
        this.#waiting.delete(admit)
        resolve(false)
      }
      this.#waiting.add(admit)
      signal.addEventListener('abort', cancel, { once: true })
    })
  }

  readonly transfer: MediaPollServices['transfer'] = async (lease, outputs, usage, signal = new AbortController().signal) => {
    const { db, settlements, storage, maxBytes, pollMs } = this.services
    if (lease.kind !== 'media') throw new TypeError('Expected a media lease')
    const retry = () => rescheduleMedia(db, lease, new Date(Date.now() + pollMs), true)
    if (!await this.#acquire(signal)) return
    try {
      signal.throwIfAborted()
      if (outputs.length > MAX_OUTPUTS) throw new InvalidOutput()
      const task = await manifest(db, lease, outputs.length)
      if (!task) return
      const count = task.keys.length
      const limit = task.kind === 'video' ? 2 : Number(task.image_limit)
      if (!count || !Number.isSafeInteger(limit) || count > limit || (outputs.length && outputs.length !== count)) {
        throw new InvalidOutput()
      }
      const saved = await db.execute<Stored>(sql`
        SELECT object_key, mime, bytes::text, sha256 FROM gateway.gateway_temp_objects
        WHERE task_id = ${lease.id} AND object_key IN ${task.keys} AND purpose = 'output' AND deleted_at IS NULL`)
      let duration = 0
      for (const [index, key] of task.keys.entries()) {
        signal.throwIfAborted()
        const video = task.kind === 'video' && index === 0
        const previous = saved.find(row => row.object_key === key)
        if (previous && Number(previous.bytes) > maxBytes) throw new InvalidOutput()
        const copy = previous && await storage.read(key, Number(previous.bytes) + 1)
        const output = outputs[index]
        if (!copy && !output) throw new InvalidOutput()
        const bytes = copy ? Buffer.from(copy.buffer, copy.byteOffset, copy.byteLength)
          : await downloadOutput(this.services, output!, signal)
        let file
        for (;;) {
          try {
            file = await inspectOutput(bytes, video, signal, this.services.timeoutMs, output)
            break
          } catch (error) {
            // A synchronous response has no receipt to poll. Keep its bytes under the same lease.
            if (!task.synchronous || !isSpaceError(error)) throw error
            await delay(pollMs, undefined, { signal })
          }
        }
        if (previous && (previous.sha256 !== file.sha256 || Number(previous.bytes) !== file.bytes)) throw new InvalidOutput()
        if (video) {
          duration = file.milliseconds!
          // A staged video was already matched to its receipt before pinning the digest.
          if (outputs.length && Math.round((usage?.durationSeconds ?? 0) * 1000) !== duration) {
            if (await beginReconciliation(db, lease, 'transferring')) await retry()
            return
          }
        }
        if (copy) continue
        signal.throwIfAborted()
        if (!await pin(db, lease, index, key, file)) return
        await storage.write(key, bytes, file.mime)
        const stored = await storage.read(key, file.bytes + 1)
        if (!stored) throw new Error('Output not yet readable')
        if (stored.byteLength !== file.bytes || digest(stored) !== file.sha256) throw new InvalidOutput()
      }

      signal.throwIfAborted()
      const verified = await db.execute(sql`
        WITH locked AS MATERIALIZED (${owner(lease)})
        UPDATE gateway.gateway_temp_objects SET verified_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE task_id IN (SELECT id FROM locked WHERE lease_until > clock_timestamp())
          AND object_key IN ${task.keys} AND purpose = 'output' AND deleted_at IS NULL RETURNING id`)
      if (verified.length !== count) return
      const result = await settlements.settle(lease, { from: 'transferring', to: 'succeeded' },
        task.kind === 'image' ? { images: BigInt(count) } : { milliseconds: BigInt(duration) })
      if (result.outcome === 'reconciling') await retry()
    } catch (error) {
      if (signal.aborted) return
      if (!(error instanceof InvalidOutput)) throw error
      const result = await settlements.release(lease, {
        from: 'transferring', to: 'failed', errorCode: 'HUA_GW_DELIVERY_FAILED',
      })
      if (result.outcome === 'reconciling') await retry()
    } finally {
      const next = this.#waiting.values().next().value
      if (next) {
        this.#waiting.delete(next)
        next()
      } else {
        this.#active--
      }
    }
  }

  /** Called only after the account filter. Signing cannot extend the committed retention window. */
  readonly delivered: MediaPollServices['delivered'] = async id => {
    const { db, storage, ttlSeconds } = this.services
    const rows = await db.execute<Download>(sql`
      SELECT o.object_key, o.mime, o.bytes::text, o.sha256, o.expires_at, o.deleted_at IS NOT NULL AS deleted
      FROM gateway.gateway_tasks t JOIN gateway.gateway_temp_objects o ON o.task_id = t.id AND o.account_id = t.account_id
      WHERE t.id = ${id} AND t.status = 'succeeded' AND o.purpose = 'output' AND o.verified_at IS NOT NULL
        AND o.object_key = ANY(t.output_object_keys)
      ORDER BY array_position(t.output_object_keys, o.object_key)`)
    return Promise.all(rows.map(async row => {
      const expiry = new Date(row.expires_at)
      const ttl = Math.min(ttlSeconds, Math.floor((expiry.getTime() - Date.now()) / 1000))
      return {
        mime: row.mime, bytes: row.bytes, sha256: row.sha256, expires_at: expiry.toISOString(),
        ...(!row.deleted && ttl > 0 && { download_url: await storage.signDownload(row.object_key, ttl) }),
      }
    }))
  }
}
