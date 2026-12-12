import type { Sql } from 'postgres'

/** Adds availability markers/indexes only; existing history remains available. */
export async function upgradeDocumentHistoryRetention(client: Sql) {
  await client`ALTER TABLE script_document_versions ADD COLUMN IF NOT EXISTS details_expired_at timestamptz`
  await client`ALTER TABLE script_document_versions ALTER COLUMN content DROP NOT NULL`
  await client`CREATE INDEX IF NOT EXISTS script_document_versions_retention_idx ON script_document_versions(authored_at,id)
    WHERE details_expired_at IS NULL AND content IS NOT NULL AND actor_type <> 'human'`
}
