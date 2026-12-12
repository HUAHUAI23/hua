import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import type { CredentialAuditInput, CreateStoredCredentialInput } from './ai-credentials.repository'
import { DrizzleAiCredentialsRepository } from './ai-credentials.drizzle-repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ?? (process.env.MINA_ADMIN_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `credential_delete_test_${crypto.randomUUID().replaceAll('-', '')}`
const audit = (credentialId: string, action: CredentialAuditInput['action'], actorUserId = 'owner'): CredentialAuditInput => ({
  id: crypto.randomUUID(), accountId: 'account', actorUserId, action, credentialId,
  outcome: 'succeeded', metadata: {}, createdAt: new Date().toISOString(),
})
const fixture = (id: string, capability: 'image' | 'video' = 'image'): CreateStoredCredentialInput => {
  const now = new Date().toISOString()
  return {
    credential: { id, accountId: 'account', capability, provider: 'google', label: id, currentVersionId: `${id}-v1`, state: 'active', weight: 100, createdAt: now, updatedAt: now },
    version: { id: `${id}-v1`, accountId: 'account', credentialId: id, sealedSecret: { ciphertext: 'encrypted-key', iv: 'nonce', authTag: 'tag', keyVersion: 1 }, keyPreview: '…1234', providerConfig: { capability, provider: 'google', allowedModels: [] }, verificationStatus: 'unverified', createdAt: now },
    activate: false, audit: audit(id, 'credential.create'),
  }
}

describe.skipIf(!databaseUrl)('credential deletion in PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>; let client: ReturnType<typeof postgres>; let repository: DrizzleAiCredentialsRepository
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!)); scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'ai_provider_credentials', 'ai_provider_credential_versions', 'account_ai_capability_settings', 'ai_credential_audit_events'])
    await client`INSERT INTO users (id, username) VALUES ('owner', 'owner')`
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('account', 'owner', 'Owner', 'accounts/account')`
    // History owns a foreign key to a credential version, just like tasks and LLM calls.
    await client`CREATE TABLE history_refs (version_id text REFERENCES ai_provider_credential_versions(id))`
    repository = new DrizzleAiCredentialsRepository(drizzle({ client }) as MinaDbClient)
  })
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end({ timeout: 1 }) }
  })

  test('erases all versions, hides deleted connections and preserves referenced history', async () => {
    const input = fixture('history'); await repository.create(input)
    await repository.rotate({ accountId: 'account', credentialId: 'history', version: { ...input.version, id: 'history-v2' }, audit: audit('history', 'credential.rotate') })
    await client`INSERT INTO history_refs (version_id) VALUES ('history-v1')`
    expect(await repository.delete({ accountId: 'other', capability: 'image', credentialId: 'history', audit: audit('history', 'credential.delete') })).toBe('not_found')
    expect(await repository.delete({ accountId: 'account', capability: 'image', credentialId: 'history', audit: audit('history', 'credential.delete') })).toBe('deleted')
    expect(await repository.findById('account', 'history')).toBeUndefined()
    expect((await repository.list('account')).some(item => item.id === 'history')).toBe(false)
    const versions = await client`SELECT secret_ciphertext, secret_iv, secret_auth_tag, revoked_at FROM ai_provider_credential_versions WHERE credential_id = 'history'`
    expect(versions).toHaveLength(2)
    for (const version of versions) {
      expect(version.secret_ciphertext).toBe(''); expect(version.secret_iv).toBe(''); expect(version.secret_auth_tag).toBe(''); expect(version.revoked_at).not.toBeNull()
    }
    expect(await client`SELECT * FROM history_refs`).toHaveLength(1)
    expect(await repository.rotate({ accountId: 'account', credentialId: 'history', label: 'Restored', audit: audit('history', 'credential.label_update') })).toBeUndefined()
    await repository.markVersionSuccess('history-v1', new Date().toISOString())
    expect((await repository.findPinned({ accountId: 'account', capability: 'image', provider: 'google', versionId: 'history-v1' }))?.currentVersion.verificationStatus).toBe('invalid')
  })

  test('rolls back secret erasure when the audit cannot commit', async () => {
    await repository.create(fixture('rollback'))
    await expect(repository.delete({ accountId: 'account', capability: 'image', credentialId: 'rollback', audit: audit('rollback', 'credential.delete', 'missing-user') })).rejects.toBeDefined()
    expect((await repository.findById('account', 'rollback'))?.currentVersion.sealedSecret.ciphertext).toBe('encrypted-key')
  })

  test('serializes choosing the account pool and deleting its last connection so they cannot both succeed', async () => {
    // Its own capability: the connections earlier tests left behind are not in this pool.
    await repository.create(fixture('race', 'video'))
    const [deleted, selected] = await Promise.all([
      repository.delete({ accountId: 'account', capability: 'video', credentialId: 'race', audit: audit('race', 'credential.delete') }),
      repository.updateSetting({ accountId: 'account', capability: 'video', source: 'user', expectedRevision: 0, audit: audit('race', 'credential.activate') }),
    ])
    // The pool update runs first and keeps the connection, or the delete runs first and the pool is empty.
    expect(deleted === 'selected' ? selected.status === 'saved' : deleted === 'deleted' && selected.status === 'empty_pool').toBe(true)
    if (deleted === 'selected') expect((await repository.findById('account', 'race'))?.state).toBe('active')
    else expect(await repository.findById('account', 'race')).toBeUndefined()
  })
})
