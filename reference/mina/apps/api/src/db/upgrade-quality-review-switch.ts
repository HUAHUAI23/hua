import type { Sql } from 'postgres'

/**
 * Additive and repeatable: existing layers get no value, so every project and canvas follows the
 * level above, which with nothing set anywhere is the platform's AI quality review switch.
 */
export async function upgradeQualityReviewSwitch(client: Sql) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await tx`ALTER TABLE generation_profiles ADD COLUMN IF NOT EXISTS quality_review boolean`
  })
}
