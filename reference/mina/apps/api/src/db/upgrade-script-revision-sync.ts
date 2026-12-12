/**
 * Upgrade for revision, sync and the screenwriting storage rework
 * (docs/design/script-revision-sync). Repeatable.
 *
 * Structure: nullable columns, one dropped NOT NULL and the episode-change table,
 * so nothing is rewritten. Slimming (`slim`) rewrites old rows into the shapes new code
 * writes; every reader still accepts the old shapes, so it can run at any time,
 * in bounded batches, and stop anywhere. Disk space returns only after a
 * `VACUUM FULL` (or pg_repack) of the touched tables, which is a separate,
 * deliberate maintenance step.
 */
import type { Sql } from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { ScriptCheckpointDocument } from '@mina/contracts/modules/screenwriting'
import type { MinaDbClient } from './client'
import { checkHash } from '../modules/screenwriting/validation/core'
import { DrizzleGenerationTargetStore } from '../modules/screenwriting/generation-target-store.drizzle-repository'

export async function upgradeScriptRevisionSync(client: Sql) {
  await client`ALTER TABLE script_documents ADD COLUMN IF NOT EXISTS basis_refs jsonb`
  await client`ALTER TABLE script_document_proposals ADD COLUMN IF NOT EXISTS purpose text, ADD COLUMN IF NOT EXISTS basis_refs jsonb`
  await client`ALTER TABLE script_document_proposal_revisions ALTER COLUMN before_content DROP NOT NULL`
  await client`CREATE TABLE IF NOT EXISTS "script_episode_changes" (
    "id" text PRIMARY KEY, "account_id" text NOT NULL, "script_id" text NOT NULL, "kind" text NOT NULL, "summary" text NOT NULL,
    "undo" jsonb NOT NULL, "undone_at" timestamp with time zone, "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "script_episode_changes_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "accounts"("id"),
    CONSTRAINT "script_episode_changes_script_id_scripts_id_fk" FOREIGN KEY ("script_id") REFERENCES "scripts"("id"))`
  await client`CREATE INDEX IF NOT EXISTS "script_episode_changes_script_idx" ON "script_episode_changes" ("account_id", "script_id", "created_at")`
}

type Progress = (table: string, rows: number) => void
// Bodies are bound as text: postgres-js JSON-encodes a parameter it sees as json/jsonb
// (unless drizzle has wrapped the client), which would store a string, not the object.
const BATCH = 200

/** Rewrites stored copies into reference form. Returns rows touched per table. */
export async function slimScriptStorage(client: Sql, progress: Progress = () => {}) {
  const touched = { checkpoints: 0, deliveryChecks: 0, rounds: 0, proposalRevisions: 0 }

  // Checkpoints: full entries for owned documents, a version map for the rest.
  for (let after = ''; ;) {
    const rows = await client<{ id: string; record: { ownedDocumentIds: string[]; beforeDocuments: ScriptCheckpointDocument[]; afterDocuments: ScriptCheckpointDocument[] } }[]>`
      SELECT id, record FROM script_checkpoints WHERE id > ${after} AND record IS NOT NULL AND NOT (record ? 'scopeVersions') ORDER BY id LIMIT ${BATCH}`
    if (!rows.length) break
    for (const row of rows) {
      const owned = new Set(row.record.ownedDocumentIds)
      const record = { ...row.record,
        beforeDocuments: row.record.beforeDocuments.filter(item => owned.has(item.id)),
        afterDocuments: row.record.afterDocuments.filter(item => owned.has(item.id)),
        scopeVersions: Object.fromEntries(row.record.afterDocuments.filter(item => !owned.has(item.id)).map(item => [item.id, [item.version, item.finalizedVersion]])) }
      await client`UPDATE script_checkpoints SET record = ${JSON.stringify(record)}::text::jsonb WHERE id = ${row.id}`
    }
    touched.checkpoints += rows.length; progress('script_checkpoints', touched.checkpoints)
    after = rows.at(-1)!.id
  }

  // Delivery checks: the hash of each body checked, never the body.
  for (let after = ''; ;) {
    const rows = await client<{ id: string; record: { inputSnapshot: { documents: Array<{ content?: string; contentHash?: string }> } } }[]>`
      SELECT id, record FROM script_delivery_checks WHERE id > ${after}
        AND jsonb_path_exists(record, '$.inputSnapshot.documents[*].content') ORDER BY id LIMIT ${BATCH}`
    if (!rows.length) break
    for (const row of rows) {
      const documents = row.record.inputSnapshot.documents.map(({ content, ...document }) => ({ ...document,
        contentHash: document.contentHash ?? checkHash(content ?? '') }))
      await client`UPDATE script_delivery_checks SET record = jsonb_set(record, '{inputSnapshot,documents}', ${JSON.stringify(documents)}::text::jsonb) WHERE id = ${row.id}`
    }
    touched.deliveryChecks += rows.length; progress('script_delivery_checks', touched.deliveryChecks)
    after = rows.at(-1)!.id
  }

  // Rounds whose drafts became proposals: drop the round's copies and release target bodies.
  const targets = new DrizzleGenerationTargetStore(drizzle({ client }) as unknown as MinaDbClient)
  for (let after = ''; ;) {
    const rows = await client<{ id: string; account_id: string }[]>`
      SELECT id, account_id FROM script_generation_rounds WHERE id > ${after} AND record->'candidate'->>'status' = 'proposed'
        AND (jsonb_array_length(coalesce(record->'lastGeneration'->'patches', '[]'::jsonb)) > 0 OR record->'candidate' ? 'comparisonBases'
          OR jsonb_array_length(coalesce(record->'targetTasks', '[]'::jsonb)) > 0
          OR EXISTS (SELECT 1 FROM script_generation_targets target WHERE target.round_id = script_generation_rounds.id AND target.content_length > 0))
      ORDER BY id LIMIT ${BATCH}`
    if (!rows.length) break
    for (const row of rows) {
      // Each write is repeatable on its own, so a stop between them is resumed by the next run.
      await client`UPDATE script_generation_rounds SET record = jsonb_set(jsonb_set(record #- '{candidate,comparisonBases}',
        '{lastGeneration,patches}', '[]'::jsonb, false), '{targetTasks}', '[]'::jsonb, true) WHERE id = ${row.id}`
      await targets.releaseBodies(row.account_id, row.id)
    }
    touched.rounds += rows.length; progress('script_generation_rounds', touched.rounds)
    after = rows.at(-1)!.id
  }

  // Draft revisions: a `before` equal to the previous revision's `after` is implied.
  touched.proposalRevisions += (await client`UPDATE script_document_proposal_revisions r SET before_content = NULL
    FROM script_document_proposal_revisions p WHERE p.proposal_id = r.proposal_id AND p.sequence = r.sequence - 1
      AND r.before_content IS NOT NULL AND r.before_content = p.after_content`).count
  touched.proposalRevisions += (await client`UPDATE script_document_proposal_revisions SET before_content = NULL
    WHERE sequence = 0 AND before_content IS NOT NULL AND before_content = after_content`).count
  progress('script_document_proposal_revisions', touched.proposalRevisions)
  return touched
}
