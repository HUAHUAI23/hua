import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { AdminTaskListQuerySchema } from '@mina/contracts/modules/admin'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleAdminTasksRepository } from './admin-tasks.drizzle-repository'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `admin_tasks_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('task credential upstream history against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, repository: DrizzleAdminTasksRepository
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(normalizePostgresUrl(url!)); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 1, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'ai_provider_credentials', 'ai_provider_credential_versions', 'tasks', 'task_resources'])
    await client`INSERT INTO users (id, username, email, display_name) VALUES ('u', 'mina', 'a@example.test', 'Mina')`
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('a', 'u', 'Account', 'a'), ('b', 'u', 'Other', 'b')`
    await client`INSERT INTO ai_provider_credentials (id, account_id, capability, provider, label, current_version_id)
      VALUES ('credential', 'a', 'image', 'volcengine', 'Renamed official key', 'official'), ('foreign', 'b', 'image', 'volcengine', 'Other', 'foreign-version')`
    for (const [id, account, credential, upstream, baseUrl] of [
      ['old-mogu', 'a', 'credential', 'mogu', 'https://relay.example.test'],
      ['official', 'a', 'credential', 'volcengine', null],
      ['legacy', 'a', 'credential', null, null],
      ['relay', 'a', 'credential', null, 'https://custom.example.test'],
      ['foreign-version', 'b', 'foreign', 'mogu', 'https://relay.example.test'],
    ] as const) {
      await client`INSERT INTO ai_provider_credential_versions (id, account_id, credential_id, base_url,
        secret_ciphertext, secret_iv, secret_auth_tag, encryption_key_version, key_preview, provider_config)
        VALUES (${id}, ${account}, ${credential}, ${baseUrl}, 'fixture-secret', 'iv', 'auth', 1, 'preview', ${client.json(upstream ? { upstream } : {})})`
    }
    await client`UPDATE ai_provider_credential_versions SET revoked_at = now() WHERE id = 'old-mogu'`
    for (const [id, source, version] of [
      ['historic', 'user', 'old-mogu'], ['official', 'user', 'official'], ['legacy', 'user', 'legacy'],
      ['relay', 'user', 'relay'], ['system', 'system', null],
    ] as const) {
      await client`INSERT INTO tasks (id, account_id, kind, mode, provider, model, status, config,
        credential_source, credential_version_id, estimated_cost, usage_metric, estimated_usage_amount)
        VALUES (${id}, 'a', 'image_generation', 'sync', 'volcengine', 'model', 'succeeded', '{}', ${source}, ${version}, 0, 'image', 1)`
    }
    repository = new DrizzleAdminTasksRepository(drizzle({ client }) as MinaDbClient)
  }, 30_000)
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })
  test('reports the pinned public upstream, including legacy records, without crossing accounts or returning secrets', async () => {
    const { items, totalCount } = await repository.listTasks(AdminTaskListQuerySchema.parse({ limit: 25 }))
    expect(totalCount).toBe(5)
    const upstreams = Object.fromEntries(items.map(item => [item.id, item.credentialUpstream]))
    expect(upstreams).toEqual({ historic: 'mogu', official: 'volcengine', legacy: 'volcengine', relay: 'custom', system: undefined })
    expect(JSON.stringify(items)).not.toContain('fixture-secret')
    expect(JSON.stringify(items)).not.toContain('custom.example.test')
    await expect(Promise.resolve(client`INSERT INTO tasks (id, account_id, kind, mode, provider, model, status, config,
      credential_source, credential_version_id, estimated_cost, usage_metric, estimated_usage_amount)
      VALUES ('foreign', 'a', 'image_generation', 'sync', 'volcengine', 'model', 'succeeded', '{}', 'user', 'foreign-version', 0, 'image', 1)`)).rejects.toMatchObject({ code: '23503' })
  })
  test('a failed task keeps its message params, so the message names the service instead of a placeholder', async () => {
    await client`UPDATE tasks SET status = 'failed', error_code = 'PROVIDER_QUOTA_EXCEEDED', error_message_key = 'api_error_provider_quota_exceeded',
      error_params = ${JSON.stringify({ provider: '蘑菇云', upstreamCode: 'insufficient_balance' })}::text::jsonb WHERE id = 'historic'`
    const { items } = await repository.listTasks(AdminTaskListQuerySchema.parse({ limit: 25 }))
    expect(items.find(item => item.id === 'historic')?.error).toMatchObject({
      code: 'PROVIDER_QUOTA_EXCEEDED', messageKey: 'api_error_provider_quota_exceeded', params: { provider: '蘑菇云', upstreamCode: 'insufficient_balance' },
    })
  })
})
