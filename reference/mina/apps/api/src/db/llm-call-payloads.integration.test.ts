import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { createSchemaTables } from '../test/db/create-schema-tables'
import { upgradeLlmCallPayloads } from './upgrade-llm-call-payloads'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL, scope = `llm_payloads_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('LLM payload split migration, isolated PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice() {} }); await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 2, onnotice() {} })
    await createSchemaTables(client, ['accounts', 'scripts', 'script_llm_calls', 'script_llm_call_payloads', 'script_llm_call_results',
      'chat_threads', 'chat_messages', 'chat_assistant_runs', 'agent_llm_calls', 'agent_llm_call_payloads', 'agent_llm_call_results'])
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('account','user','Account','account')`
    await client`INSERT INTO scripts(id,account_id,title,locale) VALUES ('script','account','Test','en')`
    await client`INSERT INTO script_llm_calls(id,account_id,script_id,purpose,model_tier,provider_name,request_system,request_messages,response_text,duration_ms,started_at,finished_at)
      VALUES ('call','account','script','creative','main','test','legacy system','[{"role":"user","content":"legacy"}]'::jsonb,'legacy response',1,now(),now())`
  })
  afterAll(async () => { if (client) await client.end(); if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() } })

  test('backfill is bounded, idempotent, and keeps legacy rows readable', async () => {
    await upgradeLlmCallPayloads(client); await upgradeLlmCallPayloads(client)
    expect((await client`SELECT count(*)::int AS n FROM script_llm_call_payloads`)[0]!.n).toBe(1)
    expect((await client`SELECT request_system,response_text FROM script_llm_call_payloads WHERE call_id = 'call'`)[0]).toMatchObject({ request_system: 'legacy system', response_text: 'legacy response' })
    expect((await client`SELECT request_system,response_text FROM script_llm_calls WHERE id = 'call'`)[0]).toMatchObject({ request_system: 'legacy system', response_text: 'legacy response' })
  })

  test('payload deletion is independent of usage metadata', async () => {
    await client`DELETE FROM script_llm_call_payloads WHERE call_id = 'call'`
    const [call] = await client`SELECT provider_name,duration_ms FROM script_llm_calls WHERE id = 'call'`
    expect(call).toMatchObject({ provider_name: 'test', duration_ms: 1 })
    expect(await client`SELECT * FROM script_llm_call_payloads WHERE call_id = 'call'`).toHaveLength(0)
  })

  test('explicit cutover moves legacy bodies once and retains result and expired availability on rerun', async () => {
    await upgradeLlmCallPayloads(client, { compactLegacy: true })
    expect((await client`SELECT request_system,request_messages,response_text FROM script_llm_calls WHERE id = 'call'`)[0])
      .toMatchObject({ request_system: '', request_messages: [], response_text: '' })
    expect((await client`SELECT request_system,response_text FROM script_llm_call_payloads WHERE call_id = 'call'`)[0])
      .toMatchObject({ request_system: 'legacy system', response_text: '' })
    expect((await client`SELECT response_text FROM script_llm_call_results WHERE call_id = 'call'`)[0]?.response_text).toBe('legacy response')
    await client`UPDATE script_llm_calls SET request_details_expired_at = now() WHERE id = 'call'`
    await client`DELETE FROM script_llm_call_payloads WHERE call_id = 'call'`
    await upgradeLlmCallPayloads(client, { compactLegacy: true })
    expect(await client`SELECT * FROM script_llm_call_payloads WHERE call_id = 'call'`).toHaveLength(0)
    expect((await client`SELECT response_text FROM script_llm_call_results WHERE call_id = 'call'`)[0]?.response_text).toBe('legacy response')
  })

  test('backfills payload-only responses in bounded pages without losing empty results', async () => {
    await client`INSERT INTO script_llm_calls(id,account_id,script_id,purpose,model_tier,provider_name,request_system,request_messages,response_text,duration_ms,started_at,finished_at)
      SELECT 'page-' || n,'account','script','creative','main','test','','[]'::jsonb,'',1,now(),now() FROM generate_series(1,205) n`
    await client`INSERT INTO script_llm_call_payloads(call_id,request_system,request_messages,response_text)
      SELECT 'page-' || n,'payload input','[]'::jsonb,CASE WHEN n = 205 THEN '' ELSE 'response ' || n END FROM generate_series(1,205) n`
    await upgradeLlmCallPayloads(client, { compactLegacy: true })
    await upgradeLlmCallPayloads(client, { compactLegacy: true })
    expect((await client`SELECT count(*)::int AS n FROM script_llm_call_results WHERE call_id LIKE 'page-%'`)[0]?.n).toBe(205)
    expect((await client`SELECT response_text FROM script_llm_call_results WHERE call_id = 'page-204'`)[0]?.response_text).toBe('response 204')
    expect((await client`SELECT response_text FROM script_llm_call_results WHERE call_id = 'page-205'`)[0]?.response_text).toBe('')
    expect((await client`SELECT count(*)::int AS n FROM script_llm_call_payloads WHERE response_text <> ''`)[0]?.n).toBe(0)
  })
})
