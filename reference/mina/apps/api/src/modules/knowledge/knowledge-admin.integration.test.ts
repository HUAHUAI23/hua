import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { KnowledgeEntityContentSchema } from '@mina/contracts/modules/knowledge'
import { createKnowledgeTables } from '../../test/db/create-knowledge-tables'
import { normalizePostgresUrl } from '../../db/database-url'
import { FakeObjectStorage } from '../../test/doubles/storage/fake-object-storage'
import { PlatformKnowledgeDocumentStore } from './providers/platform-knowledge-document-store'
import { DrizzleKnowledgeContentRepository } from './repositories/drizzle-knowledge-content.repository'
import { KnowledgeGraphService } from './knowledge-graph.service'
import { DrizzleKnowledgeGraphRepository } from './repositories/drizzle-knowledge-graph.repository'
import { KnowledgeAdminService } from './knowledge-admin.service'
import { createKnowledgeAdminRoutes } from './knowledge-admin.routes'
import type { AccountsService } from '../accounts/accounts.service'
import type { AuthActor } from '../accounts/auth-context'
import { HttpError } from '../../lib/http/http-error'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const actor: AuthActor = { userId: 'admin', accountId: 'admin-account', role: 'admin' }
const user: AuthActor = { userId: 'user', accountId: 'user-account', role: 'user' }
const content = (title = 'Observe the gaze') => KnowledgeEntityContentSchema.parse({ title, summary: 'A static visible expression', content: { principle: 'Keep identity stable' },
  applicability: { stages: ['image_prompt', 'video_prompt'] }, provenanceKind: 'inferred', projections: [{ stage: 'video_prompt', slot: 'performance', text: 'Slightly lower the gaze.' }, { stage: 'image_prompt', slot: 'visual', text: 'A lowered gaze in a still image.' }] })
