import type { Sql } from 'postgres'

/** Availability markers and reference indexes only; never enables cleanup. */
export async function upgradeProposalRetention(client: Sql) {
  await client`ALTER TABLE script_document_proposals ADD COLUMN IF NOT EXISTS details_expired_at timestamptz`
  await client`CREATE INDEX IF NOT EXISTS script_document_proposals_retention_idx ON script_document_proposals(updated_at,id)
    WHERE details_expired_at IS NULL AND current_revision_id IS NOT NULL AND status IN ('applied','rejected')`
  await client`CREATE INDEX IF NOT EXISTS script_step_outputs_proposal_reference_idx ON script_step_run_outputs(proposal_id)`
  await client`CREATE INDEX IF NOT EXISTS script_messages_proposal_ids_idx ON script_session_messages USING gin ((body->'proposalIds'))`
  await client`CREATE INDEX IF NOT EXISTS script_messages_artifacts_idx ON script_session_messages USING gin ((body->'artifacts'))`
  await client`CREATE INDEX IF NOT EXISTS script_cast_sources_idx ON script_cast_entries USING gin (sources)`
  await client`CREATE INDEX IF NOT EXISTS script_round_proposal_ids_idx ON script_generation_rounds USING gin ((record->'lastGeneration'->'proposalIds'))`
  await client`CREATE INDEX IF NOT EXISTS script_events_proposal_ids_idx ON script_run_events USING gin ((payload->'proposalIds'))`
}
