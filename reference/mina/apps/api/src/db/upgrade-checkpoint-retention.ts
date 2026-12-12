import type { Sql } from 'postgres'

/** Keeps the recovery topology independent from disposable snapshot details.
 * No policy changes and no expirations; reruns never reconstruct expired payloads. */
export async function upgradeCheckpointRetention(client: Sql) {
  await client`ALTER TABLE script_checkpoints ADD COLUMN IF NOT EXISTS owned_document_ids jsonb,
    ADD COLUMN IF NOT EXISTS restored_from_id text, ADD COLUMN IF NOT EXISTS details_expired_at timestamptz`
  let after = ''
  for (;;) {
    const rows = await client<{ id: string }[]>`SELECT id FROM script_checkpoints
      WHERE id > ${after} AND owned_document_ids IS NULL AND record IS NOT NULL ORDER BY id LIMIT 100`
    if (!rows.length) break
    await client`UPDATE script_checkpoints SET owned_document_ids = record->'ownedDocumentIds',
      restored_from_id = record->>'restoredFromId' WHERE id IN ${client(rows.map(row => row.id))}
      AND owned_document_ids IS NULL AND details_expired_at IS NULL`
    after = rows.at(-1)!.id
  }
  await client`ALTER TABLE script_checkpoints ALTER COLUMN record DROP NOT NULL`
  await client`CREATE INDEX IF NOT EXISTS script_checkpoints_retention_idx ON script_checkpoints(created_at,id)
    WHERE details_expired_at IS NULL AND record IS NOT NULL AND owned_document_ids IS NOT NULL`
  await client`CREATE INDEX IF NOT EXISTS script_checkpoints_restore_reference_idx ON script_checkpoints
    (account_id,stage_run_id,(coalesce(restored_from_id, record->>'restoredFromId'))) WHERE details_expired_at IS NULL`
  await client`CREATE INDEX IF NOT EXISTS script_configuration_requests_checkpoint_idx ON script_configuration_requests(account_id,(response->>'checkpointId'))`
  await client`CREATE INDEX IF NOT EXISTS script_configuration_requests_restored_checkpoint_idx ON script_configuration_requests(account_id,(response->'checkpoint'->>'id'))`
  await client`CREATE INDEX IF NOT EXISTS script_rollback_previews_checkpoint_idx ON script_rollback_previews(account_id,stage_run_id,(preview->>'checkpointId'),expires_at)`
  await client`CREATE INDEX IF NOT EXISTS script_session_messages_checkpoint_idx ON script_session_messages(account_id,(body->'inputScope'->>'checkpointId'))`
}
