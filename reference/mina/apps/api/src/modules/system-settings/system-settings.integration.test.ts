import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { SystemProviderConfigSchema } from '@mina/contracts/modules/admin'
import { runtimeTuningDefaults } from './runtime-tuning.service'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { upgradeSystemSettings } from '../../db/upgrade-system-settings'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleAccountsRepository } from '../accounts/accounts.drizzle-repository'
import { AccountsService } from '../accounts/accounts.service'
import { DrizzleSystemSettingsRepository } from './system-settings.drizzle-repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ?? (process.env.MINA_ADMIN_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `system_settings_test_${crypto.randomUUID().replaceAll('-', '')}`
const config = SystemProviderConfigSchema.parse({ baseUrl: 'https://example.test/v1' })
describe.skipIf(!databaseUrl)('system settings and user creation in PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>; let client: ReturnType<typeof postgres>; let repository: DrizzleSystemSettingsRepository; let accounts: AccountsService
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!)); scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'user_password_credentials', 'auth_events'])
    await upgradeSystemSettings(client); await upgradeSystemSettings(client)
    await client`INSERT INTO users (id, username, role) VALUES ('admin', 'operator', 'admin')`
    const db = drizzle({ client }) as MinaDbClient
    repository = new DrizzleSystemSettingsRepository(db); accounts = new AccountsService(new DrizzleAccountsRepository(db))
  })
  afterAll(async () => { await client?.end({ timeout: 1 }); if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end({ timeout: 1 }) } })
  test('concurrent saves have one winner and the audit shares the transaction', async () => {
    const input = { provider: 'google' as const, config, secret: null, revision: 1, expectedRevision: 0, actorId: 'admin', updatedAt: new Date().toISOString() }
    const results = await Promise.all([repository.save(input), repository.save(input)])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect((await repository.get('google'))?.revision).toBe(1)
    const [audit] = await client`SELECT count(*)::int AS count FROM auth_events WHERE metadata->>'action' = 'system_settings.update'`
    expect(audit?.count).toBe(1)
    await expect(repository.save({ ...input, revision: 2, expectedRevision: 1, actorId: 'missing-user' })).rejects.toBeDefined()
    expect((await repository.get('google'))?.revision).toBe(1)
    expect(await repository.save({ ...input, config: null, revision: 2, expectedRevision: 1 })).toBe(true)
    expect(await repository.save(input)).toBe(false)
  })
  test('runtime limits round-trip, have one concurrent winner, keep a reset tombstone and are audited', async () => {
    const defaults = runtimeTuningDefaults()
    const config = { ...defaults, chat: { ...defaults.chat, maxConcurrentRuns: 9, agentRunsPerAccount: 6 } }
    const input = { config, revision: 1, expectedRevision: 0, actorId: 'admin', updatedAt: new Date().toISOString() }
    expect(await repository.getRuntimeTuning()).toBeUndefined()
    const results = await Promise.all([repository.saveRuntimeTuning(input), repository.saveRuntimeTuning(input)])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(await repository.getRuntimeTuning()).toMatchObject({ revision: 1, config: { chat: { maxConcurrentRuns: 9 } } })
    expect(await repository.saveRuntimeTuning({ ...input, config: null, revision: 2, expectedRevision: 1 })).toBe(true)
    expect(await repository.getRuntimeTuning()).toMatchObject({ revision: 2, config: null })
    expect(await repository.saveRuntimeTuning(input)).toBe(false)
    const [audit] = await client`SELECT count(*)::int AS count FROM auth_events WHERE metadata->>'action' IN ('runtime_tuning.update', 'runtime_tuning.reset')`
    expect(audit?.count).toBe(2)
  })
  test('model defaults persist, custom creation is idempotent, and configuration IDs are remembered', async () => {
    expect((await repository.listModels()).some(item => item.modelId === 'gemini-3.1-flash-image-preview' && item.origin === 'builtin')).toBe(true)
    const input = { provider: 'llm' as const, capability: 'llm' as const, modelId: 'custom-writer', label: 'Custom writer' }
    await Promise.all([repository.addModel(input, 'admin'), repository.addModel(input, 'admin')])
    const anotherRepository = new DrizzleSystemSettingsRepository(drizzle({ client }) as MinaDbClient)
    expect((await anotherRepository.listModels()).filter(item => item.modelId === input.modelId)).toEqual([{ ...input, origin: 'custom' }])
    const [audit] = await client`SELECT count(*)::int AS count FROM auth_events WHERE metadata->>'action' = 'system_models.add'`
    expect(audit?.count).toBe(1)
    await expect(repository.addModel({ ...input, modelId: 'must-rollback' }, 'missing-user')).rejects.toBeDefined()
    expect((await anotherRepository.listModels()).some(item => item.modelId === 'must-rollback')).toBe(false)
    const providerConfig = { ...config, mainModel: 'saved-main', fastModel: 'saved-fast' }
    expect(await repository.save({ provider: 'llm', config: providerConfig, revision: 1, expectedRevision: 0, actorId: 'admin', updatedAt: new Date().toISOString() })).toBe(true)
    expect((await anotherRepository.listModels()).filter(item => item.modelId.startsWith('saved-'))).toHaveLength(2)
  })

  test('browser origins persist across repository instances, use CAS, and commit with their audit', async () => {
    const anotherRepository = new DrizzleSystemSettingsRepository(drizzle({ client }) as MinaDbClient)
    const input = { config: { allowedOrigins: ['https://studio.example', 'https://studio.hosting.example'] },
      revision: 1, expectedRevision: 0, actorId: 'admin', updatedAt: new Date().toISOString() }
    const results = await Promise.all([repository.saveBrowserAccess(input), anotherRepository.saveBrowserAccess(input)])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(await anotherRepository.getBrowserAccess()).toMatchObject({ config: input.config, revision: 1 })
    const [audit] = await client`SELECT count(*)::int AS count FROM auth_events WHERE metadata->>'action' = 'browser_access.update'`
    expect(audit?.count).toBe(1)
    await expect(repository.saveBrowserAccess({ ...input, expectedRevision: 1, revision: 2, actorId: 'missing-user' })).rejects.toBeDefined()
    expect((await anotherRepository.getBrowserAccess())?.revision).toBe(1)
    expect(await repository.saveBrowserAccess({ ...input, config: null, expectedRevision: 1, revision: 2 })).toBe(true)
    expect(await anotherRepository.getBrowserAccess()).toMatchObject({ config: null, revision: 2 })
    expect(await anotherRepository.saveBrowserAccess(input)).toBe(false)
    const [reset] = await client`SELECT metadata FROM auth_events WHERE metadata->>'action' = 'browser_access.reset'`
    expect(reset?.metadata).toMatchObject({ revision: 2, allowedOrigins: null })
  })

  test('user, password, account and audit commit together; duplicate creation is rejected', async () => {
    const actor = { userId: 'admin', accountId: 'admin-account', role: 'admin' as const }
    const input = { username: 'new_person', password: 'a-strong-password', role: 'user' as const }
    const results = await Promise.allSettled([accounts.createUserAsAdmin(actor, input), accounts.createUserAsAdmin(actor, input)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const [row] = await client`SELECT u.id, p.password_hash, a.id AS account_id FROM users u JOIN user_password_credentials p ON p.user_id = u.id JOIN accounts a ON a.owner_user_id = u.id WHERE u.username = 'new_person'`
    expect(row?.password_hash).not.toBe(input.password); expect(row?.account_id).toBeTruthy()
    const [audit] = await client`SELECT metadata FROM auth_events WHERE user_id = ${row!.id} AND metadata->>'action' = 'user.create'`
    expect(audit?.metadata).toMatchObject({ actorUserId: 'admin', role: 'user' })
    expect(JSON.stringify(audit)).not.toContain(input.password)
  })
})
