import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { normalizePostgresUrl } from './database-url'
import { createKnowledgeTables } from '../test/db/create-knowledge-tables'
import { syncKnowledgeDatabase } from './sync-knowledge'
import { inspectKnowledgeDatabase } from './knowledge-capabilities'
import { textHash } from '../modules/knowledge/domain/content-fingerprint'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
describe.skipIf(!databaseUrl)('knowledge schema synchronization on real PostgreSQL + vector', () => {
  const schema = `knowledge_test_${crypto.randomUUID().replaceAll('-', '')}`
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  const hash = textHash('fixture')
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schema}"`)
    const url = new URL(normalizePostgresUrl(databaseUrl!))
    url.searchParams.set('search_path', `${schema},public`)
    client = postgres(url.toString(), { max: 4, prepare: false, onnotice: () => {} })
    // Existing application fixtures; db:push owns these columns in the real schema.
    await client.unsafe(`CREATE TABLE chat_assistant_runs (id text PRIMARY KEY);
      CREATE TABLE agent_llm_calls (id text PRIMARY KEY, prompt_source text NOT NULL, request_system text NOT NULL, visibility text NOT NULL DEFAULT 'platform_restricted');
      INSERT INTO agent_llm_calls VALUES ('personal', 'user', 'personal prompt', 'user'), ('platform', 'system', 'platform prompt', 'platform_restricted');`)
    await createKnowledgeTables(client)
    await client`INSERT INTO knowledge_bases(id, key, created_by) VALUES ('base', 'performance', 'admin')`
    for (const entity of ['A', 'B', 'C']) {
      await client`INSERT INTO knowledge_entities(id,primary_base_id,kind) VALUES (${entity},'base','method')`
      await client`INSERT INTO knowledge_entity_versions(id,entity_id,version,title,aliases,summary,content_json,applicability_json,strength,provenance_kind,validation_metadata,content_hash)
        VALUES (${entity + '1'},${entity},1,${entity},ARRAY[]::text[],'','{}','{"version":1,"stages":["video_prompt"],"modelIds":[],"when":null,"unless":null}','guidance','inferred','{"level":"unverified"}',${hash})`
      await client`UPDATE knowledge_entities SET head_version_id = ${entity + '1'} WHERE id = ${entity}`
    }
    await client`INSERT INTO knowledge_policy_versions(id,version,routing_json,ranking_json,budgets_json,source_policy_json,evaluator_version,config_hash)
      VALUES ('policy',1,'{}','{}','{}','{}',1,${hash})`
    await client`INSERT INTO knowledge_releases(id,sequence,manifest_hash,policy_version_id,created_by) VALUES ('release',1,${hash},'policy','admin'), ('other-release',2,${hash},'policy','admin')`
  }, 30000)
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin.end() }
  })

  test('uses a real extension and repeat synchronization preserves prompts and administrator settings', async () => {
    const capability = await inspectKnowledgeDatabase(client)
    expect(capability.ready).toBe(true)
    expect(capability.vectorVersion).toBeTruthy()
    await client`UPDATE knowledge_runtime_settings SET enabled = true, revision = revision + 1 WHERE singleton_key = 'platform'`
    await syncKnowledgeDatabase(client)
    const rows = await client`SELECT id, request_system, visibility FROM agent_llm_calls ORDER BY id`
    expect([...rows]).toEqual([{ id: 'personal', request_system: 'personal prompt', visibility: 'user' }, { id: 'platform', request_system: 'platform prompt', visibility: 'platform_restricted' }])
    expect(await client`SELECT tablename FROM pg_tables WHERE schemaname=current_schema() AND tablename='knowledge_schema_migrations'`).toHaveLength(0)
    expect((await client`SELECT count(*)::int AS count FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema() AND NOT t.tgisinternal`)[0]!.count).toBe(37)
    expect(await client`SELECT indexname FROM pg_indexes WHERE schemaname=current_schema() AND indexname='knowledge_document_original_hash_idx'`).toHaveLength(1)
    expect((await client`SELECT enabled, revision FROM knowledge_runtime_settings`)[0]).toMatchObject({ enabled: true, revision: 2 })
  })
  test('immutable versions and composite head ownership are enforced by the database', async () => {
    await expect((async () => await client`UPDATE knowledge_entity_versions SET title = 'mutated' WHERE id = 'A1'`)()).rejects.toMatchObject({ code: '23514' })
    await expect((async () => await client`DELETE FROM knowledge_entity_versions WHERE id = 'A1'`)()).rejects.toMatchObject({ code: '23514' })
    await expect((async () => await client`UPDATE knowledge_entities SET head_version_id = 'B1' WHERE id = 'A'`)()).rejects.toMatchObject({ code: '23503' })
  })
  test('two concurrent head CAS writes have exactly one winner', async () => {
    const results = await Promise.all([
      client`UPDATE knowledge_entities SET revision = revision + 1 WHERE id = 'C' AND revision = 1 RETURNING id`,
      client`UPDATE knowledge_entities SET revision = revision + 1 WHERE id = 'C' AND revision = 1 RETURNING id`,
    ])
    expect(results.map(result => result.length).sort()).toEqual([0, 1])
  })
  test('relationship versions must belong to the exact endpoint identities', async () => {
    await client`INSERT INTO knowledge_relations(id,type,from_entity_id,to_entity_id) VALUES ('relation','requires','A','B')`
    await expect((async () => await client`INSERT INTO knowledge_relation_versions(id,relation_id,version,from_entity_id,to_entity_id,from_version_id,to_version_id,condition_hash,rationale,origin,content_hash)
      VALUES ('bad-relation','relation',1,'A','B','C1','B1',${hash},'checked','curator_assertion',${hash})`)()).rejects.toMatchObject({ code: '23503' })
    await client`INSERT INTO knowledge_relation_versions(id,relation_id,version,from_entity_id,to_entity_id,from_version_id,to_version_id,condition_hash,rationale,origin,content_hash)
      VALUES ('relation1','relation',1,'A','B','A1','B1',${hash},'checked','curator_assertion',${hash})`
    await expect((async () => await client`INSERT INTO knowledge_release_relations(release_id,relation_id,relation_version_id) VALUES ('release','relation','relation1')`)()).rejects.toMatchObject({ code: '23514' })
    await client.begin(async tx => {
      await tx`INSERT INTO knowledge_release_entities(release_id,entity_id,entity_version_id) VALUES ('release','A','A1'),('release','B','B1')`
      await tx`INSERT INTO knowledge_release_relations(release_id,relation_id,relation_version_id) VALUES ('release','relation','relation1')`
    })
    await expect((async () => await client`DELETE FROM knowledge_release_entities WHERE release_id = 'release' AND entity_id = 'B'`)()).rejects.toMatchObject({ code: '23514' })
  })
  test('source offsets use code points and quotes/hash are checked against original text', async () => {
    const source = 'a🙂中文'
    await client`INSERT INTO knowledge_documents(id,base_id,title) VALUES ('doc','base','source')`
    await client`INSERT INTO knowledge_document_versions(id,document_id,version,object_key,original_hash,extracted_text,text_hash,parser_version,source_metadata)
      VALUES ('doc1','doc',1,'platform/knowledge/source.txt',${textHash(source)},${source},${textHash(source)},'text-v1','{}')`
    await client`INSERT INTO knowledge_source_spans(id,document_version_id,ordinal,heading_path,char_start,char_end,quote,quote_hash)
      VALUES ('span','doc1',0,ARRAY[]::text[],1,3,'🙂中',${textHash('🙂中')})`
    await expect((async () => await client`INSERT INTO knowledge_source_spans(id,document_version_id,ordinal,heading_path,char_start,char_end,quote,quote_hash)
      VALUES ('forged','doc1',1,ARRAY[]::text[],1,3,'错误',${textHash('错误')})`)()).rejects.toMatchObject({ code: '23514' })
  })
  test('vector spaces and dimensions cannot be substituted, including same-sized spaces', async () => {
    for (const space of ['space-a', 'space-b']) {
      await client`INSERT INTO knowledge_embedding_spaces(id,fingerprint,provider,model_revision,dimensions,distance,normalization,input_format_version)
        VALUES (${space},${textHash(space)},'test',${space},3,'cosine','none','v1')`
    }
    await expect((async () => await client`INSERT INTO knowledge_embeddings(id,space_id,dimensions,input_hash,vector) VALUES ('bad-dims','space-a',3,${hash},'[1,0]')`)()).rejects.toMatchObject({ code: '23514' })
    await expect((async () => await client`INSERT INTO knowledge_embeddings(id,space_id,dimensions,input_hash,vector) VALUES ('zero','space-a',3,${hash},'[0,0,0]')`)()).rejects.toMatchObject({ code: '23514' })
    await client`INSERT INTO knowledge_embeddings(id,space_id,dimensions,input_hash,vector) VALUES ('embedding','space-b',3,${hash},'[1,0,0]')`
    await client`INSERT INTO knowledge_platform_bindings(id,label) VALUES ('binding','test')`
    await client`INSERT INTO knowledge_platform_binding_versions(id,binding_id,encrypted_secret,encryption_key_version,endpoint_config) VALUES ('binding1','binding','{}','1','{}')`
    await client`INSERT INTO knowledge_model_profiles(id,purpose) VALUES ('profile','embedding')`
    await client`INSERT INTO knowledge_model_profile_versions(id,profile_id,provider,model,dimensions,distance,endpoint_policy_id,encrypted_binding_version_id,parameters,config_hash)
      VALUES ('profile1','profile','test','test',3,'cosine','platform','binding1','{}',${hash})`
    await client`INSERT INTO knowledge_index_builds(id,release_id,embedding_profile_version_id,embedding_space_id,projection_version,tokenizer_version,build_spec_hash,manifest_hash)
      VALUES ('build','release','profile1','space-a','v1','v1',${hash},${hash})`
    await client`INSERT INTO knowledge_projections(id,entity_version_id,stage,slot,text,content_hash,token_estimate) VALUES ('projection','A1','video_prompt','performance','look away',${hash},5)`
    await expect((async () => await client`INSERT INTO knowledge_search_units(id,build_id,release_id,entity_version_id,projection_id,stage,slot,search_text,tokens,embedding_id,embedding_space_id,content_hash)
      VALUES ('unit','build','release','A1','projection','video_prompt','performance','look away',ARRAY['look'],'embedding','space-a',${hash})`)()).rejects.toMatchObject({ code: '23503' })
    await expect((async () => await client`INSERT INTO knowledge_search_units(id,build_id,release_id,entity_version_id,projection_id,stage,slot,search_text,tokens,content_hash)
      VALUES ('bad-stage','build','release','A1','projection','image_prompt','performance','look away',ARRAY['look'],${hash})`)()).rejects.toMatchObject({ code: '23503' })
    const [result] = await client`SELECT vector <=> '[1,0,0]'::vector AS distance FROM knowledge_embeddings WHERE space_id = 'space-b'`
    expect(result!.distance).toBe(0)
  })
  test('frozen manifests cannot be edited; active build must belong to the release', async () => {
    await client`UPDATE knowledge_releases SET status = 'building' WHERE id = 'release'`
    await expect((async () => await client`DELETE FROM knowledge_release_entities WHERE release_id = 'release' AND entity_id = 'A'`)()).rejects.toMatchObject({ code: '23514' })
    await expect((async () => await client`UPDATE knowledge_releases SET status = 'draft' WHERE id = 'release'`)()).rejects.toMatchObject({ code: '23514' })
    await expect((async () => await client`UPDATE knowledge_active_release SET release_id = 'other-release', build_id = 'build' WHERE singleton_key = 'platform'`)()).rejects.toMatchObject({ code: '23503' })
  })
  test('review target, lease ownership and concrete run origin are constrained', async () => {
    await expect((async () => await client`INSERT INTO knowledge_review_events(id,decision,reviewer_id,reason) VALUES ('review','approve','admin','checked')`)()).rejects.toMatchObject({ code: '23514' })
    await expect((async () => await client`INSERT INTO knowledge_jobs(id,kind,target_id,input_snapshot,idempotency_key,state) VALUES ('job','index','build','{}','job-key','running')`)()).rejects.toMatchObject({ code: '23514' })
    await expect((async () => await client`INSERT INTO knowledge_run_bindings(id,decision) VALUES ('run-binding','off')`)()).rejects.toMatchObject({ code: '23514' })
    await expect((async () => await client`INSERT INTO knowledge_run_bindings(id,assistant_run_id,decision) VALUES ('missing-run','nonexistent','off')`)()).rejects.toMatchObject({ code: '23503' })
    await client`INSERT INTO chat_assistant_runs(id) VALUES ('user-run')`
    await client`INSERT INTO knowledge_run_bindings(id,assistant_run_id,decision) VALUES ('run-binding','user-run','off')`
    await client`DELETE FROM chat_assistant_runs WHERE id = 'user-run'`
    expect((await client`SELECT * FROM knowledge_run_bindings WHERE id = 'run-binding'`).length).toBe(0)
    expect((await client`SELECT * FROM knowledge_entity_versions WHERE id = 'A1'`).length).toBe(1)
  })
})
