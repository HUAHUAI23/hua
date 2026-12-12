import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { KnowledgeModelProfileDetail } from '@mina/contracts/modules/knowledge'
import { normalizePostgresUrl } from '../../db/database-url'
import { createKnowledgeTables } from '../../test/db/create-knowledge-tables'
import { AesGcmSecretBox } from '../../lib/crypto/secret-box'
import type { MinaDbClient } from '../../db/client'
import type { AuthActor } from '../accounts/auth-context'
import { syncInitialKnowledge, InitialKnowledgeIndexer } from './repositories/initial-knowledge.repository'
import { DrizzleKnowledgeModelProfilesRepository } from './repositories/drizzle-knowledge-model-profiles.repository'
import { DrizzleKnowledgePublicationRepository } from './repositories/drizzle-knowledge-publication.repository'
import { DrizzleKnowledgeJobsRepository } from './repositories/drizzle-knowledge-jobs.repository'
import { DrizzleKnowledgeIndexRepository } from './repositories/drizzle-knowledge-index.repository'
import { KnowledgeModelProfilesService } from './knowledge-model-profiles.service'
import { BuildKnowledgeIndex } from './workers/build-knowledge-index'
import { KnowledgeWorker } from './workers/knowledge-worker'
import { INITIAL_KNOWLEDGE_ACTOR, initialBases, initialEntities, initialKnowledgeSummary } from './seeds/initial-knowledge'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const actor: AuthActor = { userId: 'admin', accountId: 'admin-account', role: 'admin' }
const until = async (check: () => Promise<boolean>) => {
  const deadline = Date.now() + 45000
  while (!await check()) { if (Date.now() > deadline) throw new Error('Initial index did not converge'); await Bun.sleep(100) }
}
describe.skipIf(!url)('initial knowledge sync and automatic embedding on PostgreSQL', () => {
  const schema = `knowledge_initial_${crypto.randomUUID().replaceAll('-', '')}`
  let control: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient, indexer: InitialKnowledgeIndexer, profiles: KnowledgeModelProfilesService, publication: DrizzleKnowledgePublicationRepository, jobs: DrizzleKnowledgeJobsRepository, profile: KnowledgeModelProfileDetail
  let releaseId: string, calls = 0
  const profileInput = { purpose: 'embedding', provider: 'openai-compatible', model: 'fixture-vector', baseUrl: 'https://fixture.example/v1', apiKey: 'fixture-key', dimensions: 3, parameters: { maxInputTokens: 20000, maxOutputTokens: 128, inputUsdPerMillion: 0.01, outputUsdPerMillion: 0, maxCallUsd: 0.01 } }
  beforeAll(async () => {
    control = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} }); await control.unsafe(`CREATE SCHEMA "${schema}"`)
    const parsed = new URL(normalizePostgresUrl(url!)); parsed.searchParams.set('search_path', `${schema},public`)
    client = postgres(parsed.toString(), { max: 8, prepare: false, onnotice: () => {} })
    await client.unsafe('CREATE TABLE chat_assistant_runs(id text primary key); CREATE TABLE agent_llm_calls(id text primary key, prompt_source text not null);')
    await createKnowledgeTables(client); db = drizzle({ client }); indexer = new InitialKnowledgeIndexer(db); publication = new DrizzleKnowledgePublicationRepository(db); jobs = new DrizzleKnowledgeJobsRepository(db)
    profiles = new KnowledgeModelProfilesService(new DrizzleKnowledgeModelProfilesRepository(db), new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(7)]]) }), async () => {})
  }, 30000)
  afterAll(async () => { if (client) await client.end(); if (control) { await control.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await control.end() } })
  test('missing seed/config performs no model work; a failed sync rolls back all partial rows', async () => {
    expect((await indexer.reconcile()).state).toBe('seed_missing')
    await client`INSERT INTO knowledge_bases(id,key,created_by) VALUES ('collision',${`initial-${initialBases[2]!.key}-v1`},'test')`
    await expect(syncInitialKnowledge(db)).rejects.toThrow()
    expect((await client`SELECT count(*)::int AS n FROM knowledge_bases`)[0]!.n).toBe(1)
    expect((await client`SELECT count(*)::int AS n FROM knowledge_documents`)[0]!.n).toBe(0)
    expect((await indexer.reconcile()).state).toBe('seed_missing')
    await client`DELETE FROM knowledge_bases WHERE id='collision'`
  })
  test('concurrent synchronization installs one complete edition without duplicate reviews or versions', async () => {
    const results = await Promise.all([syncInitialKnowledge(db), syncInitialKnowledge(db)])
    expect(results.filter(result => result.installed)).toHaveLength(1)
    expect((await client`SELECT count(*)::int AS n FROM knowledge_entities`)[0]!.n).toBe(98)
    expect((await client`SELECT count(*)::int AS n FROM knowledge_review_events`)[0]!.n).toBe(185)
    expect((await client`SELECT count(*)::int AS n FROM knowledge_audit_events WHERE action='seed.sync'`)[0]!.n).toBe(1)
    expect((await client`SELECT count(*)::int AS n FROM knowledge_review_events WHERE reviewer_id=${INITIAL_KNOWLEDGE_ACTOR}`)[0]!.n).toBe(185)
    expect((await indexer.reconcile()).state).toBe('embedding_missing')
    await profiles.create(actor, { ...profileInput, purpose: 'extraction', dimensions: null }, 'extraction-fixture')
    expect((await indexer.reconcile()).state).toBe('embedding_missing')
    expect(await jobs.claim('no-config', ['index'], 60000)).toBeUndefined()
    expect(calls).toBe(0)
  })
  test('configuring embedding queues exactly one frozen release even across concurrent API instances', async () => {
    profile = await profiles.create(actor, profileInput, 'embedding-fixture')
    const results = await Promise.all([indexer.reconcile(), new InitialKnowledgeIndexer(db).reconcile(), indexer.reconcile()])
    releaseId = results[0]!.releaseId!
    expect(new Set(results.map(result => result.releaseId)).size).toBe(1)
    expect((await client`SELECT count(*)::int AS n FROM knowledge_releases`)[0]!.n).toBe(1)
    expect((await client`SELECT count(*)::int AS n FROM knowledge_jobs`)[0]!.n).toBe(1)
    const release = await publication.get(releaseId)
    expect(release.status).toBe('building'); expect(release.issues).toEqual([])
    expect(release.manifest.embeddingProfileVersionId).toBe(profile.headVersionId)
    expect(release.manifest.entityVersionIds).toHaveLength(initialKnowledgeSummary().entities)
  }, 20000)
  test('the normal worker builds every projection; restart does not re-embed or activate it', async () => {
    const handler = new BuildKnowledgeIndex(jobs, new DrizzleKnowledgeIndexRepository(db), { async generate() { throw new Error('No extraction expected') }, async embedding() { calls++; return [1, 0, 0] } })
    const jobId = (await publication.get(releaseId)).builds[0]!.jobId!
    const errors: unknown[] = []
    const worker = new KnowledgeWorker(jobs, { index: handler }, { prepare: () => indexer.reconcile(), pollMs: 1000, report: error => { errors.push(error) } })
    worker.start()
    try { await until(async () => ['succeeded', 'failed', 'canceled'].includes((await jobs.get(jobId))!.state)) }
    finally { expect(await worker.drain(5000)).toBe(true) }
    expect(errors).toEqual([])
    expect((await jobs.get(jobId))!.state).toBe('succeeded')
    const release = await publication.get(releaseId)
    expect(release.status).toBe('ready')
    expect(release.builds[0]!.report!.testsPassed).toBe(true)
    expect(release.builds[0]!.report!.counts.projections).toBe(233)
    expect(release.builds[0]!.report!.counts.failed).toBe(0)
    expect(calls).toBeGreaterThan(0); expect(calls).toBeLessThanOrEqual(233)
    expect((await publication.active()).releaseId).toBeNull()
    expect((await publication.settings()).enabled).toBe(false)
    expect((await new InitialKnowledgeIndexer(db).reconcile()).state).toBe('existing')
    expect(await jobs.claim('after-restart', ['index'], 60000)).toBeUndefined()
  }, 55000)
  test('same model save is a no-op; new profile recovers a crash between release creation and enqueue', async () => {
    const { purpose: _purpose, ...config } = profileInput
    const unchanged = await profiles.update(actor, profile.id, { ...config, expectedRevision: profile.revision }, 'unchanged')
    expect(unchanged.headVersionId).toBe(profile.headVersionId)
    expect((await indexer.reconcile()).releaseId).toBe(releaseId)
    profile = await profiles.update(actor, profile.id, { ...config, model: 'fixture-vector-2', expectedRevision: profile.revision }, 'changed')
    const interrupted = new DrizzleKnowledgePublicationRepository(db)
    interrupted.build = async () => { throw new Error('Process interrupted before enqueue') }
    await expect(new InitialKnowledgeIndexer(db, interrupted).reconcile()).rejects.toThrow('Process interrupted')
    expect((await client`SELECT count(*)::int AS n FROM knowledge_releases`)[0]!.n).toBe(2)
    const resumed = await new InitialKnowledgeIndexer(db).reconcile()
    expect(resumed.state).toBe('queued'); expect(resumed.releaseId).not.toBe(releaseId)
    const next = await publication.get(resumed.releaseId!)
    expect(next.manifest.embeddingProfileVersionId).toBe(profile.headVersionId)
    expect(next.builds).toHaveLength(1)
    await jobs.cancel(next.builds[0]!.jobId!)
    const before = calls
    expect((await new InitialKnowledgeIndexer(db).reconcile()).state).toBe('existing')
    expect(await jobs.claim('canceled', ['index'], 60000)).toBeUndefined()
    expect(calls).toBe(before)
  }, 20000)
  test('revoked credentials do not queue work; resync never undoes administrator archival or withdrawal', async () => {
    await profiles.revoke(actor, profile.id, { expectedRevision: profile.revision, bindingVersionId: profile.version.bindingVersionId, reason: 'Test revoke' }, 'revoke')
    expect((await indexer.reconcile()).state).toBe('embedding_missing')
    const entity = initialEntities.find(item => item.key === 'expression-smile')!
    await client`UPDATE knowledge_entities SET archived_at=now(), revision=revision+1 WHERE id=${entity.id}`
    await client`INSERT INTO knowledge_review_events(id,entity_version_id,decision,reviewer_id,reason) VALUES ('admin-withdraw',${entity.versionId},'withdraw','admin','Fixture withdrawal')`
    expect((await syncInitialKnowledge(db)).installed).toBe(false)
    expect((await client`SELECT archived_at FROM knowledge_entities WHERE id=${entity.id}`)[0]!.archived_at).not.toBeNull()
    expect((await client`SELECT count(*)::int AS n FROM knowledge_review_events`)[0]!.n).toBe(186)
    expect((await publication.active()).releaseId).toBeNull()
  })
  test('a profile saved before seed installation is picked up without saving it again', async () => {
    const otherSchema = `knowledge_order_${crypto.randomUUID().replaceAll('-', '')}`
    await control.unsafe(`CREATE SCHEMA "${otherSchema}"`)
    const parsed = new URL(normalizePostgresUrl(url!)); parsed.searchParams.set('search_path', `${otherSchema},public`)
    const other = postgres(parsed.toString(), { max: 4, prepare: false, onnotice: () => {} })
    try {
      await other.unsafe('CREATE TABLE chat_assistant_runs(id text primary key); CREATE TABLE agent_llm_calls(id text primary key, prompt_source text not null);')
      await createKnowledgeTables(other)
      const otherDb = drizzle({ client: other }), pending = new InitialKnowledgeIndexer(otherDb)
      const service = new KnowledgeModelProfilesService(new DrizzleKnowledgeModelProfilesRepository(otherDb), new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(7)]]) }), async () => {})
      const saved = await service.create(actor, profileInput, 'before-seed')
      expect((await pending.reconcile()).state).toBe('seed_missing')
      await syncInitialKnowledge(otherDb)
      const queued = await pending.reconcile()
      expect(queued.state).toBe('queued')
      const release = await new DrizzleKnowledgePublicationRepository(otherDb).get(queued.releaseId!)
      expect(release.manifest.embeddingProfileVersionId).toBe(saved.headVersionId)
      expect(release.builds).toHaveLength(1)
      expect((await new DrizzleKnowledgePublicationRepository(otherDb).active()).releaseId).toBeNull()
    } finally { await other.end(); await control.unsafe(`DROP SCHEMA IF EXISTS "${otherSchema}" CASCADE`) }
  }, 20000)

})
