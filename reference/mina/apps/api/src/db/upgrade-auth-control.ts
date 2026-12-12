import type { Sql } from 'postgres'

/** Additive, repeatable upgrade; never deletes authentication history or existing limits. */
export async function upgradeAuthControl(client: Sql) {
  await client.begin(async tx => {
    await tx`CREATE TABLE IF NOT EXISTS auth_settings (
      id text PRIMARY KEY, policy jsonb NOT NULL, revision integer NOT NULL,
      updated_by_user_id text REFERENCES users(id), updated_at timestamptz NOT NULL DEFAULT now()
    )`
    await tx`ALTER TABLE registration_ip_blocks ADD COLUMN IF NOT EXISTS reset_at timestamptz`
  })
}
