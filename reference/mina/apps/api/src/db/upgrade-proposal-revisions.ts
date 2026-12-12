import type { Sql } from 'postgres'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import { scriptDocumentProposals, scriptDocumentProposalRevisions } from './schema'
import { initialProposalRevisions } from '../modules/screenwriting/proposal-revisions'

/** Rehearse offline; pause old writers for cutover. Each bounded batch commits
 * bodies and pointers together, preserving IDs, timestamps, decisions and status. */
export async function upgradeProposalRevisions(client: Sql, options: { backfill?: boolean } = {}) {
  await client`ALTER TABLE script_document_proposals
    ADD COLUMN IF NOT EXISTS current_revision_id text,
    ADD COLUMN IF NOT EXISTS details_expired_at timestamptz,
    ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 0`
  await client`CREATE UNIQUE INDEX IF NOT EXISTS script_document_proposals_owner_uidx ON script_document_proposals(id,account_id)`
  await client`CREATE TABLE IF NOT EXISTS script_document_proposal_revisions (
    id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id), proposal_id text NOT NULL,
    sequence integer NOT NULL, before_content text, after_content text NOT NULL,
    change_kind text NOT NULL, authored_at timestamptz NOT NULL, created_at timestamptz NOT NULL,
    before_content_hash text, after_content_hash text NOT NULL,
    CONSTRAINT script_proposal_revisions_owner_fk FOREIGN KEY(proposal_id,account_id) REFERENCES script_document_proposals(id,account_id) ON DELETE CASCADE,
    CONSTRAINT script_proposal_revisions_sequence_check CHECK(sequence >= 0))`
  // A revision whose body continues the previous one stores no second copy.
  await client`ALTER TABLE script_document_proposal_revisions ALTER COLUMN before_content DROP NOT NULL`
  await client`CREATE UNIQUE INDEX IF NOT EXISTS script_proposal_revisions_sequence_uidx ON script_document_proposal_revisions(proposal_id,sequence)`
  await client`CREATE INDEX IF NOT EXISTS script_proposal_revisions_proposal_idx ON script_document_proposal_revisions(account_id,proposal_id,sequence)`
  // Structure-only rollouts leave existing rows on the legacy read fallback.
  if (options.backfill === false) return
  const db = drizzle({ client })
  for (;;) {
    const count = await db.transaction(async tx => {
      const rows = await tx.select().from(scriptDocumentProposals).where(and(isNull(scriptDocumentProposals.currentRevisionId), isNull(scriptDocumentProposals.detailsExpiredAt)))
        .orderBy(asc(scriptDocumentProposals.id)).limit(10).for('update')
      for (const row of rows) {
        const initial = initialProposalRevisions({ ...row, timestamp: row.createdAt })
        await tx.insert(scriptDocumentProposalRevisions).values(initial.rows)
        await tx.update(scriptDocumentProposals).set({ currentRevisionId: initial.currentRevisionId, revision: initial.revision,
          proposedContent: '', revisions: [] }).where(and(eq(scriptDocumentProposals.id, row.id), eq(scriptDocumentProposals.accountId, row.accountId)))
      }
      return rows.length
    })
    if (!count) break
  }
}