describe.skipIf(!url)('knowledge content management with real PostgreSQL', () => {
  const schema = `knowledge_admin_${crypto.randomUUID().replaceAll('-', '')}`
  let control: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, repository: DrizzleKnowledgeContentRepository, service: KnowledgeAdminService, app: Hono
  let graph: KnowledgeGraphService, graphRepository: DrizzleKnowledgeGraphRepository
  let sessionActor = actor
  const storage = new FakeObjectStorage('test', 'platform')
  beforeAll(async () => {
    control = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} })
    await control.unsafe(`CREATE SCHEMA "${schema}"`)
    const parsed = new URL(normalizePostgresUrl(url!)); parsed.searchParams.set('search_path', `${schema},public`)
    client = postgres(parsed.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await client.unsafe('CREATE TABLE chat_assistant_runs(id text primary key); CREATE TABLE agent_llm_calls(id text primary key, prompt_source text not null);')
    await createKnowledgeTables(client)
    repository = new DrizzleKnowledgeContentRepository(drizzle({ client }))
    graphRepository = new DrizzleKnowledgeGraphRepository(drizzle({ client })); graph = new KnowledgeGraphService(graphRepository)
    service = new KnowledgeAdminService(repository, new PlatformKnowledgeDocumentStore(storage))
    app = new Hono().onError((error, c) => error instanceof HttpError ? c.json({ error: { code: error.code, message: error.fallbackMessage } }, error.status) : c.json({ error: { code: 'INTERNAL', message: error.message } }, 500))
      .route('/admin/knowledge', createKnowledgeAdminRoutes(service, { getActorForSessionToken: async () => sessionActor } as unknown as AccountsService, graph))
  }, 30000)
  afterAll(async () => { if (client) await client.end(); if (control) { await control.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await control.end() } })
  const base = () => service.createBase(actor, { key: `base-${crypto.randomUUID()}`, content: { name: 'Performance', enabledStages: ['image_prompt', 'video_prompt'] } }, 'test-create')

  test('administrator can create, submit, review and read previous exact versions', async () => {
    const library = await base()
    const entity = await service.createEntity(actor, { primaryBaseId: library.id, kind: 'method', content: content() }, 'create')
    expect(entity.reviewState).toBe('draft')
    expect(entity.activeVersionId).toBeNull()
    await service.submitReview(actor, entity.id, { versionId: entity.headVersionId, reason: 'Ready for source check' }, 'submit')
    expect((await service.getEntity(actor, entity.id)).reviewState).toBe('pending')
    await service.review(actor, { target: { kind: 'entity', versionId: entity.headVersionId }, decision: 'approve', reason: 'Checked applicability' }, 'approve')
    expect((await service.getEntity(actor, entity.id)).reviewState).toBe('approved')
    const identical = await service.createEntityVersion(actor, entity.id, { expectedRevision: 1, content: entity.version.content }, 'no-change')
    expect(identical.revision).toBe(1)
    expect(identical.versions).toHaveLength(1)
    const edited = await service.createEntityVersion(actor, entity.id, { expectedRevision: 1, content: content('New instruction') }, 'edit')
    expect(edited.reviewState).toBe('draft')
    expect(edited.revision).toBe(2)
    const old = await service.getEntityVersion(actor, entity.id, entity.headVersionId)
    expect(old.content.title).toBe('Observe the gaze')
    expect(old.reviewState).toBe('approved')
    expect(old.reviews[0]!.reason).toBe('Checked applicability')
    expect((await service.listEntities(actor, { base: library.id, stage: 'image_prompt', q: 'New', reviewState: 'draft' })).total).toBe(1)
    expect((await service.listEntities(actor, { base: library.id, stage: 'storyboard' })).items).toEqual([])
  })
  test('concurrent writers cannot overwrite each other and kind/projections remain valid', async () => {
    const library = await base(), entity = await service.createEntity(actor, { primaryBaseId: library.id, kind: 'method', content: content() }, 'create')
    const results = await Promise.allSettled([
      service.createEntityVersion(actor, entity.id, { expectedRevision: 1, content: content('writer A') }, 'A'),
      service.createEntityVersion(actor, entity.id, { expectedRevision: 1, content: content('writer B') }, 'B'),
    ])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect((results.find(result => result.status === 'rejected') as PromiseRejectedResult).reason.code).toBe('KNOWLEDGE_REVISION_CONFLICT')
    expect((await service.getEntity(actor, entity.id)).versions).toHaveLength(2)
    await expect(service.createEntityVersion(actor, entity.id, { expectedRevision: 2, content: { ...content(), projections: [] } }, 'no-projection')).rejects.toMatchObject({ code: 'KNOWLEDGE_CONDITION_INVALID' })
  })
  test('sources persist actual objects, Unicode evidence and document titles across revisions', async () => {
    const library = await base()
    const original = await service.createDocument(actor, { baseId: library.id, title: 'Original title', text: '🙂看向侧面。\n\n保持身份。', sourceMetadata: { usageNotes: 'Curator supplied notes', author: 'Curator' } }, 'source')
    expect(original.spans[0]!.quote).toBe('🙂看向侧面。')
    const key = await repository.documentObjectKey(original.documentId, original.id)
    expect(key!.startsWith('platform/knowledge/uploads/')).toBe(true)
    expect(new TextDecoder().decode((await service.readDocument(actor, original.documentId, original.id)).body)).toBe(original.text)
    const entity = await service.createEntity(actor, { primaryBaseId: library.id, kind: 'method', content: { ...content(), provenanceKind: 'documented', sources: [{ spanId: original.spans[0]!.id, role: 'support' }] } }, 'sourced')
    await service.review(actor, { target: { kind: 'entity', versionId: entity.headVersionId }, decision: 'approve', reason: 'Original verified' }, 'approve')
    await service.createDocumentVersion(actor, original.documentId, { expectedRevision: 1, title: 'New title', text: 'New source', sourceMetadata: { usageNotes: 'New notes' } }, 'revise-source')
    expect((await service.getDocumentVersion(actor, original.documentId, original.id)).title).toBe('Original title')
    expect((await service.getDocument(actor, original.documentId)).versions.map(version => version.title)).toEqual(['New title', 'Original title'])
    expect((await service.getEntity(actor, entity.id)).version.sources[0]!.documentTitle).toBe('Original title')
    expect((await service.listEntities(actor, { source: original.documentId })).items.map(item => item.id)).toContain(entity.id)
    const unsupported = await service.createEntity(actor, { primaryBaseId: library.id, kind: 'method', content: { ...content(), provenanceKind: 'documented' } }, 'no-source')
    await expect(service.review(actor, { target: { kind: 'entity', versionId: unsupported.headVersionId }, decision: 'approve', reason: 'No source' }, 'bad-approve')).rejects.toMatchObject({ code: 'KNOWLEDGE_SOURCE_SPAN_INVALID' })
  })
  test('archive requires current revision and impact fingerprint, preserves history', async () => {
    const library = await base(), entity = await service.createEntity(actor, { primaryBaseId: library.id, kind: 'method', content: content() }, 'create')
    const impact = await service.entityImpact(actor, entity.id)
    await expect(service.archiveEntity(actor, entity.id, { expectedRevision: 1, reason: 'Outdated', impactHash: '0'.repeat(64) }, 'bad-archive')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    await service.archiveEntity(actor, entity.id, { expectedRevision: 1, reason: 'Outdated', impactHash: impact.fingerprint }, 'archive')
    expect((await service.listEntities(actor, { base: library.id })).items).toEqual([])
    expect((await service.getEntityVersion(actor, entity.id, entity.headVersionId)).content.title).toBe(content().title)
    expect((await service.listEntities(actor, { base: library.id, archive: 'archived' })).total).toBe(1)
    const baseImpact = await service.baseImpact(actor, library.id)
    await service.archiveBase(actor, library.id, { expectedRevision: 1, reason: 'Retired', impactHash: baseImpact.fingerprint }, 'archive-base')
    await expect(service.createEntity(actor, { primaryBaseId: library.id, kind: 'method', content: content() }, 'create-after-archive')).rejects.toMatchObject({ code: 'KNOWLEDGE_REFERENCE_PROTECTED' })
  })
  test('every management route authorizes before parsing or disclosing existence', async () => {
    sessionActor = user
    const paths = ['/model-profiles', '/model-profiles/nope', '/model-profiles/nope/versions', '/model-profiles/nope/revoke', '/graph', '/relations', '/relations/validate', '/relations/rebase-preview', '/relations/nope', '/relations/nope/versions', '/relations/nope/versions/nope', '/relations/nope/impact', '/relations/nope/archive', '/graph-views', '/graph-views/nope', '/overview', '/bases', '/bases/nope', '/bases/nope/impact', '/bases/nope/archive', '/entities', '/entities/merge-preview', '/entities/merge', '/entities/nope', '/entities/nope/versions', '/entities/nope/versions/nope', '/entities/nope/impact', '/entities/nope/archive', '/entities/nope/submit-review', '/reviews', '/reviews/batch', '/documents', '/documents/nope', '/documents/nope/versions', '/documents/nope/versions/nope', '/documents/nope/versions/nope/download']
    for (const path of paths) for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      const response = await app.request(`/admin/knowledge${path}`, { method, headers: { Authorization: 'Bearer user', 'Content-Type': 'application/json' }, ...(method === 'GET' ? {} : { body: '{not json' }) })
      expect(response.status).toBe(403)
    }
    expect((await app.request('/admin/knowledge/overview')).status).toBe(401)
    expect(() => service.listEntities(user, {})).toThrow('Administrator privileges')
    sessionActor = actor
    const response = await app.request('/admin/knowledge/bases', { method: 'POST', headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'http-test', content: { name: 'HTTP base', enabledStages: ['storyboard'] } }) })
    expect(response.status).toBe(201)
    expect(response.headers.get('Cache-Control')).toContain('no-store')
    const malformed = await app.request('/admin/knowledge/bases', { method: 'POST', headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' }, body: '{not JSON' })
    expect(malformed.status).toBe(400)
    const excessive = await app.request('/admin/knowledge/bases', { method: 'POST', headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'a'.repeat(1_000_001) }) })
    expect(excessive.status).toBe(413)
  })
  const graphNodes = async () => {
    const library = await base()
    const a = await service.createEntity(actor, { primaryBaseId: library.id, kind: 'method', content: content('A') }, 'A')
    const b = await service.createEntity(actor, { primaryBaseId: library.id, kind: 'method', content: content('B') }, 'B')
    const c = await service.createEntity(actor, { primaryBaseId: library.id, kind: 'method', content: content('C') }, 'C')
    return { a, b, c, library }
  }
  const edge = async (from: string, to: string, type = 'requires', condition: unknown = null) => graph.create(actor, { type, fromVersionId: from, toVersionId: to, expectedGraphRevision: (await graphRepository.snapshot()).graphRevision, origin: 'curator_assertion', rationale: 'Explicit curator rule', condition }, 'edge')

  test('graph keeps parallel semantic edges and rejects normalized duplicate conflicts', async () => {
    const { a, b } = await graphNodes()
    await edge(a.headVersionId, b.headVersionId)
    await edge(a.headVersionId, b.headVersionId, 'recommends')
    const sync = { field: 'speech.mode', op: 'eq', value: 'synchronous' }
    const conflict = await edge(a.headVersionId, b.headVersionId, 'conflicts_with', sync)
    expect(conflict.fromEntityId < conflict.toEntityId).toBe(true)
    await edge(a.headVersionId, b.headVersionId, 'conflicts_with', { field: 'speech.mode', op: 'eq', value: 'voiceover' })
    await expect(edge(b.headVersionId, a.headVersionId, 'conflicts_with', sync)).rejects.toMatchObject({ code: 'KNOWLEDGE_RELATION_DUPLICATE' })
    const list = await graph.list(actor, { entity: a.id })
    expect(list.total).toBe(4)
    const view = await graph.graph(actor, { rootIds: [a.id], maxNodes: 2, maxEdges: 10 })
    expect(view.edges).toHaveLength(4)
    expect(view.edges.every(item => !('evidence' in item) && !('version' in item))).toBe(true)
  })
  test('full graph rejects hidden cycles and serializes opposing concurrent writes', async () => {
    const { a, b, c } = await graphNodes()
    await edge(a.headVersionId, b.headVersionId); await edge(b.headVersionId, c.headVersionId)
    const clipped = await graph.graph(actor, { rootIds: [a.id], maxNodes: 1, maxEdges: 1, depth: 2 })
    expect(clipped.nodes).toHaveLength(1); expect(clipped.edges).toHaveLength(0); expect(clipped.truncatedNodes).toBe(2)
    const invalid = await graph.validate(actor, { type: 'requires', fromVersionId: c.headVersionId, toVersionId: a.headVersionId, expectedGraphRevision: 0, origin: 'curator_assertion', rationale: 'Cycle' })
    expect(invalid.valid).toBe(false); expect(invalid.issues.find(issue => issue.code === 'cycle')?.path).toHaveLength(4)
    await expect(edge(c.headVersionId, a.headVersionId)).rejects.toMatchObject({ code: 'KNOWLEDGE_RELATION_CYCLE' })
    const pair = await graphNodes(), revision = (await graphRepository.snapshot()).graphRevision
    const write = (from: string, to: string) => graph.create(actor, { type: 'requires', fromVersionId: from, toVersionId: to, expectedGraphRevision: revision, origin: 'curator_assertion', rationale: 'Concurrent edge' }, 'concurrent')
    const results = await Promise.allSettled([write(pair.a.headVersionId, pair.b.headVersionId), write(pair.b.headVersionId, pair.a.headVersionId)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect((results.find(result => result.status === 'rejected') as PromiseRejectedResult).reason.code).toBe('KNOWLEDGE_REVISION_CONFLICT')
  })
  test('endpoint updates require explicit rebase and do not inherit relation approval', async () => {
    const { a, b } = await graphNodes(), relation = await edge(a.headVersionId, b.headVersionId)
    await service.review(actor, { target: { kind: 'relation', versionId: relation.headVersionId }, decision: 'approve', reason: 'Checked graph' }, 'approve-edge')
    const changed = await service.createEntityVersion(actor, b.id, { expectedRevision: 1, content: content('B revised') }, 'change-endpoint')
    expect((await graph.get(actor, relation.id)).endpointStale).toBe(true)
    expect((await graph.list(actor, { entity: a.id, stale: 'stale' })).total).toBe(1)
    await expect(service.review(actor, { target: { kind: 'relation', versionId: relation.headVersionId }, decision: 'approve', reason: 'Old endpoints' }, 'stale-review')).rejects.toMatchObject({ code: 'KNOWLEDGE_RELATION_INVALID' })
    const preview = await graph.rebase(actor, { relationId: relation.id }); expect(preview.validation.valid).toBe(true)
    const updated = await graph.update(actor, relation.id, preview.proposed, 'rebase')
    expect(updated.version.content.toVersionId).toBe(changed.headVersionId); expect(updated.version.reviewState).toBe('draft'); expect(updated.endpointStale).toBe(false)
    expect((await graph.version(actor, relation.id, relation.headVersionId)).reviewState).toBe('approved')
    const revision = (await graphRepository.snapshot()).graphRevision
    const same = await graph.update(actor, relation.id, { ...updated.version.content, expectedRevision: updated.revision, expectedGraphRevision: revision }, 'unchanged-edge')
    expect(same.revision).toBe(updated.revision); expect((await graphRepository.snapshot()).graphRevision).toBe(revision)
    const impact = await graph.impact(actor, relation.id)
    await graph.archive(actor, relation.id, { expectedRevision: same.revision, expectedGraphRevision: revision, impactHash: impact.fingerprint, reason: 'Retired relation' }, 'archive-edge')
    expect((await graph.list(actor, { entity: a.id })).total).toBe(0)
    expect((await graph.version(actor, relation.id, relation.headVersionId)).content.toVersionId).toBe(b.headVersionId)
  })
  test('saved layouts are private to each administrator and never change semantic revisions', async () => {
    const { a } = await graphNodes(), revision = (await graphRepository.snapshot()).graphRevision
    const input = { name: 'My view', filter: { rootIds: [a.id] }, pinnedPositions: { [a.id]: { x: 20, y: 50 } }, collapsedIds: [], viewport: { x: 0, y: 0, zoom: 1 } }
    const view = await graph.createView(actor, input, 'layout')
    const duplicate = await graph.createView(actor, { ...input, name: 'Another view' }, 'layout-2')
    await expect(graph.updateView(actor, duplicate.id, { ...input, expectedRevision: 1 }, 'rename-duplicate')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    expect((await graph.listViews(actor)).find(item => item.id === duplicate.id)?.revision).toBe(1)
    await graph.deleteView(actor, duplicate.id, { expectedRevision: 1 })
    const other: AuthActor = { ...actor, userId: 'another-admin' }
    expect(await graph.listViews(other)).toEqual([])
    await expect(graph.updateView(other, view.id, { ...input, expectedRevision: 1 }, 'steal-layout')).rejects.toMatchObject({ code: 'KNOWLEDGE_NOT_FOUND' })
    const changed = await graph.updateView(actor, view.id, { ...input, expectedRevision: 1, viewport: { x: 80, y: -20, zoom: 2 } }, 'move')
    expect(changed.revision).toBe(2)
    await expect(graph.updateView(actor, view.id, { ...input, expectedRevision: 1 }, 'stale-layout')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    await graph.deleteView(actor, view.id, { expectedRevision: 2 })
    expect(await graph.listViews(actor)).toEqual([]); expect((await graphRepository.snapshot()).graphRevision).toBe(revision)
  })

  test('release graph reads manifest versions after working edits and archival', async () => {
    const { a, b, library } = await graphNodes(), relation = await edge(a.headVersionId, b.headVersionId)
    const hash = 'f'.repeat(64)
    // Freeze a manifest directly: publication/build validation belongs to M4.
    await client`INSERT INTO knowledge_policy_versions(id,version,routing_json,ranking_json,budgets_json,source_policy_json,evaluator_version,config_hash) VALUES ('graph-policy',1,'{}','{}','{}','{}',1,${hash})`
    await client`INSERT INTO knowledge_releases(id,sequence,manifest_hash,policy_version_id,created_by) VALUES ('graph-release',1,${hash},'graph-policy','admin')`
    await client.begin(async tx => {
      await tx`INSERT INTO knowledge_release_bases(release_id,base_id,base_version_id) VALUES ('graph-release',${library.id},${library.headVersionId})`
      await tx`INSERT INTO knowledge_release_entities(release_id,entity_id,entity_version_id) VALUES ('graph-release',${a.id},${a.headVersionId}),('graph-release',${b.id},${b.headVersionId})`
      await tx`INSERT INTO knowledge_release_relations(release_id,relation_id,relation_version_id) VALUES ('graph-release',${relation.id},${relation.headVersionId})`
      await tx`UPDATE knowledge_releases SET status='building' WHERE id='graph-release'`
    })
    const original = await graph.graph(actor, { rootIds: [a.id], viewKind: 'release', releaseId: 'graph-release' })
    await service.createEntityVersion(actor, a.id, { expectedRevision: a.revision, content: content('New working title') }, 'edit-released-node')
    await service.updateBase(actor, library.id, { expectedRevision: library.revision, content: { ...library.content, name: 'New working base' } }, 'edit-released-base')
    const preview = await graph.rebase(actor, { relationId: relation.id })
    const updated = await graph.update(actor, relation.id, preview.proposed, 'update-released-edge')
    const impact = await graph.impact(actor, relation.id)
    await graph.archive(actor, relation.id, { expectedRevision: updated.revision, expectedGraphRevision: updated.graphRevision, impactHash: impact.fingerprint, reason: 'Archive working relation' }, 'archive-released-edge')
    const historical = await graph.graph(actor, { rootIds: [a.id], viewKind: 'release', releaseId: 'graph-release' })
    expect(historical.nodes).toEqual(original.nodes)
    expect(historical.edges[0]?.versionId).toBe(relation.headVersionId)
    expect(historical.edges[0]?.endpointStale).toBe(false)
    expect(historical.edges[0]?.fromTitle).toBe('A')
    expect((await graph.graph(actor, { rootIds: [a.id] })).edges).toHaveLength(0)
    await expect(graph.graph(actor, { rootIds: [a.id], viewKind: 'release', releaseId: 'missing' })).rejects.toMatchObject({ code: 'KNOWLEDGE_NOT_FOUND' })
  })

  test('entity merge requires every edge decision, retains parallel conditions and frozen references, and is idempotent', async () => {
    const { a, b, c, library } = await graphNodes()
    const ab = await edge(a.headVersionId, b.headVersionId), ac = await edge(a.headVersionId, c.headVersionId), bc = await edge(b.headVersionId, c.headVersionId)
    const condition = { field: 'speech.mode', op: 'eq', value: 'synchronous' } as const
    const conditional = await edge(b.headVersionId, c.headVersionId, 'requires', condition)
    await service.review(actor, { target: { kind: 'entity', versionId: b.headVersionId }, decision: 'approve', reason: 'Before merge' }, 'approve-merge-source')
    const hash = 'e'.repeat(64)
    await client`INSERT INTO knowledge_policy_versions(id,version,routing_json,ranking_json,budgets_json,source_policy_json,evaluator_version,config_hash) VALUES ('merge-policy',2,'{}','{}','{}','{}',1,${hash})`
    await client`INSERT INTO knowledge_releases(id,sequence,manifest_hash,policy_version_id,created_by) VALUES ('merge-release',2,${hash},'merge-policy','admin')`
    await client`INSERT INTO knowledge_release_entities(release_id,entity_id,entity_version_id) VALUES ('merge-release',${b.id},${b.headVersionId}),('merge-release',${c.id},${c.headVersionId})`
    await client`INSERT INTO knowledge_release_relations(release_id,relation_id,relation_version_id) VALUES ('merge-release',${bc.id},${bc.headVersionId})`
    await client`INSERT INTO knowledge_evaluation_cases(id) VALUES ('merge-case')`
    await client`INSERT INTO knowledge_evaluation_case_versions(id,case_id,version,content_hash,title,input_facts,expected_include,expected_exclude,invariants,tags) VALUES ('merge-case-v1','merge-case',1,${hash},'Merged identity expectation','{}',${[b.id]},'{}','{}','{}')`
    await client`UPDATE knowledge_evaluation_cases SET head_version_id='merge-case-v1' WHERE id='merge-case'`
    const request = { operationKey: crypto.randomUUID(), target: { id: a.id, expectedRevision: a.revision }, sources: [{ id: b.id, expectedRevision: b.revision }], content: { ...a.version.content, title: 'A and B consolidated', extractorConfidence: 0.95 }, reason: 'Reviewed overlapping rules' }
    const beforeRevision = (await graphRepository.snapshot()).graphRevision
    const initial = await service.mergePreview(actor, request)
    expect(initial.canApply).toBe(false); expect(initial.blockers).toHaveLength(4)
    expect(initial.graphIssues.map(issue => issue.code)).toContain('self_loop'); expect(initial.graphIssues.map(issue => issue.code)).toContain('duplicate')
    expect(initial.releaseIds).toEqual(['merge-release']); expect(initial.evaluationCaseIds).toEqual(['merge-case'])
    expect((await graphRepository.snapshot()).graphRevision).toBe(beforeRevision)
    expect((await service.getEntity(actor, a.id)).versions).toHaveLength(1)
    const choices = initial.relations.map(item => ({ id: item.id, expectedRevision: item.revision, action: [ab.id, bc.id].includes(item.id) ? 'archive' : 'migrate' }))
    const ready = await service.mergePreview(actor, { ...request, relations: choices })
    expect(ready.canApply).toBe(true); expect(ready.proposed.aliases).toEqual(['A', 'B']); expect(ready.proposed.extractorConfidence).toBeNull()
    const results = await Promise.all([service.merge(actor, { request: ready.request, fingerprint: ready.fingerprint }, 'merge-one'), service.merge(actor, { request: ready.request, fingerprint: ready.fingerprint }, 'merge-two')])
    expect(results[0]).toEqual(results[1]); expect((await graphRepository.snapshot()).graphRevision).toBe(beforeRevision + 1)
    expect((await service.getEntity(actor, a.id)).version).toMatchObject({ id: ready.proposedVersionId, version: 2, reviewState: 'draft' })
    expect((await service.getEntity(actor, b.id))).toMatchObject({ mergedIntoId: a.id, headVersionId: b.headVersionId, revision: 2 })
    expect((await service.getEntity(actor, b.id)).archivedAt).not.toBeNull()
    expect((await service.getEntityVersion(actor, b.id, b.headVersionId)).reviewState).toBe('approved')
    expect((await client`SELECT entity_version_id FROM knowledge_release_entities WHERE release_id='merge-release' AND entity_id=${b.id}`)[0]!.entity_version_id).toBe(b.headVersionId)
    expect((await client`SELECT relation_version_id FROM knowledge_release_relations WHERE release_id='merge-release'`)[0]!.relation_version_id).toBe(bc.headVersionId)
    expect((await client`SELECT expected_include FROM knowledge_evaluation_case_versions WHERE id='merge-case-v1'`)[0]!.expected_include).toEqual([b.id])
    expect((await graph.get(actor, ac.id)).revision).toBe(2); expect((await graph.get(actor, ac.id)).endpointStale).toBe(false)
    expect((await graph.get(actor, conditional.id)).archivedAt).not.toBeNull()
    const replacement = ready.relations.find(item => item.id === conditional.id)!.after!
    expect((await graph.get(actor, replacement.id)).version.content.condition).toEqual(condition)
    const lineage = await graph.get(actor, ready.lineage[0]!.id)
    expect(lineage.endpointStale).toBe(false); expect(lineage.version.content.toVersionId).toBe(b.headVersionId)
    await service.review(actor, { target: { kind: 'relation', versionId: lineage.headVersionId }, decision: 'approve', reason: 'Historical identity lineage' }, 'approve-lineage')
    await service.createEntityVersion(actor, a.id, { expectedRevision: 2, content: content('Later retained version') }, 'later-edit')
    expect((await graph.get(actor, lineage.id)).endpointStale).toBe(false)
    expect((await graph.list(actor, { entity: b.id, type: 'supersedes', stale: 'current' })).items.map(item => item.id)).toContain(lineage.id)
    await expect(service.merge(actor, { request: { ...ready.request, reason: 'Changed body for same key' }, fingerprint: ready.fingerprint }, 'reuse')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    expect(library.id).toBe(a.primaryBaseId)
  })
  test('merging endpoints detects a new complete dependency cycle and rejects stale previews without partial writes', async () => {
    const { a, b, c } = await graphNodes(), ac = await edge(a.headVersionId, c.headVersionId), cb = await edge(c.headVersionId, b.headVersionId)
    const request = { operationKey: crypto.randomUUID(), target: { id: a.id, expectedRevision: 1 }, sources: [{ id: b.id, expectedRevision: 1 }], content: a.version.content, reason: 'Merge cycle fixture', relations: [ac, cb].map(item => ({ id: item.id, expectedRevision: 1, action: 'migrate' })) }
    const cycle = await service.mergePreview(actor, request)
    expect(cycle.graphIssues.some(issue => issue.code === 'cycle' && issue.path?.includes(c.id))).toBe(true)
    await expect(service.merge(actor, { request: cycle.request, fingerprint: cycle.fingerprint }, 'cycle')).rejects.toMatchObject({ code: 'KNOWLEDGE_RELATION_INVALID' })
    expect((await service.getEntity(actor, b.id)).archivedAt).toBeNull()
    const ready = await service.mergePreview(actor, { ...request, relations: request.relations.map(item => ({ ...item, action: item.id === cb.id ? 'archive' : 'migrate' })) })
    expect(ready.canApply).toBe(true)
    await service.createEntityVersion(actor, c.id, { expectedRevision: 1, content: content('Changed external endpoint') }, 'change-neighbor')
    await expect(service.merge(actor, { request: ready.request, fingerprint: ready.fingerprint }, 'stale-graph')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    expect((await service.getEntity(actor, a.id)).versions).toHaveLength(1)
    const fresh = await service.mergePreview(actor, ready.request)
    expect(fresh.relations.find(item => item.id === ac.id)!.after!.toVersionId).not.toBe(c.headVersionId)
    await service.merge(actor, { request: fresh.request, fingerprint: fresh.fingerprint }, 'fresh-graph')
  })

})
