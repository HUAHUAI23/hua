import { createHash } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { amount, idempotencyKey } from '../contracts/commerce.ts'
import type { CloudDatabase } from '../db/client.ts'

export type OpsTransaction = Parameters<Parameters<CloudDatabase['transaction']>[0]>[0]

type Conflict = 'HUA_ORDER_KEY_CONFLICT' | 'HUA_ORDER_PENDING' | 'HUA_ADMIN_KEY_CONFLICT' | 'HUA_ADMIN_VERSION_CONFLICT' | 'HUA_PRICING_CHANGED' | 'HUA_PRICING_CONFLICT'

export class OpsError extends Error {
  /** `field` names the rejected input. It reaches the response, so never put a value in it. */
  constructor(
    readonly code: Conflict | 'HUA_ENTITLEMENT_REQUIRED' | 'HUA_API_BAD_REQUEST' | 'HUA_CLIENT_NOT_FOUND' | 'HUA_ORDER_NOT_FOUND' | 'HUA_PAYMENT_NOT_FOUND' | 'HUA_PAYMENT_METHOD_CONFLICT' | 'HUA_PAYMENT_UNAVAILABLE' | 'HUA_PAYMENT_MISMATCH' | 'HUA_ENTITLEMENT_SIGNING_UNAVAILABLE' | 'HUA_CATALOG_UNAVAILABLE',
    readonly field?: string,
    options?: ErrorOptions,
  ) {
    super(code, options)
  }

  get status() {
    if (this.code === 'HUA_ENTITLEMENT_REQUIRED') return 403
    if (this.code === 'HUA_API_BAD_REQUEST') return 400
    if (this.code === 'HUA_CLIENT_NOT_FOUND' || this.code === 'HUA_ORDER_NOT_FOUND' || this.code === 'HUA_PAYMENT_NOT_FOUND') return 404
    return this.code === 'HUA_PAYMENT_UNAVAILABLE' || this.code === 'HUA_ENTITLEMENT_SIGNING_UNAVAILABLE'
      || this.code === 'HUA_CATALOG_UNAVAILABLE' ? 503 : 409
  }
}

/** Append an immutable version. Concurrent writers with the same predecessor contend on the unique index. */
export async function putSetting(tx: OpsTransaction, key: string, expected: string, value: object) {
  if (!amount.safeParse(expected).success) throw new OpsError('HUA_API_BAD_REQUEST')
  const next = BigInt(expected) + 1n
  if (next > 9223372036854775807n) throw new OpsError('HUA_ADMIN_VERSION_CONFLICT')
  const rows = await tx.execute(sql`
    INSERT INTO ops.platform_settings (id, setting_key, version, value)
    SELECT ${uuidv7()}, ${key}, ${String(next)}, ${JSON.stringify(value)}::jsonb
    WHERE (SELECT coalesce(max(version), 0) FROM ops.platform_settings WHERE setting_key = ${key}) = ${expected}
    ON CONFLICT DO NOTHING RETURNING id`)
  if (!rows.length) throw new OpsError('HUA_ADMIN_VERSION_CONFLICT')
  return { version: String(next) }
}

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

interface Command {
  subjectId: string
  operation: 'createOrder' | 'cancelOrder' | 'syncPayment' | 'publishCatalog' | 'publishClient'
  key: string | undefined
  /** Validated JSON, including any path parameters. */
  request: object
}

function commandKey(key: string | undefined) {
  const parsed = idempotencyKey.safeParse(key)
  if (!parsed.success) throw new OpsError('HUA_API_BAD_REQUEST')
  return digest(parsed.data)
}

/**
 * Whether the key already has a committed result, so work before the transaction can be skipped.
 * `executeOnce` still decides between replay and conflict.
 */
export async function hasResult(db: Pick<CloudDatabase, 'execute'>, command: Omit<Command, 'request'>) {
  const rows = await db.execute(sql`
    SELECT id FROM ops.idempotency_keys
    WHERE subject_id = ${command.subjectId} AND operation = ${command.operation} AND key_hash = ${commandKey(command.key)}`)
  return rows.length > 0
}

/** SHA-256 digests an order stores next to its business data. */
export interface CommandDigests {
  key: string
  request: string
}

/**
 * Reserve before business checks. Both kinds of order use createOrder.
 * Persist only the reference. The caller loads the object or returns its pending ID with 202.
 * Propagate failures to roll back the reservation along with the business writes.
 */
export async function executeOnce(tx: OpsTransaction, command: Command, execute: (digests: CommandDigests) => Promise<string>) {
  const { subjectId, operation, request } = command
  const keyHash = commandKey(command.key)
  const requestHash = digest(JSON.stringify(request, (_, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : value))
  const id = uuidv7()
  const inserted = await tx.execute(sql`
    INSERT INTO ops.idempotency_keys (id, subject_id, operation, key_hash, request_hash)
    VALUES (${id}, ${subjectId}, ${operation}, ${keyHash}, ${requestHash})
    ON CONFLICT (subject_id, operation, key_hash) DO NOTHING RETURNING id`)
  if (!inserted.length) {
    const [prior] = await tx.execute<{ request_hash: string; result_ref: string | null }>(sql`
      SELECT request_hash, result_ref FROM ops.idempotency_keys
      WHERE subject_id = ${subjectId} AND operation = ${operation} AND key_hash = ${keyHash}`)
    if (!prior?.result_ref) throw new Error('Missing idempotency result')
    if (prior.request_hash !== requestHash) {
      throw new OpsError(operation === 'createOrder' || operation === 'cancelOrder'
        ? 'HUA_ORDER_KEY_CONFLICT' : 'HUA_ADMIN_KEY_CONFLICT')
    }
    return prior.result_ref
  }
  const ref = await execute({ key: keyHash, request: requestHash })
  if (!ref) throw new Error('Missing idempotency result')
  await tx.execute(sql`UPDATE ops.idempotency_keys SET result_ref = ${ref} WHERE id = ${id}`)
  return ref
}
