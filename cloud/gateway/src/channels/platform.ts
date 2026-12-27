import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import type { WorkLease } from '../db/leases.ts'
import type { ChannelKeyring } from './keyring.ts'

type Connection = Pick<CloudDatabase, 'execute'>
type Revision = { channelId: string; revision: bigint }
type Config = {
  upstream: string
  format: string
  modelAliases: Readonly<Record<string, string>>
  weight: bigint
}

/** Only routing metadata leaves the channel directory. */
export type PlatformChannel = Config & Revision

const fields = sql`c.channel_id, c.revision::text, c.upstream, c.format, c.model_aliases, c.weight::text`
type Row = {
  channel_id: string
  revision: string
  upstream: string
  format: string
  model_aliases: Record<string, string>
  weight: string
}

function channel(row: Row): PlatformChannel {
  return {
    channelId: row.channel_id, revision: BigInt(row.revision), upstream: row.upstream,
    format: row.format, modelAliases: row.model_aliases, weight: BigInt(row.weight),
  }
}

export async function retire(db: Connection, expected: Revision) {
  const [row] = await db.execute<{ channel_id: string }>(sql`
    UPDATE gateway.platform_ai_channels SET enabled = false, updated_at = clock_timestamp()
    WHERE channel_id = ${expected.channelId} AND revision = ${expected.revision} AND enabled
    RETURNING channel_id`)
  return row?.channel_id
}

/** Caller retires the prior revision and commits both changes together. */
export async function insertRevision(
  db: Connection, keys: ChannelKeyring, ref: Revision, config: Config, credential: Uint8Array, keyRef?: string,
) {
  const { upstream, format, modelAliases, weight } = config
  const { channelId, revision } = ref
  const { keyVersion, ciphertext } = keys.seal({ channelId, revision, upstream, format }, credential)
  await db.execute(sql`
    INSERT INTO gateway.platform_ai_channels
      (id, channel_id, revision, upstream, format, model_aliases, weight, key_version, key_ciphertext, credential_ref, enabled)
    VALUES (${uuidv7()}, ${channelId}, ${revision}, ${upstream}, ${format}, ${JSON.stringify(modelAliases)}::jsonb,
      ${weight}, ${keyVersion}, ${ciphertext}, ${keyRef ?? null}, true)`)
  if (revision > 1n) {
    // The replacement may fix the fault. Later reports about the retired revision cannot cool it again.
    await db.execute(sql`
      UPDATE gateway.ai_route_protocol_stats SET cooldown_until = NULL, updated_at = clock_timestamp()
      WHERE channel_id = ${channelId} AND cooldown_until IS NOT NULL`)
  }
  return { channelId, revision }
}

/** The gateway owns the keyring. Workers can request work by lease but cannot load credentials. */
export class PlatformChannels {
  readonly #db: CloudDatabase
  readonly #keys: ChannelKeyring

  constructor(db: CloudDatabase, keys: ChannelKeyring) {
    this.#db = db
    this.#keys = keys
  }

  /** Publish the first revision using a new stable channel ID. */
  create(config: Config, credential: Uint8Array) {
    return insertRevision(this.#db, this.#keys, { channelId: uuidv7(), revision: 1n }, config, credential)
  }

  /** Only one rotation or disable can win. An insert failure rolls back the retirement. */
  rotate(expected: Revision, config: Config, credential: Uint8Array) {
    const revision = expected.revision + 1n
    return this.#db.transaction(async tx => {
      // Bind the envelope to PostgreSQL's canonical UUID spelling, as read back on recovery.
      const channelId = await retire(tx, expected)
      if (!channelId) return null
      return insertRevision(tx, this.#keys, { channelId, revision }, config, credential)
    })
  }

  /** Stop new submissions without removing the revision referenced by existing calls. */
  async disable(expected: Revision) {
    return await retire(this.#db, expected) !== undefined
  }

  /** Candidates only. beginSubmission rechecks eligibility under a shared row lock. */
  async list() {
    const rows = await this.#db.execute<Row>(sql`
      SELECT ${fields} FROM gateway.platform_ai_channels c WHERE c.enabled ORDER BY c.channel_id`)
    return rows.map(channel)
  }

  /**
   * Resolve the exact pinned revision for submission, polling, cancellation or reconciliation.
   * A lost lease or missing binding returns null. The adapter must return sanitized outcomes
   * and must not retain the credential. A thrown provider error leaves the outcome unknown.
   */
  async withCredential<T>(lease: WorkLease, use: (route: PlatformChannel, key: Buffer) => Promise<T>) {
    const table = lease.kind === 'llm' ? sql`gateway.gateway_llm_calls` : sql`gateway.gateway_tasks`
    const [row] = await this.#db.execute<Row & { key_version: string; key_ciphertext: Buffer }>(sql`
      SELECT ${fields}, c.key_version, c.key_ciphertext
      FROM ${table} w JOIN gateway.platform_ai_channels c
        ON (c.channel_id, c.revision) = (w.channel_id, w.channel_revision)
      WHERE w.id = ${lease.id} AND w.lease_version = ${lease.version} AND w.lease_until > clock_timestamp()`)
    if (!row) return null
    const route = channel(row)
    const key = this.#keys.open(route, { keyVersion: row.key_version, ciphertext: row.key_ciphertext })
    try {
      return await use(route, key)
    } catch {
      throw new Error('HUA_GW_OUTCOME_UNKNOWN')
    } finally {
      key.fill(0)
    }
  }
}
