/** Public prompt artifacts and private, entitlement-gated prompt versions. */
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { positive } from '../contracts/commerce.ts'
import type { PromptResolver } from '../contracts/platform.ts'
import type { CloudDatabase } from '../db/client.ts'
import { readAccountEntitlements } from '../growth/periods.ts'
import { OpsError, type OpsTransaction } from '../ops/commands.ts'
import type { SecretBox } from '../payments/secret-box.ts'

const packKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/)
const basic = z.strictObject({
  kind: z.literal('basic'), pack_key: packKey, version: positive, body: z.string().min(1),
})
const artifact = z.strictObject({ packs: z.array(basic) })

/** Re-encode only validated fields. Duplicate JSON members must never survive into the CDN object. */
export function publicPrompts(value: unknown) {
  const parsed = artifact.safeParse(value)
  if (!parsed.success) throw new OpsError('HUA_API_BAD_REQUEST', 'artifact_ref')
  const keys = new Set(parsed.data.packs.map(pack => pack.pack_key))
  if (keys.size !== parsed.data.packs.length) throw new OpsError('HUA_API_BAD_REQUEST', 'artifact_ref')
  const bytes = Buffer.from(JSON.stringify(parsed.data))
  const rows = parsed.data.packs.map(pack => ({
    pack_key: pack.pack_key, version: pack.version,
    digest: createHash('sha256').update(JSON.stringify(pack.body)).digest('hex'),
  }))
  return {
    bytes,
    async record(tx: OpsTransaction) {
      if (!rows.length) return
      // Republishing a previous catalog may reuse identical basic versions.
      const saved = await tx.execute(sql`
        INSERT INTO catalog.prompt_pack_versions AS p (pack_key, version, kind, body_sha256)
        SELECT pack_key, version, 'basic', digest FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
          AS r(pack_key text, version bigint, digest text)
        ON CONFLICT (pack_key, version) DO UPDATE SET body_sha256 = excluded.body_sha256
        WHERE p.kind = 'basic' AND p.body_sha256 = excluded.body_sha256 RETURNING pack_key`)
      if (saved.length !== rows.length) throw new OpsError('HUA_ADMIN_VERSION_CONFLICT')
    },
  }
}

function context(key: string, version: bigint, feature: string) {
  return JSON.stringify(['catalog.advanced.v1', key, String(version), feature])
}

/** Trusted offline import. The body never passes through the public staging bucket or SQL. */
export async function storeAdvancedPrompt(db: CloudDatabase, secrets: SecretBox, pack: {
  packKey: string; version: bigint; requiredFeature: string; body: string
}) {
  const { packKey: key, version, requiredFeature, body } = pack
  if (!packKey.safeParse(key).success || !positive.safeParse(String(version)).success || !requiredFeature.trim() || !body) {
    throw new OpsError('HUA_API_BAD_REQUEST')
  }
  const sealed = secrets.seal(body, context(key, version, requiredFeature))
  const inserted = await db.execute(sql`
    INSERT INTO catalog.prompt_pack_versions (pack_key, version, kind, required_feature, key_version, body_encrypted)
    VALUES (${key}, ${String(version)}, 'advanced', ${requiredFeature}, ${sealed.keyVersion}, ${sealed.ciphertext})
    ON CONFLICT DO NOTHING RETURNING pack_key`)
  if (!inserted.length) throw new OpsError('HUA_ADMIN_VERSION_CONFLICT')
}

/** Gateway-only reader. Neither the plaintext nor the authorization decision is cached. */
export function promptResolver(db: CloudDatabase, secrets: SecretBox): PromptResolver {
  return {
    async resolvePrompt(accountId, key, version) {
      try {
        const [row] = await db.execute<{ required_feature: string; key_version: string; body_encrypted: Buffer }>(sql`
          SELECT p.required_feature, p.key_version, p.body_encrypted
          FROM catalog.prompt_pack_versions p
          JOIN identity.accounts a ON a.id = ${accountId} AND a.status = 'active'
          JOIN identity.users u ON u.id = a.owner_user_id AND u.status = 'active'
          WHERE p.kind = 'advanced' AND p.pack_key = ${key} AND p.version = ${String(version)}`)
        if (row && (await readAccountEntitlements(db, accountId)).features.includes(row.required_feature)) {
          return secrets.open({ keyVersion: row.key_version, ciphertext: Buffer.from(row.body_encrypted) },
            context(key, version, row.required_feature))
        }
      } catch {
        // Database and decryption failures may contain sensitive details.
        throw new OpsError('HUA_CATALOG_UNAVAILABLE')
      }
      throw new OpsError('HUA_ENTITLEMENT_REQUIRED')
    },
  }
}
