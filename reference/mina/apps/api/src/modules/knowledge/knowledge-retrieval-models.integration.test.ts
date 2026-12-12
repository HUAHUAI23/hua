import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { DEFAULT_KNOWLEDGE_POLICY, KnowledgeEntityContentSchema, KnowledgeTaskFactsSchema, type KnowledgeModelProfileDetail } from '@mina/contracts/modules/knowledge'
import { normalizePostgresUrl } from '../../db/database-url'
import { createKnowledgeTables } from '../../test/db/create-knowledge-tables'
import { FakeObjectStorage } from '../../test/doubles/storage/fake-object-storage'
import { AesGcmSecretBox } from '../../lib/crypto/secret-box'
import { ModelProviderQueue } from '../../lib/ai/provider-queue'
import type { AuthActor } from '../accounts/auth-context'
import type { CredentialHttpTransport } from '../ai-credentials/credential-http-transport'
import { KnowledgeAdminService } from './knowledge-admin.service'
import { KnowledgePublicationService } from './knowledge-publication.service'
import { KnowledgeModelProfilesService } from './knowledge-model-profiles.service'
import { KnowledgeRuntimeService } from './knowledge-runtime.service'
import { KnowledgeRetrievalAccountingError } from './knowledge-runtime.port'
import { KnowledgeLabService } from './knowledge-lab.service'
import { PlatformKnowledgeModel } from './providers/platform-knowledge-model'
import { PlatformKnowledgeDocumentStore } from './providers/platform-knowledge-document-store'
import { DrizzleKnowledgeContentRepository } from './repositories/drizzle-knowledge-content.repository'
import { DrizzleKnowledgePublicationRepository } from './repositories/drizzle-knowledge-publication.repository'
import { DrizzleKnowledgeIndexRepository } from './repositories/drizzle-knowledge-index.repository'
import { DrizzleKnowledgeJobsRepository } from './repositories/drizzle-knowledge-jobs.repository'
import { DrizzleKnowledgeModelProfilesRepository } from './repositories/drizzle-knowledge-model-profiles.repository'
import { DrizzleKnowledgePlatformCallsRepository } from './repositories/drizzle-knowledge-platform-calls.repository'
import { DrizzleKnowledgeRuntimeRepository } from './repositories/drizzle-knowledge-runtime.repository'
import { DrizzleKnowledgeLabRepository } from './repositories/drizzle-knowledge-lab.repository'
import { BuildKnowledgeIndex } from './workers/build-knowledge-index'
import { EvaluateKnowledge } from './workers/evaluate-knowledge'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const actor: AuthActor = { userId: 'admin', accountId: 'account-admin', role: 'admin' }
const unknown = { value: null, source: 'persisted_source' }
const facts = KnowledgeTaskFactsSchema.parse({ targetKey: 'shot:one', stage: 'video_prompt', chainKey: 'production.single_shot', instruction: 'gaze', sourceText: 'Preserve the original gaze and dialogue.', modelId: unknown, styleKeys: unknown, sceneConcepts: unknown, actorIds: unknown, durationSeconds: unknown, shotMode: unknown, dialogue: unknown, speechMode: unknown, referenceAvailable: unknown, allowedFields: unknown, assetBindings: [], beats: [] })
const config = { provider: 'openai-compatible', baseUrl: 'https://fixture.example/v1', apiKey: 'fixture-secret', parameters: { inputUsdPerMillion: 1, outputUsdPerMillion: 2, timeoutMs: 1000, maxCallUsd: 0.1 } }

