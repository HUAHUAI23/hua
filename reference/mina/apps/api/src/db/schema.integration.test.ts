import '../config/load-env'
import { expect, test } from 'bun:test'
import postgres from 'postgres'
import { normalizePostgresUrl } from './database-url'
import { minaTableNames } from './schema-tables'
import { createSchemaTables } from '../test/db/create-schema-tables'
import { syncKnowledgeDatabase } from './sync-knowledge'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
  ?? (process.env.MINA_SCRIPT_CHECK_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)

test.skipIf(!databaseUrl)('fresh schema includes worker ownership, receipt identity and checkpoint head constraints', async () => {
  const schemaName = `mina_schema_test_${crypto.randomUUID().replaceAll('-', '')}`
  const admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
  const url = new URL(normalizePostgresUrl(databaseUrl!)); url.searchParams.set('search_path', schemaName)
  const client = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
  try {
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    await createSchemaTables(client, minaTableNames)
    await syncKnowledgeDatabase(client)
    const tables = await client`SELECT tablename FROM pg_tables WHERE schemaname = ${schemaName}`
    expect(tables.map((row) => row.tablename).sort()).toEqual(minaTableNames)
    await client.unsafe(`INSERT INTO users(id,email) VALUES ('user','schema-test@example.test');
      INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('account','user','Schema test','schema-test');
      INSERT INTO scripts(id,account_id,title,locale) VALUES ('script','account','Schema test','zh-Hans');
      INSERT INTO script_stage_runs(id,account_id,script_id,stage) VALUES ('stage','account','script',1),('other-stage','account','script',2);
      INSERT INTO script_step_runs(id,account_id,stage_run_id,stage,step,status) VALUES ('step','account','stage',1,1,'running');`)
    await expect((async () => await client`INSERT INTO script_step_runs(id,account_id,stage_run_id,stage,step,status)
      VALUES ('second-worker','account','stage',1,2,'running')`)()).rejects.toMatchObject({ code: '23505' })

    const config = { id: 'config', accountId: 'account', stageRunId: 'stage' }
    await expect((async () => await client`INSERT INTO script_generation_configs(id,account_id,stage_run_id,record)
      VALUES ('config','account','stage',${client.json({ ...config, id: 'wrong' })})`)()).rejects.toMatchObject({ code: '23514' })
    await client`INSERT INTO script_generation_configs(id,account_id,stage_run_id,record) VALUES ('config','account','stage',${client.json(config)})`
    const round = { ...config, id: 'round', configId: 'config', requestId: 'request', attemptsUsed: 0, tokensUsed: 0 }
    await expect((async () => await client`INSERT INTO script_generation_rounds(id,account_id,stage_run_id,config_id,request_id,record)
      VALUES ('round','account','stage','config','request',${client.json({ ...round, requestId: 'wrong' })})`)()).rejects.toMatchObject({ code: '23514' })
    const run = { ...config, id: 'run', configId: 'config' }
    await expect((async () => await client`INSERT INTO script_delivery_checks(id,account_id,stage_run_id,config_id,record)
      VALUES ('run','account','stage','config',${client.json({ ...run, configId: 'wrong' })})`)()).rejects.toMatchObject({ code: '23514' })
    await client`INSERT INTO script_delivery_checks(id,account_id,stage_run_id,config_id,record) VALUES ('run','account','stage','config',${client.json(run)})`
    const checkpoint = { id: 'checkpoint', accountId: 'account', stageRunId: 'other-stage', sequence: 1 }
    await client`INSERT INTO script_checkpoints(id,account_id,stage_run_id,sequence,record,script_id,stage,created_at,summary,search_text)
      VALUES ('checkpoint','account','other-stage',1,${client.json(checkpoint)},'script',2,now(),'{}'::jsonb,'')`
    await expect((async () => await client`UPDATE script_stage_runs SET checkpoint_head_id = 'checkpoint' WHERE id = 'stage'`)()).rejects.toMatchObject({ code: '23503' })
    await client`UPDATE script_stage_runs SET checkpoint_head_id = 'checkpoint' WHERE id = 'other-stage'`
  } finally {
    await client.end()
    await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
    await admin.end()
  }
}, 30_000)
