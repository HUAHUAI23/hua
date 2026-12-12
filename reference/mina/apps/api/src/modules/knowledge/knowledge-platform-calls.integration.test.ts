import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { normalizePostgresUrl } from '../../db/database-url'
import { createKnowledgeTables } from '../../test/db/create-knowledge-tables'
import { AesGcmSecretBox } from '../../lib/crypto/secret-box'
import { ModelProviderQueue, type ModelProviderAdmission } from '../../lib/ai/provider-queue'
import type { AuthActor } from '../accounts/auth-context'
import type { CredentialHttpTransport, SafeCredentialRequest, SafeCredentialResponse } from '../ai-credentials/credential-http-transport'
import { DrizzleKnowledgeModelProfilesRepository } from './repositories/drizzle-knowledge-model-profiles.repository'
import { DrizzleKnowledgePlatformCallsRepository } from './repositories/drizzle-knowledge-platform-calls.repository'
import { DrizzleKnowledgeJobsRepository } from './repositories/drizzle-knowledge-jobs.repository'
import { KnowledgeModelProfilesService } from './knowledge-model-profiles.service'
import { PlatformKnowledgeModel } from './providers/platform-knowledge-model'
import type { KnowledgeCallReservation, KnowledgeCallOwner } from './repositories/knowledge-platform-calls.repository'
import { textHash } from './domain/content-fingerprint'
import { generateText } from 'ai'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const actor: AuthActor = { userId: 'admin', accountId: 'admin-account', role: 'admin' }
const config = { purpose: 'extraction', provider: 'openai-compatible', model: 'fixture-model', baseUrl: 'https://models.example.com/v1', apiKey: 'test-only-secret', parameters: { inputUsdPerMillion: 1, outputUsdPerMillion: 2 } }
const jsonResponse = (value: unknown): SafeCredentialResponse => ({ status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'request-fixture' }, body: new TextEncoder().encode(JSON.stringify(value)) })
const chat = (usage: boolean = true) => jsonResponse({ id: 'chat-fixture', object: 'chat.completion', created: 1, model: 'fixture-model', choices: [{ index: 0, message: { role: 'assistant', content: '{"candidates":[]}' }, finish_reason: 'stop' }], ...(usage ? { usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } } : {}) })
describe.skipIf(!url)('knowledge platform calls with PostgreSQL and actual SDK serialization', () => {
  const schema = `knowledge_calls_${crypto.randomUUID().replaceAll('-', '')}`
  const box = new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(8)]]) })
  let control: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, profiles: DrizzleKnowledgeModelProfilesRepository, service: KnowledgeModelProfilesService, calls: DrizzleKnowledgePlatformCallsRepository, jobs: DrizzleKnowledgeJobsRepository
  let requests: SafeCredentialRequest[], response: (request: SafeCredentialRequest) => Promise<SafeCredentialResponse>, outboundEnabled: boolean
  const transport: CredentialHttpTransport = { async request(input) { requests.push(input); return response(input) } }
  const model = (admission: ModelProviderAdmission = new ModelProviderQueue(4), dailyUsd = 25) => new PlatformKnowledgeModel(profiles, calls, box, { async assertOutboundAllowed() { if (!outboundEnabled) throw new Error('disabled private provider detail') } }, transport, admission, new ModelProviderQueue(2), { dailyUsd, jobUsd: 5 })
  const reservation = async (overrides: Partial<KnowledgeCallReservation> = {}) => ({ requestKey: crypto.randomUUID(), inputHash: textHash('request'), profile: (await service.create(actor, config, 'profile')).version, purpose: 'extraction' as const, dailyBudgetUsd: 25, jobBudgetUsd: 5, ...overrides })
  const own = async (input: KnowledgeCallReservation): Promise<KnowledgeCallOwner> => { const result = await calls.reserve(input); if (result.kind !== 'owner') throw new Error('expected owner'); return result.owner }
  beforeAll(async () => {
    control = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} })
    await control.unsafe(`CREATE SCHEMA "${schema}"`)
    const parsed = new URL(normalizePostgresUrl(url!)); parsed.searchParams.set('search_path', `${schema},public`)
    client = postgres(parsed.toString(), { max: 8, prepare: false, onnotice: () => {} })
    await client.unsafe('CREATE TABLE chat_assistant_runs(id text primary key); CREATE TABLE agent_llm_calls(id text primary key, prompt_source text not null);')
    await createKnowledgeTables(client)
    const db = drizzle({ client }); profiles = new DrizzleKnowledgeModelProfilesRepository(db); calls = new DrizzleKnowledgePlatformCallsRepository(db); jobs = new DrizzleKnowledgeJobsRepository(db)
    service = new KnowledgeModelProfilesService(profiles, box, async () => {})
  }, 30000)
  beforeEach(async () => { await client`TRUNCATE knowledge_platform_calls`; requests = []; response = async () => chat(); outboundEnabled = true })
  afterAll(async () => { if (client) await client.end(); if (control) { await control.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await control.end() } })

  test('concurrent reservations cannot overspend or dispatch the same request twice', async () => {
    const input = await reservation({ dailyBudgetUsd: 1 })
    const raced = await Promise.allSettled([calls.reserve(input), calls.reserve({ ...input, requestKey: 'second' })])
    expect(raced.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(raced.filter(result => result.status === 'rejected')).toHaveLength(1)
    const [row] = await client`SELECT * FROM knowledge_platform_calls`
    expect(Number(row!.reserved_usd)).toBe(1)
    const owner = { id: row!.id as string, token: row!.dispatch_token as string }
    await calls.dispatch(owner)
    await expect(calls.dispatch(owner)).rejects.toMatchObject({ code: 'KNOWLEDGE_LEASE_LOST' })
    await calls.succeed(owner, { result: { text: 'durable-response' }, inputTokens: 10, outputTokens: 20, costUsd: 0.00005, usageSource: 'provider', providerRequestId: 'receipt' })
    expect(await calls.reserve({ ...input, requestKey: row!.request_key as string })).toEqual({ kind: 'cached', result: { text: 'durable-response' } })
    await expect(calls.reserve({ ...input, requestKey: row!.request_key as string, inputHash: textHash('changed') })).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    await expect((async () => { await client`UPDATE knowledge_platform_calls SET cost_estimate=0 WHERE id=${owner.id}` })()).rejects.toMatchObject({ code: '23514' })
    expect((await calls.reserve({ ...input, requestKey: 'after-settlement', dailyBudgetUsd: 1.01 })).kind).toBe('owner')
  })
  test('crash recovery retains uncertain reservations across days and accepts a late exact receipt', async () => {
    const input = await reservation({ dailyBudgetUsd: 1 }), owner = await own(input)
    await calls.dispatch(owner)
    await client`UPDATE knowledge_platform_calls SET deadline_at=clock_timestamp()-interval '1 second',started_at=clock_timestamp()-interval '2 days' WHERE id=${owner.id}`
    await calls.recoverExpired()
    const [unknown] = await client`SELECT state,cost_estimate,usage_source FROM knowledge_platform_calls WHERE id=${owner.id}`
    expect(unknown).toEqual({ state: 'unknown', cost_estimate: null, usage_source: 'unknown' })
    await expect(calls.reserve(input)).rejects.toMatchObject({ code: 'KNOWLEDGE_UNAVAILABLE' })
    await expect(calls.reserve({ ...input, requestKey: 'next-day' })).rejects.toMatchObject({ code: 'KNOWLEDGE_BUDGET_EXCEEDED' })
    await calls.succeed(owner, { result: { text: 'late-receipt' }, inputTokens: 10, outputTokens: 0, costUsd: 0.00001, usageSource: 'provider', providerRequestId: null })
    expect((await calls.reserve(input)).kind).toBe('cached')
    expect((await calls.reserve({ ...input, requestKey: 'next-day' })).kind).toBe('owner')
  })
  test('unsent requests can recover safely; job cancellation and revoked versions fence dispatch', async () => {
    const input = await reservation(), owner = await own(input)
    await calls.fail(owner, 'NOT_SENT')
    const replacement = await own(input)
    expect(replacement.token).not.toBe(owner.token)
    await expect(calls.dispatch(owner)).rejects.toMatchObject({ code: 'KNOWLEDGE_LEASE_LOST' })
    const profile = (await profiles.get(input.profile.profileId))!
    await service.revoke(actor, profile.id, { expectedRevision: profile.revision, bindingVersionId: profile.version.bindingVersionId, reason: 'test revoke' }, 'revoke')
    await expect(calls.dispatch(replacement)).rejects.toMatchObject({ code: 'KNOWLEDGE_CONFIG_MISSING' })
    const job = await jobs.enqueue({ kind: 'extract', targetId: 'fixture', inputSnapshot: {}, idempotencyKey: crypto.randomUUID(), items: [{ key: 'unit', inputHash: textHash('unit') }] })
    const claim = (await jobs.claim('worker', ['extract'], 60_000))!
    const jobInput = await reservation({ lease: claim.lease, jobBudgetUsd: 1 })
    const jobOwner = await own(jobInput)
    await expect(calls.reserve({ ...jobInput, requestKey: 'job-exhausted' })).rejects.toMatchObject({ code: 'KNOWLEDGE_BUDGET_EXCEEDED' })
    await jobs.cancel(job.id)
    await expect(calls.dispatch(jobOwner, claim.lease)).rejects.toMatchObject({ code: 'KNOWLEDGE_LEASE_LOST' })
  })
  test('SDK generation stores usage and exact response; replay makes no extra provider request', async () => {
    const profile = await service.create(actor, config, 'profile')
    const input = { profileVersionId: profile.headVersionId, requestKey: 'generate', purpose: 'extraction' as const, system: 'Return source-grounded JSON.', prompt: 'Evidence source.', signal: new AbortController().signal }
    const provider = model()
    expect(await provider.generate(input)).toBe('{"candidates":[]}')
    expect(await provider.generate(input)).toBe('{"candidates":[]}')
    expect(requests).toHaveLength(1)
    expect(requests[0]!.url).toBe('https://models.example.com/v1/chat/completions')
    expect(new Headers(requests[0]!.headers).get('authorization')).toBe('Bearer test-only-secret')
    const body = JSON.parse(requests[0]!.body as string)
    expect(body.model).toBe(config.model); expect(body.messages[1].content).toBe('Evidence source.')
    const [stored] = await client`SELECT * FROM knowledge_platform_calls WHERE request_key='generate'`
    expect(stored!.state).toBe('succeeded'); expect(stored!.usage_source).toBe('provider')
    expect(Number(stored!.cost_estimate)).toBe(0.00005)
    expect(stored!.input_tokens).toBe(10); expect(stored!.output_tokens).toBe(20)
    expect(JSON.stringify(stored)).not.toContain('test-only-secret')
    response = async () => chat(false)
    await provider.generate({ ...input, requestKey: 'missing-usage' })
    const [estimated] = await client`SELECT input_tokens,output_tokens,cost_estimate,usage_source FROM knowledge_platform_calls WHERE request_key='missing-usage'`
    expect(estimated!.usage_source).toBe('estimate'); expect(Number(estimated!.cost_estimate)).toBe(1)
    expect(estimated!.input_tokens).toBeNull(); expect(estimated!.output_tokens).toBeNull()
  })
  test('provider errors are redacted, never retried, and never accounted as zero cost', async () => {
    const profile = await service.create(actor, config, 'profile')
    const input = { profileVersionId: profile.headVersionId, requestKey: 'failed', purpose: 'extraction' as const, system: 'Private rules', prompt: 'Secret source', signal: new AbortController().signal }
    response = async () => { throw new Error('private provider response test-only-secret') }
    const error = await model().generate(input).catch(error => error)
    expect(error.code).toBe('KNOWLEDGE_UNAVAILABLE'); expect(error.cause).toBeUndefined(); expect(error.message).not.toContain('test-only-secret')
    await expect(model().generate(input)).rejects.toMatchObject({ code: 'KNOWLEDGE_UNAVAILABLE' })
    expect(requests).toHaveLength(1)
    const [stored] = await client`SELECT state,cost_estimate,usage_source FROM knowledge_platform_calls WHERE request_key='failed'`
    expect(stored).toEqual({ state: 'unknown', cost_estimate: null, usage_source: 'unknown' })
  })
  test('credentials and outbound switch are rechecked after provider admission', async () => {
    const profile = await service.create(actor, config, 'profile')
    const input = { profileVersionId: profile.headVersionId, requestKey: 'revoked', purpose: 'extraction' as const, system: 'Rules', prompt: 'Source', signal: new AbortController().signal }
    const revokeAdmission: ModelProviderAdmission = { async acquire() { await service.revoke(actor, profile.id, { expectedRevision: profile.revision, bindingVersionId: profile.version.bindingVersionId, reason: 'revoke while queued' }, 'revoke'); return { waitMs: 0, release() {} } } }
    await expect(model(revokeAdmission).generate(input)).rejects.toMatchObject({ code: 'KNOWLEDGE_CONFIG_MISSING' })
    const next = await service.create(actor, config, 'next')
    const disableAdmission: ModelProviderAdmission = { async acquire() { outboundEnabled = false; return { waitMs: 0, release() {} } } }
    await expect(model(disableAdmission).generate({ ...input, profileVersionId: next.headVersionId })).rejects.toMatchObject({ code: 'KNOWLEDGE_UNAVAILABLE' })
    expect(requests).toHaveLength(0)
    expect(await client`SELECT id FROM knowledge_platform_calls`).toHaveLength(0)
  })
  test('abort after dispatch retains unknown cost and oversized inputs never reach the provider', async () => {
    const profile = await service.create(actor, config, 'profile'), controller = new AbortController()
    const input = { profileVersionId: profile.headVersionId, requestKey: 'abort-after-send', purpose: 'extraction' as const, system: 'Rules', prompt: 'Source', signal: controller.signal }
    const sent = Promise.withResolvers<void>()
    response = async request => { sent.resolve(); return new Promise((_, reject) => { request.signal!.addEventListener('abort', () => reject(new Error('private cancellation details')), { once: true }); if (request.signal!.aborted) reject(new Error('aborted')) }) }
    const pending = model().generate(input).catch(error => error)
    await sent.promise; controller.abort()
    expect((await pending).code).toBe('KNOWLEDGE_UNAVAILABLE')
    const [stored] = await client`SELECT state,cost_estimate,usage_source FROM knowledge_platform_calls WHERE request_key='abort-after-send'`
    expect(stored).toEqual({ state: 'unknown', cost_estimate: null, usage_source: 'unknown' })
    await expect(model().generate({ ...input, requestKey: 'too-long', signal: new AbortController().signal, prompt: '🙂'.repeat(10000) })).rejects.toMatchObject({ code: 'KNOWLEDGE_BUDGET_EXCEEDED' })
    expect(requests).toHaveLength(1)
    expect(await client`SELECT id FROM knowledge_platform_calls`).toHaveLength(1)
  })
  test('embeddings pin dimensions and reject a wrong vector without losing billed usage', async () => {
    const profile = await service.create(actor, { ...config, purpose: 'embedding', dimensions: 3 }, 'embed-profile')
    const input = { profileVersionId: profile.headVersionId, requestKey: 'embed', value: 'Evidence', signal: new AbortController().signal }
    response = async () => jsonResponse({ object: 'list', data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2, 0.3] }], model: config.model, usage: { prompt_tokens: 4, total_tokens: 4 } })
    expect(await model().embedding(input)).toEqual([0.1, 0.2, 0.3])
    expect(JSON.parse(requests[0]!.body as string).dimensions).toBe(3)
    response = async () => jsonResponse({ data: [{ embedding: [0.1, 0.2], index: 0 }], usage: { prompt_tokens: 4 } })
    await expect(model().embedding({ ...input, requestKey: 'wrong-dimensions' })).rejects.toMatchObject({ code: 'KNOWLEDGE_UNAVAILABLE' })
    const [stored] = await client`SELECT state,cost_estimate,usage_source FROM knowledge_platform_calls WHERE request_key='wrong-dimensions'`
    expect(stored!.state).toBe('succeeded'); expect(Number(stored!.cost_estimate)).toBe(0.000004)
    expect(stored!.usage_source).toBe('provider')
  })
  test('dedicated runtime factories pin encrypted credentials, expose priceable models and leave offline ledgers unchanged', async () => {
    const provider = model()
    const planner = await service.create(actor, { ...config, purpose: 'planning', model: 'dedicated-planner' }, 'dedicated-planner')
    const binding = await provider.resolveRunModel(planner.headVersionId, 'planning')
    expect(binding.modelFactory.providerName()).toBe('knowledge-platform')
    expect(await provider.listPriceableModels()).toContainEqual({ billingMetric: 'token', displayName: 'dedicated-planner · Knowledge retrieval', model: 'dedicated-planner', pricingKeys: [], provider: 'knowledge-platform', taskKind: 'ai_chat' })
    await service.create(actor, { ...config, model: 'offline-extraction-only' }, 'extraction-only')
    expect((await provider.listPriceableModels()).some(item => item.model === 'offline-extraction-only')).toBe(false)
    await expect(provider.resolveRunModel(planner.headVersionId, 'reranking')).rejects.toMatchObject({ code: 'KNOWLEDGE_CONFIG_MISSING' })
    await generateText({ model: binding.modelFactory.createModel()!, system: 'JSON only.', prompt: 'Gaze.', maxRetries: 0 })
    expect(new Headers(requests[0]!.headers).get('authorization')).toBe(`Bearer ${config.apiKey}`)
    expect(await client`SELECT id FROM knowledge_platform_calls`).toHaveLength(0)
    await service.revoke(actor, planner.id, { expectedRevision: planner.revision, bindingVersionId: planner.version.bindingVersionId, reason: 'Stop this key.' }, 'revoke-dedicated')
    await expect(generateText({ model: binding.modelFactory.createModel()!, prompt: 'Must not be sent.', maxRetries: 0 })).rejects.toThrow()
    expect(requests).toHaveLength(1)
    expect((await provider.listPriceableModels()).some(item => item.model === 'dedicated-planner')).toBe(false)
  })
  test('online query embeddings expose prices, pin the published space and bypass offline budget receipts', async () => {
    const profile = await service.create(actor, { ...config, purpose: 'embedding', model: 'query-embedding', dimensions: 3 }, 'query-profile')
    const provider = model(), binding = await provider.resolveQueryEmbedding(profile.headVersionId)
    response = async () => jsonResponse({ data: [{ embedding: [1, 0, 0], index: 0 }], usage: { prompt_tokens: 4, total_tokens: 4 } })
    let dispatched = 0
    expect(await binding.generate('Query facts.', new AbortController().signal, () => { dispatched++ })).toEqual({ vector: [1, 0, 0], inputTokens: 4 })
    expect(dispatched).toBe(1)
    expect(requests[0]!.url).toBe('https://models.example.com/v1/embeddings')
    expect(JSON.parse(requests[0]!.body as string)).toMatchObject({ model: 'query-embedding', dimensions: 3 })
    expect((await provider.listPriceableModels()).find(item => item.model === 'query-embedding')).toMatchObject({ provider: 'knowledge-platform', billingMetric: 'token', taskKind: 'ai_chat' })
    expect(await client`SELECT id FROM knowledge_platform_calls`).toHaveLength(0)
    await service.revoke(actor, profile.id, { expectedRevision: profile.revision, bindingVersionId: profile.version.bindingVersionId, reason: 'Revoke query key.' }, 'query-revoke')
    await expect(binding.generate('No call.', new AbortController().signal, () => { dispatched++ })).rejects.toThrow()
    expect(requests).toHaveLength(1); expect(dispatched).toBe(1)
  })
})
