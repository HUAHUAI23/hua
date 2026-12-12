import type { Sql } from 'postgres'
import { ScriptCheckpointRecordSchema, scriptCheckpointSummary, scriptCheckpointSearchText } from '@mina/contracts/modules/screenwriting'

/** Run before switching list readers. Backfills only bounded batches and never changes snapshots. */
export async function upgradeCheckpointSummaries(client: Sql) {
  await client`ALTER TABLE script_checkpoints
    ADD COLUMN IF NOT EXISTS script_id text, ADD COLUMN IF NOT EXISTS stage integer,
    ADD COLUMN IF NOT EXISTS created_at timestamptz, ADD COLUMN IF NOT EXISTS summary jsonb,
    ADD COLUMN IF NOT EXISTS search_text text`
  let after = ''
  for (;;) {
    const rows = await client<{ id: string; record: unknown }[]>`SELECT id, record FROM script_checkpoints
      WHERE summary IS NULL AND id > ${after} ORDER BY id LIMIT 100`
    if (!rows.length) break
    await client.begin(async tx => {
      for (const row of rows) {
        const record = ScriptCheckpointRecordSchema.parse(row.record)
        const summary = scriptCheckpointSummary(record)
        await tx`UPDATE script_checkpoints SET script_id = ${record.scriptId}, stage = ${record.stage},
          created_at = ${record.createdAt}, summary = ${JSON.stringify(summary)}::text::jsonb,
          search_text = ${scriptCheckpointSearchText(summary)} WHERE id = ${row.id} AND summary IS NULL`
      }
    })
    after = rows.at(-1)!.id
  }
  await client`ALTER TABLE script_checkpoints ALTER COLUMN script_id SET NOT NULL, ALTER COLUMN stage SET NOT NULL,
    ALTER COLUMN created_at SET NOT NULL, ALTER COLUMN summary SET NOT NULL, ALTER COLUMN search_text SET NOT NULL`
  await client`CREATE INDEX IF NOT EXISTS script_checkpoints_history_idx ON script_checkpoints(account_id, script_id, created_at, id)`
  await client`CREATE INDEX IF NOT EXISTS script_checkpoints_stage_history_idx ON script_checkpoints(account_id, script_id, stage, created_at, id)`
}
