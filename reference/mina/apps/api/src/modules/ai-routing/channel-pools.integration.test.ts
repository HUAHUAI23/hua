import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { AesGcmSecretBox } from '../../lib/crypto/secret-box'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleAiCredentialsRepository } from '../ai-credentials/ai-credentials.drizzle-repository'
import type { CreateStoredCredentialInput, CredentialAuditInput } from '../ai-credentials/ai-credentials.repository'
import { DrizzleModelCapabilityStore, ModelCapabilityRegistry } from './model-capabilities'
import { DrizzlePlatformChannelsRepository } from './platform-channels.drizzle-repository'
import { channelSecretAad, PlatformChannelDirectory } from './platform-channel-directory'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ?? (process.env.MINA_ADMIN_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `channel_pools_test_${crypto.randomUUID().replaceAll('-', '')}`
const secretBox = new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(3)]]) })
const audit = (credentialId: string | undefined, action: CredentialAuditInput['action']): CredentialAuditInput => ({
  id: crypto.randomUUID(), accountId: 'account', actorUserId: 'owner', action, ...(credentialId ? { credentialId } : {}),
  outcome: 'succeeded', metadata: {}, createdAt: new Date().toISOString(),
})
const credential = (id: string, createdAt: string, weight = 100): CreateStoredCredentialInput => ({
  credential: { id, accountId: 'account', capability: 'image', provider: 'volcengine', label: id, currentVersionId: `${id}-v1`, state: 'active', weight, createdAt, updatedAt: createdAt },
  version: { id: `${id}-v1`, accountId: 'account', credentialId: id, sealedSecret: { ciphertext: 'c', iv: 'i', authTag: 't', keyVersion: 1 }, keyPreview: '…1234',
    providerConfig: { capability: 'image', provider: 'volcengine', allowedModels: [], modelAliases: {} }, verificationStatus: 'unverified', createdAt },
  activate: false, audit: audit(id, 'credential.create'),
})

