import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'

import { createSchemaTables } from '../test/db/create-schema-tables'
import { finalizeMethodOrchestration, prepareMethodOrchestration } from './upgrade-method-orchestration'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `method_orchestration_${crypto.randomUUID().replaceAll('-', '')}`

const step = (no: number, modules: string[], mayActivate: string[] = []) => ({ no, title: `步骤 ${no}`, modules, mayActivate, writes: [], checkpoint: 'required' })
const columns = async (client: postgres.Sql, table: string) => (await client<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns
  WHERE table_schema = ${schemaName} AND table_name = ${table}`).map(row => row.column_name)

describe.skipIf(!url)('method orchestration upgrade', () => {
  let admin: postgres.Sql, client: postgres.Sql
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 1, onnotice: () => {} })
    await createSchemaTables(client, ['accounts', 'users', 'script_playbooks', 'script_playbook_stages', 'script_playbook_modules', 'scripts', 'script_sessions',
      'script_playbook_snapshots', 'script_shared_playbook_snapshots', 'script_stage_runs', 'script_step_runs'])
    // The shape the canary has today: module metadata columns, none of the new run and script columns.
    await client.unsafe(`ALTER TABLE script_playbook_modules ADD COLUMN kind text NOT NULL, ADD COLUMN purpose text NOT NULL,
        ADD COLUMN reads text[] NOT NULL DEFAULT ARRAY[]::text[], ADD COLUMN redlines text[] NOT NULL DEFAULT ARRAY[]::text[],
        ADD COLUMN model_tier text NOT NULL DEFAULT 'main';
      ALTER TABLE scripts DROP COLUMN creative_notes, DROP COLUMN follow_latest_method;
      ALTER TABLE script_step_runs DROP COLUMN module_names, DROP COLUMN routing;
      ALTER TABLE script_stage_runs DROP COLUMN auto_continue;`)
    await client`INSERT INTO users(id,email) VALUES ('user','upgrade@example.test')`
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('account','user','Upgrade','upgrade')`
    await client`INSERT INTO script_playbooks(id,account_id,name,locale) VALUES ('own','account','Mine','zh-Hans'), ('other','account','Other','zh-Hans')`
    await client`INSERT INTO script_playbooks(id,account_id,name,locale,is_system) VALUES ('system','account','Mina Method','zh-Hans',true)`
    await client`INSERT INTO script_playbook_stages(id,account_id,playbook_id,stage,title,locale,instruction,deliverable,steps)
      VALUES ('stage','account','own',1,'梗概','zh-Hans','',${JSON.stringify([{ id: 'sec_body', title: '梗概', placeholder: '', docType: 'synopsis_package' }])}::text::jsonb,
        ${JSON.stringify([step(1, ['M01']), step(2, [], ['M02'])])}::text::jsonb)`
    for (const [id, playbook, key] of [['m01', 'own', 'M01'], ['m02', 'own', 'M02'], ['m03', 'own', 'M03'], ['custom', 'own', 'X_free'], ['other-m01', 'other', 'M01']] as const) {
      await client`INSERT INTO script_playbook_modules(id,account_id,playbook_id,module_key,stage,locale,name,kind,purpose,body)
        VALUES (${id},'account',${playbook},${key},1,'zh-Hans',${key},'generator',${key},'正文')`
    }
  })
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end({ timeout: 1 }) }
  })

  test('prepare adds the new columns and keeps writes from both images working; it repeats safely', async () => {
    await prepareMethodOrchestration(client)
    await prepareMethodOrchestration(client)
    expect(await columns(client, 'scripts')).toEqual(expect.arrayContaining(['creative_notes', 'follow_latest_method']))
    expect(await columns(client, 'script_step_runs')).toEqual(expect.arrayContaining(['module_names', 'routing']))
    expect(await columns(client, 'script_stage_runs')).toContain('auto_continue')
    // The old image still writes the metadata; the new image omits it.
    await client`INSERT INTO script_playbook_modules(id,account_id,playbook_id,module_key,stage,locale,name,kind,purpose,body)
      VALUES ('old-write','account','own','X_old',1,'zh-Hans','旧写入','generator','旧写入','正文')`
    await client`INSERT INTO script_playbook_modules(id,account_id,playbook_id,module_key,stage,locale,name,body)
      VALUES ('new-write','account','own','X_new',1,'zh-Hans','新写入','正文')`
  })

  test('finalize reports first, then removes only unused built-in modules of account methods and the legacy columns', async () => {
    expect(await finalizeMethodOrchestration(client, { dryRun: true })).toEqual({
      droppedColumns: ['kind', 'model_tier', 'purpose', 'reads', 'redlines'], unusedBuiltinModules: 2 })
    expect(await columns(client, 'script_playbook_modules')).toContain('kind')
    await finalizeMethodOrchestration(client)
    const live = await client<{ id: string }[]>`SELECT id FROM script_playbook_modules WHERE deleted_at IS NULL ORDER BY id`
    // M01 is fixed and M02 on demand in a step; M03 and the other method's M01 are unused built-ins; custom modules stay.
    expect(live.map(row => row.id)).toEqual(['custom', 'm01', 'm02', 'new-write', 'old-write'])
    expect(await columns(client, 'script_playbook_modules')).not.toEqual(expect.arrayContaining(['kind']))
    expect(await finalizeMethodOrchestration(client)).toEqual({ droppedColumns: [], unusedBuiltinModules: 0 })
  })
})
