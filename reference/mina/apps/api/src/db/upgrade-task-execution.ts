import type { Sql } from 'postgres'

/** Additive upgrade. Stop the old single-instance scheduler before applying it. */
export async function upgradeTaskExecution(client: Sql) {
  await client.begin(async tx => {
    await tx`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS lease_token text, ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz`
    await tx`CREATE INDEX IF NOT EXISTS tasks_execution_lease_idx ON tasks (status, lease_expires_at)`
    await tx`ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_execution_lease_check`
    await tx`ALTER TABLE tasks ADD CONSTRAINT tasks_execution_lease_check CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL))`
  })
}
