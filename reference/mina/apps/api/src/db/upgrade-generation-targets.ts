import type { Sql } from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { and, eq } from 'drizzle-orm'
import { ScriptGenerationRoundRecordSchema } from '@mina/contracts/modules/screenwriting'
import type { MinaDbClient } from './client'
import { scriptGenerationRounds, scriptStageRuns } from './schema'
import { DrizzleGenerationTargetStore } from '../modules/screenwriting/generation-target-store.drizzle-repository'

/** Adds target storage and moves bodies without changing any business receipt or owner. */
export async function upgradeGenerationTargets(client: Sql, options: { backfill?: boolean } = {}) {
  await client`CREATE TABLE IF NOT EXISTS script_generation_targets (
    id text PRIMARY KEY, account_id text NOT NULL, stage_run_id text NOT NULL, round_id text NOT NULL,
    step_run_id text NOT NULL, ordinal integer NOT NULL, document_id text NOT NULL, section_id text NOT NULL,
    input_hash text NOT NULL, status text NOT NULL, metadata jsonb NOT NULL, body_source_id text,
    body_revision integer NOT NULL DEFAULT 0, content_length integer NOT NULL DEFAULT 0,
    content_hash text NOT NULL, next_sequence integer NOT NULL DEFAULT 0,
    UNIQUE(id,account_id), UNIQUE(round_id,document_id,section_id), UNIQUE(round_id,ordinal),
    FOREIGN KEY(round_id,stage_run_id,account_id) REFERENCES script_generation_rounds(id,stage_run_id,account_id),
    FOREIGN KEY(step_run_id,stage_run_id,account_id) REFERENCES script_step_runs(id,stage_run_id,account_id),
    FOREIGN KEY(body_source_id,account_id) REFERENCES script_generation_targets(id,account_id),
    CONSTRAINT script_generation_targets_body_check CHECK(content_length >= 0 AND next_sequence >= 0 AND body_revision >= 0))`
  await client`CREATE INDEX IF NOT EXISTS script_generation_targets_round_idx ON script_generation_targets(account_id,round_id,id)`
  await client`CREATE INDEX IF NOT EXISTS script_generation_targets_source_idx ON script_generation_targets(body_source_id)`
  await client`CREATE INDEX IF NOT EXISTS script_generation_targets_body_reference_idx
    ON script_generation_targets(account_id,(coalesce(body_source_id,id)),body_revision)`
  await client`CREATE TABLE IF NOT EXISTS script_generation_target_chunks (
    task_id text NOT NULL, account_id text NOT NULL, stage_run_id text NOT NULL, body_revision integer NOT NULL,
    sequence integer NOT NULL, content text NOT NULL, content_hash text NOT NULL,
    created_at timestamptz DEFAULT now(), retired_at timestamptz,
    PRIMARY KEY(task_id,body_revision,sequence), FOREIGN KEY(task_id,account_id) REFERENCES script_generation_targets(id,account_id))`
  await client`CREATE INDEX IF NOT EXISTS script_generation_target_chunks_stage_idx ON script_generation_target_chunks(account_id,stage_run_id)`
  // Existing chunks have no trustworthy creation/retirement time. Keep them
  // outside the first-save retention boundary rather than inventing an age.
  await client`ALTER TABLE script_generation_target_chunks ADD COLUMN IF NOT EXISTS created_at timestamptz`
  await client`ALTER TABLE script_generation_target_chunks ALTER COLUMN created_at SET DEFAULT now()`
  await client`ALTER TABLE script_generation_target_chunks ADD COLUMN IF NOT EXISTS retired_at timestamptz`
  await client`CREATE INDEX IF NOT EXISTS script_generation_target_chunks_retention_idx
    ON script_generation_target_chunks(retired_at,task_id,body_revision,sequence) WHERE retired_at IS NOT NULL`
  // Structure-only rollouts leave existing rows on the legacy read fallback.
  if (options.backfill === false) return
  const db = drizzle({ client }) as MinaDbClient
  // Keyset paging: testing targetTasks detoasts the whole round record, so each
  // page must continue after the previous one instead of rescanning from the start.
  // Rounds written later by old writers are imported lazily by the target store.
  let after = ''
  for (;;) {
    const pending = await client<{ id: string; stage_run_id: string; account_id: string }[]>`SELECT id,stage_run_id,account_id
      FROM script_generation_rounds WHERE id > ${after} AND record->'targetTasks' IS NOT NULL AND record->'targetTasks' <> '[]'::jsonb ORDER BY id LIMIT 50`
    if (!pending.length) break
    after = pending.at(-1)!.id
    for (const candidate of pending) await db.transaction(async tx => {
      await tx.select({ id: scriptStageRuns.id }).from(scriptStageRuns).where(and(eq(scriptStageRuns.id, candidate.stage_run_id), eq(scriptStageRuns.accountId, candidate.account_id))).for('update')
      const [row] = await tx.select({ record: scriptGenerationRounds.record }).from(scriptGenerationRounds)
        .where(and(eq(scriptGenerationRounds.id, candidate.id), eq(scriptGenerationRounds.accountId, candidate.account_id))).for('update')
      const round = ScriptGenerationRoundRecordSchema.parse(row?.record)
      const store = new DrizzleGenerationTargetStore(tx as unknown as MinaDbClient)
      await store.importLegacy({ accountId: round.accountId, stageRunId: round.stageRunId, roundId: round.id }, round.targetTasks)
      await tx.update(scriptGenerationRounds).set({ record: { ...round, targetTasks: [] } }).where(eq(scriptGenerationRounds.id, round.id))
    })
  }
}
