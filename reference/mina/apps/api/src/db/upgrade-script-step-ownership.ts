import type { Sql } from 'postgres'

/** Adds explicit ownership without touching existing manuscripts or versions.
 * Run before the API that uses isolated step outputs. */
export async function upgradeScriptStepOwnership(client: Sql) {
  await client.begin(async tx => {
    await tx`ALTER TABLE script_documents ADD COLUMN IF NOT EXISTS owner_stage integer, ADD COLUMN IF NOT EXISTS owner_step_id text`
    await tx`DROP INDEX IF EXISTS script_documents_episode_slot_uidx`
    await tx`DROP INDEX IF EXISTS script_documents_slot_uidx`
    await tx`CREATE UNIQUE INDEX script_documents_episode_slot_uidx ON script_documents (script_id, doc_type, episode_id) WHERE deleted_at IS NULL AND episode_id IS NOT NULL AND doc_type <> 'step_result'`
    await tx`CREATE UNIQUE INDEX script_documents_slot_uidx ON script_documents (script_id, doc_type) WHERE deleted_at IS NULL AND episode_id IS NULL AND doc_type <> 'step_result'`
    await tx`CREATE UNIQUE INDEX IF NOT EXISTS script_documents_step_episode_uidx ON script_documents (script_id, owner_stage, owner_step_id, episode_id) WHERE deleted_at IS NULL AND doc_type = 'step_result' AND episode_id IS NOT NULL`
    await tx`CREATE UNIQUE INDEX IF NOT EXISTS script_documents_step_global_uidx ON script_documents (script_id, owner_stage, owner_step_id) WHERE deleted_at IS NULL AND doc_type = 'step_result' AND episode_id IS NULL`
    await tx`CREATE INDEX IF NOT EXISTS script_documents_owner_idx ON script_documents (script_id, owner_stage, owner_step_id)`
    await tx`ALTER TABLE script_documents DROP CONSTRAINT IF EXISTS script_documents_step_owner_check`
    await tx`ALTER TABLE script_documents ADD CONSTRAINT script_documents_step_owner_check CHECK ((owner_stage IS NULL) = (owner_step_id IS NULL) AND (doc_type <> 'step_result' OR (owner_stage IS NOT NULL AND owner_stage > 0 AND length(owner_step_id) > 0)))`
  })
}
