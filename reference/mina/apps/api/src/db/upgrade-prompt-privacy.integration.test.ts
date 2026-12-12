import '../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { DEFAULT_DATABASE_URL } from '../config/defaults'
import { createSchemaTables } from '../test/db/create-schema-tables'
import { normalizePostgresUrl } from './database-url'
import { upgradePromptPrivacy } from './upgrade-prompt-privacy'
import type { MinaDbClient } from './client'
import { DrizzlePromptModulesRepository } from '../modules/agent/repositories/drizzle-prompt-modules.repository'
import { DrizzleScreenwritingPlaybooksRepository } from '../modules/screenwriting/playbooks.drizzle-repository'
import { PromptModulesService } from '../modules/agent/services/prompt-modules.service'
import { ScriptPlaybooksService } from '../modules/screenwriting/services/script-playbooks.service'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL ?? (process.env.MINA_PROMPT_PRIVACY_DB_TEST === '1' ? process.env.MINA_DATABASE_URL ?? DEFAULT_DATABASE_URL : undefined)
const scope = `prompt_privacy_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('prompt privacy PostgreSQL upgrade and repositories', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(normalizePostgresUrl(url!)); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['accounts', 'agent_prompt_packages', 'agent_prompt_modules', 'agent_llm_calls', 'agent_llm_call_payloads', 'agent_llm_call_results', 'script_playbooks', 'script_playbook_stages', 'script_playbook_modules', 'script_step_runs'])
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('a', 'u', 'Privacy', 'privacy')`
    await client`ALTER TABLE agent_prompt_packages DROP COLUMN is_system`
    await client`ALTER TABLE script_playbooks DROP COLUMN is_system`
    await client`ALTER TABLE agent_llm_calls DROP COLUMN prompt_source`
    await client`ALTER TABLE script_step_runs DROP COLUMN prompt_source`
    await client`INSERT INTO agent_prompt_packages (id, account_id, name, description, is_active) VALUES
      ('old-system', 'a', 'Default prompt package', 'Current canvas agent prompt configuration.', true),
      ('old-personal', 'a', 'Personal', '', false)`
    await client`INSERT INTO script_playbooks (id, account_id, name, is_default) VALUES ('old-method', 'a', 'Mina Method', true)`
    db = drizzle({ client }) as MinaDbClient
  }, 30_000)
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })
  test('upgrades old defaults without deleting content and preserves explicit personal identities on repeat', async () => {
    await upgradePromptPrivacy(client)
    const service = new PromptModulesService(new DrizzlePromptModulesRepository(db))
    expect((await service.listPackages('a')).items.map(item => item.id)).toEqual(['old-personal'])
    expect((await service.captureRuntimePackage('a')).source).toBe('system')
    const { item } = await service.createPackage('a', { name: 'Default prompt package', description: 'Current canvas agent prompt configuration.', mode: 'blank' })
    await upgradePromptPrivacy(client)
    expect((await service.listPackages('a')).items.find(pack => pack.id === item.id)?.isSystem).toBe(false)
    expect((await client`SELECT count(*)::int AS count FROM agent_prompt_packages`)[0]?.count).toBe(3)
    await service.activatePackage('a', item.id)
    expect((await service.listActiveModules('a', 'conversation.general', 'en')).items).toEqual([])
    await service.deactivatePackage('a', item.id)
    expect((await service.captureRuntimePackage('a')).source).toBe('system')
  })
  test('durable methods keep immutable identity independently of active state', async () => {
    const service = new ScriptPlaybooksService(new DrizzleScreenwritingPlaybooksRepository(db))
    expect(await service.list('a')).toEqual([])
    await expect(service.update('a', 'old-method', { name: 'Changed' })).rejects.toMatchObject({ status: 403 })
    const own = await service.create('a', { name: 'Mina Method', description: '', mode: 'blank' })
    expect((await service.resolved('a', own.id)).modules).toEqual([])
    await service.setDefault('a', own.id)
    expect(await service.resolveForCreate('a')).toBe(own.id)
    await service.deactivate('a', own.id)
    expect(await service.resolveForCreate('a')).toBe('old-method')
    await upgradePromptPrivacy(client)
    expect((await service.get('a', own.id)).isSystem).toBe(false)
  })
})
