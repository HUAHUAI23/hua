import type { Sql } from 'postgres'
import { ensureScriptReferenceFunctions } from './script-reference-functions'

const INDEXES = [
  ['script_checkpoints_version_refs_idx', 'ON script_checkpoints USING gin (script_checkpoint_version_refs(record)) WHERE details_expired_at IS NULL'],
  ['script_rounds_version_refs_idx', 'ON script_generation_rounds USING gin (script_round_version_refs(record))'],
  ['script_document_proposals_outline_source_idx', 'ON script_document_proposals (outline_source) WHERE outline_source IS NOT NULL'],
  ['script_generation_targets_document_idx', 'ON script_generation_targets (document_id)'],
  ['script_documents_outline_source_idx', 'ON script_documents (outline_source) WHERE outline_source IS NOT NULL'],
  ['script_document_versions_outline_source_idx', 'ON script_document_versions (outline_source) WHERE outline_source IS NOT NULL'],
  ['script_step_run_outputs_document_idx', 'ON script_step_run_outputs (document_id, applied_version)'],
] as const

/** Additive and repeatable. Builds concurrently so script writes keep flowing; reading every checkpoint
 * snapshot once takes minutes on a large database. An index a cancelled run left invalid is rebuilt. */
export async function upgradeScriptReferenceIndexes(client: Sql, log: (message: string) => void = () => {}) {
  await ensureScriptReferenceFunctions(client)
  await client`SET statement_timeout = 0`
  for (const [name, definition] of INDEXES) {
    const [existing] = await client<{ valid: boolean }[]>`SELECT index.indisvalid AS valid FROM pg_index index
      JOIN pg_class class ON class.oid = index.indexrelid WHERE class.relname = ${name} AND pg_table_is_visible(class.oid)`
    if (existing?.valid) { log(`${name} already exists`); continue }
    if (existing) await client.unsafe(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`)
    const started = Date.now()
    await client.unsafe(`CREATE INDEX CONCURRENTLY ${name} ${definition}`)
    log(`${name} built in ${Math.round((Date.now() - started) / 1000)}s`)
  }
}
