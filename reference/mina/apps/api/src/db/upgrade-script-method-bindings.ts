import type { Sql } from 'postgres'

export interface ScriptMethodBindingUpgradeResult {
  candidates: number
  updated: number
  dryRun: boolean
}

/**
 * Binds legacy scripts that predate script-level method selection to the
 * account's current default. The operation is deliberately opt-in: callers
 * can inspect the candidate count first and run it with writers paused.
 */
export async function upgradeScriptMethodBindings(client: Sql, options: { dryRun?: boolean } = {}): Promise<ScriptMethodBindingUpgradeResult> {
  const dryRun = options.dryRun ?? true
  const [row] = await client<{ count: string }[]>`
    SELECT count(*)::text AS count
    FROM scripts s
    WHERE s.playbook_id IS NULL
      AND s.market_trial_listing_id IS NULL
      AND s.deleted_at IS NULL
      AND EXISTS (
        SELECT 1 FROM script_playbooks p
        WHERE p.account_id = s.account_id
          AND p.is_default = true
          AND p.deleted_at IS NULL
      )
  `
  const candidates = Number(row?.count ?? 0)
  if (dryRun || candidates === 0) return { candidates, dryRun, updated: 0 }

  const result = await client`
    UPDATE scripts s
    SET playbook_id = p.id, updated_at = now()
    FROM script_playbooks p
    WHERE s.playbook_id IS NULL
      AND s.market_trial_listing_id IS NULL
      AND s.deleted_at IS NULL
      AND p.account_id = s.account_id
      AND p.is_default = true
      AND p.deleted_at IS NULL
  `
  return { candidates, dryRun: false, updated: result.count }
}
