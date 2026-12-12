import type { Sql } from 'postgres'

/** Built-in reference module keys (M01–M41); custom modules use other keys. */
const BUILTIN_KEY = '^M[0-9]{2}$'

/**
 * Step 1, before the new image starts: additive and repeatable, and safe for
 * both images. New columns are nullable or carry a constant default, and the
 * module columns the new code no longer writes stop being required.
 */
export async function prepareMethodOrchestration(client: Sql) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await tx`ALTER TABLE scripts ADD COLUMN IF NOT EXISTS creative_notes text`
    await tx`ALTER TABLE scripts ADD COLUMN IF NOT EXISTS follow_latest_method boolean NOT NULL DEFAULT false`
    await tx`ALTER TABLE script_step_runs ADD COLUMN IF NOT EXISTS module_names jsonb NOT NULL DEFAULT '{}'::jsonb`
    await tx`ALTER TABLE script_step_runs ADD COLUMN IF NOT EXISTS routing jsonb`
    await tx`ALTER TABLE script_stage_runs ADD COLUMN IF NOT EXISTS auto_continue boolean NOT NULL DEFAULT false`
    for (const column of ['kind', 'purpose']) {
      const [present] = await tx`SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'script_playbook_modules' AND column_name = ${column}`
      if (present) await tx.unsafe(`ALTER TABLE script_playbook_modules ALTER COLUMN ${column} DROP NOT NULL`)
    }
  })
}

export interface MethodOrchestrationFinalizeReport {
  droppedColumns: string[]
  /** Built-in modules no step of their method uses, removed from account methods. */
  unusedBuiltinModules: number
}

/**
 * Step 2, once the new image is serving: drops the module columns nothing
 * reads any more and soft-deletes built-in modules that no step of their own
 * method uses. Account methods only: the system method and market shells store
 * no module rows. Repeatable; `dryRun` reports without writing.
 */
export async function finalizeMethodOrchestration(client: Sql, options: { dryRun?: boolean } = {}): Promise<MethodOrchestrationFinalizeReport> {
  let report: MethodOrchestrationFinalizeReport = { droppedColumns: [], unusedBuiltinModules: 0 }
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    const legacy = await tx<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'script_playbook_modules'
        AND column_name IN ('kind', 'purpose', 'reads', 'redlines', 'model_tier') ORDER BY column_name`
    const unused = await tx<{ id: string }[]>`
      SELECT m.id FROM script_playbook_modules m
      JOIN script_playbooks p ON p.id = m.playbook_id AND p.account_id = m.account_id
      WHERE m.deleted_at IS NULL AND p.deleted_at IS NULL AND coalesce(p.is_system, false) = false AND p.market_listing_id IS NULL
        AND m.module_key ~ ${BUILTIN_KEY}
        AND NOT EXISTS (
          SELECT 1 FROM script_playbook_stages s
          CROSS JOIN LATERAL jsonb_array_elements(s.steps) step
          WHERE s.playbook_id = m.playbook_id AND s.locale = m.locale AND s.deleted_at IS NULL
            AND (step->'modules' ? m.module_key OR coalesce(step->'mayActivate', '[]'::jsonb) ? m.module_key))`
    report = { droppedColumns: legacy.map(row => row.column_name), unusedBuiltinModules: unused.length }
    if (options.dryRun) return
    if (unused.length) {
      await tx`UPDATE script_playbook_modules SET deleted_at = now(), updated_at = now()
        WHERE id IN ${tx(unused.map(row => row.id))}`
    }
    for (const { column_name } of legacy) await tx.unsafe(`ALTER TABLE script_playbook_modules DROP COLUMN IF EXISTS ${column_name}`)
  })
  return report
}