describe.skipIf(!url)('model-assisted knowledge retrieval with PostgreSQL and SDK transport', () => {
  const schema = `knowledge_retrieval_models_${crypto.randomUUID().replaceAll('-', '')}`
  let control: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, runtime: KnowledgeRuntimeService, runtimeRepository: DrizzleKnowledgeRuntimeRepository, profiles: KnowledgeModelProfilesService, publication: KnowledgePublicationService, lab: KnowledgeLabService, labRepository: DrizzleKnowledgeLabRepository, jobs: DrizzleKnowledgeJobsRepository
  let planner: KnowledgeModelProfileDetail, reranker: KnowledgeModelProfileDetail, releaseId: string, buildId: string, expectedEntry: string
  let platformModel: PlatformKnowledgeModel
  let mode: 'valid' | 'invalid' = 'valid'
  const dispatched: string[] = []
  const outbound = { async assertOutboundAllowed() {} }
  beforeAll(async () => {
    control = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} }); await control.unsafe(`CREATE SCHEMA "${schema}"`)
    const parsed = new URL(normalizePostgresUrl(url!)); parsed.searchParams.set('search_path', `${schema},public`)
    client = postgres(parsed.toString(), { max: 8, prepare: false, onnotice: () => {} })
    await client.unsafe('CREATE TABLE users(id text primary key, role text); CREATE TABLE chat_assistant_runs(id text primary key, account_id text, user_id text); CREATE TABLE agent_llm_calls(id text primary key, prompt_source text not null);')
    await createKnowledgeTables(client)
    await client`INSERT INTO users(id,role) VALUES ('admin','admin')`
    const db = drizzle({ client }), box = new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(12)]]) })
    const profileRepository = new DrizzleKnowledgeModelProfilesRepository(db)
    profiles = new KnowledgeModelProfilesService(profileRepository, box, async () => {})
    const transport: CredentialHttpTransport = { async request(request) {
      expect(request.url).toBe('https://fixture.example/v1/chat/completions')
      const body = JSON.parse(request.body as string), payload = JSON.parse(body.messages[1].content)
      dispatched.push(body.model)
      const content = mode === 'invalid' ? '{"unexpected":"provider response"}' : JSON.stringify(body.model.startsWith('planner')
        ? { baseKeys: [payload.bases[0].key], needs: [], summary: 'Model planned this task.' }
        : { orderedVersionIds: payload.candidates.map((candidate: { versionId: string }) => candidate.versionId).reverse() })
      return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ id: crypto.randomUUID(), object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } })) }
    } }
    const model = new PlatformKnowledgeModel(profileRepository, new DrizzleKnowledgePlatformCallsRepository(db), box, outbound, transport, new ModelProviderQueue(4), new ModelProviderQueue(2), { dailyUsd: 25, jobUsd: 5 })
    platformModel = model
    runtimeRepository = new DrizzleKnowledgeRuntimeRepository(db); runtime = new KnowledgeRuntimeService(runtimeRepository, model, outbound)
    labRepository = new DrizzleKnowledgeLabRepository(db); lab = new KnowledgeLabService(labRepository, runtime)
    publication = new KnowledgePublicationService(new DrizzleKnowledgePublicationRepository(db)); jobs = new DrizzleKnowledgeJobsRepository(db)
    const admin = new KnowledgeAdminService(new DrizzleKnowledgeContentRepository(db), new PlatformKnowledgeDocumentStore(new FakeObjectStorage('test', 'platform')))
    const base = await admin.createBase(actor, { key: 'performance', content: { name: 'Performance', enabledStages: ['video_prompt'] } }, crypto.randomUUID())
    const entryIds: string[] = []
    for (const title of ['Gaze one', 'Gaze two']) {
      const entry = await admin.createEntity(actor, { primaryBaseId: base.id, kind: 'method', content: KnowledgeEntityContentSchema.parse({ title, summary: 'Preserve gaze.', content: { principle: 'Preserve gaze.' }, applicability: { stages: ['video_prompt'] }, provenanceKind: 'inferred', projections: [{ stage: 'video_prompt', slot: 'performance', text: `${title}: preserve the original dialogue.` }] }) }, crypto.randomUUID())
      await admin.review(actor, { target: { kind: 'entity', versionId: entry.headVersionId }, decision: 'approve', reason: 'Reviewed test fixture.' }, crypto.randomUUID())
      entryIds.push(entry.headVersionId); expectedEntry = entry.id
    }
    const release = await publication.create(actor, { baseVersionIds: [base.headVersionId], entityVersionIds: entryIds, relationVersionIds: [], embeddingProfileVersionId: null, policy: { ...DEFAULT_KNOWLEDGE_POLICY, sourcePolicy: { ...DEFAULT_KNOWLEDGE_POLICY.sourcePolicy, allowLexicalOnlyProduction: true } }, parentId: null }, crypto.randomUUID())
    await publication.build(actor, release.id, { expectedRevision: release.revision }, crypto.randomUUID())
    const claim = (await jobs.claim('build', ['index'], 60000))!
    await new BuildKnowledgeIndex(jobs, new DrizzleKnowledgeIndexRepository(db), model).run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const ready = await publication.get(actor, release.id); releaseId = ready.id; buildId = ready.builds[0]!.id
    await publication.activate(actor, releaseId, { buildId, reportHash: ready.builds[0]!.reportHash, expectedPointerRevision: (await publication.active(actor)).revision, reason: 'Activate test release.' }, crypto.randomUUID())
    const settings = await publication.settings(actor)
    await publication.updateSettings(actor, { expectedRevision: settings.revision, enabled: true, enabledStages: ['video_prompt'], rollout: { adminOnly: true, percentage: 100 } }, crypto.randomUUID())
    planner = await profiles.create(actor, { ...config, purpose: 'planning', model: 'planner-v1' }, crypto.randomUUID())
    reranker = await profiles.create(actor, { ...config, purpose: 'reranking', model: 'reranker-v1' }, crypto.randomUUID())
  }, 30000)
  afterAll(async () => { if (client) await client.end(); if (control) { await control.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await control.end() } })

  const bind = async (credentialSource: 'system' | 'user' = 'system') => {
    const id = crypto.randomUUID(); await client`INSERT INTO chat_assistant_runs(id,account_id,user_id) VALUES (${id},${actor.accountId},${actor.userId})`
    return runtime.bindRun({ assistantRunId: id, accountId: actor.accountId, actorIsAdmin: true, promptSource: 'system', credentialSource })
  }
  const resolve = async (binding: Awaited<ReturnType<typeof bind>>, targetKey = facts.targetKey) => {
    const target = { ...facts, targetKey }, [plan] = await runtime.prepareBatch({ binding, facts: [target] })
    const material = await runtimeRepository.material(binding)
    // This fixture exercises retrieval/provider snapshots; account metering is
    // exercised with the real run adapter in knowledge-model.test.ts.
    return runtime.resolveTarget({ binding, facts: target, plan: plan!, availableTokens: 2200, attempt: 0, ...(material.run ? { runModel: { ...material.run, timeoutMs: 1000, maxInputTokens: 24000, async canUseModels() { return true }, embedding: request => platformModel.embedding(request), generate: request => platformModel.generate({ ...request, profileVersionId: request.profileVersionId! }) } } : {}) })
  }

  test('production pins model versions per run, calls both models, records costs and reuses snapshots', async () => {
    const binding = await bind(), count = dispatched.length
    const snapshot = await resolve(binding)
    expect(snapshot.degradedReason).toBeNull(); expect(snapshot.text).toContain('original dialogue')
    expect(dispatched.slice(count)).toEqual(['planner-v1', 'reranker-v1'])
    const calls = await client`SELECT c.purpose,c.model_profile_version_id,c.cost_estimate,c.usage_source FROM knowledge_platform_calls c JOIN knowledge_retrievals r ON r.id=c.retrieval_id WHERE r.binding_id=${binding.id} ORDER BY c.purpose`
    expect(calls.map(row => row.purpose)).toEqual(['planning', 'reranking'])
    expect(calls.every(row => Number(row.cost_estimate) > 0 && row.usage_source === 'provider')).toBe(true)
    expect((await client`SELECT scene_plans FROM knowledge_retrievals WHERE binding_id=${binding.id}`)[0]!.scene_plans[0].summary).toBe('Model planned this task.')
    expect((await resolve(binding)).id).toBe(snapshot.id); expect(dispatched.length).toBe(count + 2)
    planner = await profiles.update(actor, planner.id, { ...config, model: 'planner-v2', expectedRevision: planner.revision }, crypto.randomUUID())
    const oldCount = dispatched.length
    await resolve(binding, 'shot:second'); expect(dispatched.slice(oldCount)).toEqual(['planner-v1', 'reranker-v1'])
    const next = await bind(), nextCount = dispatched.length
    await resolve(next); expect(dispatched.slice(nextCount)).toEqual(['planner-v2', 'reranker-v1'])
    await expect((async () => { await client`UPDATE knowledge_run_bindings SET planning_profile_version_id=${planner.headVersionId} WHERE id=${binding.id}` })()).rejects.toMatchObject({ code: '23514' })
  })

  test('a billed retrieval failure remains fatal after restart and never reissues the provider request', async () => {
    const binding = await bind(), [plan] = await runtime.prepareBatch({ binding, facts: [facts] })
    const material = await runtimeRepository.material(binding)
    let calls = 0
    const runModel = { ...material.run!, maxInputTokens: 24000, timeoutMs: 1000, async canUseModels() { return true }, async embedding(): Promise<number[]> { throw new Error('Unexpected embedding') }, async generate(): Promise<string> { calls++; throw new KnowledgeRetrievalAccountingError() } }
    const request = { binding, facts, plan: plan!, availableTokens: 2200, attempt: 0, runModel }
    await expect(runtime.resolveTarget(request)).rejects.toBeInstanceOf(KnowledgeRetrievalAccountingError)
    const [row] = await client`SELECT id,state,degraded_reason FROM knowledge_retrievals WHERE binding_id=${binding.id}`
    expect(row).toMatchObject({ state: 'failed', degraded_reason: 'accounting_failed' })
    const restarted = new KnowledgeRuntimeService(runtimeRepository, platformModel, outbound)
    await expect(restarted.resolveTarget({ ...request, attempt: 1 })).rejects.toBeInstanceOf(KnowledgeRetrievalAccountingError)
    await expect(runtimeRepository.snapshot(row!.id)).rejects.toBeInstanceOf(KnowledgeRetrievalAccountingError)
    expect(calls).toBe(1)
    expect(await client`SELECT id FROM knowledge_context_snapshots WHERE retrieval_id=${row!.id}`).toHaveLength(0)
  })

  test('laboratory exposes the actual plan and reranking decisions; malformed outputs preserve rule-based knowledge', async () => {
    const input = { releaseId, buildId, facts, availableTokens: 2200 }
    const result = await lab.run(actor, input, crypto.randomUUID())
    expect(result.plan.summary).toBe('Model planned this task.'); expect(result.scenePlans).toHaveLength(1)
    expect(result.items.some(item => (item.score as { rerank?: number }).rerank === 1)).toBe(true)
    mode = 'invalid'
    try {
      const fallback = await lab.run(actor, input, crypto.randomUUID())
      expect(fallback.snapshot.text).toContain('original dialogue')
      expect(fallback.snapshot.degradedReason).toBe('planning_unavailable+reranking_unavailable')
      expect(fallback.timings.planningFallbacks).toBe(1); expect(fallback.timings.rerankingFallbacks).toBe(1)
    } finally { mode = 'valid' }
  })

  test('queued evaluation freezes both text models before a later configuration change and charges the job ledger', async () => {
    const example = await lab.saveCase(actor, null, { content: { title: 'Gaze', facts, expectedInclude: [expectedEntry], expectedExclude: [], invariants: [], tags: [] } }, crypto.randomUUID())
    const evaluation = await lab.evaluate(actor, { releaseId, buildId, caseVersionIds: [example.versionId], availableTokens: 2200 }, crypto.randomUUID())
    reranker = await profiles.update(actor, reranker.id, { ...config, model: 'reranker-v2', expectedRevision: reranker.revision }, crypto.randomUUID())
    const claim = (await jobs.claim('evaluate', ['evaluate'], 60000))!, count = dispatched.length
    await new EvaluateKnowledge(jobs, labRepository, runtime).run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    expect(dispatched.slice(count)).toEqual(['planner-v2', 'reranker-v1'])
    expect((await lab.getRun(actor, evaluation.id)).summary).toMatchObject({ passed: true, degraded: 0 })
    const calls = await client`SELECT purpose,retrieval_id,model_profile_version_id FROM knowledge_platform_calls WHERE job_id=${claim.job.id} ORDER BY purpose`
    expect(calls.map(row => row.purpose)).toEqual(['planning', 'reranking']); expect(calls.every(row => row.retrieval_id)).toBe(true)
  })

  test('follow-user settings pin independently per run and explicitly allow user credentials; labs keep dedicated profiles', async () => {
    const settings = await profiles.retrievalSettings(actor)
    await profiles.updateRetrievalSettings(actor, { expectedRevision: settings.revision, planning: 'user', reranking: 'platform' }, crypto.randomUUID())
    const binding = await bind('user')
    expect(binding.decision).toBe('enabled')
    const material = await runtimeRepository.material(binding)
    expect(material.planning).toMatchObject({ source: 'user', accountId: actor.accountId })
    expect(material.reranking).toMatchObject({ profileVersionId: reranker.headVersionId })
    expect((await client`SELECT planning_source,planning_profile_version_id,reranking_source FROM knowledge_run_bindings WHERE id=${binding.id}`)[0]).toEqual({ planning_source: 'user', planning_profile_version_id: null, reranking_source: 'platform' })
    const experiment = await lab.run(actor, { releaseId, buildId, facts, availableTokens: 2200 }, crypto.randomUUID())
    expect(experiment.snapshot.degradedReason).toBeNull()
    await profiles.updateRetrievalSettings(actor, { expectedRevision: settings.revision + 1, planning: 'platform', reranking: 'platform' }, crypto.randomUUID())
    expect((await runtimeRepository.material(binding)).planning).toMatchObject({ source: 'user' })
    expect((await runtimeRepository.material(await bind())).planning).toMatchObject({ profileVersionId: planner.headVersionId })
  })

  test('revoked pinned credentials fall back without dispatch, while new runs omit unavailable models', async () => {
    const binding = await bind(), before = dispatched.length
    await profiles.revoke(actor, planner.id, { expectedRevision: planner.revision, bindingVersionId: planner.version.bindingVersionId, reason: 'Revoke the test credential.' }, crypto.randomUUID())
    await profiles.revoke(actor, reranker.id, { expectedRevision: reranker.revision, bindingVersionId: reranker.version.bindingVersionId, reason: 'Revoke the test credential.' }, crypto.randomUUID())
    const fallback = await resolve(binding)
    expect(fallback.text).toContain('original dialogue')
    expect(fallback.degradedReason).toBe('planning_unavailable+reranking_unavailable')
    expect(dispatched).toHaveLength(before)
    const next = await bind(), material = await runtimeRepository.material(next)
    expect(material.planning).toBeNull(); expect(material.reranking).toBeNull()
    expect(await runtime.retrievalTimeoutMs(next)).toBe(3000)
  })
})
