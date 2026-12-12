import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { KnowledgeEntityContentSchema } from '@mina/contracts/modules/knowledge'
import { createKnowledgeTables } from '../../test/db/create-knowledge-tables'
import { normalizePostgresUrl } from '../../db/database-url'
import { FakeObjectStorage } from '../../test/doubles/storage/fake-object-storage'
import { PlatformKnowledgeDocumentStore } from './providers/platform-knowledge-document-store'
import { DrizzleKnowledgeContentRepository } from './repositories/drizzle-knowledge-content.repository'
import { DrizzleKnowledgePublicationRepository } from './repositories/drizzle-knowledge-publication.repository'
import { DrizzleKnowledgeIndexRepository } from './repositories/drizzle-knowledge-index.repository'
import { DrizzleKnowledgeJobsRepository } from './repositories/drizzle-knowledge-jobs.repository'
import { DrizzleKnowledgeGraphRepository } from './repositories/drizzle-knowledge-graph.repository'
import { BuildKnowledgeIndex } from './workers/build-knowledge-index'
import { KnowledgeAdminService } from './knowledge-admin.service'
import { KnowledgeGraphService } from './knowledge-graph.service'
import { KnowledgePublicationService } from './knowledge-publication.service'
import type { KnowledgePlatformModel } from './providers/platform-knowledge-model'
import type { AuthActor } from '../accounts/auth-context'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL, actor: AuthActor = { userId: 'admin', accountId: 'account-admin', role: 'admin' }
const content = (title: string) => KnowledgeEntityContentSchema.parse({ title, summary: 'Keep the source facts.', content: { principle: 'Preserve identity and dialogue.' }, applicability: { stages: ['video_prompt'] }, provenanceKind: 'inferred', projections: [{ stage: 'video_prompt', slot: 'performance', text: `${title}: Preserve dialogue.` }] })

describe.skipIf(!url)('knowledge release proposal with PostgreSQL', () => {
  const schema = `knowledge_proposal_${crypto.randomUUID().replaceAll('-', '')}`
  let control: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, admin: KnowledgeAdminService, graph: KnowledgeGraphService, graphRepository: DrizzleKnowledgeGraphRepository, publication: KnowledgePublicationService, jobs: DrizzleKnowledgeJobsRepository, handler: BuildKnowledgeIndex
  const model: KnowledgePlatformModel = { async generate() { throw new Error('No text generation in index builds.') }, async embedding() { return [1, 0, 0] } }
  beforeAll(async () => {
    control = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} }); await control.unsafe(`CREATE SCHEMA "${schema}"`)
    const parsed = new URL(normalizePostgresUrl(url!)); parsed.searchParams.set('search_path', `${schema},public`)
    client = postgres(parsed.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await client.unsafe('CREATE TABLE users(id text primary key, role text); CREATE TABLE chat_assistant_runs(id text primary key, account_id text, user_id text); CREATE TABLE agent_llm_calls(id text primary key, prompt_source text not null);'); await createKnowledgeTables(client)
    const db = drizzle({ client })
    admin = new KnowledgeAdminService(new DrizzleKnowledgeContentRepository(db), new PlatformKnowledgeDocumentStore(new FakeObjectStorage('test', 'platform')))
    graphRepository = new DrizzleKnowledgeGraphRepository(db); graph = new KnowledgeGraphService(graphRepository)
    publication = new KnowledgePublicationService(new DrizzleKnowledgePublicationRepository(db), () => {}, true)
    jobs = new DrizzleKnowledgeJobsRepository(db); handler = new BuildKnowledgeIndex(jobs, new DrizzleKnowledgeIndexRepository(db), model)
  }, 30000)
  afterAll(async () => { if (client) await client.end(); if (control) { await control.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await control.end() } })

  test('selects every publishable head, explains exclusions and cascades orphaned strong dependencies', async () => {
    const base = await admin.createBase(actor, { key: 'performance', content: { name: 'Performance', enabledStages: ['video_prompt'] } }, crypto.randomUUID())
    const other = await admin.createBase(actor, { key: 'other', content: { name: 'Other', enabledStages: ['video_prompt'] } }, crypto.randomUUID())
    const entry = async (title: string, { approve = true, baseId = base.id } = {}) => {
      const created = await admin.createEntity(actor, { primaryBaseId: baseId, kind: 'method', content: content(title) }, crypto.randomUUID())
      if (approve) await admin.review(actor, { target: { kind: 'entity', versionId: created.headVersionId }, decision: 'approve', reason: 'Reviewed.' }, crypto.randomUUID())
      return created
    }
    const edge = async (from: string, to: string) => {
      const created = await graph.create(actor, { type: 'requires', fromVersionId: from, toVersionId: to, expectedGraphRevision: (await graphRepository.snapshot()).graphRevision, origin: 'curator_assertion', rationale: 'Curator rule.' }, crypto.randomUUID())
      await admin.review(actor, { target: { kind: 'relation', versionId: created.headVersionId }, decision: 'approve', reason: 'Checked.' }, crypto.randomUUID())
      return created
    }
    const kept = await entry('Kept'), dependency = await entry('Dependency'), empty = await entry('Stage disabled', { baseId: other.id }), dependent = await entry('Depends on disabled')
    // Narrowing the base after approval leaves the entry's projection outside every enabled stage.
    await admin.updateBase(actor, other.id, { expectedRevision: other.revision, content: { name: 'Other', enabledStages: ['storyboard'] } }, crypto.randomUUID())
    await entry('Unreviewed', { approve: false })
    const live = await edge(kept.headVersionId, dependency.headVersionId); await edge(dependent.headVersionId, empty.headVersionId)

    const proposal = await publication.proposal(actor)
    expect(proposal.draft.entityVersionIds).toEqual([kept.headVersionId, dependency.headVersionId].sort())
    expect(proposal.draft.relationVersionIds).toEqual([live.headVersionId])
    expect(proposal.draft.baseVersionIds).toEqual([base.headVersionId])
    expect(proposal.excluded.map(item => [item.title, item.code]).sort()).toEqual([['Depends on disabled', 'strong_relation_missing'], ['Stage disabled', 'stage_not_enabled']])
    expect(proposal.pendingReview).toBe(1); expect(proposal.unresolved).toEqual([]); expect(proposal.serverRuntimeEnabled).toBe(true)
    expect(proposal.upToDate).toBe(false); expect(proposal.changes).toMatchObject({ added: 2, updated: 0, removed: 0, relations: 1 })

    // The proposal is accepted verbatim by the release gate and, once live, reports nothing left to publish.
    const policy = { ...proposal.draft.policy, sourcePolicy: { ...proposal.draft.policy.sourcePolicy, allowLexicalOnlyProduction: true } }
    const release = await publication.create(actor, { ...proposal.draft, policy }, crypto.randomUUID())
    await publication.build(actor, release.id, { expectedRevision: release.revision }, crypto.randomUUID())
    const claim = (await jobs.claim('test-index', ['index'], 60000))!
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const ready = await publication.get(actor, release.id), pointer = await publication.active(actor)
    await publication.activate(actor, ready.id, { buildId: ready.builds[0]!.id, reportHash: ready.builds[0]!.reportHash!, expectedPointerRevision: pointer.revision, reason: 'Publish proposal.' }, crypto.randomUUID())
    const after = await publication.proposal(actor)
    expect(after.upToDate).toBe(true); expect(after.draft.parentId).toBe(ready.id); expect(after.draft.policy).toEqual(policy)
  })
})
