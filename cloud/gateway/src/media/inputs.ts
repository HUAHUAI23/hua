import { createHash } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import { GatewayClientDisconnectedError, GatewayHttpError } from '../admission/errors.ts'
import type { AdmittedMediaInput, AdmittedMediaTaskInput, MediaInput } from '../app.ts'
import type { GatewayTransaction } from '../billing/reserve.ts'
import { matchesMime, type InputMime } from './content-type.ts'
import type { TemporaryStorage } from './storage.ts'

/** Operator limits on the inputs of one media model. */
export type InputLimits = {
  /** Largest accepted file. Verification holds one file per request in memory. */
  readonly maxBytes: number
  /** Largest number of slots one client_task_id can reserve. */
  readonly maxInputs: number
  readonly mimes: readonly InputMime[]
}

/** A verified input. Only the private copy is readable by an admitted provider caller. */
export interface VerifiedInput {
  readonly mime: string
  readonly dataUrl: () => Promise<string>
  readonly signedUrl: (ttlSeconds: number) => Promise<string>
}

export interface MediaInputServices {
  readonly db: CloudDatabase
  readonly storage: TemporaryStorage
  /** Return undefined for a model that takes no inputs. */
  readonly limits: (kind: 'image' | 'video', model: string) => InputLimits | undefined
  /** Lifetime of an upload URL and of an input no task has used, counted from the latest signing. */
  readonly ttlSeconds: number
  /** Retry-After sent while object storage does not respond. */
  readonly unavailableRetryAfterSeconds: number
}

/** Longest lifetime a SigV4 URL can have. */
const MAX_TTL_SECONDS = 604_800
/** Keeps the slot within the size PostgreSQL can index. */
const MAX_SLOT_LENGTH = 128

type Slot = { id: string; same: boolean; bound: boolean }
type Row = {
  id: string
  object_key: string
  mime: string
  sha256: string
  bytes: string
  matches: boolean
  verified: boolean
  expired: boolean
}

function invalid(message: string) {
  return new GatewayHttpError('HUA_GW_INVALID_REQUEST', message)
}

/**
 * Key of one temporary input object.
 * @param accountId - Owner.
 * @param clientTaskId - Task key of the owner.
 * @param purpose - `upload` is writable by the client URL, `input` holds the verified copy.
 * @param id - Temporary object record.
 * @returns Object key in the temporary bucket.
 */
export function temporaryObjectKey(accountId: string, clientTaskId: string, purpose: 'input' | 'upload', id: string) {
  return `gateway/${accountId}/${clientTaskId}/${purpose}/${id}`
}

/** Load the referenced inputs of this account and task key. Any unusable reference rejects the whole request. */
async function usableInputs(db: Pick<CloudDatabase, 'execute'>, { client, request }: AdmittedMediaTaskInput, lock = sql.empty()) {
  const { client_task_id: key, kind, model, inputs } = request
  const rows = await db.execute<Row>(sql`
    SELECT id, object_key, mime, sha256, bytes::text, kind = ${kind} AND model_key = ${model} AS matches,
      verified_at IS NOT NULL AS verified, deleted_at IS NOT NULL OR expires_at <= clock_timestamp() AS expired
    FROM gateway.gateway_temp_objects
    WHERE account_id = ${client.accountId} AND client_task_id = ${key} AND purpose = 'input' AND id IN ${inputs}
    ORDER BY id ${lock}`)
  // Missing, foreign and repeated references are indistinguishable to the caller.
  if (rows.length !== inputs.length || rows.some(row => !row.matches)) throw invalid('Invalid media input reference')
  if (rows.some(row => row.expired)) throw new GatewayHttpError('HUA_GW_EXPIRED', 'A media input has expired')
  return rows
}

/**
 * Temporary media inputs. Clients upload to an `upload` key. Verification copies the checked bytes to the
 * `input` key stored in `object_key`, which no client URL can write, so a later upload never changes a
 * verified input. Cleanup must remove both objects.
 */
