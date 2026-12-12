import '../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { getTableColumns } from 'drizzle-orm'
import postgres from 'postgres'

import { normalizePostgresUrl } from './database-url'
import { aiModelCapabilities, languageModelPreferences, languageModels } from './schema'
import { upgradeReferenceRemake } from './upgrade-reference-remake'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `reference_remake_upgrade_${crypto.randomUUID().replaceAll('-', '')}`

describe.skipIf(!databaseUrl)('reference remake upgrade', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const url = new URL(normalizePostgresUrl(databaseUrl!)); url.searchParams.set('search_path', schemaName)
    client = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() }
  })

  test('adds the speech columns as nullable to existing tables, keeps rows, and runs again harmlessly', async () => {
    // A database without these tables is left alone.
    await upgradeReferenceRemake(client)
    await client`CREATE TABLE language_models (id text PRIMARY KEY, video boolean)`
    await client`CREATE TABLE language_model_preferences (id text PRIMARY KEY, video_model text)`
    await client`CREATE TABLE ai_model_capabilities (route_id text, model text, video_input boolean, PRIMARY KEY (route_id, model))`
    await client`INSERT INTO language_models (id, video) VALUES ('m1', true)`
    await client`INSERT INTO ai_model_capabilities (route_id, model, video_input) VALUES ('r1', 'm1', false)`
    await upgradeReferenceRemake(client)
    await upgradeReferenceRemake(client)
    expect([...await client`SELECT id, video, audio FROM language_models`] as unknown).toEqual([{ id: 'm1', video: true, audio: null }])
    expect([...await client`SELECT video_input, audio_input, audio_transport FROM ai_model_capabilities`] as unknown).toEqual([{ video_input: false, audio_input: null, audio_transport: null }])
    const columns = await client<{ table_name: string; column_name: string; is_nullable: string }[]>`SELECT table_name, column_name, is_nullable FROM information_schema.columns
      WHERE table_schema = ${schemaName} AND column_name IN ('audio', 'audio_model', 'audio_input', 'audio_transport') ORDER BY table_name, column_name`
    expect(columns.map(column => `${column.table_name}.${column.column_name}:${column.is_nullable}`)).toEqual([
      'ai_model_capabilities.audio_input:YES', 'ai_model_capabilities.audio_transport:YES', 'language_model_preferences.audio_model:YES', 'language_models.audio:YES'])
    // The names are exactly the schema's, so a later db:push sees nothing to change.
    expect(getTableColumns(languageModels).audio.name).toBe('audio')
    expect(getTableColumns(languageModelPreferences).audio.name).toBe('audio_model')
    expect(getTableColumns(aiModelCapabilities).audioInput.name).toBe('audio_input')
    expect(getTableColumns(aiModelCapabilities).audioTransport.name).toBe('audio_transport')
  })
})
