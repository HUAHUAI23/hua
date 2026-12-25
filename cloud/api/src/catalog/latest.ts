import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import type { CatalogManifest, catalogQuery, ClientRelease, clientQuery } from '../contracts/platform.ts'
import type { CloudDatabase } from '../db/client.ts'
import { OpsError } from '../ops/commands.ts'

type CatalogQuery = z.infer<typeof catalogQuery>

/** Latest signed manifest of each requested kind that is newer than the cursor. */
export type CatalogReader = (query: CatalogQuery) => Promise<CatalogManifest[]>

export type ReleaseRow = { manifest: Omit<CatalogManifest, 'signature'>; signature: string }

/** Clients verify the fields in the order received, so never rebuild or re-sort a signed manifest. */
export function toManifest({ manifest, signature }: ReleaseRow): CatalogManifest {
  return { ...manifest, signature }
}

/**
 * Read visible releases only.
 * @param db Database client.
 * @param query Requested kinds and the last release number the client applied for that set of kinds.
 * @returns At most one manifest per kind. Throws `HUA_CATALOG_UNAVAILABLE` when the store cannot be read.
 */
export async function latestCatalog(db: Pick<CloudDatabase, 'execute'>, { kinds, since }: CatalogQuery) {
  let rows: readonly ReleaseRow[]
  try {
    rows = await db.execute<ReleaseRow>(sql`
      SELECT DISTINCT ON (kind) manifest_json AS manifest, signature FROM catalog.catalog_releases
      WHERE kind IN ${kinds} AND version > ${since}
      ORDER BY kind, version DESC`)
  } catch (error) {
    // Clients keep their cached catalog and retry.
    throw new OpsError('HUA_CATALOG_UNAVAILABLE', undefined, { cause: error })
  }
  return rows.map(toManifest)
}

type ClientQuery = z.infer<typeof clientQuery>
export type ClientReader = (query: ClientQuery) => Promise<ClientRelease | undefined>
export type ClientReleaseRow = { manifest: Omit<ClientRelease, 'signature'>; signature: string }

/** Return the last committed policy for exactly this target, without falling back to another channel. */
export async function latestClient(db: Pick<CloudDatabase, 'execute'>, { platform, arch, channel }: ClientQuery) {
  try {
    const [row] = await db.execute<ClientReleaseRow>(sql`
      SELECT manifest_json AS manifest, signature FROM catalog.client_releases
      WHERE platform = ${platform} AND arch = ${arch} AND channel = ${channel}
      ORDER BY publication DESC LIMIT 1`)
    return row && { ...row.manifest, signature: row.signature }
  } catch (error) {
    throw new OpsError('HUA_CATALOG_UNAVAILABLE', undefined, { cause: error })
  }
}
