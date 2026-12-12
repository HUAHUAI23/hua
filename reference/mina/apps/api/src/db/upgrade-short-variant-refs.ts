import type { Sql } from 'postgres'

/**
 * State refs become short and unique per asset scope (`var_char-1-base`), so the database-wide
 * unique index goes. Existing refs are kept: storyboards and prompts that cite them still resolve.
 */
export async function upgradeShortVariantRefs(client: Sql) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await tx`DROP INDEX IF EXISTS story_asset_variants_ref_key_uidx`
  })
}
