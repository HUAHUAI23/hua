import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { getTableName, isTable } from 'drizzle-orm'
import postgres from 'postgres'
import { validateWorkflow, type PlaybookStage } from '@mina/contracts/modules/screenwriting'

import { createSchemaTables } from '../test/db/create-schema-tables'
import * as workbench from './script-workbench-schema'
import { upgradeStageV3, upgradeWorkflowCapabilities } from './upgrade-workflow-capabilities'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `workflow_capabilities_${crypto.randomUUID().replaceAll('-', '')}`

/** A stage as methods stored it before stages carried their own capabilities. */
const legacyStage = (stage: number, role: string, docType: string, title?: string) => ({
  stage, role, ...(title ? { title } : {}), contentFormat: 'freeform', outputModel: 'isolated_steps', locale: 'zh-Hans', instruction: `指令 ${stage}`,
  deliverable: [{ id: 'sec_body', title: docType, placeholder: '', docType }],
  ...(role === 'preparation' ? {} : { batching: { unit: 'episode', size: role === 'episode_outline' ? 4 : 1, startStep: 1 } }),
  ...(role === 'episode_outline' ? { gate: { kind: 'episode_count', min: 1, max: 10000 } } : {}),
  steps: [1, 2].map(no => ({ id: `step_${stage}_${no}`, no, title: `步骤 ${no}`, modules: [], mayActivate: [], reads: [], readBindings: [], checkpoint: 'required',
    context: no === 2 ? { mode: 'custom', includeInitialInput: false, sources: [], base: { kind: 'step_final', stage, step: 1, stepId: `step_${stage}_1` } } : { mode: 'timeline', includeInitialInput: true },
    writes: [{ docType: no === 2 ? docType : 'step_result', ownerStepId: `step_${stage}_${no}`, sectionId: 'sec_body', scope: role === 'preparation' ? 'stage' : 'cursor_each', mode: 'transform' }] })),
})

