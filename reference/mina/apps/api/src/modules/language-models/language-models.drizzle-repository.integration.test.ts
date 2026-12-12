import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleLanguageModelsRepository } from './language-models.drizzle-repository'
import type { StoredLanguageModel } from './language-models.repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ??
  (process.env.MINA_ADMIN_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `language_models_test_${crypto.randomUUID().replaceAll('-', '')}`

const row = (id: string, overrides: Partial<StoredLanguageModel> = {}): StoredLanguageModel => ({
  id, relayNames: {}, defaultFor: [], platform: false, enabled: true, origin: 'builtin', position: 10, ...overrides,
})

/** Built-in rows are written once and never overwritten; only added rows can be deleted. */
describe.skipIf(!databaseUrl)('language-model catalogue storage against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let repository: DrizzleLanguageModelsRepository

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 2, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'auth_events', 'language_models'])
    await client`insert into users (id, username, display_name) values ('admin', 'admin', 'Admin')`
    repository = new DrizzleLanguageModelsRepository(drizzle({ client }) as MinaDbClient)
  })

  afterAll(async () => {
    if (client) await client.end()
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
      await admin.end()
    }
  })

  test('writes the built-in rows once, keeps edits, and deletes only an added row', async () => {
    await repository.insertMissing([row('deepseek-flash', { relayNames: { mogu: 'deepseek-v4.1-flash' }, defaultFor: ['mogu'], price: { currency: 'CNY', input: 1, output: 4 } })])
    await repository.save([row('deepseek-flash', { note: 'edited', relayNames: { mogu: 'deepseek-v4.1-flash' }, defaultFor: ['mogu'] })], 'admin', 'language_models.update')
    await repository.insertMissing([row('deepseek-flash', { note: 'seed again' }), row('kimi-k3', { position: 20, vision: true })])
    expect(await repository.list()).toMatchObject([
      { id: 'deepseek-flash', note: 'edited', relayNames: { mogu: 'deepseek-v4.1-flash' }, defaultFor: ['mogu'] },
      { id: 'kimi-k3', vision: true },
    ])
    expect((await repository.list())[0]).not.toHaveProperty('price')
    expect(await repository.create(row('extra', { origin: 'custom', position: 30, relayNames: { mogu: null } }), 'admin')).toBe(true)
    expect(await repository.create(row('extra', { origin: 'custom' }), 'admin')).toBe(false)
    expect((await repository.list()).find(model => model.id === 'extra')?.relayNames).toEqual({ mogu: null })
    expect(await repository.delete('kimi-k3', 'admin')).toBe(false)
    expect(await repository.delete('extra', 'admin')).toBe(true)
    expect((await repository.list()).map(model => model.id)).toEqual(['deepseek-flash', 'kimi-k3'])
    const [audits] = await client<{ count: number }[]>`select count(*)::int as count from auth_events where metadata->>'action' like 'language_models.%'`
    expect(audits!.count).toBe(3)
  })
})
