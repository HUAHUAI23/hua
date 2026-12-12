import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'

import { createSchemaTables } from '../test/db/create-schema-tables'
import { upgradeFreeChat } from './upgrade-free-chat'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const id = crypto.randomUUID().replaceAll('-', '')
const base = ['accounts', 'users', 'chat_threads', 'chat_messages', 'chat_assistant_runs']
const freeChat = ['chat_message_versions', 'free_chat_packs', 'free_chat_presets', 'free_chat_preset_revisions', 'free_chat_conversations', 'free_chat_lanes',
  'free_chat_lane_references', 'free_chat_lane_compactions', 'free_chat_outputs', 'free_chat_output_revisions', 'free_chat_settings', 'free_chat_projects']

/** What a schema looks like, independent of the order it was built in. */
const shape = async (sql: postgres.Sql) => ({
  columns: (await sql`SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = current_schema() ORDER BY table_name, column_name`).map(row => Object.values(row).join('|')),
  indexes: (await sql`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() ORDER BY indexname`)
    .map(row => `${row.indexname}|${String(row.indexdef).replaceAll(/"?[a-z_0-9]*free_chat_upgrade_[a-z0-9_]+"?\./g, '')}`),
  constraints: (await sql`SELECT conname FROM pg_constraint WHERE connamespace = current_schema()::regnamespace ORDER BY conname`).map(row => row.conname as string),
})

describe.skipIf(!url)('free chat structure upgrade', () => {
  let admin: postgres.Sql, upgraded: postgres.Sql, fresh: postgres.Sql
  const open = async (name: string) => {
    await admin.unsafe(`CREATE SCHEMA "${name}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', name)
    return postgres(scoped.toString(), { max: 1, onnotice: () => {} })
  }
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    upgraded = await open(`free_chat_upgrade_old_${id}`)
    fresh = await open(`free_chat_upgrade_new_${id}`)
    await createSchemaTables(fresh, [...base, ...freeChat])
    // The shape before free chat: chat tables without its columns and indexes.
    await createSchemaTables(upgraded, base)
    for (const column of ['lane_id', 'preview', 'token_estimate', 'version_count', 'selected_version', 'paired_user_version']) await upgraded.unsafe(`ALTER TABLE chat_messages DROP COLUMN "${column}"`)
    await upgraded.unsafe('ALTER TABLE chat_assistant_runs DROP COLUMN "model"')
    await upgraded.unsafe('DROP INDEX IF EXISTS chat_threads_free_chat_recent_idx, chat_assistant_runs_account_running_idx')
  })
  afterAll(async () => {
    await upgraded?.end({ timeout: 1 }); await fresh?.end({ timeout: 1 })
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "free_chat_upgrade_old_${id}" CASCADE`)
      await admin.unsafe(`DROP SCHEMA IF EXISTS "free_chat_upgrade_new_${id}" CASCADE`)
      await admin.end({ timeout: 1 })
    }
  })

  test('brings an existing database to exactly the declared schema, and is safe to run again', async () => {
    await upgradeFreeChat(upgraded)
    await upgradeFreeChat(upgraded)
    const [before, after] = [await shape(fresh), await shape(upgraded)]
    expect(after.columns).toEqual(before.columns)
    expect(after.constraints).toEqual(before.constraints)
    expect(after.indexes.map(index => index.split('|')[0])).toEqual(before.indexes.map(index => index.split('|')[0]))
  })
})
