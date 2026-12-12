import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { createSchemaTables } from '../test/db/create-schema-tables'
import { upgradeRetentionScale } from './upgrade-retention-scale'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `retention_scale_${crypto.randomUUID().replaceAll('-', '')}`

describe.skipIf(!url)('retention scale upgrade', () => {
  let admin: postgres.Sql, client: postgres.Sql
  const indexes = async () => (await client<{ name: string }[]>`SELECT indexname AS name FROM pg_indexes
    WHERE schemaname = ${schemaName} AND indexname IN ('script_document_versions_autosave_idx', 'script_documents_basis_refs_idx',
      'script_document_versions_basis_refs_idx', 'script_document_proposals_basis_refs_idx') ORDER BY 1`).map(row => row.name)
  const links = async () => (await client<{ link: string }[]>`SELECT holder_table || ':' || holder_id || ':' || document_id || '@' || version AS link
    FROM script_basis_links ORDER BY 1`).map(row => row.link)
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 1, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'scripts', 'script_documents', 'script_document_versions', 'script_document_proposals',
      'script_stage_runs', 'script_generation_configs', 'script_generation_rounds', 'runtime_retention_settings'])
    // The shape before: basis containment indexes, no links, triggers, cursors or autosave index; cheap-looking functions.
    for (const table of ['script_documents', 'script_document_versions', 'script_document_proposals']) {
      for (const event of ['insert', 'update', 'delete']) await client.unsafe(`DROP TRIGGER script_basis_links_${event} ON ${table}`)
    }
    await client.unsafe(`DROP TABLE script_basis_links;
      ALTER TABLE runtime_retention_settings DROP COLUMN cursors;
      DROP INDEX script_document_versions_autosave_idx;
      CREATE INDEX script_documents_basis_refs_idx ON script_documents USING gin (basis_refs);
      CREATE INDEX script_document_versions_basis_refs_idx ON script_document_versions USING gin (basis_refs);
      CREATE INDEX script_document_proposals_basis_refs_idx ON script_document_proposals USING gin (basis_refs);
      ALTER FUNCTION script_round_version_refs(jsonb) COST 100;`)
    await client`INSERT INTO users(id,email) VALUES ('user','retention-scale@example.test')`
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('account','user','Scale','scale')`
    await client`INSERT INTO scripts(id,account_id,title,locale) VALUES ('script','account','Scale','en')`
    await client`INSERT INTO script_documents(id,account_id,script_id,doc_type,title,content,basis_refs)
      VALUES ('upstream','account','script','outline_package','Outline','Outline',NULL),
        ('episode','account','script','episode_screenplay','Episode','Episode','{"upstream":3}'::jsonb)`
    await client`INSERT INTO script_document_versions(id,account_id,document_id,version,content,actor_type,change_kind,basis_refs,details_expired_at)
      VALUES ('live','account','episode',1,'Body','ai','ai','{"upstream":2}'::jsonb,NULL),
        ('expired','account','episode',2,NULL,'ai','ai','{"upstream":1}'::jsonb,now())`
    await client`INSERT INTO script_document_proposals(id,account_id,document_id,base_version,proposed_content,basis_refs)
      VALUES ('draft','account','episode',1,'','{"upstream":4}'::jsonb)`
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() }
  })

  test('backfills live basis, installs the triggers, swaps the indexes and is repeatable', async () => {
    await upgradeRetentionScale(client); await upgradeRetentionScale(client)
    // The expired version holds no basis.
    expect(await links()).toEqual(['script_document_proposals:draft:upstream@4', 'script_document_versions:live:upstream@2', 'script_documents:episode:upstream@3'])
    expect(await indexes()).toEqual(['script_document_versions_autosave_idx'])
    expect((await client`SELECT cursors FROM runtime_retention_settings`).length).toBe(0)
    expect((await client<{ cost: number }[]>`SELECT min(procost)::int AS cost FROM pg_proc WHERE proname LIKE 'script_%version_refs'`)[0]!.cost).toBe(10000)
    expect((await client<{ note: string }[]>`SELECT obj_description('script_rounds_version_refs_idx'::regclass, 'pg_class') AS note`)[0]!.note).toContain('candidate.basisRefs')
    // From now on the triggers keep the links.
    await client`UPDATE script_documents SET basis_refs = '{"upstream":5}'::jsonb WHERE id = 'episode'`
    expect(await links()).toContain('script_documents:episode:upstream@5')
    expect(await links()).not.toContain('script_documents:episode:upstream@3')
  })
})
