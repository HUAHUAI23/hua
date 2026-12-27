/**
 * Retention of gateway data. Expired temporary objects leave the bucket before their rows are marked deleted,
 * and call metadata is purged after its retention period. Runs in `cloud/worker`, on any number of instances.
 */
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../api/src/db/client.ts'
import { temporaryUploadKey } from './media/inputs.ts'
import type { TemporaryStorage } from './media/storage.ts'

/** Retention of call and task metadata. Accounting entries belong to CLD-API and are not touched. */
export const METADATA_RETENTION = '18 months'

/** Timing of one cleanup process. */
export type CleanupLimits = {
  /** Pause after a pass that left no full batch behind. */
  readonly intervalMs: number
  /** Wait before a failed removal is tried again. */
  readonly retryMs: number
  /**
   * Wait after an object is due. A request that started before the expiry may still write it,
   * so this must exceed two storage timeouts.
   */
  readonly graceMs: number
  /** Time past due after which each further failure alerts an operator. */
  readonly alertAfterMs: number
  /** Largest number of objects, and of records of each kind, handled in one pass. */
  readonly batchSize: number
}

export interface CleanupServices {
  readonly db: CloudDatabase
  /** Undefined where no temporary bucket is configured. Objects and the records that track them then stay. */
  readonly storage: Pick<TemporaryStorage, 'remove'> | undefined
  /** Report an object that is long overdue. Must not reject. */
  readonly alert: (objectId: string, accountId: string) => Promise<void>
  readonly limits: CleanupLimits
  readonly clock?: () => Date
}

type Due = {
  id: string
  account_id: string
  client_task_id: string
  purpose: 'input' | 'output'
  object_key: string
  overdue: boolean
}

/** Removes expired gateway data. A database failure rejects, and a later pass repeats the work. */
export class GatewayCleanup {
  private readonly clock: () => Date
  private nextPassAt = 0

  constructor(private readonly services: CleanupServices) {
    for (const [name, value] of Object.entries(services.limits)) {
      if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive safe integer`)
    }
    this.clock = services.clock ?? (() => new Date())
  }

  /**
   * Run one pass unless the last one started less than `intervalMs` ago and left no full batch.
   * A failed pass also waits out the interval.
   * @param signal - Ends the pass after the removal in progress.
   * @returns Number of removed objects and records when more work may be waiting, otherwise zero.
   */
  async advance(signal?: AbortSignal): Promise<number> {
    const now = this.clock().getTime()
    if (now < this.nextPassAt) return 0
    const { batchSize, intervalMs } = this.services.limits
    this.nextPassAt = now + intervalMs
    const objects = await this.removeObjects(signal)
    if (signal?.aborted) return 0
    const records = await this.purgeRecords()
    if (objects < batchSize && records < batchSize) return 0
    this.nextPassAt = 0
    return objects + records
  }

  /**
   * Delete due objects: inputs and outputs past `expires_at`, and outputs of failed or cancelled tasks.
   * Each row stays locked during its removal, so a renewal of the same upload slot waits for the outcome.
   * @param signal - Stops before the next record.
   * @returns Number of records marked deleted.
   */
  async removeObjects(signal?: AbortSignal): Promise<number> {
    const { db, storage, alert, limits } = this.services
    if (!storage) return 0
    const now = this.clock().getTime()
    const at = new Date(now).toISOString()
    const before = (ms: number) => new Date(now - ms).toISOString()
    // least() ignores the null that stands for a task without an early end.
    const due = sql`least(o.expires_at, CASE WHEN t.status IN ('failed', 'cancelled') THEN t.updated_at END)`
    let removed = 0
    for (let handled = 0; handled < limits.batchSize && !signal?.aborted; handled++) {
      const outcome = await db.transaction(async tx => {
        const [row] = await tx.execute<Due>(sql`
          SELECT o.id, o.account_id, o.client_task_id, o.purpose, o.object_key,
            ${due} <= ${before(limits.alertAfterMs)}::timestamptz AS overdue
          FROM gateway.gateway_temp_objects o
          LEFT JOIN gateway.gateway_tasks t ON o.purpose = 'output' AND t.id = o.task_id
          WHERE o.deleted_at IS NULL AND ${due} <= ${before(limits.graceMs)}::timestamptz
            AND o.updated_at <= ${before(limits.retryMs)}::timestamptz
          ORDER BY o.updated_at, o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED`)
        if (!row) return undefined
        const keys = [row.object_key]
        if (row.purpose === 'input') keys.push(temporaryUploadKey(row.account_id, row.client_task_id, row.object_key))
        let gone = true
        try {
          await Promise.all(keys.map(key => storage.remove(key)))
        } catch {
          // The error may quote the object key or a signed request.
          gone = false
        }
        await tx.execute(sql`
          UPDATE gateway.gateway_temp_objects
          SET deleted_at = ${gone ? at : null}::timestamptz, updated_at = ${at}::timestamptz WHERE id = ${row.id}`)
        return { row, gone }
      })
      if (!outcome) break
      if (outcome.gone) {
        removed++
        continue
      }
      console.error('Gateway temporary object removal failed', { objectId: outcome.row.id })
      if (outcome.row.overdue) await alert(outcome.row.id, outcome.row.account_id)
    }
    return removed
  }

  /**
   * Delete ended calls and tasks created before the retention period, with their temporary object records.
   * A task whose objects are not confirmed deleted is kept.
   * @returns Number of deleted records.
   */
  async purgeRecords(): Promise<number> {
    const { db, limits: { batchSize } } = this.services
    const cutoff = sql`${this.clock().toISOString()}::timestamptz - ${METADATA_RETENTION}::interval`
    const calls = await db.execute(sql`
      DELETE FROM gateway.gateway_llm_calls WHERE id IN (
        SELECT id FROM gateway.gateway_llm_calls
        WHERE status IN ('succeeded', 'interrupted', 'failed') AND created_at <= ${cutoff}
        LIMIT ${batchSize} FOR UPDATE SKIP LOCKED)
      RETURNING id`)
    // The foreign key is checked at the end of the statement, after both deletes.
    const tasks = await db.execute(sql`
      WITH expired AS (
        SELECT t.id, t.account_id, t.client_task_id FROM gateway.gateway_tasks t
        WHERE t.status IN ('succeeded', 'failed', 'cancelled') AND t.created_at <= ${cutoff}
          AND NOT EXISTS (SELECT FROM gateway.gateway_temp_objects o
            WHERE o.account_id = t.account_id AND o.client_task_id = t.client_task_id AND o.deleted_at IS NULL)
        LIMIT ${batchSize} FOR UPDATE SKIP LOCKED
      ), objects AS (
        DELETE FROM gateway.gateway_temp_objects o USING expired e
        WHERE o.account_id = e.account_id AND o.client_task_id = e.client_task_id AND o.deleted_at IS NOT NULL
      )
      DELETE FROM gateway.gateway_tasks t USING expired e WHERE t.id = e.id
      RETURNING t.id`)
    // Upload reservations that never became a task.
    const reservations = await db.execute(sql`
      DELETE FROM gateway.gateway_temp_objects WHERE id IN (
        SELECT id FROM gateway.gateway_temp_objects
        WHERE task_id IS NULL AND deleted_at IS NOT NULL AND created_at <= ${cutoff}
        LIMIT ${batchSize} FOR UPDATE SKIP LOCKED)
      RETURNING id`)
    return calls.length + tasks.length + reservations.length
  }
}
