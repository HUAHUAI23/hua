import type { Sql, TransactionSql } from 'postgres'
import { normalizeScriptStage, type PlaybookStage } from '@mina/contracts/modules/screenwriting'
import { ensureScriptReferenceFunctions } from './script-reference-functions'

/**
 * Workflow capabilities (docs/design/workflow-capabilities): stages carry their own
 * capabilities instead of a fixed role. Methods (own, platform default, market packs)
 * are converted; script runtime data written against the old shape is removed, since
 * the new engine reads only the new shape.
 *
 * Idempotent. Run with writers stopped; `purgeScripts` deletes every script and its
 * runtime history and must be confirmed explicitly.
 */
export async function upgradeWorkflowCapabilities(client: Sql, options: { purgeScripts: boolean }) {
  await client.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '5s'`
    await convertPlaybookStages(tx)
    await convertMarketContents(tx)
    await convertPlatformDefaults(tx)
    if (options.purgeScripts) await purgeScriptRuntime(tx)
    await tx`ALTER TABLE scripts DROP COLUMN IF EXISTS batch_size`
    await tx`DROP INDEX IF EXISTS script_documents_outline_source_idx`
    await tx`DROP INDEX IF EXISTS script_document_versions_outline_source_idx`
    await tx`DROP INDEX IF EXISTS script_document_proposals_outline_source_idx`
    await tx`ALTER TABLE script_documents DROP COLUMN IF EXISTS outline_source`
    await tx`ALTER TABLE script_document_proposals DROP COLUMN IF EXISTS outline_source`
    await tx`ALTER TABLE script_document_versions DROP COLUMN IF EXISTS outline_source`
    await tx`ALTER TABLE script_document_versions ADD COLUMN IF NOT EXISTS basis_refs jsonb`
    // The round reference function no longer reads the removed outline link; its index is rebuilt with it.
    await ensureScriptReferenceFunctions(tx)
    await tx`REINDEX INDEX script_rounds_version_refs_idx`
  })
}

type LegacyStage = Record<string, unknown> & { stage: number; locale?: string; title?: string; role?: string
  batching?: { size?: number; startStep?: number }; steps?: Array<Record<string, unknown>> }

const presetTitles: Record<string, Record<string, string>> = {
  episode_outline: { 'zh-Hans': '分集细纲', en: 'Episode outlines' },
  episode_script: { 'zh-Hans': '分集正文', en: 'Episode scripts' },
}

/** The one place the old stage shape is read. */
export function upgradeStageV3(stage: LegacyStage): PlaybookStage {
  const { role, gate: _gate, batching, contentFormat: _format, outputModel: _model, title, ...rest } = stage
  const locale = stage.locale === 'en' ? 'en' : 'zh-Hans'
  const preset = role === 'episode_outline' || role === 'episode_script' ? role : undefined
  const named = title?.replace(/（可选）$|\s*\(optional\)$/i, '').replace(/^故事构思$/, '梗概').replace(/^整体故事$/, '大纲')
    .replace(/^Story concept$/, 'Synopsis').replace(/^Overall story$/, 'Outline')
  const steps = (stage.steps ?? []).map(({ reads: _reads, readBindings: _bindings, context, ...step }) => {
    const policy = context as { mode?: string; includeInitialInput?: boolean; sources?: unknown[]; base?: { kind?: string } } | undefined
    if (!policy || policy.mode === 'default') return step
    const sources = [...(policy.sources ?? []), ...(policy.mode === 'custom' && policy.base?.kind === 'step_final' ? [policy.base] : [])]
    return { ...step, context: { includeInitialInput: policy.includeInitialInput ?? policy.mode !== 'custom',
      ...(policy.mode === 'custom' || policy.sources ? { sources } : {}) } }
  })
  return normalizeScriptStage({
    ...(rest as unknown as PlaybookStage), locale,
    title: named || presetTitles[preset ?? '']?.[locale] || (locale === 'en' ? `Stage ${stage.stage}` : `阶段 ${stage.stage}`),
    ...(preset ? { preset } : {}),
    ...(batching ? { episodic: { batchSize: Math.min(20, Math.max(1, batching.size ?? 1)), resumeStep: batching.startStep ?? 1, continuity: role === 'episode_script' ? 2 : 0 } } : {}),
    steps: steps as PlaybookStage['steps'],
  })
}

const isLegacy = (stage: Record<string, unknown>) => 'role' in stage || 'batching' in stage || 'gate' in stage

async function convertPlaybookStages(tx: TransactionSql) {
  const [legacy] = await tx<{ exists: boolean }[]>`SELECT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_name = 'script_playbook_stages' AND column_name = 'role') AS exists`
  await tx`ALTER TABLE script_playbook_stages ADD COLUMN IF NOT EXISTS preset text, ADD COLUMN IF NOT EXISTS episodic jsonb`
  if (legacy?.exists) {
    const rows = await tx<Array<LegacyStage & { id: string }>>`SELECT id, stage, role, title, locale, instruction, deliverable, steps, batching, gate
      FROM script_playbook_stages`
    for (const row of rows) {
      const { id, ...legacyStage } = row
      const stage = upgradeStageV3({ ...legacyStage, source: 'override' })
      await tx`UPDATE script_playbook_stages SET title = ${stage.title}, preset = ${stage.preset ?? null},
        episodic = ${stage.episodic ? JSON.stringify(stage.episodic) : null}::text::jsonb,
        deliverable = ${JSON.stringify(stage.deliverable)}::text::jsonb, steps = ${JSON.stringify(stage.steps)}::text::jsonb
        WHERE id = ${id}`
    }
    await tx`ALTER TABLE script_playbook_stages DROP COLUMN role, DROP COLUMN IF EXISTS gate, DROP COLUMN IF EXISTS batching, DROP COLUMN IF EXISTS content_format`
  }
  await tx`ALTER TABLE script_playbook_stages ALTER COLUMN title SET NOT NULL`
}

async function convertMarketContents(tx: TransactionSql) {
  const rows = await tx<Array<{ id: string; content: { kind: string; script?: { stages: LegacyStage[] } } }>>`
    SELECT id, content FROM market_contents WHERE kind = 'script' AND structure_tag <> 'script:v4'`
  for (const row of rows) {
    const script = row.content.script
    const content = script ? { ...row.content, script: { ...script, stages: script.stages.map(stage => isLegacy(stage) ? upgradeStageV3(stage) : stage) } } : row.content
    await tx`UPDATE market_contents SET content = ${JSON.stringify(content)}::text::jsonb, structure_tag = 'script:v4' WHERE id = ${row.id}`
  }
}

async function convertPlatformDefaults(tx: TransactionSql) {
  const rows = await tx<Array<{ id: string; content: { byLocale?: Record<string, { stages: LegacyStage[] }> } }>>`
    SELECT id, content FROM platform_default_packs WHERE kind = 'script_method'`
  for (const row of rows) {
    const byLocale = Object.fromEntries(Object.entries(row.content.byLocale ?? {}).map(([locale, entry]) =>
      [locale, { ...entry, stages: entry.stages.map(stage => isLegacy(stage) ? upgradeStageV3(stage) : stage) }]))
    await tx`UPDATE platform_default_packs SET content = ${JSON.stringify({ ...row.content, byLocale })}::text::jsonb WHERE id = ${row.id}`
  }
}

/** Scripts and everything they recorded; methods, their modules and the studio stay. */
const SCRIPT_RUNTIME_TABLES = [
  'scripts', 'script_episodes', 'script_episode_changes', 'script_cast_entries', 'script_cast_sync_jobs',
  'script_documents', 'script_document_versions', 'script_document_proposals', 'script_document_proposal_revisions',
  'script_sessions', 'script_session_messages', 'script_stage_runs', 'script_step_runs', 'script_step_run_outputs',
  'script_playbook_snapshots', 'script_shared_playbook_snapshots', 'script_generation_configs', 'script_delivery_checks',
  'script_generation_rounds', 'script_generation_targets', 'script_generation_target_chunks', 'script_checkpoints', 'script_basis_links',
  'script_rollback_previews', 'script_configuration_requests', 'script_run_events', 'script_event_streams',
  'script_model_progress', 'script_llm_calls', 'script_llm_call_payloads', 'script_llm_call_results',
]

async function purgeScriptRuntime(tx: TransactionSql) {
  const present = (await tx<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename = ANY(${SCRIPT_RUNTIME_TABLES})`).map(row => row.tablename)
  const external = await tx<{ owner: string; target: string }[]>`
    SELECT owner.relname AS owner, target.relname AS target
    FROM pg_constraint c JOIN pg_class owner ON owner.oid = c.conrelid
    JOIN pg_class target ON target.oid = c.confrelid JOIN pg_namespace ns ON ns.oid = target.relnamespace
    WHERE c.contype = 'f' AND ns.nspname = current_schema() AND target.relname = ANY(${present}) AND NOT owner.relname = ANY(${present})`
  if (external.length) throw new Error(`Refusing to purge scripts referenced by other modules: ${external.map(item => `${item.owner} -> ${item.target}`).join(', ')}`)
  if (present.length) await tx.unsafe(`TRUNCATE ${present.map(name => `"${name}"`).join(', ')} RESTRICT`)
}
