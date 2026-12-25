/** Ed25519 keys that sign entitlement tokens. Private keys are stored sealed and opened only to sign. */
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { exportJWK, generateKeyPair, importJWK, type CryptoKey } from 'jose'
import { z } from 'zod'
import type { CloudDatabase } from '../db/client.ts'
import { OpsError } from '../ops/commands.ts'
import type { SecretBox } from '../payments/secret-box.ts'

/** A signed token is valid for 24 hours. */
export const tokenSeconds = 86_400
/** Local-only use after expiry. */
export const graceSeconds = 7 * 86_400

type Executor = Pick<CloudDatabase, 'execute'>

const privateJwk = z.object({ kty: z.literal('OKP'), crv: z.literal('Ed25519'), x: z.string(), d: z.string() })

/** Public half of a signing key in the JWK form shipped with the desktop client. */
export interface PublicSigningKey {
  readonly kty: 'OKP'
  readonly crv: 'Ed25519'
  readonly alg: 'EdDSA'
  readonly use: 'sig'
  readonly kid: string
  readonly x: string
}

/** Rotation state of a signing key. */
export interface SigningKeyStatus {
  readonly kid: string
  readonly status: 'staged' | 'active' | 'retired'
  /** Clients must trust a retired key until its last token leaves the grace period. */
  readonly trustedUntil: Date | null
  readonly publicKey: PublicSigningKey
}

type KeyRow = {
  kid: string
  public_key: string
  key_version: string
  private_key_encrypted: Uint8Array
}

function publicJwk(kid: string, x: string): PublicSigningKey {
  return { kty: 'OKP', crv: 'Ed25519', alg: 'EdDSA', use: 'sig', kid, x }
}

/** All registered verification keys, including staged and retired keys, for signing key separation. */
export async function entitlementPublicKeys(db: Executor): Promise<PublicSigningKey[]> {
  const rows = await db.execute<{ kid: string; public_key: string }>(sql`
    SELECT kid, public_key FROM growth.entitlement_signing_keys`)
  return rows.map(row => publicJwk(row.kid, row.public_key))
}

/** A sealed key opens only for the kid and public key it was stored with. */
function context(kid: string, publicKey: string) {
  return JSON.stringify(['growth.entitlement-signing-key.v1', kid, publicKey])
}

/**
 * Rotation takes two steps. `stage` creates a key and returns the public half to ship with the client.
 * Once supported clients trust it, `activate` starts signing with it and retires the previous key.
 */
export class SigningKeys {
  constructor(private readonly secrets: SecretBox) {}

  /**
   * Create a key that does not sign yet.
   * @param db Database client or active transaction.
   * @returns Public key to distribute.
   */
  async stage(db: Executor): Promise<PublicSigningKey> {
    const pair = await generateKeyPair('EdDSA', { extractable: true })
    const jwk = privateJwk.parse(await exportJWK(pair.privateKey))
    const kid = uuidv7()
    const sealed = this.secrets.seal(JSON.stringify(jwk), context(kid, jwk.x))
    await db.execute(sql`
      INSERT INTO growth.entitlement_signing_keys (kid, public_key, key_version, private_key_encrypted)
      VALUES (${kid}, ${jwk.x}, ${sealed.keyVersion}, ${sealed.ciphertext})`)
    return publicJwk(kid, jwk.x)
  }

  /**
   * Sign with a staged key from now on and retire the current one. Repeating it for the active key changes nothing.
   * @param db Database client.
   * @param kid Staged key that every supported client already trusts.
   */
  async activate(db: CloudDatabase, kid: string): Promise<void> {
    await db.transaction(async tx => {
      // Serializes rotations. Issuing tokens only reads the table and is not blocked.
      await tx.execute(sql`LOCK TABLE growth.entitlement_signing_keys IN SHARE ROW EXCLUSIVE MODE`)
      const [row] = await tx.execute<KeyRow & { active: boolean; retired: boolean }>(sql`
        SELECT kid, public_key, key_version, private_key_encrypted,
               active_from IS NOT NULL AS active, retired_at IS NOT NULL AS retired
        FROM growth.entitlement_signing_keys WHERE kid = ${kid}`)
      if (!row) throw new Error('Unknown entitlement signing key')
      if (row.retired) throw new Error('A retired entitlement signing key cannot sign again')
      // A key this deployment cannot open would stop every issue after the switch.
      await this.#open(row)
      if (row.active) return
      await tx.execute(sql`
        UPDATE growth.entitlement_signing_keys SET retired_at = clock_timestamp()
        WHERE active_from IS NOT NULL AND retired_at IS NULL`)
      await tx.execute(sql`
        UPDATE growth.entitlement_signing_keys SET active_from = clock_timestamp() WHERE kid = ${kid}`)
    })
  }

  /**
   * List keys with the time until which clients must keep trusting them.
   * @param db Database client or active transaction.
   * @returns Keys in creation order, without private material.
   */
  async list(db: Executor): Promise<SigningKeyStatus[]> {
    const rows = await db.execute<{ kid: string; public_key: string; active: boolean; retired_at: Date | string | null }>(sql`
      SELECT kid, public_key, active_from IS NOT NULL AS active, retired_at
      FROM growth.entitlement_signing_keys ORDER BY created_at, kid`)
    return rows.map(row => ({
      kid: row.kid,
      status: row.retired_at ? 'retired' : row.active ? 'active' : 'staged',
      trustedUntil: row.retired_at
        ? new Date(new Date(row.retired_at).getTime() + (tokenSeconds + graceSeconds) * 1000)
        : null,
      publicKey: publicJwk(row.kid, row.public_key),
    }))
  }

  /**
   * Open the active key.
   * @param db Database client or active transaction.
   * @returns Key ID and private key. Throws `HUA_ENTITLEMENT_SIGNING_UNAVAILABLE` when no key can sign.
   */
  async current(db: Executor): Promise<{ kid: string; privateKey: CryptoKey }> {
    const [row] = await db.execute<KeyRow>(sql`
      SELECT kid, public_key, key_version, private_key_encrypted FROM growth.entitlement_signing_keys
      WHERE active_from IS NOT NULL AND retired_at IS NULL`)
    if (!row) throw new OpsError('HUA_ENTITLEMENT_SIGNING_UNAVAILABLE')
    return { kid: row.kid, privateKey: await this.#open(row) }
  }

  async #open(row: KeyRow): Promise<CryptoKey> {
    try {
      const sealed = { keyVersion: row.key_version, ciphertext: Buffer.from(row.private_key_encrypted) }
      const jwk = privateJwk.parse(JSON.parse(this.secrets.open(sealed, context(row.kid, row.public_key))))
      const key = await importJWK(jwk, 'EdDSA')
      if (key instanceof Uint8Array) throw new Error('Expected an asymmetric key')
      return key
    } catch {
      // The encryption key version is not deployed or the row was altered. Details could expose key material.
      throw new OpsError('HUA_ENTITLEMENT_SIGNING_UNAVAILABLE')
    }
  }
}