describe.skipIf(!url)('workflow capabilities upgrade', () => {
  let admin: postgres.Sql, client: postgres.Sql
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 1, onnotice: () => {} })
    const tables = Object.values(workbench).filter(isTable).map(getTableName)
    await createSchemaTables(client, ['accounts', 'users', ...tables, 'script_shared_playbook_snapshots', 'market_contents', 'platform_default_packs'])
    // The shape before: stage roles and gates, the script batch size and outline links.
    await client.unsafe(`ALTER TABLE script_playbook_stages DROP COLUMN preset, DROP COLUMN episodic, ALTER COLUMN title DROP NOT NULL,
      ADD COLUMN role text NOT NULL DEFAULT 'preparation', ADD COLUMN content_format text NOT NULL DEFAULT 'freeform', ADD COLUMN gate jsonb, ADD COLUMN batching jsonb;
      ALTER TABLE scripts ADD COLUMN batch_size integer NOT NULL DEFAULT 5;
      DROP TRIGGER script_basis_links_insert ON script_document_versions; DROP TRIGGER script_basis_links_update ON script_document_versions;
      DROP TRIGGER script_basis_links_delete ON script_document_versions;
      ALTER TABLE script_document_versions DROP COLUMN basis_refs;
      ALTER TABLE script_documents ADD COLUMN outline_source jsonb; ALTER TABLE script_document_versions ADD COLUMN outline_source jsonb;
      ALTER TABLE script_document_proposals ADD COLUMN outline_source jsonb;`)
    await client`INSERT INTO users(id,email) VALUES ('user','upgrade@example.test')`
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('account','user','Upgrade','upgrade')`
    await client`INSERT INTO script_playbooks(id,account_id,name,locale,stage_order) VALUES ('method','account','Mine','zh-Hans','[2,3,4]'::jsonb)`
    for (const stage of [legacyStage(2, 'preparation', 'outline_package', '整体故事（可选）'), legacyStage(3, 'episode_outline', 'episode_beatsheet'), legacyStage(4, 'episode_script', 'episode_screenplay')]) {
      await client`INSERT INTO script_playbook_stages(id,account_id,playbook_id,stage,role,title,locale,instruction,deliverable,steps,gate,batching)
        VALUES (${`stage-${stage.stage}`},'account','method',${stage.stage},${stage.role},${stage.title ?? null},'zh-Hans',${stage.instruction},
          ${JSON.stringify(stage.deliverable)}::text::jsonb,${JSON.stringify(stage.steps)}::text::jsonb,
          ${'gate' in stage ? JSON.stringify(stage.gate) : null}::text::jsonb,${'batching' in stage ? JSON.stringify(stage.batching) : null}::text::jsonb)`
    }
    const market = { kind: 'script', locale: 'zh-Hans', script: { stageOrder: [1, 2], stages: [legacyStage(1, 'episode_outline', 'episode_beatsheet'), legacyStage(2, 'episode_script', 'episode_screenplay')], modules: [] } }
    await client`INSERT INTO market_contents(id,kind,locale,structure_tag,module_count,coverage,byte_size,content)
      VALUES ('content','script','zh-Hans','script:v3',0,'{}'::jsonb,1,${JSON.stringify(market)}::text::jsonb)`
    await client`INSERT INTO platform_default_packs(id,kind,content) VALUES ('platform','script_method',
      ${JSON.stringify({ byLocale: { 'zh-Hans': { stageOrder: [1], stages: [legacyStage(1, 'preparation', 'synopsis_package', '故事构思（可选）')], modules: [] } } })}::text::jsonb)`
    await client`INSERT INTO scripts(id,account_id,title,locale,batch_size) VALUES ('old-script','account','Old','zh-Hans',5)`
  })
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end({ timeout: 1 }) }
  })

  test('methods, market packs and the platform default take the new shape; old scripts go; reruns are no-ops', async () => {
    await upgradeWorkflowCapabilities(client, { purgeScripts: true })
    await upgradeWorkflowCapabilities(client, { purgeScripts: true })
    const rows = await client<Array<{ stage: number; title: string; preset: string | null; episodic: unknown; steps: PlaybookStage['steps'] }>>`
      SELECT stage, title, preset, episodic, steps FROM script_playbook_stages ORDER BY stage`
    expect(rows.map(row => [row.stage, row.title, row.preset, row.episodic])).toEqual([
      [2, '大纲', null, null],
      [3, '分集细纲', 'episode_outline', { batchSize: 4, resumeStep: 1, continuity: 0 }],
      [4, '分集正文', 'episode_script', { batchSize: 1, resumeStep: 1, continuity: 2 }],
    ])
    // A step that wrote over another step's text now reads it as a selected reference.
    expect(rows[1]!.steps[1]!.context).toEqual({ includeInitialInput: false, sources: [{ kind: 'step_final', stage: 3, step: 1, stepId: 'step_3_1' }] })
    expect(rows.every(row => row.steps.every(step => !('reads' in step) && !('readBindings' in step)))).toBe(true)
    const removed = ['script_playbook_stages.role', 'script_playbook_stages.gate', 'script_playbook_stages.batching', 'script_playbook_stages.content_format',
      'scripts.batch_size', 'script_documents.outline_source', 'script_document_versions.outline_source', 'script_document_proposals.outline_source']
    const columns = (await client<{ name: string }[]>`SELECT table_name || '.' || column_name AS name FROM information_schema.columns WHERE table_schema = ${schemaName}`).map(row => row.name)
    expect(columns.filter(name => removed.includes(name))).toEqual([])
    expect(columns).toContain('script_document_versions.basis_refs')
    const [content] = await client<{ structure_tag: string; content: { script: { stages: PlaybookStage[] } } }[]>`SELECT structure_tag, content FROM market_contents`
    expect(content!.structure_tag).toBe('script:v4')
    expect(validateWorkflow(content!.content.script.stages)).toEqual([])
    expect(content!.content.script.stages.map(stage => stage.preset)).toEqual(['episode_outline', 'episode_script'])
    const [pack] = await client<{ content: { byLocale: Record<string, { stages: PlaybookStage[] }> } }[]>`SELECT content FROM platform_default_packs`
    expect(pack!.content.byLocale['zh-Hans']!.stages[0]).toMatchObject({ title: '梗概' })
    expect(pack!.content.byLocale['zh-Hans']!.stages[0]!.episodic).toBeUndefined()
    expect(await client`SELECT id FROM scripts`).toHaveLength(0)
  })

  test('the converter keeps a stage valid on its own', () => {
    const stage = upgradeStageV3(legacyStage(9, 'episode_script', 'episode_screenplay'))
    expect(validateWorkflow([stage])).toEqual([])
    expect(stage.steps.flatMap(step => step.writes).every(write => write.scope === 'cursor_each')).toBe(true)
  })
})
