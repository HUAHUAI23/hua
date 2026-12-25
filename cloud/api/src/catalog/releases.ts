import { createHash, type webcrypto } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import type { CatalogManifest, ClientRelease, platformSchemas } from '../contracts/platform.ts'
import { entitlementPublicKeys } from '../growth/signing-keys.ts'
import type { AdminOperations } from '../ops/admin.ts'
import { OpsError, type OpsTransaction } from '../ops/commands.ts'
import { enqueueEvent } from '../ops/events.ts'
import { toManifest, type ClientReleaseRow, type ReleaseRow } from './latest.ts'
import { publicPrompts } from './prompts.ts'
import type { CatalogStorage } from './storage.ts'

/** The desktop client refuses larger artifacts by default. */
const maxArtifactBytes = 10 * 1024 * 1024
const loopback = new Set(['localhost', '127.0.0.1', '[::1]'])
/** One object name inside the staging folder of its kind. */
const artifactName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/

type PublishInput = z.infer<typeof platformSchemas.PublishCatalog>

interface Options {
  storage: CatalogStorage
  /** Upper bound for an installer buffered before publication. */
  maxClientBytes?: number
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
function parseArtifact(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  } catch {
    // The parser quotes its input. Report only that the artifact is invalid.
    throw new OpsError('HUA_API_BAD_REQUEST', 'artifact_ref')
  }
}

/** Signs public catalog manifests and desktop update policies after the artifacts are available. */
export class CatalogReleases {
  readonly #options: Options
  readonly #baseUrl: string

  constructor(options: Options) {
    if (options.maxClientBytes !== undefined && (!Number.isSafeInteger(options.maxClientBytes) || options.maxClientBytes < 1)) {
      throw new Error('Invalid client artifact size limit')
    }
    const url = new URL(options.publicBaseUrl)
    const secure = url.protocol === 'https:' || (url.protocol === 'http:' && loopback.has(url.hostname))
    if (!secure || url.search || url.hash || url.username || url.password) {
      throw new Error('The catalog public URL must be a plain HTTPS address except on loopback')
    }
    this.#options = options
    this.#baseUrl = url.href.replace(/\/+$/, '')
  }

  async #prepare({ kind, artifact_ref }: PublishInput | { kind: 'client'; artifact_ref: string }) {
    const client = kind === 'client'
    const limit = client ? this.#options.maxClientBytes ?? 512 * 1024 * 1024 : maxArtifactBytes
    const { storage } = this.#options
    if (!artifactName.test(artifact_ref)) throw new OpsError('HUA_API_BAD_REQUEST', 'artifact_ref')
    let staged: Uint8Array | undefined
    try {
      staged = await storage.readStaged(kind, artifact_ref, limit + 1)
    } catch (error) {
      throw unavailable(error)
    }
    if (!staged?.length || staged.length > limit) throw new OpsError('HUA_API_BAD_REQUEST', 'artifact_ref')
    const value = client ? undefined : parseArtifact(staged)
    const prompts = kind === 'prompts' ? publicPrompts(value) : undefined
    const bytes = prompts?.bytes ?? staged
    if (bytes.length > limit) throw new OpsError('HUA_API_BAD_REQUEST', 'artifact_ref')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    // The name is the content, so retries and rollbacks never change a published object.
    const objectKey = client ? `client/${sha256}` : `catalog/${kind}/${sha256}.json`
    async function upload() {
      try {
        await storage.publish(objectKey, bytes)
      } catch (error) {
        throw unavailable(error)
      }
    }
    if (!prompts) await upload()
    return { objectKey, sha256, length: String(bytes.length), prompts, upload }
  }

  async #sign(tx: OpsTransaction, fields: Omit<CatalogManifest, 'kid' | 'signature'> | Omit<ClientRelease, 'kid' | 'signature'>) {
    try {
      const { kid, privateKey } = await this.#options.signingKey(tx)
      const manifest = JSON.stringify({ ...fields, kid })
      const signature = await crypto.subtle.sign('Ed25519', privateKey, Buffer.from(manifest))
      // Also reject a reused entitlement key registered under a different kid.
      for (const key of await entitlementPublicKeys(tx)) {
        const publicKey = await crypto.subtle.importKey('raw', Buffer.from(key.x, 'base64url'), 'Ed25519', false, ['verify'])
        if (kid === key.kid || await crypto.subtle.verify('Ed25519', publicKey, signature, Buffer.from(manifest))) {
          throw new Error('Catalog signing key must be independent')
        }
      }
      return { manifest, signature: Buffer.from(signature).toString('base64url') }
    } catch (error) {
      throw unavailable(error)
    }
  }

  /** Mount as `publishClient` on the private admin app. */
  readonly publishClient: AdminOperations['publishClient'] = {
    prepare: async ({ artifact_ref, ...policy }) => {
      const { objectKey, sha256, length } = await this.#prepare({ kind: 'client', artifact_ref })
      return async tx => {
        // Allocate publication order only after the preceding writer has committed.
        await tx.execute(sql`LOCK TABLE catalog.client_releases IN SHARE ROW EXCLUSIVE MODE`)
        const published_at = (this.#options.now?.() ?? new Date()).toISOString()
        const { manifest, signature } = await this.#sign(tx, {
          ...policy, url: `${this.#baseUrl}/${objectKey}`, length, sha256, published_at,
        })
        const { platform, arch, channel, version } = policy
        const [row] = await tx.execute<{ id: string }>(sql`
          INSERT INTO catalog.client_releases (id, platform, arch, channel, version, object_key, manifest_json, signature)
          VALUES (${uuidv7()}, ${platform}, ${arch}, ${channel}, ${version}, ${objectKey}, ${manifest}::json, ${signature})
          ON CONFLICT (platform, arch, channel, version) DO NOTHING RETURNING id`)
        if (!row) throw new OpsError('HUA_ADMIN_VERSION_CONFLICT')
        return row.id
      }
    },
    read: async (tx, ref) => {
      const [row] = await tx.execute<ClientReleaseRow>(sql`
        SELECT manifest_json AS manifest, signature FROM catalog.client_releases WHERE id = ${ref}`)
      if (!row) throw new Error('Missing client release')
      return { ...row.manifest, signature: row.signature }
    },
  }

  /** Mount as `publishCatalog` on the private admin app. */
  readonly publish: AdminOperations['publishCatalog'] = {
    prepare: async input => {
      const { objectKey, sha256, length, prompts, upload } = await this.#prepare(input)
      return async tx => {
        // Reject collisions with private versions before sending any bytes to the release bucket.
        if (prompts) {
          await prompts.record(tx)
          await upload()
        }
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
