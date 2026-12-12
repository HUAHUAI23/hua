import { sql } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'

/**
 * Removes whole scripts for good with everything their runs wrote, children before parents, in one
 * transaction. Only for scripts that were never the user's to keep — market trials past their
 * retention. Playbooks and their snapshots are shared with other scripts and stay; billing lives
 * in its own tables and is untouched.
 */
export const purgeScripts = async (db: MinaDbClient, scriptIds: readonly string[]): Promise<void> => {
  if (!scriptIds.length) return
  const ids = sql`(${sql.join(scriptIds.map(id => sql`${id}`), sql`, `)})`
  const stages = sql`(select id from script_stage_runs where script_id in ${ids})`
  const steps = sql`(select id from script_step_runs where stage_run_id in ${stages})`
  const documents = sql`(select id from script_documents where script_id in ${ids})`
  const statements = [
    // A stage points at its checkpoint head, and the checkpoints point back at the stage.
    sql`update script_stage_runs set checkpoint_head_id = null where script_id in ${ids}`,
    sql`delete from script_generation_target_chunks where stage_run_id in ${stages}`,
    sql`delete from script_generation_targets where stage_run_id in ${stages}`,
    sql`delete from script_delivery_checks where stage_run_id in ${stages}`,
    sql`delete from script_generation_rounds where stage_run_id in ${stages}`,
    sql`delete from script_generation_configs where stage_run_id in ${stages}`,
    sql`delete from script_rollback_previews where stage_run_id in ${stages}`,
    sql`delete from script_checkpoints where script_id in ${ids} or stage_run_id in ${stages}`,
    sql`delete from script_llm_calls where script_id in ${ids}`,
    sql`delete from script_session_messages where session_id in (select id from script_sessions where script_id in ${ids})`,
    sql`delete from script_step_run_outputs where step_run_id in ${steps} or document_id in ${documents}`,
    sql`delete from script_document_proposals where document_id in ${documents}`,
    sql`delete from script_document_versions where document_id in ${documents}`,
    sql`delete from script_run_events where script_id in ${ids}`,
    sql`delete from script_step_runs where stage_run_id in ${stages}`,
    sql`delete from script_stage_runs where script_id in ${ids}`,
    sql`delete from script_documents where script_id in ${ids}`,
    sql`delete from script_episodes where script_id in ${ids}`,
    sql`delete from script_cast_entries where script_id in ${ids}`,
    sql`delete from script_episode_changes where script_id in ${ids}`,
    sql`delete from script_sessions where script_id in ${ids}`,
    sql`delete from scripts where id in ${ids}`,
  ]
  await db.transaction(async tx => {
    for (const statement of statements) await tx.execute(statement)
  })
}
