import { and, asc, eq, isNotNull } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { Sql } from 'postgres'
import type { MinaDbClient } from './client'
import { scriptStageRuns } from './schema'
import { putPlaybookSnapshot } from '../modules/screenwriting/playbook-snapshot-store'

/** Offline rehearsal required. Stop old writers before removing legacy bodies. */
export async function upgradePlaybookSnapshots(client: Sql, options: { backfill?: boolean } = {}) {
  await client`CREATE TABLE IF NOT EXISTS script_playbook_snapshots (
    id text PRIMARY KEY,account_id text NOT NULL REFERENCES accounts(id),snapshot jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now())`
  await client`CREATE UNIQUE INDEX IF NOT EXISTS script_playbook_snapshots_owner_uidx ON script_playbook_snapshots(id,account_id)`
  await client`ALTER TABLE script_stage_runs ADD COLUMN IF NOT EXISTS playbook_snapshot_id text`
  await client`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'script_stage_runs'::regclass AND conname = 'script_stage_runs_snapshot_owner_fk') THEN
      ALTER TABLE script_stage_runs ADD CONSTRAINT script_stage_runs_snapshot_owner_fk
        FOREIGN KEY(playbook_snapshot_id,account_id) REFERENCES script_playbook_snapshots(id,account_id);
    END IF;
  END $$`
  // Structure-only rollouts leave existing rows on the legacy read fallback.
  if (options.backfill === false) return
  const db = drizzle({ client })
  for (;;) {
    const count = await db.transaction(async tx => {
      const rows = await tx.select().from(scriptStageRuns).where(isNotNull(scriptStageRuns.playbookSnapshot))
        .orderBy(asc(scriptStageRuns.id)).limit(10).for('update')
      for (const row of rows) {
        const id = (await putPlaybookSnapshot(tx as unknown as MinaDbClient, row.accountId, row.playbookSnapshot!, row.createdAt)).playbookSnapshotId
        await tx.update(scriptStageRuns).set({ playbookSnapshotId: id, playbookSnapshot: null })
          .where(and(eq(scriptStageRuns.id, row.id), eq(scriptStageRuns.accountId, row.accountId)))
      }
      return rows.length
    })
    if (!count) break
  }
}
