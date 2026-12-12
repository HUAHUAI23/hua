import { syncKnowledgeDatabase } from '../../db/sync-knowledge'
import { KnowledgeRuntimeService } from './knowledge-runtime.service'
import { DrizzleKnowledgeRuntimeRepository } from './repositories/drizzle-knowledge-runtime.repository'
import { DrizzleKnowledgeLabRepository } from './repositories/drizzle-knowledge-lab.repository'
import { KnowledgeLabService } from './knowledge-lab.service'
import { EvaluateKnowledge } from './workers/evaluate-knowledge'
import { KnowledgeTaskFactsSchema } from '@mina/contracts/modules/knowledge'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { DEFAULT_KNOWLEDGE_POLICY, KnowledgeEntityContentSchema, type KnowledgeReleaseDetail } from '@mina/contracts/modules/knowledge'
import { createKnowledgeTables } from '../../test/db/create-knowledge-tables'
import { normalizePostgresUrl } from '../../db/database-url'
import { FakeObjectStorage } from '../../test/doubles/storage/fake-object-storage'
import { PlatformKnowledgeDocumentStore } from './providers/platform-knowledge-document-store'
import { DrizzleKnowledgeContentRepository } from './repositories/drizzle-knowledge-content.repository'
import { DrizzleKnowledgePublicationRepository } from './repositories/drizzle-knowledge-publication.repository'
import { DrizzleKnowledgeIndexRepository } from './repositories/drizzle-knowledge-index.repository'
import { DrizzleKnowledgeJobsRepository } from './repositories/drizzle-knowledge-jobs.repository'
import { BuildKnowledgeIndex } from './workers/build-knowledge-index'
import { KnowledgeAdminService } from './knowledge-admin.service'
import { KnowledgePublicationService } from './knowledge-publication.service'
import { KnowledgeModelProfilesService } from './knowledge-model-profiles.service'
import { DrizzleKnowledgeModelProfilesRepository } from './repositories/drizzle-knowledge-model-profiles.repository'
import { AesGcmSecretBox } from '../../lib/crypto/secret-box'
import { KnowledgeGraphService } from './knowledge-graph.service'
import { DrizzleKnowledgeGraphRepository } from './repositories/drizzle-knowledge-graph.repository'
import { createKnowledgeAdminRoutes } from './knowledge-admin.routes'
import type { KnowledgePlatformModel } from './providers/platform-knowledge-model'
import type { AuthActor } from '../accounts/auth-context'
import type { AccountsService } from '../accounts/accounts.service'
import { HttpError } from '../../lib/http/http-error'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL, actor: AuthActor = { userId: 'admin', accountId: 'account-admin', role: 'admin' }
const entryContent = (title: string) => KnowledgeEntityContentSchema.parse({ title, summary: 'Keep the source facts.', content: { principle: 'Preserve identity and dialogue.' }, applicability: { stages: ['video_prompt'] }, provenanceKind: 'inferred', projections: [{ stage: 'video_prompt', slot: 'performance', text: `${title}: Preserve dialogue and actor identity.` }] })
describe.skipIf(!url)('knowledge publication and indexing with PostgreSQL', () => {
  const schema = `knowledge_publish_${crypto.randomUUID().replaceAll('-', '')}`
  let control: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, admin: KnowledgeAdminService, publication: KnowledgePublicationService, repository: DrizzleKnowledgePublicationRepository, jobs: DrizzleKnowledgeJobsRepository, index: DrizzleKnowledgeIndexRepository, handler: BuildKnowledgeIndex, profiles: KnowledgeModelProfilesService, graph: KnowledgeGraphService, app: Hono
  let runtime: KnowledgeRuntimeService, runtimeRepository: DrizzleKnowledgeRuntimeRepository, labRepository: DrizzleKnowledgeLabRepository, lab: KnowledgeLabService
  let calls = 0, vector: number[] = [1, 0, 0]
  const model: KnowledgePlatformModel = { async generate() { throw new Error('No text generation allowed in index builds.') }, async embedding() { calls++; return vector } }
  beforeAll(async () => {
    control = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} }); await control.unsafe(`CREATE SCHEMA "${schema}"`)
    const parsed = new URL(normalizePostgresUrl(url!)); parsed.searchParams.set('search_path', `${schema},public`)
    client = postgres(parsed.toString(), { max: 8, prepare: false, onnotice: () => {} })
    await client.unsafe('CREATE TABLE users(id text primary key, role text); CREATE TABLE chat_assistant_runs(id text primary key, account_id text, user_id text); CREATE TABLE agent_llm_calls(id text primary key, prompt_source text not null);'); await createKnowledgeTables(client)
    const db = drizzle({ client })
    admin = new KnowledgeAdminService(new DrizzleKnowledgeContentRepository(db), new PlatformKnowledgeDocumentStore(new FakeObjectStorage('test', 'platform')))
    repository = new DrizzleKnowledgePublicationRepository(db); publication = new KnowledgePublicationService(repository); jobs = new DrizzleKnowledgeJobsRepository(db); index = new DrizzleKnowledgeIndexRepository(db); handler = new BuildKnowledgeIndex(jobs, index, model)
    profiles = new KnowledgeModelProfilesService(new DrizzleKnowledgeModelProfilesRepository(db), new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(7)]]) }), async () => {})
    graph = new KnowledgeGraphService(new DrizzleKnowledgeGraphRepository(db))
    runtimeRepository = new DrizzleKnowledgeRuntimeRepository(db); runtime = new KnowledgeRuntimeService(runtimeRepository, model, { async assertOutboundAllowed() {} }); labRepository = new DrizzleKnowledgeLabRepository(db); lab = new KnowledgeLabService(labRepository, runtime)
    await client`INSERT INTO users(id,role) VALUES ('admin','admin'), ('ordinary','user')`
    app = new Hono().onError((error, c) => error instanceof HttpError ? c.json({ code: error.code, message: error.fallbackMessage }, error.status) : c.json({ message: error.message }, 500)).route('/admin/knowledge', createKnowledgeAdminRoutes(admin, { getActorForSessionToken: async (token: string) => ({ ...actor, role: token === 'admin' ? 'admin' : 'user' }) } as unknown as AccountsService, graph, undefined, undefined, undefined, undefined, publication, lab))
  }, 30000)
  afterAll(async () => { if (client) await client.end(); if (control) { await control.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await control.end() } })
  async function fixture(approved = true) {
    const base = await admin.createBase(actor, { key: `base-${crypto.randomUUID()}`, content: { name: 'Performance', enabledStages: ['video_prompt'] } }, crypto.randomUUID())
    const entry = await admin.createEntity(actor, { primaryBaseId: base.id, kind: 'method', content: entryContent('Restrained gaze') }, crypto.randomUUID())
    if (approved) await admin.review(actor, { target: { kind: 'entity', versionId: entry.headVersionId }, decision: 'approve', reason: 'Reviewed fixture.' }, crypto.randomUUID())
    const input = { baseVersionIds: [base.headVersionId], entityVersionIds: [entry.headVersionId], relationVersionIds: [], embeddingProfileVersionId: null as string | null, policy: { ...DEFAULT_KNOWLEDGE_POLICY, sourcePolicy: { ...DEFAULT_KNOWLEDGE_POLICY.sourcePolicy, allowLexicalOnlyProduction: true } }, parentId: null }
    return { base, entry, input }
  }
  async function build(release: KnowledgeReleaseDetail) {
    await publication.build(actor, release.id, { expectedRevision: release.revision }, crypto.randomUUID())
    const claim = (await jobs.claim('test-index', ['index'], 60000))!
    expect(claim.job.targetId).toBe((await publication.get(actor, release.id)).builds[0]!.id)
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    return publication.get(actor, release.id)
  }
  const activate = async (release: KnowledgeReleaseDetail, expectedPointerRevision: number, rollback = false) => publication.activate(actor, release.id, { buildId: release.builds[0]!.id, reportHash: release.builds[0]!.reportHash, expectedPointerRevision, reason: 'Reviewed build.' }, crypto.randomUUID(), rollback)

  test('exact versions freeze before build; new drafts cannot change the index, report, or graph', async () => {
    const { base, entry, input } = await fixture(), request = crypto.randomUUID()
    const release = await publication.create(actor, input, request)
    expect((await publication.create(actor, input, request)).id).toBe(release.id)
    await admin.createEntityVersion(actor, entry.id, { expectedRevision: entry.revision, content: entryContent('Completely different draft') }, crypto.randomUUID())
    await admin.updateBase(actor, base.id, { expectedRevision: base.revision, content: { name: 'Renamed draft base', enabledStages: ['video_prompt'] } }, crypto.randomUUID())
    const ready = await build(release)
    expect(ready.status).toBe('ready'); expect(ready.builds[0]!.report!.counts.projections).toBe(1)
    const units = await client`SELECT search_text FROM knowledge_search_units WHERE build_id=${ready.builds[0]!.id}`
    expect(units[0]!.search_text).toContain('Restrained gaze'); expect(units[0]!.search_text).not.toContain('Completely different draft')
    expect(calls).toBe(0)
    const pointer = await publication.active(actor); await activate(ready, pointer.revision)
    const frozen = await graph.graph(actor, { viewKind: 'release', releaseId: ready.id, rootIds: [entry.id] })
    expect(frozen.nodes[0]!.title).toBe('Restrained gaze'); expect(frozen.nodes[0]!.baseName).toBe('Performance')
    await expect((async () => { await client`UPDATE knowledge_releases SET manifest_json='{}' WHERE id=${ready.id}` })()).rejects.toThrow('immutable')
  })
  test('unapproved content, wrong report, stale activation and ordinary users cannot publish', async () => {
    const unapproved = await fixture(false)
    await expect(publication.create(actor, unapproved.input, crypto.randomUUID())).rejects.toMatchObject({ code: 'KNOWLEDGE_BUILD_NOT_READY' })
    const release = await build(await publication.create(actor, (await fixture()).input, crypto.randomUUID()))
    const pointer = await publication.active(actor)
    await expect(publication.activate(actor, release.id, { buildId: release.builds[0]!.id, reportHash: 'a'.repeat(64), expectedPointerRevision: pointer.revision, reason: 'Invalid report.' }, crypto.randomUUID())).rejects.toMatchObject({ code: 'KNOWLEDGE_BUILD_NOT_READY' })
    const results = await Promise.allSettled([activate(release, pointer.revision), activate(release, pointer.revision)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect((results.find(result => result.status === 'rejected') as PromiseRejectedResult).reason.code).toBe('KNOWLEDGE_ACTIVE_RELEASE_CHANGED')
    for (const [path, method] of [['releases', 'GET'], ['releases', 'POST'], [`releases/${release.id}`, 'GET'], [`releases/${release.id}/builds`, 'POST'], [`releases/${release.id}/activate`, 'POST'], [`releases/${release.id}/rollback`, 'POST'], [`releases/${release.id}/revoke`, 'POST'], ['active-release', 'GET'], ['runtime-settings', 'GET'], ['runtime-settings', 'PATCH']] as const) {
      expect((await app.request(`/admin/knowledge/${path}`, { method, headers: { Authorization: 'Bearer user', 'Content-Type': 'application/json' }, ...(method === 'GET' ? {} : { body: '{}' }) })).status).toBe(403)
    }
  })
  test('embedding failures remain unpublishable; retry preserves checkpoints and isolates equal-dimension spaces', async () => {
    const { input } = await fixture()
    const profile = await profiles.create(actor, { purpose: 'embedding', provider: 'openai-compatible', model: 'fixture-vector', baseUrl: 'https://fixture.example/v1', apiKey: 'fixture-key', dimensions: 3, parameters: { maxInputTokens: 20000, maxOutputTokens: 128, inputUsdPerMillion: 0.01, outputUsdPerMillion: 0, maxCallUsd: 0.01 } }, crypto.randomUUID())
    input.embeddingProfileVersionId = profile.headVersionId
    vector = [1, 0]
    const failed = await build(await publication.create(actor, input, crypto.randomUUID()))
    expect(failed.status).toBe('failed'); expect(failed.builds[0]!.report!.counts.failed).toBe(1)
    const preview = await jobs.retryPreview(failed.builds[0]!.jobId!)
    expect(preview.newRequestUnitKeys).not.toContain('finalize')
    await jobs.retry(failed.builds[0]!.jobId!, { previewHash: preview.fingerprint, acknowledgePossibleDuplicateCost: false })
    vector = [1, 0, 0]
    const claim = (await jobs.claim('retry', ['index'], 60000))!; await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const ready = await publication.get(actor, failed.id)
    expect(ready.status).toBe('ready'); expect(ready.builds[0]!.report!.counts.embedded).toBe(1)
    const previousCalls = calls, second = await build(await publication.create(actor, input, crypto.randomUUID()))
    expect(calls).toBe(previousCalls); expect(second.builds[0]!.report!.counts.reused).toBe(1)
    const other = await profiles.create(actor, { purpose: 'embedding', provider: 'openai-compatible', model: 'different-fixture-vector', baseUrl: 'https://fixture.example/v1', apiKey: 'fixture-key', dimensions: 3, parameters: { maxInputTokens: 20000, maxOutputTokens: 128, inputUsdPerMillion: 0.01, outputUsdPerMillion: 0, maxCallUsd: 0.01 } }, crypto.randomUUID())
    const isolated = await build(await publication.create(actor, { ...input, embeddingProfileVersionId: other.headVersionId }, crypto.randomUUID()))
    expect(isolated.builds[0]!.embeddingSpaceId).not.toBe(second.builds[0]!.embeddingSpaceId); expect(calls).toBe(previousCalls + 1)
  })
  test('rollback changes only the active pointer and revocation prevents reactivation', async () => {
    const old = await build(await publication.create(actor, (await fixture()).input, crypto.randomUUID())), next = await build(await publication.create(actor, (await fixture()).input, crypto.randomUUID()))
    let pointer = await publication.active(actor); pointer = await activate(old, pointer.revision); pointer = await activate(next, pointer.revision); pointer = await activate(old, pointer.revision, true)
    expect(pointer.releaseId).toBe(old.id)
    const revoked = await publication.revoke(actor, old.id, { expectedRevision: old.revision, expectedPointerRevision: pointer.revision, reason: 'Emergency fixture recall.' }, crypto.randomUUID())
    expect(revoked.status).toBe('revoked'); expect((await publication.active(actor)).releaseId).toBeNull()
    await expect(activate(revoked, (await publication.active(actor)).revision)).rejects.toMatchObject({ code: 'KNOWLEDGE_RELEASE_REVOKED' })
  })
  const facts = () => KnowledgeTaskFactsSchema.parse({ targetKey: 'shot:original', stage: 'video_prompt', chainKey: 'production.single_shot', instruction: 'restrained gaze', sourceText: 'Preserve dialogue.', modelId: { value: null, source: 'runtime_model_config' }, styleKeys: { value: null, source: 'persisted_source' }, sceneConcepts: { value: null, source: 'persisted_source' }, actorIds: { value: ['actor-a'], source: 'persisted_source' }, durationSeconds: { value: 8, source: 'persisted_source' }, shotMode: { value: 'single', source: 'persisted_source' }, dialogue: { value: 'Hello.', source: 'persisted_source' }, speechMode: { value: null, source: 'persisted_source' }, referenceAvailable: { value: true, source: 'persisted_source' }, allowedFields: { value: null, source: 'persisted_source' }, assetBindings: [], beats: [] })
  async function binding(userId = 'admin', credentialSource: 'user' | 'system' = 'system') {
    const id = crypto.randomUUID(); await client`INSERT INTO chat_assistant_runs(id, account_id, user_id) VALUES (${id}, ${actor.accountId}, ${userId})`
    return runtime.bindRun({ assistantRunId: id, accountId: actor.accountId, actorIsAdmin: true, promptSource: 'system', credentialSource })
  }
  test('run binding and target snapshots survive concurrency, drafts, restart and active-pointer changes', async () => {
    const { input, entry } = await fixture(), release = await build(await publication.create(actor, input, crypto.randomUUID()))
    await activate(release, (await publication.active(actor)).revision)
    const settings = await publication.settings(actor)
    await publication.updateSettings(actor, { expectedRevision: settings.revision, enabled: true, enabledStages: ['video_prompt'], rollout: { adminOnly: true, percentage: 100 } }, crypto.randomUUID())
    expect((await binding('ordinary')).decision).toBe('skipped')
    expect((await binding('admin', 'user')).decision).toBe('skipped')
    const fixed = await binding()
    expect(fixed.decision).toBe('enabled')
    const [plan] = await runtime.prepareBatch({ binding: fixed, facts: [facts()] })
    const target = { binding: fixed, facts: facts(), plan: plan!, availableTokens: 2200, attempt: 0 }
    const snapshots = await Promise.all([runtime.resolveTarget(target), runtime.resolveTarget(target)])
    expect(snapshots[0]!.id).toBe(snapshots[1]!.id); expect(snapshots[0]!.text).toContain('Restrained gaze'); expect(snapshots[0]!.visibility).toBe('platform_restricted')
    await admin.createEntityVersion(actor, entry.id, { expectedRevision: entry.revision, content: entryContent('Private new draft') }, crypto.randomUUID())
    const other = await build(await publication.create(actor, (await fixture()).input, crypto.randomUUID())); await activate(other, (await publication.active(actor)).revision)
    const restarted = new KnowledgeRuntimeService(runtimeRepository, model, { async assertOutboundAllowed() {} })
    expect((await restarted.resolveTarget({ ...target, attempt: 2 })).id).toBe(snapshots[0]!.id)
    expect((await binding())).toMatchObject({ releaseId: other.id })
    const current = await publication.settings(actor); await publication.updateSettings(actor, { expectedRevision: current.revision, enabled: false, enabledStages: [], rollout: { adminOnly: true, percentage: 0 } }, crypto.randomUUID())
    expect(await runtimeRepository.stageEnabled(fixed, 'video_prompt')).toBe(true)
    expect((await binding()).decision).toBe('off')
    await publication.revoke(actor, release.id, { expectedRevision: release.revision, expectedPointerRevision: (await publication.active(actor)).revision, reason: 'Emergency recall.' }, crypto.randomUUID())
    await expect(restarted.resolveTarget(target)).rejects.toMatchObject({ code: 'KNOWLEDGE_RELEASE_REVOKED' })
  })
  test('laboratory uses production retrieval and queued evaluation freezes case versions', async () => {
    const { input, entry } = await fixture(), release = await build(await publication.create(actor, input, crypto.randomUUID())), request = { releaseId: release.id, buildId: release.builds[0]!.id, facts: facts(), availableTokens: 2200 }
    const result = await lab.run(actor, request, crypto.randomUUID())
    expect(result.items.some(item => item.entityId === entry.id && item.outcome === 'selected')).toBe(true)
    expect((await lab.get(actor, result.id)).snapshot.hash).toBe(result.snapshot.hash)
    const example = await lab.saveCase(actor, null, { content: { title: 'Grounded gaze', facts: facts(), expectedInclude: [entry.id], expectedExclude: [], invariants: ['Preserve original dialogue.'], tags: ['video'] } }, crypto.randomUUID())
    const evaluationInput = { releaseId: release.id, buildId: release.builds[0]!.id, caseVersionIds: [example.versionId], availableTokens: 2200 }, evaluationRequestId = crypto.randomUUID()
    const evaluation = await lab.evaluate(actor, evaluationInput, evaluationRequestId)
    expect((await lab.evaluate(actor, evaluationInput, evaluationRequestId)).id).toBe(evaluation.id)
    const editedExample = await lab.saveCase(actor, example.id, { expectedRevision: example.revision, content: { ...example.content, expectedInclude: ['different-entry'] } }, crypto.randomUUID())
    const claim = (await jobs.claim('evaluate', ['evaluate'], 60000))!
    await new EvaluateKnowledge(jobs, labRepository, runtime).run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const report = await lab.getRun(actor, evaluation.id)
    expect(report.state).toBe('succeeded'); expect(report.summary).toMatchObject({ count: 1, recall: 1, recallAt20: 1, forbidden: 0, degraded: 0, passed: true })
    const rerun = await lab.evaluate(actor, evaluationInput, crypto.randomUUID()); expect(rerun.id).not.toBe(evaluation.id); expect(rerun.suiteHash).toBe(evaluation.suiteHash); await jobs.cancel(rerun.jobId!)
    const missed = await lab.evaluate(actor, { ...evaluationInput, caseVersionIds: [editedExample.versionId] }, crypto.randomUUID())
    const missedClaim = (await jobs.claim('evaluate', ['evaluate'], 60000))!
    await new EvaluateKnowledge(jobs, labRepository, runtime).run(missedClaim, new AbortController().signal); await jobs.finish(missedClaim.lease)
    expect((await lab.getRun(actor, missed.id)).summary).toMatchObject({ count: 1, recall: 0, recallAt20: 0, passed: false })
    for (const [path, method] of [['lab','POST'], [`lab/${result.id}`,'GET'], ['evaluation-cases','GET'], ['evaluation-cases','POST'], ['evaluations','POST'], ['evaluations','GET'], [`evaluations/${evaluation.id}`,'GET']] as const) expect((await app.request(`/admin/knowledge/${path}`, { method, headers: { Authorization: 'Bearer user', 'Content-Type': 'application/json' }, ...(method === 'GET' ? {} : { body: '{}' }) })).status).toBe(403)
  })

  test('canceling an index fences a late result before it can create a publishable build', async () => {
    const data = await fixture(), release = await publication.create(actor, data.input, crypto.randomUUID())
    await publication.build(actor, release.id, { expectedRevision: release.revision }, crypto.randomUUID())
    const claim = (await jobs.claim('late-index', ['index'], 60000))!, input = (await import('./repositories/knowledge-index.repository')).KnowledgeIndexInputSchema.parse(claim.job.inputSnapshot), material = await index.begin(claim.lease, input)
    await jobs.startItem(claim.lease, material.units[0]!.id); await jobs.cancel(claim.job.id)
    await expect(index.complete(claim.lease, input, material.units[0]!, null, false)).rejects.toMatchObject({ code: 'KNOWLEDGE_LEASE_LOST' })
    expect((await client`SELECT count(*)::int as n FROM knowledge_search_units WHERE build_id=${input.buildId}`)[0]!.n).toBe(0)
    await jobs.finish(claim.lease)
    const pointer = await publication.active(actor); await expect(publication.activate(actor, release.id, { buildId: input.buildId, reportHash: 'a'.repeat(64), expectedPointerRevision: pointer.revision, reason: 'Must reject a canceled build.' }, crypto.randomUUID())).rejects.toMatchObject({ code: 'KNOWLEDGE_BUILD_NOT_READY' })
  })
  test('storyboard scene retrieval scopes independent instructions and persists one shared generation/repair snapshot', async () => {
    const data = await fixture(), content = KnowledgeEntityContentSchema.parse({ ...data.entry.version.content, applicability: { stages: ['storyboard'] }, projections: [{ stage: 'storyboard', slot: 'structure', text: 'Restrained gaze: keep the source scene and dialogue.' }] })
    const base = await admin.updateBase(actor, data.base.id, { expectedRevision: data.base.revision, content: { ...data.base.content, enabledStages: ['storyboard'] } }, crypto.randomUUID())
    const entity = await admin.createEntityVersion(actor, data.entry.id, { expectedRevision: data.entry.revision, content }, crypto.randomUUID()); await admin.review(actor, { target: { kind: 'entity', versionId: entity.headVersionId }, decision: 'approve', reason: 'Reviewed storyboard fixture.' }, crypto.randomUUID())
    const release = await build(await publication.create(actor, { ...data.input, baseVersionIds: [base.headVersionId], entityVersionIds: [entity.headVersionId] }, crypto.randomUUID()))
    const unknown = { value: null, source: 'persisted_source' }, facts = KnowledgeTaskFactsSchema.parse({ targetKey: 'scene:source', chainKey: 'writing.storyboard', stage: 'storyboard', sourceText: 'INT. ROOM - DAY\nRestrained gaze.\nEXT. STREET - NIGHT\nRestrained gaze.', instruction: '', modelId: unknown, styleKeys: unknown, sceneConcepts: unknown, actorIds: unknown, durationSeconds: unknown, shotMode: unknown, dialogue: unknown, speechMode: unknown, referenceAvailable: unknown, allowedFields: unknown, assetBindings: [], beats: [] })
    const result = await lab.run(actor, { releaseId: release.id, buildId: release.builds[0]!.id, facts, availableTokens: 3000 }, crypto.randomUUID())
    expect(result.snapshot.text.match(/Source scene \[/g)).toHaveLength(2); expect(result.items.filter(item => item.outcome === 'selected')).toHaveLength(2); expect(new Set(result.items.map(item => (item.scope as { targetKey: string }).targetKey)).size).toBe(2)
    expect(result.snapshot.tokenCount).toBeLessThanOrEqual(3000); expect(result.timings.scenes).toBe(2)
    expect((await lab.get(actor, result.id)).snapshot.id).toBe(result.snapshot.id)
  })
  test('health reports real queue and retrieval state without exposing source facts', async () => {
    const health = await publication.health(actor)
    expect(health.activeConsistent).toBe(true); expect(health.retrievals24h).toBeGreaterThan(0)
    expect(health.queuedJobs).toBeGreaterThanOrEqual(0); expect(health.retrievalP95Ms).not.toBeNull()
    const response = await app.request('/admin/knowledge/health', { headers: { Authorization: 'Bearer ordinary' } }); expect(response.status).toBe(403)
    expect(JSON.stringify(health)).not.toContain('restrained')
  })
  test('PostgreSQL dump and restore preserve manifests, fixed snapshots and protection triggers', async () => {
    const restoredSchema = `knowledge_restore_${crypto.randomUUID().replaceAll('-', '')}`
    const dump = Bun.spawn(['pg_dump', '--no-owner', '--no-privileges', `--schema=${schema}`, '--dbname', normalizePostgresUrl(url!)], { stdout: 'pipe', stderr: 'pipe' })
    const dumpText = await new Response(dump.stdout).text(), dumpError = await new Response(dump.stderr).text()
    expect(await dump.exited, dumpError).toBe(0)
    const original = await client`SELECT (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema() AND NOT t.tgisinternal) as triggers, (SELECT count(*)::int FROM knowledge_releases) as releases, (SELECT count(*)::int FROM knowledge_context_snapshots) as snapshots`
    const restoredUrl = new URL(normalizePostgresUrl(url!)); restoredUrl.searchParams.set('search_path', `${restoredSchema},public`)
    let restored: ReturnType<typeof postgres> | undefined
    try {
      const restore = Bun.spawn(['psql', '--no-psqlrc', '--set', 'ON_ERROR_STOP=1', '--single-transaction', '--dbname', normalizePostgresUrl(url!)], { stdin: 'pipe', stdout: 'ignore', stderr: 'pipe' })
      restore.stdin.write(dumpText.replaceAll(schema, restoredSchema)); restore.stdin.end()
      const restoreError = await new Response(restore.stderr).text(); expect(await restore.exited, restoreError).toBe(0)
      restored = postgres(restoredUrl.toString(), { max: 2, prepare: false, onnotice: () => {} })
      const counts = await restored`SELECT (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema() AND NOT t.tgisinternal) as triggers, (SELECT count(*)::int FROM knowledge_releases) as releases, (SELECT count(*)::int FROM knowledge_context_snapshots) as snapshots`
      expect(counts).toEqual(original)
      const before = await client`SELECT id, manifest_hash FROM knowledge_releases ORDER BY id`, after = await restored`SELECT id, manifest_hash FROM knowledge_releases ORDER BY id`; expect(after).toEqual(before)
      const beforeSnapshots = await client`SELECT id, context_hash, context_text FROM knowledge_context_snapshots ORDER BY id`, afterSnapshots = await restored`SELECT id, context_hash, context_text FROM knowledge_context_snapshots ORDER BY id`; expect(afterSnapshots).toEqual(beforeSnapshots)
      await syncKnowledgeDatabase(restored)
      await expect((async () => { await restored!.unsafe(`UPDATE knowledge_releases SET manifest_json='{}' WHERE id=$1`, [before[0]!.id]) })()).rejects.toThrow('immutable')
      expect((await new DrizzleKnowledgePublicationRepository(drizzle({ client: restored })).health()).activeConsistent).toBe(true)
    } finally { if (restored) await restored.end(); await control.unsafe(`DROP SCHEMA IF EXISTS "${restoredSchema}" CASCADE`) }
  }, 30000)

  test.skipIf(process.env.MINA_KNOWLEDGE_BENCHMARK !== '1')('10,000 indexed projections meet the cached-query retrieval budget on real PostgreSQL', async () => {
    const { writeFile, mkdir } = await import('node:fs/promises'), { cpus, totalmem } = await import('node:os')
    const { knowledgeSearchTokens } = await import('./domain/search-text')
    const fixtureData = await fixture(), n = 10000
    const { contentFingerprint } = await import('./domain/content-fingerprint')
    const uniqueContent = Array.from({ length: n - 1 }, (_, index) => { const i = index + 1, content = KnowledgeEntityContentSchema.parse({ ...fixtureData.entry.version.content, title: `Restrained gaze ${i}`, projections: [{ stage: 'video_prompt', slot: 'performance', text: `Rule ${i}: Preserve dialogue and actor identity with restrained gaze.` }] }); return { i, title: content.title, text: content.projections[0]!.text, entityHash: contentFingerprint(content), projectionHash: contentFingerprint(content.projections[0]) } })
    await client`CREATE TABLE benchmark_content(i int primary key,title text,body text,entity_hash text,projection_hash text)`
    await client`INSERT INTO benchmark_content SELECT (value->>'i')::int,value->>'title',value->>'text',value->>'entityHash',value->>'projectionHash' FROM jsonb_array_elements(${JSON.stringify(uniqueContent)}::text::jsonb)`
    // Scale fixture preparation bypasses per-item HTTP/worker overhead only.
    // All release validation, index finalization and measured retrieval use the
    // production repositories. Synthetic vectors measure mechanics, not recall.
    const copyRows = async (table: string, sourceId: string, overrides: Record<string, string>) => {
      const columns = await client`SELECT column_name FROM information_schema.columns WHERE table_schema=${schema} AND table_name=${table} ORDER BY ordinal_position`
      const names = columns.map(row => String(row.column_name))
      await client.unsafe(`INSERT INTO "${table}" (${names.map(name => `"${name}"`).join(',')}) SELECT ${names.map(name => overrides[name] ?? `source."${name}"`).join(',')} FROM "${table}" source CROSS JOIN generate_series(1, ${n - 1}) series(i) WHERE source.id=$1`, [sourceId])
    }
    await copyRows('knowledge_entities', fixtureData.entry.id, { id: "'bench-e-'||i", head_version_id: 'null' })
    await copyRows('knowledge_entity_versions', fixtureData.entry.headVersionId, { id: "'bench-v-'||i", entity_id: "'bench-e-'||i", title: '(select title from benchmark_content where benchmark_content.i=series.i)', content_hash: '(select entity_hash from benchmark_content where benchmark_content.i=series.i)' })
    await client`UPDATE knowledge_entities SET head_version_id='bench-v-'||substring(id from 9) WHERE id LIKE 'bench-e-%'`
    const [projection] = await client`SELECT id FROM knowledge_projections WHERE entity_version_id=${fixtureData.entry.headVersionId}`
    await copyRows('knowledge_projections', projection!.id, { id: "'bench-p-'||i", entity_version_id: "'bench-v-'||i", text: '(select body from benchmark_content where benchmark_content.i=series.i)', content_hash: '(select projection_hash from benchmark_content where benchmark_content.i=series.i)' })
    await client`INSERT INTO knowledge_review_events(id,entity_version_id,decision,reviewer_id,reason) SELECT 'bench-review-'||i,'bench-v-'||i,'approve','admin','Synthetic scale fixture.' FROM generate_series(1,${n - 1}) i`
    const profile = await profiles.create(actor, { purpose: 'embedding', provider: 'openai-compatible', model: 'benchmark-768', dimensions: 768, baseUrl: 'https://models.example.com/v1', apiKey: 'fixture-only-key', parameters: { inputUsdPerMillion: 0.01, outputUsdPerMillion: 0 } }, crypto.randomUUID())
    const release = await publication.create(actor, { ...fixtureData.input, entityVersionIds: [fixtureData.entry.headVersionId, ...Array.from({ length: n - 1 }, (_, i) => `bench-v-${i + 1}`)], embeddingProfileVersionId: profile.headVersionId }, crypto.randomUUID())
    await publication.build(actor, release.id, { expectedRevision: release.revision }, crypto.randomUUID())
    const claim = (await jobs.claim('benchmark-index', ['index'], 120000))!, input = (await import('./repositories/knowledge-index.repository')).KnowledgeIndexInputSchema.parse(claim.job.inputSnapshot), material = await index.begin(claim.lease, input)
    expect(material.units).toHaveLength(n)
    const [buildRow] = await client`SELECT embedding_space_id FROM knowledge_index_builds WHERE id=${input.buildId}`, spaceId = String(buildRow!.embedding_space_id)
    const units = material.units.map((unit, i) => ({ id: `bench-unit-${i}`, projectionId: unit.id, entityVersionId: unit.entityVersionId, stage: unit.stage, slot: unit.slot, searchText: unit.searchText, inputHash: unit.inputHash, tokens: knowledgeSearchTokens(unit.searchText) }))
    const vectorValue = [1, ...Array(767).fill(0)]
    // Distinct source inputs use distinct synthetic vectors; no external model is called.
    await client`INSERT INTO knowledge_embeddings(id,space_id,dimensions,input_hash,vector) SELECT 'bench-embedding-'||row_number() over(),${spaceId},768,x.input_hash,(ARRAY[1.0, row_number() over()::float/10000] || array_fill(0.0, ARRAY[766]))::vector FROM (SELECT DISTINCT item->>'inputHash' as input_hash FROM jsonb_array_elements(${JSON.stringify(units)}::text::jsonb) item) x`
    await client`INSERT INTO knowledge_search_units(id,build_id,release_id,entity_version_id,projection_id,stage,slot,search_text,tokens,embedding_id,embedding_space_id,content_hash) SELECT item->>'id',${input.buildId},${release.id},item->>'entityVersionId',item->>'projectionId',item->>'stage',item->>'slot',item->>'searchText',ARRAY(SELECT jsonb_array_elements_text(item->'tokens')),e.id,${spaceId},item->>'inputHash' FROM jsonb_array_elements(${JSON.stringify(units)}::text::jsonb) item JOIN knowledge_embeddings e ON e.space_id=${spaceId} AND e.input_hash=item->>'inputHash'`
    await client`UPDATE knowledge_job_items SET state='succeeded',result_ref='reused:'||item_key WHERE job_id=${claim.job.id} AND item_key <> 'finalize'`
    await jobs.startItem(claim.lease, 'finalize'); await index.finalize(claim.lease, input); await jobs.finish(claim.lease)
    const ready = await publication.get(actor, release.id); expect(ready.status).toBe('ready')
    const unknown = { value: null, source: 'persisted_source' }, facts = KnowledgeTaskFactsSchema.parse({ targetKey: 'bench:0', chainKey: 'benchmark', stage: 'video_prompt', sourceText: 'Restrained gaze. Preserve dialogue and actor identity.', instruction: 'Restrained gaze', modelId: { ...unknown, source: 'runtime_model_config' }, styleKeys: unknown, sceneConcepts: unknown, actorIds: unknown, durationSeconds: unknown, shotMode: unknown, dialogue: unknown, speechMode: unknown, referenceAvailable: unknown, allowedFields: unknown, assetBindings: [], beats: [] })
    let queryCalls = 0
    const benchmarkRuntime = new KnowledgeRuntimeService(runtimeRepository, { async generate() { throw new Error('No generation allowed.') }, async embedding() { queryCalls++; return vectorValue } }, { async assertOutboundAllowed() {} })
    const binding = (await labRepository.createLab({ releaseId: release.id, buildId: input.buildId, facts, availableTokens: 2200 }, { userId: actor.userId, requestId: crypto.randomUUID() })).binding
    const times: number[] = []
    for (let i = 0; i < 31; i++) {
      const targetFacts = { ...facts, targetKey: `bench:${i}` }, start = performance.now(), [plan] = await benchmarkRuntime.prepareBatch({ binding, facts: [targetFacts] })
      const snapshot = await benchmarkRuntime.resolveTarget({ binding, facts: targetFacts, plan: plan!, availableTokens: 2200, attempt: 0 })
      if (i) times.push(performance.now() - start)
      expect(snapshot.degradedReason).toBeNull(); expect(snapshot.text).toContain('Preserve dialogue')
    }
    expect(queryCalls).toBe(1)
    times.sort((a,b) => a-b); const p95 = times[Math.ceil(times.length * .95) - 1]!
    const [versions] = await client`SELECT current_setting('server_version') as postgres, (SELECT extversion FROM pg_extension WHERE extname='vector') as vector`
    const report = { date: new Date().toISOString(), projections: n, embeddingDimensions: 768, distinctEmbeddings: new Set(units.map(unit => unit.inputHash)).size, source: '10,000 distinct synthetic projections and vectors; no external supplier or relevance claim', samples: times.length, p50Ms: times[Math.floor(times.length / 2)], p95Ms: p95, maxMs: times.at(-1), queryEmbeddingCalls: queryCalls, model: cpus()[0]?.model, logicalCpus: cpus().length, memoryBytes: totalmem(), versions, includes: 'routing, exact vector search, graph selection, serialization and snapshot persistence; query embedding and immutable catalog warmed' }
    await mkdir('/tmp/mina-knowledge-validation', { recursive: true }); await writeFile('/tmp/mina-knowledge-validation/performance.json', JSON.stringify(report, null, 2)); console.info('Knowledge performance:', JSON.stringify(report))
    expect(p95).toBeLessThanOrEqual(800)
  }, 120000)

})
