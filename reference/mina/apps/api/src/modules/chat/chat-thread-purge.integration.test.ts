import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { purgeThreads } from './chat-thread-purge.drizzle-repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `chat_purge_${crypto.randomUUID().replaceAll('-', '')}`
const TABLES = ['chat_threads', 'chat_messages', 'chat_message_parts', 'chat_assistant_runs', 'chat_run_steps',
  'agent_llm_calls', 'agent_llm_call_payloads', 'agent_llm_call_results', 'agent_plans', 'agent_plan_items', 'billing_holds']

describe.skipIf(!databaseUrl)('purging conversations with isolated PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient

  const seed = async (t: string) => {
    await client`INSERT INTO chat_threads(id,account_id) VALUES (${t},'account')`
    await client`INSERT INTO chat_messages(id,account_id,thread_id,role,order_index) VALUES (${`${t}-question`},'account',${t},'user',0),(${`${t}-answer`},'account',${t},'assistant',1)`
    await client`INSERT INTO chat_message_parts(id,message_id,type,order_index,content) VALUES (${`${t}-part`},${`${t}-answer`},'text',0,'{}'::jsonb)`
    await client`INSERT INTO chat_assistant_runs(id,thread_id,account_id,user_id,user_message_id,assistant_message_id,status)
      VALUES (${`${t}-run`},${t},'account','owner',${`${t}-question`},${`${t}-answer`},'succeeded')`
    await client`INSERT INTO chat_run_steps(id,run_id,thread_id,message_id,step_id,kind,state,sequence,last_event_sequence,started_at)
      VALUES (${`${t}-step`},${`${t}-run`},${t},${`${t}-answer`},'reply','chain','done',1,1,now())`
    await client`INSERT INTO agent_llm_calls(id,run_id,thread_id,account_id,message_id,step_id,purpose,request_system,request_messages,response_text,duration_ms,started_at,finished_at)
      VALUES (${`${t}-call`},${`${t}-run`},${t},'account',${`${t}-answer`},'reply','chain','','[]'::jsonb,'reply',1,now(),now())`
    await client`INSERT INTO agent_plans(id,account_id,thread_id,assistant_message_id,assistant_run_id,chain_key,status,source_text)
      VALUES (${`${t}-plan`},'account',${t},${`${t}-answer`},${`${t}-run`},'writing.screenplay','active','Plan')`
    await client`INSERT INTO agent_plan_items(id,plan_id,item_index,title,status,source_text) VALUES (${`${t}-item`},${`${t}-plan`},0,'Item','pending','Item')`
    await client`INSERT INTO billing_holds(id,account_id,currency,description,operation_key,original_amount,reason,source_id,source_type,status,metadata)
      VALUES (${`${t}-hold`},'account','credit','Reply',${`${t}-op`},'1','chat_model_call',${`${t}-run`},'ai_call','settled',${JSON.stringify({ runId: `${t}-run`, llmTraceId: `${t}-call` })}::jsonb)`
  }
  const footprint = async (t: string) => {
    const counts: Record<string, number> = {}
    for (const table of TABLES) {
      const [row] = await client.unsafe<{ n: number }[]>(`select count(*)::int as n from "${table}" x where to_jsonb(x)::text like $1`, [`%"${t}%`])
      if (row!.n) counts[table] = row!.n
    }
    return counts
  }

  beforeAll(async () => {
    admin = postgres(databaseUrl!, { max: 1, prepare: false, onnotice() {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const url = new URL(databaseUrl!); url.searchParams.set('search_path', scope)
    client = postgres(url.toString(), { max: 5, prepare: false, onnotice() {} })
    await createSchemaTables(client, ['users', 'accounts', ...TABLES])
    await client`INSERT INTO users(id,email) VALUES ('owner','owner@example.test')`
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('account','owner','Test','test')`
    db = drizzle({ client }) as unknown as MinaDbClient
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() }
  })

  test('a purged conversation takes its messages, runs, calls and plans with it; billing and other conversations stay', async () => {
    await seed('trial')
    await seed('kept')
    const kept = await footprint('kept')

    await purgeThreads(db, ['trial'])

    // The charge stays: billing records the money, not the conversation.
    expect(await footprint('trial')).toEqual({ billing_holds: 1 })
    expect(await footprint('kept')).toEqual(kept)
  })
})
