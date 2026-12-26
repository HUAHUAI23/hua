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

type Slot = {
  id: string
  object_key: string
  expires_at: string
  same: boolean
  bound: boolean
  ended: boolean
  removed: boolean
}
type Reserved = { id: string; object_key: string; expires_at: string }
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
 * @param round - Upload round: the record ID at first, a new ID once the input has ended.
 * @returns Object key in the temporary bucket.
 */
export function temporaryObjectKey(accountId: string, clientTaskId: string, purpose: 'input' | 'upload', round: string) {
  return `gateway/${accountId}/${clientTaskId}/${purpose}/${round}`
}

/**
 * Key the upload URL of one round writes to.
 * @param accountId - Owner.
 * @param clientTaskId - Task key of the owner.
 * @param inputKey - `input` key of the same round.
 * @returns Object key in the temporary bucket.
 */
export function temporaryUploadKey(accountId: string, clientTaskId: string, inputKey: string) {
  return temporaryObjectKey(accountId, clientTaskId, 'upload', inputKey.slice(inputKey.lastIndexOf('/') + 1))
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
 * verified input. Cleanup must remove both objects. Renewing an ended input moves it to new keys, because
 * a DELETE of the old ones can still reach storage after its request has ended.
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
        SELECT id, object_key, expires_at::text, task_id IS NOT NULL AS bound, (kind, model_key, mime, sha256, bytes)
          IS NOT DISTINCT FROM (${kind}, ${model}, ${mime}, ${sha256}, ${request.bytes}::bigint) AS same,
          deleted_at IS NOT NULL OR expires_at <= clock_timestamp() AS ended, deleted_at IS NOT NULL AS removed
        FROM gateway.gateway_temp_objects
        WHERE account_id = ${accountId} AND client_task_id = ${key} AND purpose = 'input' AND slot = ${slot}
        FOR UPDATE`)
      if (existing) {
        if (existing.bound) throw new GatewayHttpError('HUA_GW_KEY_CONFLICT', 'The input already belongs to a media task')
        if (!existing.same) throw new GatewayHttpError('HUA_GW_KEY_CONFLICT', 'The input slot was reserved for different content')
        const objectKey = existing.ended ? temporaryObjectKey(accountId, key, 'input', uuidv7()) : existing.object_key
        const [row] = await tx.execute<Reserved>(sql`
          UPDATE gateway.gateway_temp_objects
          SET object_key = ${objectKey}, expires_at = ${expiry}, deleted_at = NULL, updated_at = clock_timestamp(),
            verified_at = ${existing.ended ? sql`NULL` : sql`verified_at`}
          WHERE id = ${existing.id} RETURNING id, object_key, expires_at`)
        // Unconfirmed objects keep a record until cleanup removes them. Without a kind, no task can use it.
        if (existing.ended && !existing.removed) {
          const retired = uuidv7()
          await tx.execute(sql`
            INSERT INTO gateway.gateway_temp_objects
              (id, account_id, client_task_id, purpose, slot, object_key, mime, sha256, bytes, expires_at)
            VALUES (${retired}, ${accountId}, ${key}, 'input', ${`retired/${retired}`}, ${existing.object_key},
              ${mime}, ${sha256}, ${request.bytes}::bigint, ${existing.expires_at}::timestamptz)`)
        }
        return row
      }
      const id = uuidv7()
      const [row] = await tx.execute<Reserved>(sql`
        INSERT INTO gateway.gateway_temp_objects
          (id, account_id, client_task_id, purpose, slot, object_key, kind, model_key, mime, sha256, bytes, expires_at)
        SELECT ${id}, ${accountId}, ${key}, 'input', ${slot}, ${temporaryObjectKey(accountId, key, 'input', id)},
          ${kind}, ${model}, ${mime}, ${sha256}, ${request.bytes}::bigint, ${expiry}
        WHERE (SELECT count(*) FROM gateway.gateway_temp_objects
          WHERE account_id = ${accountId} AND client_task_id = ${key} AND purpose = 'input' AND kind IS NOT NULL)
          < ${limits.maxInputs}
        RETURNING id, object_key, expires_at`)
      if (!row) throw invalid('The media task has too many inputs')
      return row
    })
    if (!reserved) throw new Error('The locked input disappeared')
    const url = await this.services.storage.signUpload({
      key: temporaryUploadKey(accountId, key, reserved.object_key), mime, sha256, bytes: Number(request.bytes),
      ttlSeconds: this.services.ttlSeconds,
    })
    return { input_id: reserved.id, put_url: url, expires_at: new Date(reserved.expires_at).toISOString() }
  }

  /**
   * Check size, digest and type of the uploaded inputs. Call before opening the reservation transaction,
   * because it reads object storage. Inputs verified earlier are not read again.
   * @param input - Authorized task request.
   * @returns Private input readers keyed by upload ID. Resolve them only after the task binds its inputs;
   * each reads the object key that the binding froze.
   */
  async verify(input: AdmittedMediaTaskInput): Promise<ReadonlyMap<string, VerifiedInput>> {
    const { client: { accountId }, request, signal } = input
    const readers = new Map<string, VerifiedInput>()
    if (request.inputs.length === 0) return readers
    for (const row of await usableInputs(this.services.db, input)) {
      readers.set(row.id, {
        mime: row.mime,
        signedUrl: async ttlSeconds => this.services.storage.signDownload(await this.boundKey(row.id), ttlSeconds),
        dataUrl: async () => {
          const bytes = await this.services.storage.read(await this.boundKey(row.id), Number(row.bytes) + 1)
          if (!bytes || bytes.length !== Number(row.bytes) || createHash('sha256').update(bytes).digest('hex') !== row.sha256) {
            throw new Error('Verified media is unavailable')
          }
          return `data:${row.mime};base64,${Buffer.from(bytes).toString('base64')}`
        },
      })
      if (row.verified) continue
      if (signal.aborted) throw new GatewayClientDisconnectedError()
      const size = Number(row.bytes)
      const upload = temporaryUploadKey(accountId, request.client_task_id, row.object_key)
      const bytes = await this.stored(this.services.storage.read(upload, size + 1))
      if (!bytes) throw invalid('A media input has not been uploaded')
      if (bytes.byteLength !== size || createHash('sha256').update(bytes).digest('hex') !== row.sha256
        || !matchesMime(bytes, row.mime)) {
        throw invalid('An uploaded media input does not match its declared size, digest or type')
      }
      await this.stored(this.services.storage.write(row.object_key, bytes, row.mime))
      await this.services.db.execute(sql`
        UPDATE gateway.gateway_temp_objects SET verified_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE id = ${row.id} AND object_key = ${row.object_key}
          AND verified_at IS NULL AND deleted_at IS NULL AND expires_at > clock_timestamp()`)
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

  /** Another request can renew an input between verify() and bind(), so the key verify() saw can be retired. */
  private async boundKey(id: string): Promise<string> {
    const [row] = await this.services.db.execute<{ object_key: string }>(sql`
      SELECT object_key FROM gateway.gateway_temp_objects WHERE id = ${id} AND task_id IS NOT NULL`)
    if (!row) throw new Error('Verified media is unavailable')
    return row.object_key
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
