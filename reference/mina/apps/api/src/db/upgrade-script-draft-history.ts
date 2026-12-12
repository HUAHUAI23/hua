import type { Sql } from 'postgres'

/** Draft comparisons are separate from adopted document versions and checkpoint recovery. */
export async function upgradeScriptDraftHistory(client: Sql) {
  await client`ALTER TABLE script_document_proposals ADD COLUMN IF NOT EXISTS revisions jsonb NOT NULL DEFAULT '[]'::jsonb`
}