export class GatewayMediaInputs {
  constructor(private readonly services: MediaInputServices) {
    const { ttlSeconds } = services
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MAX_TTL_SECONDS) {
      throw new RangeError(`ttlSeconds must be a whole number between 1 and ${MAX_TTL_SECONDS}`)
    }
  }

  /**
   * Reserve an upload slot, or renew it for the same content. Freezes no credits.
   * @param input - Authorized upload request.
   * @returns The stable input ID and a new upload URL.
   */
  async prepare(input: AdmittedMediaInput): Promise<MediaInput> {
    const { client: { accountId }, request } = input
    const { client_task_id: key, kind, model, slot, mime, sha256 } = request
    const limits = this.services.limits(kind, model)
    if (!limits) throw invalid('The model takes no media inputs')
    if (!limits.mimes.some(allowed => allowed === mime)) throw invalid('The model does not accept this media type')
    if (slot.length > MAX_SLOT_LENGTH) throw invalid('The input slot name is too long')
    if (BigInt(request.bytes) > BigInt(limits.maxBytes)) {
      throw new GatewayHttpError('HUA_GW_INPUT_TOO_LARGE', 'The media input exceeds the size limit of the model')
    }
    const expiry = sql`clock_timestamp() + ${this.services.ttlSeconds} * interval '1 second'`
    const reserved = await this.services.db.transaction(async tx => {
      // Serialize one task key so concurrent slots cannot exceed the count limit.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`media-inputs/${accountId}/${key}`}, 0))`)
      const [existing] = await tx.execute<Slot>(sql`
        SELECT id, task_id IS NOT NULL AS bound, (kind, model_key, mime, sha256, bytes)
          IS NOT DISTINCT FROM (${kind}, ${model}, ${mime}, ${sha256}, ${request.bytes}::bigint) AS same
        FROM gateway.gateway_temp_objects
        WHERE account_id = ${accountId} AND client_task_id = ${key} AND purpose = 'input' AND slot = ${slot}
        FOR UPDATE`)
      if (existing) {
        if (existing.bound) throw new GatewayHttpError('HUA_GW_KEY_CONFLICT', 'The input already belongs to a media task')
        if (!existing.same) throw new GatewayHttpError('HUA_GW_KEY_CONFLICT', 'The input slot was reserved for different content')
        // Cleanup may already have removed the objects of an expired input, so it needs a new upload.
        const [row] = await tx.execute<{ id: string; expires_at: string }>(sql`
          UPDATE gateway.gateway_temp_objects SET expires_at = ${expiry}, deleted_at = NULL, updated_at = clock_timestamp(),
            verified_at = CASE WHEN deleted_at IS NULL AND expires_at > clock_timestamp() THEN verified_at END
          WHERE id = ${existing.id} RETURNING id, expires_at`)
        return row
      }
      const id = uuidv7()
      const [row] = await tx.execute<{ id: string; expires_at: string }>(sql`
        INSERT INTO gateway.gateway_temp_objects
          (id, account_id, client_task_id, purpose, slot, object_key, kind, model_key, mime, sha256, bytes, expires_at)
        SELECT ${id}, ${accountId}, ${key}, 'input', ${slot}, ${temporaryObjectKey(accountId, key, 'input', id)},
          ${kind}, ${model}, ${mime}, ${sha256}, ${request.bytes}::bigint, ${expiry}
        WHERE (SELECT count(*) FROM gateway.gateway_temp_objects
          WHERE account_id = ${accountId} AND client_task_id = ${key} AND purpose = 'input') < ${limits.maxInputs}
        RETURNING id, expires_at`)
      if (!row) throw invalid('The media task has too many inputs')
      return row
    })
    if (!reserved) throw new Error('The locked input disappeared')
    const url = await this.services.storage.signUpload({
      key: temporaryObjectKey(accountId, key, 'upload', reserved.id), mime, sha256, bytes: Number(request.bytes),
      ttlSeconds: this.services.ttlSeconds,
    })
    return { input_id: reserved.id, put_url: url, expires_at: new Date(reserved.expires_at).toISOString() }
  }

  /**
   * Check size, digest and type of the uploaded inputs. Call before opening the reservation transaction,
   * because it reads object storage. Inputs verified earlier are not read again.
   * @param input - Authorized task request.
   * @returns Private input readers keyed by upload ID. Resolve them only after the task binds its inputs.
   */
  async verify(input: AdmittedMediaTaskInput): Promise<ReadonlyMap<string, VerifiedInput>> {
    const { client: { accountId }, request, signal } = input
    const readers = new Map<string, VerifiedInput>()
    if (request.inputs.length === 0) return readers
    for (const row of await usableInputs(this.services.db, input)) {
      readers.set(row.id, {
        mime: row.mime,
        signedUrl: ttlSeconds => this.services.storage.signDownload(row.object_key, ttlSeconds),
        dataUrl: async () => {
          const bytes = await this.services.storage.read(row.object_key, Number(row.bytes) + 1)
          if (!bytes || bytes.length !== Number(row.bytes) || createHash('sha256').update(bytes).digest('hex') !== row.sha256) {
            throw new Error('Verified media is unavailable')
          }
          return `data:${row.mime};base64,${Buffer.from(bytes).toString('base64')}`
        },
      })
      if (row.verified) continue
      if (signal.aborted) throw new GatewayClientDisconnectedError()
      const size = Number(row.bytes)
      const upload = temporaryObjectKey(accountId, request.client_task_id, 'upload', row.id)
      const bytes = await this.stored(this.services.storage.read(upload, size + 1))
      if (!bytes) throw invalid('A media input has not been uploaded')
      if (bytes.byteLength !== size || createHash('sha256').update(bytes).digest('hex') !== row.sha256
        || !matchesMime(bytes, row.mime)) {
        throw invalid('An uploaded media input does not match its declared size, digest or type')
      }
      await this.stored(this.services.storage.write(row.object_key, bytes, row.mime))
      await this.services.db.execute(sql`
        UPDATE gateway.gateway_temp_objects SET verified_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE id = ${row.id} AND verified_at IS NULL AND deleted_at IS NULL AND expires_at > clock_timestamp()`)
    }
    return readers
  }

  /**
   * Bind verified inputs to a new task in the reservation transaction. A bound input stops expiring.
   * The transaction that ends the task sets its cleanup time.
   * @param tx - Transaction that inserted the task.
   * @param input - Authorized task request.
   * @param taskId - Inserted task.
   */
  readonly bind = async (tx: GatewayTransaction, input: AdmittedMediaTaskInput, taskId: string): Promise<void> => {
    const rows = await usableInputs(tx, input, sql`FOR UPDATE`)
    if (rows.some(row => !row.verified)) throw invalid('A media input has not been verified')
    await tx.execute(sql`
      UPDATE gateway.gateway_temp_objects SET task_id = ${taskId}, expires_at = 'infinity', updated_at = clock_timestamp()
      WHERE id IN ${rows.map(row => row.id)}`)
  }

  /** Nothing is accepted or frozen yet, so a storage failure is safe to retry with the original key. */
  private async stored<T>(operation: Promise<T>): Promise<T> {
    try {
      return await operation
    } catch {
      throw new GatewayHttpError('HUA_GW_ADMISSION_UNAVAILABLE', 'Temporary media storage is unavailable', {
        retryable: true, retryAfterSeconds: this.services.unavailableRetryAfterSeconds,
      })
    }
  }
}