describe.skipIf(!databaseUrl)('channel pools in PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>; let client: ReturnType<typeof postgres>
  let channels: DrizzlePlatformChannelsRepository; let credentials: DrizzleAiCredentialsRepository; let capabilityStore: DrizzleModelCapabilityStore
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!)); scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'auth_events', 'platform_ai_channels', 'platform_ai_model_routes',
      'ai_provider_credentials', 'ai_provider_credential_versions', 'account_ai_capability_settings', 'ai_credential_audit_events', 'ai_model_capabilities', 'ai_route_protocol_stats'])
    await client`INSERT INTO users (id, username) VALUES ('owner', 'owner')`
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('account', 'owner', 'Owner', 'accounts/account')`
    const db = drizzle({ client }) as MinaDbClient
    channels = new DrizzlePlatformChannelsRepository(db)
    credentials = new DrizzleAiCredentialsRepository(db)
    capabilityStore = new DrizzleModelCapabilityStore(db)
  })
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end({ timeout: 1 }) }
  })

  test('stores channels with sealed keys, splits per model, and keeps a deleted channel reachable for its tasks', async () => {
    const now = new Date().toISOString()
    for (const [index, id] of ['relay-a', 'relay-b'].entries()) {
      await channels.create({ id, provider: 'volcengine', name: id, baseUrl: '', siteUrls: {}, secret: secretBox.seal(JSON.stringify({ apiKey: `key-${id}` }), channelSecretAad(id)),
        keyPreview: '••••', models: [], modelAliases: { 'doubao-seedream-5-0-260128': 'ep-1' }, endpoints: {}, weight: 100, enabled: true, position: index, revision: 1, createdAt: now, updatedAt: now }, 'owner')
    }
    const updated = await channels.update('relay-a', 1, { weight: 60, enabled: false }, 'owner')
    expect(updated).toMatchObject({ weight: 60, enabled: false, revision: 2 })
    expect(await channels.update('relay-a', 1, { weight: 1 }, 'owner')).toBeUndefined()
    await channels.saveModelRoute('volcengine', 'doubao-seedream-5-0-260128', { 'relay-a': 0, 'relay-b': 100 }, 'owner')
    await channels.recordStatus('relay-b', { kind: 'failure', at: now, errorCode: 'PROVIDER_RATE_LIMITED' })

    const directory = new PlatformChannelDirectory(channels, secretBox, () => [])
    const candidates = await directory.candidates('volcengine', 'doubao-seedream-5-0-260128')
    // relay-a is paused; relay-b serves with the model's own split.
    expect(candidates.map(candidate => [candidate.channel.id, candidate.weight, candidate.channel.apiKey])).toEqual([['relay-b', 100, 'key-relay-b']])
    expect((await channels.find('relay-b'))).toMatchObject({ lastErrorCode: 'PROVIDER_RATE_LIMITED' })

    expect(await channels.softDelete('relay-b', 1, 'owner')).toBe(true)
    expect((await channels.load()).channels.map(channel => channel.id)).toEqual(['relay-a'])
    // relay-a was standby in that model's split; with relay-b gone the split is dropped, not left all-standby.
    expect((await channels.load()).routes).toEqual([])
    directory.invalidate()
    // A task already submitted to it still finds it, key and all.
    expect(await directory.channel('relay-b')).toMatchObject({ id: 'relay-b', apiKey: 'key-relay-b', enabled: false })
    const [events] = await client`SELECT count(*)::int AS count FROM auth_events WHERE metadata->>'action' LIKE 'ai_%'`
    expect(events?.count).toBe(5)
  })

  test('an account pool is every usable connection, re-balanced atomically, and never left empty while in use', async () => {
    await credentials.create(credential('first', '2026-10-01T00:00:00.000Z'))
    await credentials.create(credential('second', '2026-10-02T00:00:00.000Z'))
    expect(await credentials.updateSetting({ accountId: 'account', capability: 'image', source: 'user', weights: { first: 300, second: 0 }, expectedRevision: 0, audit: audit(undefined, 'credential.split_update') }))
      .toMatchObject({ status: 'saved', setting: { source: 'user', revision: 1 } })
    expect(await credentials.updateSetting({ accountId: 'account', capability: 'image', source: 'user', expectedRevision: 0, audit: audit(undefined, 'credential.activate') }))
      .toEqual({ status: 'conflict' })
    expect(await credentials.updateSetting({ accountId: 'account', capability: 'image', source: 'user', weights: { unknown: 1 }, expectedRevision: 1, audit: audit(undefined, 'credential.split_update') }))
      .toEqual({ status: 'unknown_credential' })
    const pool = await credentials.getPool('account', 'image')
    expect(pool.members.map(member => [member.id, member.weight])).toEqual([['first', 300], ['second', 0]])

    // A rejected key leaves the pool on its own.
    await credentials.markVersionAuthFailure('second-v1', 'AI_PROVIDER_AUTH_FAILED', new Date().toISOString())
    expect((await credentials.getPool('account', 'image')).members.map(member => member.id)).toEqual(['first'])
    expect(await credentials.delete({ accountId: 'account', capability: 'image', credentialId: 'first', audit: audit('first', 'credential.delete') })).toBe('selected')
    // The last one may be paused: the capability keeps the account's connections, with none usable until one is enabled.
    const paused = await credentials.retire({ accountId: 'account', capability: 'image', credentialId: 'first', switchToSystem: false, audit: audit('first', 'credential.retire') })
    expect(paused?.state).toBe('retired')
    expect(await credentials.getSetting('account', 'image')).toMatchObject({ source: 'user' })
    expect(await credentials.restore({ accountId: 'account', credentialId: 'first', audit: audit('first', 'credential.restore') })).toMatchObject({ state: 'active' })
    // Pausing it with a replacement hands the capability to the platform.
    const retired = await credentials.retire({ accountId: 'account', capability: 'image', credentialId: 'first', switchToSystem: true, audit: audit('first', 'credential.retire') })
    expect(retired?.state).toBe('retired')
    expect(await credentials.getSetting('account', 'image')).toMatchObject({ source: 'system' })
    expect(await credentials.updateSetting({ accountId: 'account', capability: 'image', source: 'user', expectedRevision: 2, audit: audit(undefined, 'credential.activate') }))
      .toEqual({ status: 'empty_pool' })
  })

  test('model capacity: limits live beside the key, and lessons are shared through the table until reset', async () => {
    const now = new Date().toISOString()
    await channels.create({ id: 'llm-relay', provider: 'llm', name: 'llm', baseUrl: 'https://relay.example/v1', siteUrls: {}, secret: secretBox.seal(JSON.stringify({ apiKey: 'key' }), channelSecretAad('llm-relay')),
      keyPreview: '••••', models: [], modelAliases: {}, endpoints: {}, weight: 100, limits: { maxOutputTokens: 8192 }, enabled: true, position: 0, revision: 1, createdAt: now, updatedAt: now }, 'owner')
    expect(await channels.find('llm-relay')).toMatchObject({ limits: { maxOutputTokens: 8192 } })
    await credentials.create(credential('limits-connection', now))
    const rotated = await credentials.rotate({ accountId: 'account', credentialId: 'limits-connection', limits: { contextWindowTokens: 128_000, firstChunkTimeoutMs: 600_000 },
      audit: audit('limits-connection', 'credential.limits_update') })
    expect(rotated).toMatchObject({ limits: { contextWindowTokens: 128_000, firstChunkTimeoutMs: 600_000 }, currentVersionId: 'limits-connection-v1' })

    const replicaA = new ModelCapabilityRegistry(capabilityStore), replicaB = new ModelCapabilityRegistry(capabilityStore)
    replicaA.learn('u:limits-connection', 'deepseek-chat', { maxOutputTokens: 8192, tokenParameter: 'max_completion_tokens', toolCalling: true })
    await Bun.sleep(50)
    await replicaB.preload(['u:limits-connection'])
    expect(replicaB.get('u:limits-connection', 'deepseek-chat')).toMatchObject({ maxOutputTokens: 8192, tokenParameter: 'max_completion_tokens', toolCalling: true })
    replicaA.learn('u:limits-connection', 'deepseek-chat', { contextWindowTokens: 64_000 })
    await Bun.sleep(50)
    expect(await capabilityStore.load(['u:limits-connection'])).toEqual([expect.objectContaining({ maxOutputTokens: 8192, contextWindowTokens: 64_000 })])
    await capabilityStore.save({ routeId: 'u:limits-connection', model: 'deepseek-chat', toolCalling: true, updatedAt: new Date() })
    expect(await capabilityStore.load(['u:limits-connection'])).toEqual([expect.objectContaining({ maxOutputTokens: 8192, contextWindowTokens: 64_000, toolCalling: true })])
    await capabilityStore.save({ routeId: 'u:limits-connection', model: 'deepseek-chat', toolCalling: false, updatedAt: new Date() })
    expect(await capabilityStore.load(['u:limits-connection'])).toEqual([expect.objectContaining({ maxOutputTokens: 8192, contextWindowTokens: 64_000, toolCalling: false })])
    await replicaA.forget('u:limits-connection')
    expect(await capabilityStore.load(['u:limits-connection'])).toEqual([])
  })
})
