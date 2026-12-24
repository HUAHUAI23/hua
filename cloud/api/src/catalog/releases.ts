import { createHash, type webcrypto } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import type { CatalogManifest, platformSchemas } from '../contracts/platform.ts'
import type { AdminOperations } from '../ops/admin.ts'
import { OpsError, type OpsTransaction } from '../ops/commands.ts'
import { enqueueEvent } from '../ops/events.ts'
import { toManifest, type ReleaseRow } from './latest.ts'
import type { CatalogStorage } from './storage.ts'

/** The desktop client refuses larger artifacts by default. */
const maxArtifactBytes = 10 * 1024 * 1024
const loopback = new Set(['localhost', '127.0.0.1', '[::1]'])
/** One object name inside the staging folder of its kind. */
const artifactName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/

type PublishInput = z.infer<typeof platformSchemas.PublishCatalog>

interface Options {
  storage: CatalogStorage
  /** Public origin and optional path that serve the release bucket. Clients must allow this origin. */
  publicBaseUrl: string
  /** Active Ed25519 key. Every supported client must already trust its `kid`. */
  signingKey: (tx: OpsTransaction) => Promise<{ kid: string; privateKey: webcrypto.CryptoKey }>
  now?: () => Date
}

function unavailable(cause: unknown) {
  return new OpsError('HUA_CATALOG_UNAVAILABLE', undefined, { cause })
}

/** Accept exactly what the client accepts: strict UTF-8 JSON without a byte order mark. */
function isPublishable(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > maxArtifactBytes) return false
  try {
    JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
    return true
  } catch {
    // The parser quotes its input. Report only that the artifact is invalid.
    return false
  }
}

/** Publishes validated public artifacts as signed, globally ordered catalog releases. */
export class CatalogReleases {
  readonly #options: Options
  readonly #baseUrl: string

  constructor(options: Options) {
    const url = new URL(options.publicBaseUrl)
    const secure = url.protocol === 'https:' || (url.protocol === 'http:' && loopback.has(url.hostname))
    if (!secure || url.search || url.hash || url.username || url.password) {
      throw new Error('The catalog public URL must be a plain HTTPS address except on loopback')
    }
    this.#options = options
    this.#baseUrl = url.href.replace(/\/+$/, '')
  }

  async #store({ kind, artifact_ref }: PublishInput) {
    const { storage } = this.#options
    if (!artifactName.test(artifact_ref)) throw new OpsError('HUA_API_BAD_REQUEST', 'artifact_ref')
    let bytes: Uint8Array | undefined
    try {
      bytes = await storage.readStaged(kind, artifact_ref, maxArtifactBytes + 1)
    } catch (error) {
      throw unavailable(error)
    }
    if (!bytes || !isPublishable(bytes)) throw new OpsError('HUA_API_BAD_REQUEST', 'artifact_ref')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    // The name is the content, so retries and rollbacks never change a published object.
    const objectKey = `catalog/${kind}/${sha256}.json`
    try {
      await storage.publish(objectKey, bytes)
    } catch (error) {
      throw unavailable(error)
    }
    return { objectKey, sha256, length: String(bytes.length) }
  }

  async #sign(tx: OpsTransaction, fields: Omit<CatalogManifest, 'kid' | 'signature'>) {
    try {
      const { kid, privateKey } = await this.#options.signingKey(tx)
      const manifest = JSON.stringify({ ...fields, kid })
      const signature = await crypto.subtle.sign('Ed25519', privateKey, Buffer.from(manifest))
      return { manifest, signature: Buffer.from(signature).toString('base64url') }
    } catch (error) {
      throw unavailable(error)
    }
  }

  /** Mount as `publishCatalog` on the private admin app. */
  readonly publish: AdminOperations['publishCatalog'] = {
    prepare: async input => {
      const { objectKey, sha256, length } = await this.#store(input)
      return async tx => {
        // Held until commit, so release numbers become visible in order and a client cursor never skips one.
        await tx.execute(sql`LOCK TABLE catalog.catalog_releases IN SHARE ROW EXCLUSIVE MODE`)
        const [next] = await tx.execute<{ version: string }>(sql`
          SELECT (coalesce(max(version), 0) + 1)::text AS version FROM catalog.catalog_releases`)
        if (!next) throw new Error('Missing catalog version')
        const { kind } = input
        const { version } = next
        const published_at = (this.#options.now?.() ?? new Date()).toISOString()
        const { manifest, signature } = await this.#sign(tx, {
          kind, version, url: `${this.#baseUrl}/${objectKey}`, length, sha256, published_at,
        })
        const id = uuidv7()
        await tx.execute(sql`
          INSERT INTO catalog.catalog_releases (id, version, kind, object_key, manifest_json, signature)
          VALUES (${id}, ${version}, ${kind}, ${objectKey}, ${manifest}::json, ${signature})`)
        await enqueueEvent(tx, { type: 'catalog.published', event_id: uuidv7(), occurred_at: published_at, kind, version })
        return id
      }
    },
    read: async (tx, ref) => {
      const [row] = await tx.execute<ReleaseRow>(sql`
        SELECT manifest_json AS manifest, signature FROM catalog.catalog_releases WHERE id = ${ref}`)
      if (!row) throw new Error('Missing catalog release')
      return toManifest(row)
    },
  }
}
