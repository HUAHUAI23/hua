import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { getTableName, isTable } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { MinaDbClient } from '../../db/client'
import * as schema from '../../db/schema'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { purgeScripts } from './script-purge.drizzle-repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `script_purge_${crypto.randomUUID().replaceAll('-', '')}`
const SCRIPT_TABLES = Object.values(schema).filter(isTable).map(table => getTableName(table)).filter(name => name === 'scripts' || name.startsWith('script_'))

describe.skipIf(!databaseUrl)('purging scripts with isolated PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient

  /** One script with a row in every table a run writes, every id prefixed by the script's. */
  const seed = async (s: string) => {
    await client`INSERT INTO scripts(id,account_id,title,locale) VALUES (${s},'account','Purge','en')`
    await client`INSERT INTO script_sessions(id,account_id,script_id,stage) VALUES (${`${s}-session`},'account',${s},1)`
    await client`INSERT INTO script_stage_runs(id,account_id,script_id,stage,session_id) VALUES (${`${s}-stage`},'account',${s},1,${`${s}-session`})`
    await client`INSERT INTO script_step_runs(id,account_id,stage_run_id,stage,step,status) VALUES (${`${s}-step`},'account',${`${s}-stage`},1,1,'succeeded')`
    await client`INSERT INTO script_checkpoints(id,account_id,stage_run_id,step_run_id,sequence,record,script_id,stage,created_at,summary,search_text)
      VALUES (${`${s}-checkpoint`},'account',${`${s}-stage`},${`${s}-step`},1,${JSON.stringify({ id: `${s}-checkpoint`, accountId: 'account', stageRunId: `${s}-stage`, sequence: 1 })}::jsonb,${s},1,now(),'{}'::jsonb,'')`
    await client`UPDATE script_stage_runs SET checkpoint_head_id = ${`${s}-checkpoint`} WHERE id = ${`${s}-stage`}`
    await client`INSERT INTO script_episodes(id,account_id,script_id,number,title) VALUES (${`${s}-episode`},'account',${s},1,'One')`
    await client`INSERT INTO script_documents(id,account_id,script_id,doc_type,title,content,episode_id) VALUES (${`${s}-document`},'account',${s},'synopsis_package','Text','Body',${`${s}-episode`})`
    await client`INSERT INTO script_document_versions(id,account_id,document_id,version,content,actor_type,change_kind) VALUES (${`${s}-version`},'account',${`${s}-document`},1,'Body','ai','ai')`
    await client`INSERT INTO script_document_proposals(id,account_id,document_id,base_version,proposed_content,source_step_run_id) VALUES (${`${s}-proposal`},'account',${`${s}-document`},1,'Copy',${`${s}-step`})`
    await client`INSERT INTO script_document_proposal_revisions(id,account_id,proposal_id,sequence,before_content,after_content,change_kind,authored_at,created_at,after_content_hash)
      VALUES (${`${s}-revision`},'account',${`${s}-proposal`},1,'Body','Copy','ai',now(),now(),'hash')`
    await client`INSERT INTO script_step_run_outputs(id,account_id,step_run_id,document_id,episode_id,section_id,mode,proposal_id)
      VALUES (${`${s}-output`},'account',${`${s}-step`},${`${s}-document`},${`${s}-episode`},'body','replace',${`${s}-proposal`})`
    await client`INSERT INTO script_session_messages(id,account_id,session_id,step_run_id,sequence,kind,role,body) VALUES (${`${s}-message`},'account',${`${s}-session`},${`${s}-step`},1,'text','agent','{}'::jsonb)`
    await client`INSERT INTO script_generation_configs(id,account_id,stage_run_id,record) VALUES (${`${s}-config`},'account',${`${s}-stage`},${JSON.stringify({ id: `${s}-config`, accountId: 'account', stageRunId: `${s}-stage` })}::jsonb)`
    await client`INSERT INTO script_generation_rounds(id,account_id,stage_run_id,config_id,request_id,record) VALUES (${`${s}-round`},'account',${`${s}-stage`},${`${s}-config`},${`${s}-request`},
      ${JSON.stringify({ id: `${s}-round`, accountId: 'account', stageRunId: `${s}-stage`, configId: `${s}-config`, requestId: `${s}-request`, attemptsUsed: 0, tokensUsed: 0 })}::jsonb)`
    await client`INSERT INTO script_generation_targets(id,account_id,stage_run_id,round_id,step_run_id,ordinal,document_id,section_id,input_hash,status,metadata,content_hash)
      VALUES (${`${s}-target`},'account',${`${s}-stage`},${`${s}-round`},${`${s}-step`},0,${`${s}-document`},'body','input','complete','{}'::jsonb,'hash')`
    await client`INSERT INTO script_generation_target_chunks(task_id,account_id,stage_run_id,body_revision,sequence,content,content_hash) VALUES (${`${s}-target`},'account',${`${s}-stage`},0,0,'Body','hash')`
    await client`INSERT INTO script_delivery_checks(id,account_id,stage_run_id,config_id,step_run_id,record)
      VALUES (${`${s}-delivery`},'account',${`${s}-stage`},${`${s}-config`},${`${s}-step`},${JSON.stringify({ id: `${s}-delivery`, accountId: 'account', stageRunId: `${s}-stage`, configId: `${s}-config` })}::jsonb)`
    await client`INSERT INTO script_rollback_previews(id,account_id,stage_run_id,user_id,fingerprint,preview,expires_at) VALUES (${`${s}-preview`},'account',${`${s}-stage`},'owner','print','{}'::jsonb,now())`
    await client`INSERT INTO script_cast_entries(id,account_id,script_id,name) VALUES (${`${s}-cast`},'account',${s},'Name')`
    await client`INSERT INTO script_run_events(id,account_id,script_id,sequence,type,payload) VALUES (${`${s}-event`},'account',${s},1,'step.proposed','{}'::jsonb)`
    await client`INSERT INTO script_event_streams(script_id,account_id,epoch) VALUES (${s},'account','epoch')`
    await client`INSERT INTO script_cast_sync_jobs(step_run_id,stage_run_id,account_id,script_id,reason) VALUES (${`${s}-step`},${`${s}-stage`},'account',${s},'step')`
    await client`INSERT INTO script_model_progress(id,account_id,script_id,stage_run_id,step_run_id,model_call_id,sequence,call_started_at,observed_at,finished,progress)
      VALUES (${`${s}-progress`},'account',${s},${`${s}-stage`},${`${s}-step`},${`${s}-call`},1,now(),now(),true,'{}'::jsonb)`
    await client`INSERT INTO script_llm_calls(id,account_id,script_id,step_run_id,purpose,model_tier,provider_name,request_system,request_messages,response_text,duration_ms,started_at,finished_at)
      VALUES (${`${s}-call`},'account',${s},${`${s}-step`},'creative','main','fake','system','[]'::jsonb,'reply',1,now(),now())`
    await client`INSERT INTO script_llm_call_payloads(call_id,request_system,request_messages,response_text) VALUES (${`${s}-call`},'system','[]'::jsonb,'reply')`
    await client`INSERT INTO script_llm_call_results(call_id,response_text) VALUES (${`${s}-call`},'reply')`
  }

  /** Rows per table that belong to a script, found by the id prefix every seeded row carries. */
  const footprint = async (s: string) => {
    const counts: Record<string, number> = {}
    for (const table of SCRIPT_TABLES) {
      const [row] = await client.unsafe<{ n: number }[]>(`select count(*)::int as n from "${table}" t where to_jsonb(t)::text like $1`, [`%"${s}%`])
      if (row!.n) counts[table] = row!.n
    }
    return counts
  }

  beforeAll(async () => {
    admin = postgres(databaseUrl!, { max: 1, prepare: false, onnotice() {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const url = new URL(databaseUrl!); url.searchParams.set('search_path', scope)
    client = postgres(url.toString(), { max: 5, prepare: false, onnotice() {} })
    await createSchemaTables(client, ['users', 'accounts', ...SCRIPT_TABLES])
    await client`INSERT INTO users(id,email) VALUES ('owner','owner@example.test')`
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('account','owner','Test','test')`
    db = drizzle({ client }) as unknown as MinaDbClient
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() }
  })

  test('a purged script leaves no row behind, and the script beside it keeps every row', async () => {
    await seed('trial')
    await seed('kept')
    const kept = await footprint('kept')
    expect(Object.keys(kept).length).toBeGreaterThanOrEqual(25)

    await purgeScripts(db, ['trial'])

    expect(await footprint('trial')).toEqual({})
    expect(await footprint('kept')).toEqual(kept)
  })
})
