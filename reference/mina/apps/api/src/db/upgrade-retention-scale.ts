import type { Sql } from 'postgres'
import { SCRIPT_BASIS_HOLDERS, ensureScriptReferenceFunctions, ensureScriptReferenceTriggers } from './script-reference-functions'

/** Retention reads each kind's candidates from these in (authored_at, id) order. */
const CANDIDATE_INDEXES = [
  ['script_document_versions_retention_idx', `ON script_document_versions (authored_at, id)
    WHERE details_expired_at IS NULL AND content IS NOT NULL AND actor_type <> 'human'`],
  ['script_document_versions_autosave_idx', `ON script_document_versions (authored_at, id)
    WHERE details_expired_at IS NULL AND content IS NOT NULL AND actor_type = 'human' AND change_kind = 'manual'`],
] as const

/** Marks the round index as built from the function that reads candidate basis, so reruns skip the rebuild. */
const ROUND_INDEX_REVISION = 'refs: inputRefs, targetTasks, candidate.basisRefs'

/** Basis containment indexes the links replace; nothing else searched them. */
const REPLACED_INDEXES = ['script_documents_basis_refs_idx', 'script_document_versions_basis_refs_idx', 'script_document_proposals_basis_refs_idx']

/**
 * Makes runtime retention's cost per pass independent of how much data exists. Repeatable.
 * 1. Snapshot reference functions declare their real cost (they parse whole snapshots).
 * 2. `script_basis_links`, derived from `basis_refs` by triggers, answers "is this version anyone's
 *    basis?" by primary key; installing the triggers and backfilling happen in one transaction, and
 *    CREATE TRIGGER blocks writes to each holder table until it commits, so no change is missed.
 * 3. Candidate indexes per kind and resumable cursors bound the rows each pass reads.
 * 4. The round reference function also reads candidate basis, so its index is rebuilt once.
 * Indexes are built, rebuilt and dropped concurrently, so script writes keep flowing.
 */
export async function upgradeRetentionScale(client: Sql, log: (message: string) => void = () => {}) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await ensureScriptReferenceFunctions(tx)
    await tx`ALTER TABLE runtime_retention_settings ADD COLUMN IF NOT EXISTS cursors jsonb NOT NULL DEFAULT '{}'::jsonb`
    await tx`CREATE TABLE IF NOT EXISTS script_basis_links (document_id text NOT NULL, version integer NOT NULL,
      holder_table text NOT NULL, holder_id text NOT NULL, CONSTRAINT script_basis_links_pk PRIMARY KEY (document_id, version, holder_table, holder_id))`
    await tx`CREATE INDEX IF NOT EXISTS script_basis_links_holder_idx ON script_basis_links (holder_table, holder_id)`
    await ensureScriptReferenceTriggers(tx)
    for (const { table, expiring } of SCRIPT_BASIS_HOLDERS) {
      const result = await tx.unsafe(`INSERT INTO script_basis_links (document_id, version, holder_table, holder_id)
        SELECT entry.key, (entry.value #>> '{}')::integer, '${table}', holder.id
          FROM ${table} holder, jsonb_each(holder.basis_refs) entry
          WHERE jsonb_typeof(holder.basis_refs) = 'object' AND jsonb_typeof(entry.value) = 'number'${expiring ? ' AND holder.details_expired_at IS NULL' : ''}
        ON CONFLICT DO NOTHING`)
      log(`${table}: ${result.count} basis links`)
    }
  })
  await client`SET statement_timeout = 0`
  // The function above changed what a round references; entries computed by the old body are stale.
  const [round] = await client<{ stale: boolean }[]>`SELECT coalesce(obj_description(class.oid, 'pg_class'), '') <> ${ROUND_INDEX_REVISION} AS stale
    FROM pg_class class WHERE class.relname = 'script_rounds_version_refs_idx' AND pg_table_is_visible(class.oid)`
  if (round?.stale) {
    const started = Date.now()
    await client`REINDEX INDEX CONCURRENTLY script_rounds_version_refs_idx`
    await client.unsafe(`COMMENT ON INDEX script_rounds_version_refs_idx IS '${ROUND_INDEX_REVISION}'`)
    log(`script_rounds_version_refs_idx rebuilt in ${Math.round((Date.now() - started) / 1000)}s`)
  }
  for (const [name, definition] of CANDIDATE_INDEXES) {
    const [existing] = await client<{ valid: boolean }[]>`SELECT index.indisvalid AS valid FROM pg_index index
      JOIN pg_class class ON class.oid = index.indexrelid WHERE class.relname = ${name} AND pg_table_is_visible(class.oid)`
    if (existing?.valid) { log(`${name} already exists`); continue }
    // An index a cancelled run left invalid is rebuilt.
    if (existing) await client.unsafe(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`)
    const started = Date.now()
    await client.unsafe(`CREATE INDEX CONCURRENTLY ${name} ${definition}`)
    log(`${name} built in ${Math.round((Date.now() - started) / 1000)}s`)
  }
  for (const name of REPLACED_INDEXES) await client.unsafe(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`)
}
