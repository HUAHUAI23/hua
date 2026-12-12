import type { Sql } from 'postgres'

/**
 * Additive and repeatable: a review binding keeps the upstream's answer behind its last failure
 * (docs/design/media-review/binding-resilience.md). Existing rows have none until they fail again.
 */
export async function upgradeMediaReviewDiagnostics(client: Sql) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await tx`ALTER TABLE media_review_bindings ADD COLUMN IF NOT EXISTS error_detail jsonb`
  })
}
