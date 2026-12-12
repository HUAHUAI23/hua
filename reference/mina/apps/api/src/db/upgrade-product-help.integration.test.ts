import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'

import { normalizePostgresUrl } from './database-url'
import { upgradeProductHelp } from './upgrade-product-help'
import { createSchemaTables } from '../test/db/create-schema-tables'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const suffix = crypto.randomUUID().replaceAll('-', '')
const HELP_TABLES = ['help_articles', 'help_article_revisions', 'help_settings_revisions', 'help_embedding_spaces', 'help_vector_settings', 'help_releases',
  'help_active_release', 'help_sections', 'help_embeddings', 'help_index_builds', 'help_conversations', 'help_messages', 'help_compactions', 'help_feedback', 'help_model_calls']

describe.skipIf(!url)('help assistant structure-only upgrade', () => {
  let admin: postgres.Sql, upgraded: postgres.Sql, fresh: postgres.Sql
  const shape = async (client: postgres.Sql) => ({
    columns: (await client`SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema=current_schema() ORDER BY table_name, column_name`).map(row => Object.values(row).join('|')),
    constraints: (await client`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace=current_schema()::regnamespace ORDER BY conname`).map(row => `${row.conname}|${row.def}`),
    indexes: (await client`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname=current_schema() ORDER BY indexname`).map(row => String(row.indexdef).replaceAll(/help_upgrade_[a-z]+_[a-z0-9]+\./g, '')),
  })
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} })
    const open = async (name: string) => {
      await admin.unsafe(`CREATE SCHEMA "${name}"`)
      const scoped = new URL(normalizePostgresUrl(url!)); scoped.searchParams.set('search_path', name)
      return postgres(scoped.toString(), { max: 2, prepare: false, onnotice: () => {} })
    }
    upgraded = await open(`help_upgrade_old_${suffix}`)
    fresh = await open(`help_upgrade_new_${suffix}`)
  })
  afterAll(async () => {
    await upgraded?.end(); await fresh?.end()
    await admin?.unsafe(`DROP SCHEMA IF EXISTS "help_upgrade_old_${suffix}" CASCADE; DROP SCHEMA IF EXISTS "help_upgrade_new_${suffix}" CASCADE`)
    await admin?.end()
  })

  test('the upgrade is repeatable and builds exactly what db:push builds', async () => {
    await createSchemaTables(upgraded, ['users', 'accounts'])
    await upgraded`INSERT INTO users(id, email, role) VALUES ('u', 'u@example.test', 'user')`
    await upgraded`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('a', 'u', 'A', 'a')`
    await upgradeProductHelp(upgraded)
    await upgradeProductHelp(upgraded)
    await createSchemaTables(fresh, ['users', 'accounts', ...HELP_TABLES])
    expect(await shape(upgraded)).toEqual(await shape(fresh))
    // Existing rows are untouched.
    expect((await upgraded`SELECT id FROM accounts`).map(row => row.id)).toEqual(['a'])
  })
})
