import type { Sql } from 'postgres'

/** Additive and repeatable; existing users have no saved theme and keep following their device. */
export async function upgradeThemePreference(client: Sql) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await tx`ALTER TABLE users ADD COLUMN IF NOT EXISTS preferred_theme text`
  })
}
