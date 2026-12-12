import type { Sql } from 'postgres'

/** Additive. Existing running rows stay ambiguous unless they already have a provider task id. */
export async function upgradeTaskProviderReceipts(client: Sql) {
  await client.begin(async tx => {
    await tx`CREATE TABLE IF NOT EXISTS task_provider_receipts (
      task_id text PRIMARY KEY REFERENCES tasks(id),
      account_id text NOT NULL REFERENCES accounts(id),
      submission_token text NOT NULL,
      state text NOT NULL,
      result jsonb,
      finalized_output jsonb,
      processed_output jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT task_provider_receipts_state_check CHECK (state IN ('submitting', 'unknown', 'ready')),
      CONSTRAINT task_provider_receipts_result_check CHECK ((state = 'ready') = (result IS NOT NULL))
    )`
  })
}
