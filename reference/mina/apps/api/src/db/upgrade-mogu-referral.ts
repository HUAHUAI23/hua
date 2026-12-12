import type { Sql } from 'postgres'

/** Additive and repeatable; existing users have no assigned Mogu invitation code. */
export async function upgradeMoguReferral(client: Sql) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await tx`ALTER TABLE users ADD COLUMN IF NOT EXISTS mogu_invite_code text`
  })
}
