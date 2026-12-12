import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { Hono } from 'hono'
import { KnowledgeUsageCallSchema, KnowledgeUsageListSchema } from '@mina/contracts/modules/knowledge'
import { normalizePostgresUrl } from '../../db/database-url'
import { createKnowledgeTables } from '../../test/db/create-knowledge-tables'
import { AesGcmSecretBox } from '../../lib/crypto/secret-box'
import { HttpError } from '../../lib/http/http-error'
import { FakeObjectStorage } from '../../test/doubles/storage/fake-object-storage'
import type { AuthActor } from '../accounts/auth-context'
import type { AccountsService } from '../accounts/accounts.service'
import { DrizzleKnowledgeModelProfilesRepository } from './repositories/drizzle-knowledge-model-profiles.repository'
import { DrizzleKnowledgePlatformCallsRepository } from './repositories/drizzle-knowledge-platform-calls.repository'
import { DrizzleKnowledgeUsageRepository } from './repositories/drizzle-knowledge-usage.repository'
import { DrizzleKnowledgeContentRepository } from './repositories/drizzle-knowledge-content.repository'
import { PlatformKnowledgeDocumentStore } from './providers/platform-knowledge-document-store'
import { KnowledgeUsageService } from './knowledge-usage.service'
import { KnowledgeModelProfilesService } from './knowledge-model-profiles.service'
import { KnowledgeAdminService } from './knowledge-admin.service'
import { createKnowledgeAdminRoutes } from './knowledge-admin.routes'
import { textHash } from './domain/content-fingerprint'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL, actor: AuthActor = { userId: 'admin', accountId: 'admin-account', role: 'admin' }
const config = { purpose: 'extraction', provider: 'openai-compatible', model: 'fixture-model', baseUrl: 'https://models.example.com/v1', apiKey: 'test-only-secret', parameters: { inputUsdPerMillion: 1, outputUsdPerMillion: 2 } }
describe.skipIf(!url)('knowledge platform usage and administrator cost reconciliation on PostgreSQL', () => {
  const schema = `knowledge_usage_${crypto.randomUUID().replaceAll('-', '')}`
  let control: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, profiles: KnowledgeModelProfilesService, calls: DrizzleKnowledgePlatformCallsRepository, usage: KnowledgeUsageService, app: Hono
  beforeAll(async () => {
    control = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} }); await control.unsafe(`CREATE SCHEMA "${schema}"`)
    const parsed = new URL(normalizePostgresUrl(url!)); parsed.searchParams.set('search_path', `${schema},public`)
    client = postgres(parsed.toString(), { max: 6, prepare: false, onnotice: () => {} })
    await client.unsafe('CREATE TABLE chat_assistant_runs(id text primary key); CREATE TABLE agent_llm_calls(id text primary key, prompt_source text not null);'); await createKnowledgeTables(client)
    const db = drizzle({ client }), box = new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(4)]]) })
    profiles = new KnowledgeModelProfilesService(new DrizzleKnowledgeModelProfilesRepository(db), box, async () => {}); calls = new DrizzleKnowledgePlatformCallsRepository(db); usage = new KnowledgeUsageService(new DrizzleKnowledgeUsageRepository(db), { dailyUsd: 1, jobUsd: 5 })
    const admin = new KnowledgeAdminService(new DrizzleKnowledgeContentRepository(db), new PlatformKnowledgeDocumentStore(new FakeObjectStorage('test', 'platform')))
    const accounts = { getActorForSessionToken: async (token: string) => ({ ...actor, role: token === 'admin' ? 'admin' : 'user' }) } as unknown as AccountsService
    app = new Hono().onError((error, c) => error instanceof HttpError ? c.json({ error: { code: error.code } }, error.status) : c.json({ error: { code: 'INTERNAL', message: error.message } }, 500)).route('/admin/knowledge', createKnowledgeAdminRoutes(admin, accounts, undefined, profiles, undefined, undefined, usage))
  }, 30000)
  beforeEach(async () => { await client`TRUNCATE knowledge_platform_calls` })
  afterAll(async () => { if (client) await client.end(); if (control) { await control.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await control.end() } })
  const reserve = async () => {
    const profile = await profiles.create(actor, config, 'profile'), input = { requestKey: crypto.randomUUID(), inputHash: textHash('private input'), profile: profile.version, purpose: 'extraction' as const, dailyBudgetUsd: 1, jobBudgetUsd: 5 }
    const result = await calls.reserve(input); if (result.kind !== 'owner') throw new Error('Expected reservation owner.')
    return { input, owner: result.owner }
  }
  const requestReconcile = (id: string, input: unknown, token = 'admin') => app.request(`/admin/knowledge/usage/${id}/reconcile`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
  const getCall = async (id: string) => (await usage.list(actor, {})).items.find(call => call.id === id)!

  test('reconciliation releases the old unknown hold without inventing a response; a late provider receipt supersedes the estimate', async () => {
    const { input, owner } = await reserve(); await calls.dispatch(owner); await calls.fail(owner, 'CONNECTION_LOST')
    await client`UPDATE knowledge_platform_calls SET started_at=clock_timestamp()-interval '2 days' WHERE id=${owner.id}`
    expect(await usage.summary(actor)).toMatchObject({ currentDailyBudgetUsageUsd: 1, unresolvedReservedUsd: 1, unknownReceiptCount: 1 })
    await expect(calls.reserve({ ...input, requestKey: 'blocked-next-day' })).rejects.toMatchObject({ code: 'KNOWLEDGE_BUDGET_EXCEEDED' })
    const before = await getCall(owner.id)
    const response = await requestReconcile(owner.id, { expectedFingerprint: before.receiptFingerprint, costUsd: 0.1, reference: 'Supplier statement line 42', reason: 'Checked the completed supplier billing statement.' })
    expect(response.status).toBe(200)
    const reconciled = KnowledgeUsageCallSchema.parse(await response.json())
    expect(reconciled.state).toBe('unknown'); expect(reconciled.usageSource).toBe('estimate'); expect(reconciled.reconciliation).toMatchObject({ costUsd: 0.1, operatorId: 'admin' })
    expect(await usage.summary(actor)).toMatchObject({ currentDailyBudgetUsageUsd: 0, unresolvedReservedUsd: 0, unknownReceiptCount: 1 })
    expect((await calls.reserve({ ...input, requestKey: 'after-reconciliation' })).kind).toBe('owner')
    expect((await client`SELECT result_json FROM knowledge_platform_calls WHERE id=${owner.id}`)[0]!.result_json).toBeNull()
    await calls.succeed(owner, { result: { text: 'PRIVATE_RESPONSE' }, inputTokens: 10, outputTokens: 20, costUsd: 0.2, usageSource: 'provider', providerRequestId: 'late-receipt' })
    const late = await getCall(owner.id); expect(late.costUsd).toBe(0.2); expect(late.state).toBe('succeeded'); expect(late.reconciliation!.costUsd).toBe(0.1)
    expect((await requestReconcile(owner.id, { expectedFingerprint: late.receiptFingerprint, costUsd: 0, reference: 'invalid', reason: 'Cannot replace provider receipt.' })).status).toBe(409)
    await expect((async () => { await client`UPDATE knowledge_platform_calls SET cost_reconciliation='{}' WHERE id=${owner.id}` })()).rejects.toMatchObject({ code: '23514' })
    const listed = await app.request('/admin/knowledge/usage?purpose=extraction&pageSize=1', { headers: { Authorization: 'Bearer admin' } }), data = KnowledgeUsageListSchema.parse(await listed.json())
    expect(data.total).toBe(2); expect(data.items).toHaveLength(1)
    expect(JSON.stringify(await usage.list(actor, {}))).not.toMatch(/PRIVATE_RESPONSE|test-only-secret|dispatchToken|inputHash|resultJson|encryptedSecret|requestKey/)
  })
  test('concurrent reconciliations require the exact receipt fingerprint and every correction keeps an audit record', async () => {
    const { owner } = await reserve(); await calls.dispatch(owner); await calls.fail(owner, 'TIMEOUT')
    const current = await getCall(owner.id), common = { expectedFingerprint: current.receiptFingerprint, reference: 'Invoice A', reason: 'Operator checked the invoice.' }
    const responses = await Promise.all([requestReconcile(owner.id, { ...common, costUsd: 0.2 }), requestReconcile(owner.id, { ...common, costUsd: 0.3 })])
    expect(responses.map(response => response.status).sort()).toEqual([200, 409])
    const first = await getCall(owner.id); expect([0.2, 0.3]).toContain(first.costUsd!)
    const corrected = await requestReconcile(owner.id, { ...common, expectedFingerprint: first.receiptFingerprint, costUsd: 0.4, reference: 'Corrected invoice B', reason: 'Supplier corrected its earlier amount.' }); expect(corrected.status).toBe(200)
    const audits = await client`SELECT metadata FROM knowledge_audit_events WHERE target_id=${owner.id} AND action='platform-call.reconcile-cost' ORDER BY created_at`
    expect(audits).toHaveLength(2); expect(audits[1]!.metadata.previous.reconciliation.costUsd).toBe(first.costUsd); expect(audits[1]!.metadata.next.reference).toBe('Corrected invoice B')
    expect(await usage.summary(actor)).toMatchObject({ currentDailyBudgetUsageUsd: 0.4, recordedCostTodayUsd: 0.4, unresolvedReservedUsd: 0, unknownReceiptCount: 1 })
  })
  test('usage endpoints authorize before parsing and reject invalid amounts or in-flight adjustments', async () => {
    for (const [method, path] of [['GET', '/usage'], ['GET', '/usage/summary'], ['GET', '/usage/missing'], ['POST', '/usage/missing/reconcile']] as const) {
      const response = await app.request(`/admin/knowledge${path}`, { method, headers: { Authorization: 'Bearer user' }, ...(method === 'POST' ? { body: '{invalid' } : {}) })
      expect(response.status).toBe(403); expect(response.headers.get('Cache-Control')).toContain('no-store')
    }
    const { owner } = await reserve(), call = await getCall(owner.id), input = { expectedFingerprint: call.receiptFingerprint, costUsd: 0, reference: 'Statement', reason: 'Checked statement.' }
    expect((await requestReconcile(owner.id, input)).status).toBe(409)
    expect((await requestReconcile(owner.id, { ...input, costUsd: -1 })).status).toBe(400)
    expect((await requestReconcile(owner.id, { ...input, reason: '\u0000' })).status).toBe(422)
    expect((await getCall(owner.id)).receiptFingerprint).toBe(call.receiptFingerprint)
    expect((await usage.list(actor, { jobId: 'unrelated-job' })).total).toBe(0)
  })
})
