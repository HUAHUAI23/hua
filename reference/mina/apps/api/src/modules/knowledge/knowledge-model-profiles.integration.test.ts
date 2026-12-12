import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { Hono } from 'hono'
import { HttpError } from '../../lib/http/http-error'
import { FakeObjectStorage } from '../../test/doubles/storage/fake-object-storage'
import { DrizzleKnowledgeContentRepository } from './repositories/drizzle-knowledge-content.repository'
import { PlatformKnowledgeDocumentStore } from './providers/platform-knowledge-document-store'
import { KnowledgeAdminService } from './knowledge-admin.service'
import { createKnowledgeAdminRoutes } from './knowledge-admin.routes'
import type { AccountsService } from '../accounts/accounts.service'
import { drizzle } from 'drizzle-orm/postgres-js'
import { normalizePostgresUrl } from '../../db/database-url'
import { createKnowledgeTables } from '../../test/db/create-knowledge-tables'
import { AesGcmSecretBox } from '../../lib/crypto/secret-box'
import { DrizzleKnowledgeModelProfilesRepository } from './repositories/drizzle-knowledge-model-profiles.repository'
import { KnowledgeModelProfilesService, knowledgeSecretAad } from './knowledge-model-profiles.service'
import type { AuthActor } from '../accounts/auth-context'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const actor: AuthActor = { userId: 'admin', accountId: 'admin-account', role: 'admin' }
const input = { purpose: 'extraction', provider: 'openai-compatible', model: 'test-model', baseUrl: 'https://models.example.com/v1/', apiKey: 'test-only-secret', parameters: { inputUsdPerMillion: 1, outputUsdPerMillion: 2 } }
describe.skipIf(!url)('knowledge platform model profiles on PostgreSQL', () => {
  const schema = `knowledge_models_${crypto.randomUUID().replaceAll('-', '')}`
  let control: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, repository: DrizzleKnowledgeModelProfilesRepository, service: KnowledgeModelProfilesService, app: Hono
  const box = new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(7)]]) })
  let endpointChecks = 0
  beforeAll(async () => {
    control = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} })
    await control.unsafe(`CREATE SCHEMA "${schema}"`)
    const parsed = new URL(normalizePostgresUrl(url!)); parsed.searchParams.set('search_path', `${schema},public`)
    client = postgres(parsed.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await client.unsafe('CREATE TABLE chat_assistant_runs(id text primary key); CREATE TABLE agent_llm_calls(id text primary key, prompt_source text not null);')
    await createKnowledgeTables(client); repository = new DrizzleKnowledgeModelProfilesRepository(drizzle({ client }))
    service = new KnowledgeModelProfilesService(repository, box, async () => { endpointChecks++ })
    const content = new KnowledgeAdminService(new DrizzleKnowledgeContentRepository(drizzle({ client })), new PlatformKnowledgeDocumentStore(new FakeObjectStorage('test', 'platform')))
    const accounts = { getActorForSessionToken: async (token: string) => token === 'admin' ? actor : { ...actor, role: 'user' } } as unknown as AccountsService
    app = new Hono().onError((error, c) => error instanceof HttpError ? c.json({ error: { code: error.code } }, error.status) : c.json({ error: { code: 'INTERNAL' } }, 500)).route('/admin/knowledge', createKnowledgeAdminRoutes(content, accounts, undefined, service))
  }, 30000)
  afterAll(async () => { if (client) await client.end(); if (control) { await control.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await control.end() } })
  test('retrieval source settings are independent, revision guarded, audited and restricted to administrators', async () => {
    const headers = { Authorization: 'Bearer admin', 'Content-Type': 'application/json' }
    const initial = await service.retrievalSettings(actor)
    expect(initial).toEqual({ planning: 'platform', reranking: 'platform', revision: 1 })
    const response = await app.request('/admin/knowledge/retrieval-model-settings', { method: 'PATCH', headers, body: JSON.stringify({ planning: 'user', reranking: 'platform', expectedRevision: initial.revision }) })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ planning: 'user', reranking: 'platform', revision: 2 })
    expect(await service.retrievalSettings(actor)).toMatchObject({ planning: 'user', reranking: 'platform' })
    await expect(service.updateRetrievalSettings(actor, { planning: 'platform', reranking: 'user', expectedRevision: 1 }, 'stale-source-update')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    await expect(Promise.resolve().then(() => service.updateRetrievalSettings(actor, { planning: 'user', reranking: 'user', extraction: 'user', expectedRevision: 2 }, 'invalid-purpose'))).rejects.toMatchObject({ status: 400 })
    for (const method of ['GET', 'PATCH']) expect((await app.request('/admin/knowledge/retrieval-model-settings', { method, headers: { ...headers, Authorization: 'Bearer ordinary' }, ...(method === 'PATCH' ? { body: '{bad-json' } : {}) })).status).toBe(403)
    expect((await client`SELECT action FROM knowledge_audit_events WHERE action='retrieval-model-settings.update'`)).toHaveLength(1)
    await service.updateRetrievalSettings(actor, { planning: 'platform', reranking: 'platform', expectedRevision: 2 }, 'reset-sources')
  })
  test('credentials are encrypted and write-only; rotation retains pinned versions', async () => {
    const created = await service.create(actor, input, 'create-profile')
    expect(created.revision).toBe(1); expect(created.version.baseUrl).toBe('https://models.example.com/v1')
    const before = await repository.secret(created.headVersionId)
    expect(before).toBeDefined()
    expect(JSON.stringify(created)).not.toContain(input.apiKey)
    expect(JSON.stringify(await service.list(actor))).not.toContain('encryptedSecret')
    const saved = await client`SELECT encrypted_secret FROM knowledge_platform_binding_versions WHERE id=${before!.bindingVersionId}`
    expect(JSON.stringify(saved)).not.toContain(input.apiKey)
    expect(box.open(before!.encryptedSecret, knowledgeSecretAad(before!.bindingId, before!.bindingVersionId))).toBe(input.apiKey)
    const { purpose: _purpose, apiKey: _apiKey, ...config } = input
    const same = await service.update(actor, created.id, { ...config, expectedRevision: 1 }, 'same')
    expect(same.headVersionId).toBe(created.headVersionId); expect(same.versions).toHaveLength(1)
    const rotated = await service.update(actor, created.id, { ...config, expectedRevision: 1, apiKey: 'rotated-test-secret' }, 'rotate')
    expect(rotated.revision).toBe(2); expect(rotated.versions).toHaveLength(2)
    expect(rotated.version.bindingVersionId).not.toBe(created.version.bindingVersionId)
    expect((await repository.secret(created.headVersionId))?.revoked).toBe(false)
    const results = await Promise.allSettled([
      service.update(actor, created.id, { ...config, model: 'concurrent-one', expectedRevision: 2 }, 'writer-1'),
      service.update(actor, created.id, { ...config, model: 'concurrent-two', expectedRevision: 2 }, 'writer-2'),
    ])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'KNOWLEDGE_REVISION_CONFLICT' } })
    const current = await service.get(actor, created.id)
    await service.revoke(actor, created.id, { bindingVersionId: before!.bindingVersionId, expectedRevision: current.revision, reason: 'Retire old credential' }, 'revoke-old')
    expect((await repository.secret(created.headVersionId))?.revoked).toBe(true)
    expect((await repository.secret(current.headVersionId))?.revoked).toBe(false)
    expect((await service.get(actor, created.id)).versions.find(version => version.id === created.headVersionId)?.credentialRevoked).toBe(true)
  })
  test('model administration HTTP routes enforce roles, redact credentials and rotate exact versions', async () => {
    const headers = { Authorization: 'Bearer admin', 'Content-Type': 'application/json' }
    const created = await app.request('/admin/knowledge/model-profiles', { method: 'POST', headers, body: JSON.stringify(input) })
    expect(created.status).toBe(201); expect(created.headers.get('Cache-Control')).toContain('no-store')
    const body = await created.json() as { id: string; version: { bindingVersionId: string } }
    expect(JSON.stringify(body)).not.toContain(input.apiKey)
    const { purpose: _purpose, apiKey: _apiKey, ...config } = input
    const update = await app.request(`/admin/knowledge/model-profiles/${body.id}/versions`, { method: 'POST', headers, body: JSON.stringify({ ...config, model: 'http-updated-model', expectedRevision: 1 }) })
    expect(update.status).toBe(201)
    expect((await app.request(`/admin/knowledge/model-profiles/${body.id}/revoke`, { method: 'POST', headers, body: JSON.stringify({ expectedRevision: 2, bindingVersionId: body.version.bindingVersionId, reason: 'Revoke original' }) })).status).toBe(200)
    const detail = await (await app.request(`/admin/knowledge/model-profiles/${body.id}`, { headers })).json() as { versions: { credentialRevoked: boolean }[] }
    expect(detail.versions.filter(version => version.credentialRevoked)).toHaveLength(1)
    expect(JSON.stringify(detail)).not.toContain('encryptedSecret')
    for (const path of ['/model-profiles', '/model-profiles/unknown', '/model-profiles/unknown/versions', '/model-profiles/unknown/revoke']) {
      const denied = await app.request(`/admin/knowledge${path}`, { method: 'POST', headers: { ...headers, Authorization: 'Bearer ordinary' }, body: '{bad-json' })
      expect(denied.status).toBe(403); expect(denied.headers.get('Cache-Control')).toContain('no-store')
      expect((await app.request(`/admin/knowledge${path}`, { headers: { Authorization: 'Bearer ordinary' } })).status).toBe(403)
    }
    expect((await app.request('/admin/knowledge/model-profiles/unknown', { headers })).status).toBe(404)
  })
  test('permissions precede parsing and endpoint access; invalid dimensions and missing encryption cannot save', async () => {
    const ordinary: AuthActor = { ...actor, role: 'user' }, previous = endpointChecks
    await expect(service.create(ordinary, { arbitrary: 'invalid' }, 'deny')).rejects.toMatchObject({ status: 403 })
    await expect(Promise.resolve().then(() => service.list(ordinary))).rejects.toMatchObject({ status: 403 })
    await expect(service.get(ordinary, 'unknown')).rejects.toMatchObject({ status: 403 })
    await expect(service.update(ordinary, 'unknown', {}, 'deny')).rejects.toMatchObject({ status: 403 })
    await expect(Promise.resolve().then(() => service.revoke(ordinary, 'unknown', {}, 'deny'))).rejects.toMatchObject({ status: 403 })
    expect(endpointChecks).toBe(previous)
    await expect(service.create(actor, { ...input, purpose: 'embedding' }, 'missing-dimension')).rejects.toMatchObject({ status: 400 })
    await expect(service.create(actor, { ...input, dimensions: 32 }, 'unexpected-dimension')).rejects.toMatchObject({ status: 400 })
    await expect(service.create(actor, { ...input, baseUrl: 'http://127.0.0.1' }, 'insecure')).rejects.toMatchObject({ status: 400 })
    const missingKey = new KnowledgeModelProfilesService(repository, undefined)
    await expect(missingKey.create(actor, input, 'no-keyring')).rejects.toMatchObject({ code: 'KNOWLEDGE_CONFIG_MISSING' })
  })
})
