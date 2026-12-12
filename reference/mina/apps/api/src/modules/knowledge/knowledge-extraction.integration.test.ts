import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { Hono } from 'hono'
import { KnowledgeEntityContentSchema, KnowledgeImportDetailSchema } from '@mina/contracts/modules/knowledge'
import { normalizePostgresUrl } from '../../db/database-url'
import { createKnowledgeTables } from '../../test/db/create-knowledge-tables'
import { AesGcmSecretBox } from '../../lib/crypto/secret-box'
import { ModelProviderQueue } from '../../lib/ai/provider-queue'
import { HttpError } from '../../lib/http/http-error'
import { FakeObjectStorage } from '../../test/doubles/storage/fake-object-storage'
import type { AuthActor } from '../accounts/auth-context'
import type { AccountsService } from '../accounts/accounts.service'
import type { CredentialHttpTransport, SafeCredentialRequest } from '../ai-credentials/credential-http-transport'
import { DrizzleKnowledgeContentRepository } from './repositories/drizzle-knowledge-content.repository'
import { DrizzleKnowledgeJobsRepository, enqueueKnowledgeJob } from './repositories/drizzle-knowledge-jobs.repository'
import { DrizzleKnowledgeExtractionRepository } from './repositories/drizzle-knowledge-extraction.repository'
import { DrizzleKnowledgeCandidatesRepository } from './repositories/drizzle-knowledge-candidates.repository'
import { DrizzleKnowledgePlatformCallsRepository } from './repositories/drizzle-knowledge-platform-calls.repository'
import { DrizzleKnowledgeModelProfilesRepository } from './repositories/drizzle-knowledge-model-profiles.repository'
import { KnowledgeExtractionInputSchema, type KnowledgeExtractionInput } from './repositories/knowledge-extraction.repository'
import { PlatformKnowledgeDocumentStore } from './providers/platform-knowledge-document-store'
import { PlatformKnowledgeModel } from './providers/platform-knowledge-model'
import { KnowledgeAdminService } from './knowledge-admin.service'
import { KnowledgeExtractionService } from './knowledge-extraction.service'
import { KnowledgeModelProfilesService } from './knowledge-model-profiles.service'
import { createKnowledgeAdminRoutes } from './knowledge-admin.routes'
import { ExtractKnowledgeSource } from './workers/extract-knowledge-source'
import { KNOWLEDGE_EXTRACTION_SYSTEM, KNOWLEDGE_EXTRACTION_SYSTEM_V1, extractionPrompt, planKnowledgeExtraction } from './domain/extraction-plan'
import { contentFingerprint, textHash } from './domain/content-fingerprint'
import { knowledgeConceptReference } from './repositories/knowledge-concept-reference'
import { DrizzleKnowledgeGraphRepository } from './repositories/drizzle-knowledge-graph.repository'
import { KnowledgeGraphService } from './knowledge-graph.service'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const actor: AuthActor = { userId: 'admin', accountId: 'admin-account', role: 'admin' }
const config = { purpose: 'extraction', provider: 'openai-compatible', model: 'fixture-model', baseUrl: 'https://models.example.com/v1', apiKey: 'test-only-secret', parameters: { inputUsdPerMillion: 1, outputUsdPerMillion: 2, maxInputTokens: 16000 } }
const envelope = (spanId: string, quote: string) => ({
  entities: [0, 1].map(i => ({ kind: 'entity', key: `e${i}`, entityKind: 'rule', content: KnowledgeEntityContentSchema.parse({ title: 'Same title', content: { principle: 'Preserve the source exception.' }, applicability: { stages: ['video_prompt'] }, provenanceKind: 'documented', projections: [{ stage: 'video_prompt', slot: 'performance', text: 'Preserve the specified exception.' }] }), evidence: [{ spanId, quote }] })),
  relations: [{ kind: 'relation', key: 'r0', relationType: 'requires', fromKey: 'e0', toKey: 'e1', origin: 'documented', rationale: 'Supported by the given source.', evidence: [{ spanId, quote }] }],
  missingSections: ['Chapter 3 was not supplied'], observations: [{ kind: 'model_experience', text: 'The source includes one model example.', spanIds: [spanId, 'invented-observation-span'] }],
})
describe.skipIf(!url)('knowledge extraction with PostgreSQL, SDK and durable candidate checkpoints', () => {
  const schema = `knowledge_extract_${crypto.randomUUID().replaceAll('-', '')}`
  const box = new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(7)]]) })
  let control: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, admin: KnowledgeAdminService, jobs: DrizzleKnowledgeJobsRepository, repository: DrizzleKnowledgeExtractionRepository, service: KnowledgeExtractionService, profileService: KnowledgeModelProfilesService, model: PlatformKnowledgeModel, handler: ExtractKnowledgeSource, app: Hono
  let requests: SafeCredentialRequest[], respond: (request: SafeCredentialRequest) => string, graph: KnowledgeGraphService
  const transport: CredentialHttpTransport = { async request(input) { requests.push(input); return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ id: `fixture-${requests.length}`, object: 'chat.completion', created: 1, model: 'fixture-model', choices: [{ index: 0, message: { role: 'assistant', content: respond(input) }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 } })) } } }
  const fixture = async (text = 'Keep the smile closed. Exception: speech is allowed in the final 0.4 seconds.') => {
    const base = await admin.createBase(actor, { key: `source-${crypto.randomUUID()}`, content: { name: 'Manual', enabledStages: ['video_prompt'] } }, 'base')
    const document = await admin.createDocument(actor, { baseId: base.id, title: 'Partial handbook', text, sourceMetadata: { usageNotes: 'Fixture source', language: 'en', missingSections: ['Chapter 3 was not supplied'] } }, 'document')
    const profile = await profileService.create(actor, config, 'profile')
    return { base, document, profile, input: { documentVersionId: document.id, profileVersionId: profile.headVersionId, expectedLatestBatch: 0 } }
  }
  const startHttp = (value: unknown, token = 'admin') => app.request('/admin/knowledge/imports', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(value) })
  beforeAll(async () => {
    control = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} }); await control.unsafe(`CREATE SCHEMA "${schema}"`)
    const parsed = new URL(normalizePostgresUrl(url!)); parsed.searchParams.set('search_path', `${schema},public`)
    client = postgres(parsed.toString(), { max: 8, prepare: false, onnotice: () => {} })
    await client.unsafe('CREATE TABLE chat_assistant_runs(id text primary key); CREATE TABLE agent_llm_calls(id text primary key, prompt_source text not null);'); await createKnowledgeTables(client)
    const db = drizzle({ client }), profiles = new DrizzleKnowledgeModelProfilesRepository(db), calls = new DrizzleKnowledgePlatformCallsRepository(db)
    graph = new KnowledgeGraphService(new DrizzleKnowledgeGraphRepository(db))
    admin = new KnowledgeAdminService(new DrizzleKnowledgeContentRepository(db), new PlatformKnowledgeDocumentStore(new FakeObjectStorage('test', 'platform')))
    jobs = new DrizzleKnowledgeJobsRepository(db); repository = new DrizzleKnowledgeExtractionRepository(db); service = new KnowledgeExtractionService(repository, new DrizzleKnowledgeCandidatesRepository(db)); profileService = new KnowledgeModelProfilesService(profiles, box, async () => {})
    model = new PlatformKnowledgeModel(profiles, calls, box, { async assertOutboundAllowed() {} }, transport, new ModelProviderQueue(4), new ModelProviderQueue(2), { dailyUsd: 25, jobUsd: 5 }); handler = new ExtractKnowledgeSource(jobs, repository, model)
    const accounts = { getActorForSessionToken: async (token: string) => ({ ...actor, role: token === 'admin' ? 'admin' : 'user' }) } as unknown as AccountsService
    app = new Hono().onError((error, c) => error instanceof HttpError ? c.json({ error: { code: error.code } }, error.status) : c.json({ error: { code: 'INTERNAL', message: error.message } }, 500)).route('/admin/knowledge', createKnowledgeAdminRoutes(admin, accounts, undefined, profileService, undefined, service))
  }, 30000)
  beforeEach(async () => {
    await client`TRUNCATE knowledge_jobs CASCADE`; requests = []
    respond = request => { const prompt = JSON.parse(JSON.parse(request.body as string).messages[1].content), span = prompt.OWNED[0]; return JSON.stringify(envelope(span.id, span.quote)) }
  })
  afterAll(async () => { if (client) await client.end(); if (control) { await control.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await control.end() } })

  test('extraction preview uses the exact source and profile without queueing or supplier calls', async () => {
    const { input, profile } = await fixture(Array.from({ length: 43 }, (_, index) => `Paragraph ${index}: preserve this original statement.`).join('\n\n'))
    const query = new URLSearchParams({ documentVersionId: input.documentVersionId, profileVersionId: input.profileVersionId })
    expect((await app.request(`/admin/knowledge/imports/preview?${query}`, { headers: { Authorization: 'Bearer user' } })).status).toBe(403)
    const response = await app.request(`/admin/knowledge/imports/preview?${query}`, { headers: { Authorization: 'Bearer admin' } })
    expect(response.status).toBe(200)
    const preview = await response.json() as { request: typeof input; windowCount: number; maxCostUsd: number; model: string }
    expect(preview.request).toMatchObject(input); expect(preview.windowCount).toBeGreaterThan(1); expect(preview.maxCostUsd).toBe(preview.windowCount * profile.version.parameters.maxCallUsd)
    expect(await client`SELECT id FROM knowledge_jobs`).toHaveLength(0); expect(requests).toHaveLength(0)
    const record = await service.start(actor, preview.request, 'start-preview'), items = await jobs.items(record.jobId)
    expect(items).toHaveLength(preview.windowCount)
    expect((await service.preview(actor, { documentVersionId: input.documentVersionId, profileVersionId: input.profileVersionId })).request.expectedLatestBatch).toBe(1)
  })
  test('source passage filtering precedes pagination and remains pinned to the import version after source edits', async () => {
    const { input, document } = await fixture('First immutable observation.\n\nSecond independent observation.')
    const record = await service.start(actor, input, 'passage-filter')
    respond = () => JSON.stringify({ entities: document.spans.flatMap((span, i) => Array.from({ length: i === 0 ? 27 : 1 }, (_, j) => ({ ...envelope(span.id, span.quote).entities[0]!, key: `span-${i}-${j}`, content: { ...envelope(span.id, span.quote).entities[0]!.content, title: `Passage ${i} candidate ${j}` } }))), relations: [], missingSections: [], observations: [] })
    const claim = (await jobs.claim('passage-filter', ['extract'], 60000))!
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const page1 = await service.candidates(actor, record.id, { sourceSpanId: document.spans[0]!.id, pageSize: 25 }), page2 = await service.candidates(actor, record.id, { sourceSpanId: document.spans[0]!.id, pageSize: 25, page: 2 })
    expect(page1.total).toBe(27); expect(page1.items).toHaveLength(25); expect(page2.items).toHaveLength(2)
    expect(new Set([...page1.items, ...page2.items].map(item => item.id)).size).toBe(27)
    const filtered = await service.candidates(actor, record.id, { sourceSpanId: document.spans[1]!.id, q: 'Passage 1', kind: 'entity', decision: 'pending' })
    expect(filtered.total).toBe(1); expect(filtered.items[0]!.sourceSpanIds).toEqual([document.spans[1]!.id])
    const next = await admin.createDocumentVersion(actor, document.documentId, { title: 'New source head', text: 'Unrelated later material.', sourceMetadata: document.sourceMetadata, expectedRevision: 1 }, 'new-head')
    expect((await service.candidates(actor, record.id, { sourceSpanId: next.spans[0]!.id })).total).toBe(0)
    expect((await service.candidates(actor, record.id, { sourceSpanId: document.spans[1]!.id })).total).toBe(1)
    const response = await app.request(`/admin/knowledge/imports/${record.id}/candidates?sourceSpanId=${document.spans[1]!.id}`, { headers: { Authorization: 'Bearer user' } })
    expect(response.status).toBe(403)
  })
  test('catalog extraction pins selected concepts, resolves exact IDs across windows and preserves blocked fabricated endpoints', async () => {
    const { input, base } = await fixture(Array.from({ length: 43 }, (_, i) => `Paragraph ${i}: retain the facial expression and its exception.`).join('\n\n'))
    const content = KnowledgeEntityContentSchema.parse({ title: 'Facial expression', aliases: ['Expression'], summary: 'Original controlled scope', content: { principle: 'A taxonomy concept' }, applicability: { stages: ['video_prompt'] }, provenanceKind: 'inferred', projections: [] })
    const concept = await admin.createEntity(actor, { primaryBaseId: base.id, kind: 'concept', content }, 'concept')
    const decoy = await admin.createEntity(actor, { primaryBaseId: base.id, kind: 'concept', content: { ...content, summary: 'Unselected same-title concept' } }, 'decoy')
    const concepts = [{ entityId: concept.id, versionId: concept.headVersionId, expectedRevision: concept.revision }]
    const preview = await service.preview(actor, { documentVersionId: input.documentVersionId, profileVersionId: input.profileVersionId, concepts })
    expect(preview.catalog).toHaveLength(1); expect(preview.catalog[0]).toMatchObject({ entityId: concept.id, versionId: concept.headVersionId, summary: content.summary, base: { id: base.id, versionId: base.headVersionId } })
    const record = await service.start(actor, preview.request, 'catalog-start'), reference = knowledgeConceptReference(record.id, concept.headVersionId)
    expect(record.catalog).toEqual(preview.catalog)
    expect(await client`SELECT id FROM knowledge_import_candidates WHERE import_id=${record.id}`).toHaveLength(0)
    await admin.createEntityVersion(actor, concept.id, { expectedRevision: 1, content: { ...content, summary: 'Later unrelated scope' } }, 'changed-after-start')
    respond = request => {
      const prompt = JSON.parse(JSON.parse(request.body as string).messages[1].content), span = prompt.OWNED[0], key = prompt.CATALOG[0].key, response = envelope(span.id, span.quote)
      expect(prompt.CATALOG).toEqual(preview.catalog)
      expect(JSON.stringify(prompt)).not.toContain(decoy.headVersionId)
      return JSON.stringify({ ...response, relations: [
        ...response.relations,
        { ...response.relations[0], key: 'classification', relationType: 'classified_as', toKey: key },
        { ...response.relations[0], key: 'invented', relationType: 'classified_as', toKey: 'catalog:unselected' },
        { ...response.relations[0], key: 'guessed', relationType: 'classified_as', toKey: reference.temporaryKey },
      ] })
    }
    const claim = (await jobs.claim('catalog-worker', ['extract'], 60000))!
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const list = await service.candidates(actor, record.id, { pageSize: 100 }), refs = list.items.filter(item => item.reference)
    expect(refs).toHaveLength(1); expect(refs[0]).toMatchObject({ decision: 'accepted', materializedEntityId: concept.id, materializedEntityVersionId: concept.headVersionId, reference: { purpose: 'extraction_catalog' } })
    expect(refs[0]!.proposal).toMatchObject({ content: { summary: content.summary } })
    const classifications = list.items.filter(item => item.proposal?.kind === 'relation' && item.proposal.toKey === reference.temporaryKey && !item.issues.length)
    expect(classifications).toHaveLength(preview.windowCount)
    expect(classifications.every(item => item.decision === 'pending')).toBe(true)
    const guessed = list.items.find(item => (item.raw as { key?: string }).key === 'guessed')!
    expect(guessed.issues.map(issue => issue.code)).toContain('MISSING_ENDPOINT')
    // Even spelling the real local key later cannot silently certify a fabricated model reference.
    await expect(service.acceptCandidate(actor, record.id, guessed.id, { expectedRevision: 1, expectedGraphRevision: 0 }, 'blocked')).rejects.toMatchObject({ code: 'KNOWLEDGE_CONDITION_INVALID' })
    expect(await client`SELECT id FROM knowledge_entities WHERE primary_base_id=${base.id}`).toHaveLength(2)
    expect(await client`SELECT id FROM knowledge_relations WHERE to_entity_id=${concept.id}`).toHaveLength(0)
    expect((await service.start(actor, preview.request, 'retry-after-change')).id).toBe(record.id)
    expect((await service.detail(actor, record.id)).catalog).toEqual(preview.catalog)
    expect(requests).toHaveLength(preview.windowCount)
  })
  test('catalog preview validates selection, cost and concurrent concept or base edits before any task is queued', async () => {
    const { input, base } = await fixture(), content = KnowledgeEntityContentSchema.parse({ title: 'Controlled concept', content: { principle: '' }, applicability: { stages: ['video_prompt'] }, provenanceKind: 'inferred', projections: [] })
    const concept = await admin.createEntity(actor, { primaryBaseId: base.id, kind: 'concept', content }, 'concept')
    const selection = { documentVersionId: input.documentVersionId, profileVersionId: input.profileVersionId, concepts: [{ entityId: concept.id, versionId: concept.headVersionId, expectedRevision: 1 }] }
    const empty = await service.preview(actor, { documentVersionId: input.documentVersionId, profileVersionId: input.profileVersionId }), preview = await service.preview(actor, selection)
    expect((await app.request('/admin/knowledge/imports/preview', { method: 'POST', headers: { Authorization: 'Bearer user', 'Content-Type': 'application/json' }, body: '{broken' })).status).toBe(403)
    const postPreview = await app.request('/admin/knowledge/imports/preview', { method: 'POST', headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' }, body: JSON.stringify(selection) })
    expect(postPreview.status).toBe(200); expect(await postPreview.json()).toEqual(preview)
    expect(preview.maxPlannedInputTokens).toBeGreaterThan(empty.maxPlannedInputTokens)
    const query = new URLSearchParams({ documentVersionId: input.documentVersionId, profileVersionId: input.profileVersionId, concepts: JSON.stringify(selection.concepts) })
    expect((await app.request(`/admin/knowledge/imports/preview?${query}`, { headers: { Authorization: 'Bearer admin' } })).status).toBe(200)
    await expect(service.start(actor, { ...input, concepts: selection.concepts }, 'no-preview')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(() => service.preview(actor, { ...selection, concepts: [...selection.concepts, ...selection.concepts] })).toThrow('The extraction request is invalid.')
    const invalid = new URLSearchParams(query); invalid.set('concepts', '{broken')
    expect((await app.request(`/admin/knowledge/imports/preview?${invalid}`, { headers: { Authorization: 'Bearer admin' } })).status).toBe(400)
    await admin.updateBase(actor, base.id, { expectedRevision: 1, content: { ...base.content, name: 'Renamed base' } }, 'rename-base')
    await expect(service.start(actor, preview.request, 'stale-base')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    const refreshed = await service.preview(actor, selection)
    await admin.createEntityVersion(actor, concept.id, { expectedRevision: 1, content: { ...content, aliases: Array.from({ length: 50 }, (_, i) => `${i}${'情'.repeat(150)}`) } }, 'large-catalog')
    await expect(service.start(actor, refreshed.request, 'stale-concept')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    const latest = await admin.getEntity(actor, concept.id), enlarged = { ...selection, concepts: [{ entityId: concept.id, versionId: latest.headVersionId, expectedRevision: latest.revision }] }
    await expect(service.preview(actor, enlarged)).rejects.toMatchObject({ code: 'KNOWLEDGE_BUDGET_EXCEEDED' })
    await client`UPDATE knowledge_entities SET archived_at=now() WHERE id=${concept.id}`
    await expect(service.preview(actor, enlarged)).rejects.toMatchObject({ code: 'KNOWLEDGE_REFERENCE_PROTECTED' })
    expect(await client`SELECT id FROM knowledge_jobs`).toHaveLength(0); expect(requests).toHaveLength(0)
  })
  test('legacy queued extraction resumes its v1 paid receipt and idempotent start without rewriting the snapshot', async () => {
    const { input, document, profile } = await fixture(), importId = `ki_legacy_${crypto.randomUUID()}`
    const source = { title: document.title, language: document.sourceMetadata.language, declaredMissingSections: document.sourceMetadata.missingSections }
    const sourceSpans = document.spans.map(({ id, quote, headingPath }) => ({ id, quote, headingPath }))
    const windows = planKnowledgeExtraction(source, sourceSpans, profile.version.parameters.maxInputTokens, { extractorVersion: 'knowledge-extractor-v1' })
    const snapshot = KnowledgeExtractionInputSchema.parse({ format: 'knowledge-extraction-v1', importId, documentVersionId: document.id, profileVersionId: profile.headVersionId, profileConfigHash: profile.version.configHash, textHash: textHash(document.text), extractorVersion: 'knowledge-extractor-v1', actorId: actor.userId, source, windows })
    const job = await drizzle({ client }).transaction(tx => enqueueKnowledgeJob(tx, { kind: 'extract', targetId: importId, inputSnapshot: snapshot, idempotencyKey: `extract:${contentFingerprint({ ...input, extractorVersion: 'knowledge-extractor-v1' })}`, items: windows.map(window => ({ key: window.key, inputHash: window.promptHash })) }))
    await client`INSERT INTO knowledge_imports(id, document_version_id, job_id, extraction_profile_version_id, candidate_batch, created_by, state) VALUES (${importId},${document.id},${job.id},${profile.headVersionId},1,${actor.userId},'extracting')`
    const old = (await jobs.claim('old-v1', ['extract'], 60000))!, window = windows[0]!
    await jobs.startItem(old.lease, window.key)
    await model.generate({ purpose: 'extraction', profileVersionId: profile.headVersionId, requestKey: `extract:${job.id}:${window.key}`, lease: old.lease, signal: new AbortController().signal, system: KNOWLEDGE_EXTRACTION_SYSTEM_V1, prompt: extractionPrompt(source, sourceSpans, window, snapshot) })
    await client`UPDATE knowledge_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${job.id}`
    const replacement = (await jobs.claim('new-v2-worker', ['extract'], 60000))!
    await handler.run(replacement, new AbortController().signal); expect(await jobs.finish(replacement.lease)).toBe('succeeded')
    expect(requests).toHaveLength(1)
    const sent = JSON.parse(requests[0]!.body as string)
    expect(sent.messages[0].content).toBe(KNOWLEDGE_EXTRACTION_SYSTEM_V1); expect(JSON.parse(sent.messages[1].content)).not.toHaveProperty('CATALOG')
    expect((await service.start(actor, input, 'legacy-retry')).id).toBe(importId)
    expect((await service.detail(actor, importId)).extractorVersion).toBe('knowledge-extractor-v1')
    expect((await service.candidates(actor, importId, {})).total).toBe(3)
    const [stored] = await client`SELECT input_snapshot FROM knowledge_jobs WHERE id=${job.id}`
    expect(stored!.input_snapshot).toEqual(snapshot); expect(stored!.input_snapshot).not.toHaveProperty('catalog')
  })
  test('explicit candidate batches preserve selected revisions and return independent successes and conflicts', async () => {
    const { input } = await fixture(), record = await service.start(actor, input, 'start'), claim = (await jobs.claim('worker', ['extract'], 60000))!
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const list = await service.candidates(actor, record.id, {}), [first, second] = list.items.filter(candidate => candidate.kind === 'entity'), relation = list.items.find(candidate => candidate.kind === 'relation')!
    await service.editCandidate(actor, record.id, second!.id, { expectedRevision: 1, proposal: { ...second!.proposal, notes: 'Concurrent edit' } }, 'concurrent')
    const items = [first!, second!, relation].map(candidate => ({ id: candidate.id, expectedRevision: candidate.revision }))
    const response = await app.request(`/admin/knowledge/imports/${record.id}/candidates/batch`, { method: 'POST', headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' }, body: JSON.stringify({ items, change: { kind: 'edit', modelIds: ['explicit-model'], entityKind: 'method', stages: ['video_prompt'] } }) })
    expect(response.status).toBe(200)
    const batch = await response.json() as { results: { ok: boolean; code?: string }[] }
    expect(batch.results.map(item => item.ok)).toEqual([true, false, false]); expect(batch.results[1]!.code).toBe('KNOWLEDGE_REVISION_CONFLICT')
    const edited = await service.candidate(actor, record.id, first!.id), unchanged = await service.candidate(actor, record.id, second!.id)
    expect(edited.proposal).toMatchObject({ entityKind: 'method', content: { applicability: { modelIds: ['explicit-model'] } } }); expect(edited.raw).toEqual(first!.raw)
    expect(unchanged.proposal).toMatchObject({ notes: 'Concurrent edit', content: { applicability: { modelIds: [] } } })
    const accepted = await service.batchCandidates(actor, record.id, { items: [{ id: edited.id, expectedRevision: edited.revision }, { id: relation.id, expectedRevision: relation.revision }], change: { kind: 'accept_entities' } }, 'accept-selected')
    expect(accepted.results.map(item => item.ok)).toEqual([true, false]); expect((await service.candidate(actor, record.id, second!.id)).decision).toBe('pending')
    const decisions = await service.batchCandidates(actor, record.id, { items: [{ id: second!.id, expectedRevision: unchanged.revision }, { id: relation.id, expectedRevision: relation.revision }], change: { kind: 'decision', decision: 'rejected', reason: 'Explicitly excluded these two candidates.' } }, 'reject-selected')
    expect(decisions.results.every(item => item.ok)).toBe(true)
    expect((await service.detail(actor, record.id)).state).toBe('completed')
  })
  test('bulk metadata edits do not certify ambiguous model evidence or clear its review blockers', async () => {
    const { input, document } = await fixture(), response = envelope(document.spans[0]!.id, document.spans[0]!.quote)
    response.entities[1]!.key = response.entities[0]!.key; respond = () => JSON.stringify(response)
    const record = await service.start(actor, input, 'start'), claim = (await jobs.claim('worker', ['extract'], 60000))!
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const first = (await service.candidates(actor, record.id, { kind: 'entity' })).items[0]!
    expect(first.issues.some(issue => issue.code === 'DUPLICATE_TEMPORARY_KEY')).toBe(true)
    const result = await service.batchCandidates(actor, record.id, { items: [{ id: first.id, expectedRevision: first.revision }], change: { kind: 'edit', modelIds: ['restricted-model'] } }, 'metadata-only')
    expect(result.results[0]!.ok).toBe(true)
    const changed = await service.candidate(actor, record.id, first.id)
    expect(changed.issues.some(issue => issue.code === 'DUPLICATE_TEMPORARY_KEY')).toBe(true)
    await expect(service.acceptCandidate(actor, record.id, changed.id, { expectedRevision: changed.revision }, 'still-blocked')).rejects.toMatchObject({ code: 'KNOWLEDGE_CONDITION_INVALID' })
  })
  test('batch edits never discard stage projections, and authorization and selection validation precede all writes', async () => {
    const { input } = await fixture(), record = await service.start(actor, input, 'start'), claim = (await jobs.claim('worker', ['extract'], 60000))!
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const first = (await service.candidates(actor, record.id, { kind: 'entity' })).items[0]!, item = { id: first.id, expectedRevision: first.revision }
    const result = await service.batchCandidates(actor, record.id, { items: [item], change: { kind: 'edit', stages: ['image_prompt'] } }, 'invalid-stages')
    expect(result.results[0]).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' }); expect(await service.candidate(actor, record.id, first.id)).toEqual(first)
    await expect(service.batchCandidates(actor, record.id, { items: [item, item], change: { kind: 'accept_entities' } }, 'duplicate')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await expect(service.batchCandidates(actor, record.id, { items: [item], change: { kind: 'edit' } }, 'empty')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect((await app.request(`/admin/knowledge/imports/${record.id}/candidates/batch`, { method: 'POST', headers: { Authorization: 'Bearer user', 'Content-Type': 'application/json' }, body: '{broken' })).status).toBe(403)
    expect(await service.candidate(actor, record.id, first.id)).toEqual(first)
  })
  test('candidate primary-base curation is persistent, audited and revalidated on atomic acceptance', async () => {
    const { input, base } = await fixture(), destination = await admin.createBase(actor, { key: `destination-${crypto.randomUUID()}`, content: { name: 'Curated collection', enabledStages: ['video_prompt'] } }, 'destination')
    const record = await service.start(actor, input, 'start'), claim = (await jobs.claim('worker', ['extract'], 60000))!
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const [first, second] = (await service.candidates(actor, record.id, { kind: 'entity' })).items
    await expect(service.editCandidate(actor, record.id, first!.id, { expectedRevision: 1, proposal: first!.proposal, primaryBaseId: 'missing' }, 'bad-base')).rejects.toMatchObject({ code: 'KNOWLEDGE_REFERENCE_PROTECTED' })
    expect((await service.candidate(actor, record.id, first!.id)).revision).toBe(1)
    const saved = await service.editCandidate(actor, record.id, first!.id, { expectedRevision: 1, proposal: first!.proposal, primaryBaseId: destination.id }, 'curate')
    expect(saved.primaryBaseId).toBe(destination.id)
    const accepted = await service.acceptCandidate(actor, record.id, saved.id, { expectedRevision: saved.revision }, 'accept')
    expect(accepted.materializedEntityId).not.toBeNull()
    expect((await admin.getEntity(actor, accepted.materializedEntityId!)).primaryBaseId).toBe(destination.id)
    const listed = await service.candidates(actor, record.id, { q: accepted.temporaryKey })
    expect(listed.total).toBe(1); expect(listed.items[0]!.materializedEntityId).toBe(accepted.materializedEntityId)
    const other = await service.editCandidate(actor, record.id, second!.id, { expectedRevision: 1, proposal: second!.proposal, primaryBaseId: destination.id }, 'second')
    await client`UPDATE knowledge_bases SET archived_at=now() WHERE id=${destination.id}`
    await expect(service.acceptCandidate(actor, record.id, other.id, { expectedRevision: other.revision }, 'archived')).rejects.toMatchObject({ code: 'KNOWLEDGE_REFERENCE_PROTECTED' })
    expect((await service.candidate(actor, record.id, other.id)).decision).toBe('pending')
    expect(await client`SELECT id FROM knowledge_entities WHERE primary_base_id=${base.id}`).toHaveLength(0)
    const [audit] = await client`SELECT id FROM knowledge_audit_events WHERE action='candidate.edit' AND target_id=${first!.id}`
    expect(audit).toBeDefined()
  })
  test('concurrent repeated submission creates one fixed batch; extraction only produces reviewable candidates', async () => {
    const { input, document, base } = await fixture(), responses = await Promise.all([startHttp(input), startHttp(input)])
    expect(responses.map(response => response.status)).toEqual([202, 202])
    const records = await Promise.all(responses.map(async response => KnowledgeImportDetailSchema.parse(await response.json()))), record = records[0]!
    expect(records[1]!.id).toBe(record.id); expect(record.batch).toBe(1)
    expect(await client`SELECT id FROM knowledge_jobs`).toHaveLength(1)
    expect(await client`SELECT id FROM knowledge_imports`).toHaveLength(1)
    const claim = (await jobs.claim('worker', ['extract'], 60000))!
    await handler.run(claim, new AbortController().signal); expect(await jobs.finish(claim.lease)).toBe('succeeded')
    const candidates = await service.candidates(actor, record.id, {}), detail = await service.detail(actor, record.id)
    expect(candidates.total).toBe(3); expect(candidates.items.every(candidate => candidate.decision === 'pending')).toBe(true)
    expect(new Set(candidates.items.map(candidate => candidate.id)).size).toBe(3)
    expect(candidates.items.find(candidate => candidate.kind === 'relation')!.proposal).toMatchObject({ fromKey: 'window_00000:entity:0', toKey: 'window_00000:entity:1' })
    expect(detail.state).toBe('reviewing'); expect(detail.reports[0]!.missingSections).toEqual(['Chapter 3 was not supplied'])
    expect(detail.reports[0]!.observations[0]!.spanIds).toEqual([document.spans[0]!.id]); expect(detail.reports[0]!.invalidObservationSpanIds).toEqual(['invented-observation-span'])
    expect(await client`SELECT id FROM knowledge_entities WHERE primary_base_id=${base.id}`).toHaveLength(0)
    expect(await client`SELECT id FROM knowledge_relations`).toHaveLength(0)
    expect((await service.start(actor, input, 'repeated')).id).toBe(record.id)
    const listed = await service.list(actor, { documentVersionId: document.id, pageSize: 1 }); expect(listed.total).toBe(1); expect(listed.items[0]!.id).toBe(record.id)
    expect(requests).toHaveLength(1); expect(JSON.stringify(record)).not.toContain('test-only-secret')
  })
  test('batch CAS rejects different concurrent inputs and exact old document/profile versions remain pinned', async () => {
    const { input, document, profile } = await fixture(), other = await profileService.create(actor, { ...config, model: 'other' }, 'other')
    const outcomes = await Promise.allSettled([service.start(actor, input, 'one'), service.start(actor, { ...input, profileVersionId: other.headVersionId }, 'two')])
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1); expect(outcomes.filter(result => result.status === 'rejected')).toHaveLength(1)
    const record = (await service.list(actor, {})).items[0]!
    await admin.createDocumentVersion(actor, document.documentId, { expectedRevision: 1, title: 'Changed', text: 'New source is unrelated.', sourceMetadata: document.sourceMetadata }, 'changed')
    await profileService.update(actor, profile.id, { provider: config.provider, baseUrl: config.baseUrl, model: 'changed-model', expectedRevision: 1, parameters: config.parameters }, 'changed-profile')
    const claim = (await jobs.claim('worker', ['extract'], 60000))!, snapshot = KnowledgeExtractionInputSchema.parse(claim.job.inputSnapshot)
    expect(snapshot.documentVersionId).toBe(document.id); expect(snapshot.profileVersionId).toBe(record.profileVersionId)
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    expect(requests[0]!.body).toContain('Keep the smile closed.'); expect(requests[0]!.body).not.toContain('New source is unrelated.')
    expect(JSON.parse(requests[0]!.body as string).model).toBe(record.profileVersionId === profile.headVersionId ? 'fixture-model' : 'other')
    const next = await service.start(actor, { ...input, expectedLatestBatch: 1 }, 'new-batch'); expect(next.batch).toBe(2); expect(next.id).not.toBe(record.id)
  })
  test('a durable model receipt survives a crash before candidate commit and checkpoints prevent duplicates after commit', async () => {
    const { input } = await fixture(), record = await service.start(actor, input, 'start'), old = (await jobs.claim('old', ['extract'], 60000))!
    const snapshot = KnowledgeExtractionInputSchema.parse(old.job.inputSnapshot), window = snapshot.windows[0]!
    await jobs.startItem(old.lease, window.key)
    const response = await model.generate({ purpose: 'extraction', profileVersionId: snapshot.profileVersionId, requestKey: `extract:${old.job.id}:${window.key}`, lease: old.lease, signal: new AbortController().signal, system: KNOWLEDGE_EXTRACTION_SYSTEM, prompt: extractionPrompt(snapshot.source, await repository.source(snapshot), window) })
    await client`UPDATE knowledge_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${record.jobId}`
    const replacement = (await jobs.claim('replacement', ['extract'], 60000))!
    await expect(repository.completeWindow(old.lease, snapshot, window.key, JSON.parse(response))).rejects.toMatchObject({ code: 'KNOWLEDGE_LEASE_LOST' })
    await handler.run(replacement, new AbortController().signal)
    const first = await service.candidates(actor, record.id, {}); expect(first.total).toBe(3); expect(requests).toHaveLength(1)
    await client`UPDATE knowledge_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${record.jobId}`
    const afterCommit = (await jobs.claim('after-commit', ['extract'], 60000))!
    await handler.run(afterCommit, new AbortController().signal); await jobs.finish(afterCommit.lease)
    expect((await service.candidates(actor, record.id, {})).items.map(candidate => candidate.id)).toEqual(first.items.map(candidate => candidate.id)); expect(requests).toHaveLength(1)
  })
  test('malformed windows preserve partial progress; confirmed retry creates a new request only for the failed unit', async () => {
    const text = Array.from({ length: 12 }, (_, i) => `Rule ${i}: ${'A visible action. '.repeat(120)}`).join('\n\n')
    const { input } = await fixture(text), record = await service.start(actor, input, 'start')
    let first = true; const valid = respond; respond = request => { if (first) { first = false; return '{invalid JSON' }; return valid(request) }
    const claim = (await jobs.claim('worker', ['extract'], 60000))!
    const snapshot: KnowledgeExtractionInput = KnowledgeExtractionInputSchema.parse(claim.job.inputSnapshot); expect(snapshot.windows.length).toBeGreaterThan(1)
    await handler.run(claim, new AbortController().signal); expect(await jobs.finish(claim.lease)).toBe('failed')
    const units = await jobs.items(record.jobId); expect(units[0]!.state).toBe('failed'); expect(units.slice(1).every(unit => unit.state === 'succeeded')).toBe(true)
    const candidates = await service.candidates(actor, record.id, {}), count = requests.length; expect(candidates.total).toBe((snapshot.windows.length - 1) * 3)
    expect((await service.detail(actor, record.id)).state).toBe('failed')
    await expect(jobs.retry(record.jobId)).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    const preview = await jobs.retryPreview(record.jobId); expect(preview.newRequestUnitKeys).toEqual([snapshot.windows[0]!.key]); expect(preview.maximumAdditionalUsd).toBe(1)
    await jobs.retry(record.jobId, { previewHash: preview.fingerprint, acknowledgePossibleDuplicateCost: false }, { userId: actor.userId, requestId: 'confirmed-retry' }); const retried = (await jobs.claim('retry', ['extract'], 60000))!
    await handler.run(retried, new AbortController().signal); expect(await jobs.finish(retried.lease)).toBe('succeeded')
    expect(requests.length).toBe(count + 1)
    const final = await service.candidates(actor, record.id, {}); expect(final.total).toBe(snapshot.windows.length * 3)
    expect(final.items.filter(candidate => candidates.items.some(previous => previous.id === candidate.id)).map(candidate => candidate.id).sort()).toEqual(candidates.items.map(candidate => candidate.id).sort())
    expect((await jobs.items(record.jobId))[0]!.callGeneration).toBe(1)
  })
  test('candidate validation preserves raw invalid claims and cancellation rolls back all candidate artifacts', async () => {
    const { input, document } = await fixture(), record = await service.start(actor, input, 'start'), claim = (await jobs.claim('worker', ['extract'], 60000))!
    const invalid = envelope(document.spans[0]!.id, 'invented quote'); respond = () => JSON.stringify(invalid)
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const candidates = await service.candidates(actor, record.id, {})
    expect(candidates.items.every(candidate => candidate.issues.some(issue => issue.code === 'INVALID_QUOTE'))).toBe(true)
    expect(candidates.items[0]!.raw).toEqual(invalid.entities[0])
    const canceled = await service.start(actor, { ...input, expectedLatestBatch: 1 }, 'next'), next = (await jobs.claim('next', ['extract'], 60000))!, snapshot = KnowledgeExtractionInputSchema.parse(next.job.inputSnapshot)
    await jobs.startItem(next.lease, snapshot.windows[0]!.key); await jobs.cancel(canceled.jobId)
    await expect(repository.completeWindow(next.lease, snapshot, snapshot.windows[0]!.key, invalid)).rejects.toMatchObject({ code: 'KNOWLEDGE_LEASE_LOST' })
    await jobs.finish(next.lease); expect((await service.detail(actor, canceled.id)).state).toBe('canceled'); expect((await service.candidates(actor, canceled.id, {})).total).toBe(0)
  })
  test('permissions, source size and revoked configuration reject before queueing or external calls', async () => {
    for (const [method, path] of [['POST', '/imports'], ['GET', '/imports'], ['GET', '/imports/missing'], ['GET', '/imports/missing/candidates'], ['GET', '/imports/missing/candidates/missing'], ['PATCH', '/imports/missing/candidates/missing'], ['POST', '/imports/missing/candidates/missing/decision'], ['POST', '/imports/missing/candidates/missing/accept'], ['GET', '/imports/missing/candidates/missing/matches'], ['POST', '/imports/missing/candidates/missing/update-preview'], ['POST', '/imports/missing/candidates/missing/update-existing'], ['POST', '/imports/missing/restructures/preview'], ['POST', '/imports/missing/restructures'], ['GET', '/imports/missing/restructures/missing']] as const) {
      const response = await app.request(`/admin/knowledge${path}`, { method, headers: { Authorization: 'Bearer user' }, ...(method !== 'GET' ? { body: '{invalid' } : {}) })
      expect(response.status).toBe(403); expect(response.headers.get('Cache-Control')).toContain('no-store')
    }
    const { input, profile } = await fixture()
    await profileService.revoke(actor, profile.id, { bindingVersionId: profile.version.bindingVersionId, expectedRevision: 1, reason: 'revoked fixture' }, 'revoke')
    expect((await startHttp(input)).status).toBe(422)
    const oversized = await fixture('🙂'.repeat(15000)); expect((await startHttp(oversized.input)).status).toBe(422)
    expect(await client`SELECT id FROM knowledge_jobs`).toHaveLength(0); expect(await client`SELECT id FROM knowledge_imports`).toHaveLength(0); expect(requests).toHaveLength(0)
  })
  test('candidate acceptance creates exact unapproved drafts atomically and concurrent accepts cannot duplicate them', async () => {
    const { input, base } = await fixture(), record = await service.start(actor, input, 'start'), claim = (await jobs.claim('worker', ['extract'], 60000))!
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const list = await service.candidates(actor, record.id, {}), [first, second] = list.items.filter(candidate => candidate.kind === 'entity'), relation = list.items.find(candidate => candidate.kind === 'relation')!
    const graphRevision = async () => Number((await client`SELECT revision FROM knowledge_graph_state WHERE namespace='platform'`)[0]!.revision)
    await expect(service.acceptCandidate(actor, record.id, relation.id, { expectedRevision: 1, expectedGraphRevision: await graphRevision() }, 'premature')).rejects.toMatchObject({ code: 'KNOWLEDGE_DEPENDENCY_MISSING' })
    const outcomes = await Promise.allSettled([service.acceptCandidate(actor, record.id, first!.id, { expectedRevision: 1 }, 'one'), service.acceptCandidate(actor, record.id, first!.id, { expectedRevision: 1 }, 'two')])
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1); expect(outcomes.filter(result => result.status === 'rejected')).toHaveLength(1)
    const acceptedFirst = await service.candidate(actor, record.id, first!.id), acceptedSecond = await service.acceptCandidate(actor, record.id, second!.id, { expectedRevision: 1 }, 'second')
    expect(acceptedFirst.decision).toBe('accepted'); expect(acceptedFirst.revision).toBe(2)
    const entities = await client`SELECT id FROM knowledge_entities WHERE primary_base_id=${base.id}`; expect(entities).toHaveLength(2)
    for (const entity of entities) expect((await admin.getEntity(actor, entity.id as string)).version.reviewState).toBe('draft')
    const acceptedRelation = await service.acceptCandidate(actor, record.id, relation.id, { expectedRevision: 1, expectedGraphRevision: await graphRevision() }, 'relation')
    const [version] = await client`SELECT from_version_id,to_version_id FROM knowledge_relation_versions WHERE id=${acceptedRelation.materializedRelationVersionId}`
    expect(acceptedRelation.materializedRelationId).not.toBeNull()
    expect(version).toEqual({ from_version_id: acceptedFirst.materializedEntityVersionId, to_version_id: acceptedSecond.materializedEntityVersionId })
    expect((await service.detail(actor, record.id)).state).toBe('completed')
    expect(await client`SELECT id FROM knowledge_review_events WHERE entity_version_id=${acceptedFirst.materializedEntityVersionId}`).toHaveLength(0)
    await expect(service.editCandidate(actor, record.id, first!.id, { expectedRevision: 2, proposal: first!.proposal }, 'late-edit')).rejects.toMatchObject({ code: 'KNOWLEDGE_REFERENCE_PROTECTED' })
    await expect((async () => { await client`UPDATE knowledge_import_candidates SET decision='pending' WHERE id=${first!.id}` })()).rejects.toMatchObject({ code: '23514' })
    expect((await client`SELECT id FROM knowledge_audit_events WHERE action='candidate.accept' AND target_id=${first!.id}`)).toHaveLength(1)
  })
  test('curator edits recheck exact evidence, preserve raw output and enforce revision and decision guards', async () => {
    const { input, document } = await fixture(), record = await service.start(actor, input, 'start'), claim = (await jobs.claim('worker', ['extract'], 60000))!
    const original = envelope(document.spans[0]!.id, 'invented quote'); respond = () => JSON.stringify(original)
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const first = (await service.candidates(actor, record.id, { kind: 'entity' })).items[0]!
    await expect(service.acceptCandidate(actor, record.id, first.id, { expectedRevision: 1 }, 'invalid')).rejects.toMatchObject({ code: 'KNOWLEDGE_CONDITION_INVALID' })
    await expect(service.editCandidate(actor, record.id, first.id, { expectedRevision: 1, proposal: { ...first.proposal, key: 'another-candidate' } }, 'rename')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    const fixed = await service.editCandidate(actor, record.id, first.id, { expectedRevision: 1, proposal: { ...first.proposal, evidence: [{ spanId: document.spans[0]!.id, quote: document.spans[0]!.quote }] } }, 'fix')
    expect(fixed.issues).toEqual([]); expect(fixed.raw).toEqual(original.entities[0]); expect(fixed.revision).toBe(2)
    await expect(service.editCandidate(actor, record.id, first.id, { expectedRevision: 1, proposal: fixed.proposal }, 'stale')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    await service.decideCandidate(actor, record.id, first.id, { expectedRevision: 2, decision: 'rejected', reason: 'Not needed for this collection.' }, 'reject')
    await expect(service.acceptCandidate(actor, record.id, first.id, { expectedRevision: 3 }, 'rejected')).rejects.toMatchObject({ code: 'KNOWLEDGE_REFERENCE_PROTECTED' })
    await service.decideCandidate(actor, record.id, first.id, { expectedRevision: 3, decision: 'pending', reason: 'Reconsider the corrected evidence.' }, 'reopen')
    const accepted = await service.acceptCandidate(actor, record.id, first.id, { expectedRevision: 4 }, 'accept'); expect(accepted.materializedEntityVersionId).not.toBeNull()
    const foreign = await fixture()
    await expect(service.candidate(actor, foreign.document.id, first.id)).rejects.toMatchObject({ code: 'KNOWLEDGE_NOT_FOUND' })
  })
  test('relation acceptance uses graph CAS, exact endpoint versions and cycle checks without partial materialization', async () => {
    const { input, document } = await fixture(), record = await service.start(actor, input, 'start'), claim = (await jobs.claim('worker', ['extract'], 60000))!
    const value = envelope(document.spans[0]!.id, document.spans[0]!.quote)
    value.relations.push({ ...value.relations[0]!, key: 'reverse', fromKey: 'e1', toKey: 'e0' }); respond = () => JSON.stringify(value)
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const list = await service.candidates(actor, record.id, {}), entityCandidates = list.items.filter(candidate => candidate.kind === 'entity'), relationCandidates = list.items.filter(candidate => candidate.kind === 'relation')
    for (const candidate of entityCandidates) await service.acceptCandidate(actor, record.id, candidate.id, { expectedRevision: 1 }, 'entity')
    const revision = Number((await client`SELECT revision FROM knowledge_graph_state WHERE namespace='platform'`)[0]!.revision)
    await expect(service.acceptCandidate(actor, record.id, relationCandidates[0]!.id, { expectedRevision: 1, expectedGraphRevision: revision - 1 }, 'stale-graph')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    await service.acceptCandidate(actor, record.id, relationCandidates[0]!.id, { expectedRevision: 1, expectedGraphRevision: revision }, 'relation')
    await expect(service.acceptCandidate(actor, record.id, relationCandidates[1]!.id, { expectedRevision: 1, expectedGraphRevision: revision + 1 }, 'cycle')).rejects.toMatchObject({ code: 'KNOWLEDGE_RELATION_CYCLE' })
    const rejected = await service.candidate(actor, record.id, relationCandidates[1]!.id); expect(rejected.decision).toBe('pending'); expect(rejected.materializedRelationVersionId).toBeNull(); expect(rejected.revision).toBe(1)
    const accepted = await service.candidate(actor, record.id, entityCandidates[0]!.id), [identity] = await client`SELECT entity_id FROM knowledge_entity_versions WHERE id=${accepted.materializedEntityVersionId}`
    const entity = await admin.getEntity(actor, identity!.entity_id as string)
    await admin.createEntityVersion(actor, entity.id, { expectedRevision: entity.revision, content: { ...entity.version.content, title: 'Changed source endpoint' } }, 'changed')
    const changed = await service.editCandidate(actor, record.id, relationCandidates[1]!.id, { expectedRevision: 1, proposal: { ...relationCandidates[1]!.proposal, relationType: 'recommends' } }, 'change-type')
    const currentRevision = Number((await client`SELECT revision FROM knowledge_graph_state WHERE namespace='platform'`)[0]!.revision)
    await expect(service.acceptCandidate(actor, record.id, changed.id, { expectedRevision: changed.revision, expectedGraphRevision: currentRevision }, 'stale-endpoint')).rejects.toMatchObject({ code: 'KNOWLEDGE_RELATION_INVALID' })
    expect((await service.candidate(actor, record.id, changed.id)).materializedRelationVersionId).toBeNull()
  })
  test('uncertain receipt retries require explicit cost acknowledgement and retain the original budget reservation', async () => {
    const { input } = await fixture(), record = await service.start(actor, input, 'start'), claim = (await jobs.claim('worker', ['extract'], 60000))!
    const valid = respond; respond = () => { throw new Error('connection interrupted') }
    await expect(handler.run(claim, new AbortController().signal)).rejects.toMatchObject({ code: 'KNOWLEDGE_UNAVAILABLE' }); await jobs.fail(claim.lease, 'KNOWLEDGE_UNAVAILABLE')
    const preview = await jobs.retryPreview(record.jobId); expect(preview.uncertainCalls).toHaveLength(1); expect(preview.uncertainCalls[0]!.reservedUsd).toBe(1)
    await expect(jobs.retry(record.jobId, { previewHash: preview.fingerprint, acknowledgePossibleDuplicateCost: false })).rejects.toMatchObject({ code: 'KNOWLEDGE_REFERENCE_PROTECTED' })
    await jobs.retry(record.jobId, { previewHash: preview.fingerprint, acknowledgePossibleDuplicateCost: true }, { userId: actor.userId, requestId: 'risk-confirmed' })
    respond = valid; const retried = (await jobs.claim('retry', ['extract'], 60000))!
    await handler.run(retried, new AbortController().signal); await jobs.finish(retried.lease)
    const receipts = await client`SELECT state,cost_estimate,reserved_usd,request_key FROM knowledge_platform_calls WHERE job_id=${record.jobId} ORDER BY started_at`
    expect(receipts).toHaveLength(2); expect(receipts[0]).toMatchObject({ state: 'unknown', cost_estimate: null, reserved_usd: '1' }); expect(receipts[1]!.state).toBe('succeeded')
    expect(receipts[1]!.request_key).toContain(':retry1'); expect(requests).toHaveLength(2)
    const [audit] = await client`SELECT metadata FROM knowledge_audit_events WHERE target_id=${record.jobId} AND action='job.retry'`
    expect(audit!.metadata.acknowledgePossibleDuplicateCost).toBe(true); expect(audit!.metadata.uncertainCallIds).toEqual([preview.uncertainCalls[0]!.id])
  })
  test('a late receipt invalidates the retry preview and then resumes without another supplier request', async () => {
    const { input, document } = await fixture(), record = await service.start(actor, input, 'start'), claim = (await jobs.claim('worker', ['extract'], 60000))!
    respond = () => { throw new Error('response lost') }
    await expect(handler.run(claim, new AbortController().signal)).rejects.toMatchObject({ code: 'KNOWLEDGE_UNAVAILABLE' }); await jobs.fail(claim.lease, 'KNOWLEDGE_UNAVAILABLE')
    const preview = await jobs.retryPreview(record.jobId), [receipt] = await client`SELECT id,dispatch_token FROM knowledge_platform_calls WHERE job_id=${record.jobId}`
    await new DrizzleKnowledgePlatformCallsRepository(drizzle({ client })).succeed({ id: receipt!.id as string, token: receipt!.dispatch_token as string }, { result: { text: JSON.stringify(envelope(document.spans[0]!.id, document.spans[0]!.quote)) }, inputTokens: 100, outputTokens: 200, costUsd: 0.0005, usageSource: 'provider', providerRequestId: 'late-exact-receipt' })
    await expect(jobs.retry(record.jobId, { previewHash: preview.fingerprint, acknowledgePossibleDuplicateCost: true })).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    const current = await jobs.retryPreview(record.jobId); expect(current.newRequestUnitKeys).toEqual([]); expect(current.maximumAdditionalUsd).toBe(0); expect(current.uncertainCalls).toEqual([])
    await jobs.retry(record.jobId, { previewHash: current.fingerprint, acknowledgePossibleDuplicateCost: false }, { userId: actor.userId, requestId: 'reuse-receipt' })
    const retried = (await jobs.claim('retry', ['extract'], 60000))!; await handler.run(retried, new AbortController().signal); await jobs.finish(retried.lease)
    expect(requests).toHaveLength(1); expect((await service.candidates(actor, record.id, {})).total).toBe(3); expect((await jobs.items(record.jobId))[0]!.callGeneration).toBe(0)
  })
  test('unsupported JSONB text is retained as an escaped candidate diagnostic without losing valid neighbors or model costs', async () => {
    const { input, document } = await fixture(), record = await service.start(actor, input, 'start'), claim = (await jobs.claim('worker', ['extract'], 60000))!
    const value = envelope(document.spans[0]!.id, document.spans[0]!.quote)
    value.entities[0]!.content.title = 'Bad surrogate \ud800 and NUL \u0000'
    respond = () => JSON.stringify(value)
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const candidates = (await service.candidates(actor, record.id, {})).items
    expect(candidates[0]!.proposal).toBeNull(); expect(candidates[0]!.raw).toEqual({ encoding: 'escaped-json', value: JSON.stringify(value.entities[0]) })
    expect(candidates[1]!.proposal).not.toBeNull()
    const next = await service.start(actor, { ...input, expectedLatestBatch: 1 }, 'next'), nextClaim = (await jobs.claim('next', ['extract'], 60000))!
    respond = () => '\ud800'
    await expect(handler.run(nextClaim, new AbortController().signal)).rejects.toMatchObject({ code: 'KNOWLEDGE_UNAVAILABLE' }); await jobs.fail(nextClaim.lease, 'KNOWLEDGE_UNAVAILABLE')
    const [receipt] = await client`SELECT state,cost_estimate,result_json FROM knowledge_platform_calls WHERE job_id=${next.jobId}`
    expect(receipt!.state).toBe('succeeded'); expect(Number(receipt!.cost_estimate)).toBeGreaterThan(0); expect(receipt!.result_json).toEqual({ unusableTextJson: '"\\ud800"' })
    expect((await jobs.retryPreview(next.jobId)).newRequestUnitKeys).toEqual(['window_00000'])
  })
  const updateFixture = async (withObservation = false) => {
    const setup = await fixture(), record = await service.start(actor, setup.input, 'start-update'), claim = (await jobs.claim('update-worker', ['extract'], 60000))!
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const list = (await service.candidates(actor, record.id, {})).items, candidate = list.find(item => item.kind === 'entity')!
    if (candidate.proposal?.kind !== 'entity') throw new Error('Expected an entity candidate')
    const oldDocument = await admin.createDocument(actor, { baseId: setup.base.id, title: 'Earlier manual', text: 'Earlier guidance with its own evidence.', sourceMetadata: { usageNotes: 'Fixture only' } }, 'old-source')
    const content = KnowledgeEntityContentSchema.parse({ ...candidate.proposal.content, sources: [{ spanId: oldDocument.spans[0]!.id, role: 'support' }], ...(withObservation ? { validation: { level: 'video_observed', modelId: 'fixture-model', observedAt: '2026-09-28T00:00:00.000Z', taskDescription: 'A recorded test of the original version', artifactRefs: ['fixture-observation'], notes: 'Fixture metadata only' } } : {}) })
    const target = await admin.createEntity(actor, { primaryBaseId: setup.base.id, kind: 'rule', content }, 'target')
    const request = { expectedRevision: candidate.revision, targetEntityId: target.id, expectedTargetRevision: target.revision, sourcePolicy: 'retain_existing' as const }
    return { ...setup, record, list, candidate, oldDocument, content, target, request }
  }
  test('existing-entry suggestions distinguish exact content from same-title rules and exclude inactive or incompatible targets', async () => {
    const { base, content, record, candidate, target } = await updateFixture()
    const different = await admin.createEntity(actor, { primaryBaseId: base.id, kind: 'rule', content: { ...content, content: { ...content.content, principle: 'A different rule with the same title.' } } }, 'different')
    const concept = await admin.createEntity(actor, { primaryBaseId: base.id, kind: 'concept', content }, 'wrong-kind')
    const archived = await admin.createEntity(actor, { primaryBaseId: base.id, kind: 'rule', content }, 'archived')
    await admin.archiveEntity(actor, archived.id, { expectedRevision: 1, impactHash: (await admin.entityImpact(actor, archived.id)).fingerprint, reason: 'Not an update target' }, 'archive')
    const response = await app.request(`/admin/knowledge/imports/${record.id}/candidates/${candidate.id}/matches?limit=20`, { headers: { Authorization: 'Bearer admin' } })
    expect(response.status).toBe(200)
    const result = await service.candidateMatches(actor, record.id, candidate.id, { limit: 20 })
    expect(result.items.find(item => item.entityId === target.id)).toMatchObject({ match: 'exact_content', changedFields: ['sources'] })
    expect(result.items.find(item => item.entityId === different.id)).toMatchObject({ match: 'title_or_alias' })
    expect(result.items.find(item => item.entityId === different.id)!.changedFields).toContain('content')
    expect(result.items.some(item => [concept.id, archived.id].includes(item.entityId))).toBe(false)
    expect(result.candidateRevision).toBe(candidate.revision); expect(requests).toHaveLength(1)
    expect(() => service.candidateMatches({ ...actor, role: 'user' }, record.id, candidate.id, {})).toThrow(HttpError)
  })
  test('updating an existing entry is atomic, preserves frozen evidence and reviews, and resolves downstream candidates to the new exact version', async () => {
    const { base, content, record, list, candidate, oldDocument, document, target, request } = await updateFixture(true)
    await admin.review(actor, { target: { kind: 'entity', versionId: target.headVersionId }, decision: 'approve', reason: 'Checked original source' }, 'approve-original')
    const peer = await admin.createEntity(actor, { primaryBaseId: base.id, kind: 'rule', content: { ...content, title: 'Dependency' } }, 'dependency')
    const graphRevision = async () => Number((await client`SELECT revision FROM knowledge_graph_state WHERE namespace='platform'`)[0]!.revision)
    const edge = await graph.create(actor, { type: 'requires', fromVersionId: target.headVersionId, toVersionId: peer.headVersionId, origin: 'curator_assertion', rationale: 'Fixture dependency', expectedGraphRevision: await graphRevision() }, 'old-edge')
    const hash = 'a'.repeat(64)
    await client`INSERT INTO knowledge_policy_versions(id,version,routing_json,ranking_json,budgets_json,source_policy_json,evaluator_version,config_hash) VALUES ('update-policy',1,'{}','{}','{}','{}',1,${hash})`
    await client`INSERT INTO knowledge_releases(id,sequence,manifest_hash,policy_version_id,created_by) VALUES ('update-release',1,${hash},'update-policy','admin')`
    await client`INSERT INTO knowledge_release_entities(release_id,entity_id,entity_version_id) VALUES ('update-release',${target.id},${target.headVersionId})`
    await client`INSERT INTO knowledge_evaluation_cases(id) VALUES ('update-case')`
    await client`INSERT INTO knowledge_evaluation_case_versions(id,case_id,version,content_hash,title,input_facts,expected_include,expected_exclude,invariants,tags) VALUES ('update-case-v1','update-case',1,${hash},'Pinned expectation','{}',${[target.id]},'{}','{}','{}')`
    await client`UPDATE knowledge_evaluation_cases SET head_version_id='update-case-v1' WHERE id='update-case'`
    const beforeAudit = (await client`SELECT id FROM knowledge_audit_events`).length, beforeRevision = await graphRevision()
    const preview = await service.candidateUpdatePreview(actor, record.id, candidate.id, request)
    expect(preview.target.versionId).toBe(target.headVersionId); expect(preview.relations.map(item => item.id)).toEqual([edge.id])
    expect(preview.releaseIds).toEqual(['update-release']); expect(preview.evaluationCaseIds).toEqual(['update-case'])
    expect(preview.proposed.sources.map(source => source.spanId).sort()).toEqual([oldDocument.spans[0]!.id, document.spans[0]!.id].sort())
    expect(preview.evidence).toHaveLength(2); expect(preview.candidateRelationIds).toHaveLength(1)
    expect((await client`SELECT id FROM knowledge_audit_events`).length).toBe(beforeAudit); expect(await graphRevision()).toBe(beforeRevision)
    expect((await admin.getEntity(actor, target.id)).headVersionId).toBe(target.headVersionId)
    const relation = list.find(item => item.kind === 'relation')!
    await service.editCandidate(actor, record.id, relation.id, { expectedRevision: 1, proposal: { ...relation.proposal, rationale: 'Reviewed dependency impact' } }, 'edit-related-candidate')
    await expect(service.updateCandidateExisting(actor, record.id, candidate.id, { ...request, fingerprint: preview.fingerprint }, 'stale-impact')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    const current = await service.candidateUpdatePreview(actor, record.id, candidate.id, request), apply = { ...request, fingerprint: current.fingerprint }
    const outcomes = await Promise.allSettled([service.updateCandidateExisting(actor, record.id, candidate.id, apply, 'first'), service.updateCandidateExisting(actor, record.id, candidate.id, apply, 'second')])
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1); expect(outcomes.filter(result => result.status === 'rejected')).toHaveLength(1)
    const updated = await admin.getEntity(actor, target.id), accepted = await service.candidate(actor, record.id, candidate.id)
    expect(updated.revision).toBe(2); expect(updated.versions).toHaveLength(2); expect(updated.version.reviewState).toBe('draft'); expect(updated.version.content.validation.level).toBe('unverified')
    const original = await admin.getEntityVersion(actor, target.id, target.headVersionId); expect(original.reviewState).toBe('approved'); expect(original.content.validation.level).toBe('video_observed'); expect(updated.version.content.validation.artifactRefs).toEqual([])
    expect(accepted.materializedEntityId).toBe(target.id); expect(accepted.materializedEntityVersionId).toBe(updated.headVersionId); expect(accepted.raw).toEqual(candidate.raw)
    expect((await graph.get(actor, edge.id)).version.content.fromVersionId).toBe(target.headVersionId)
    expect((await client`SELECT entity_version_id FROM knowledge_release_entities WHERE release_id='update-release'`)[0]!.entity_version_id).toBe(target.headVersionId)
    const second = list.filter(item => item.kind === 'entity')[1]!, other = await service.acceptCandidate(actor, record.id, second.id, { expectedRevision: 1 }, 'second-entity')
    const acceptedRelation = await service.acceptCandidate(actor, record.id, relation.id, { expectedRevision: 2, expectedGraphRevision: await graphRevision() }, 'new-relation')
    expect((await client`SELECT from_version_id,to_version_id FROM knowledge_relation_versions WHERE id=${acceptedRelation.materializedRelationVersionId}`)[0]).toEqual({ from_version_id: updated.headVersionId, to_version_id: other.materializedEntityVersionId })
    const [audit] = await client`SELECT metadata FROM knowledge_audit_events WHERE target_id=${candidate.id} AND action='candidate.update_existing'`
    expect(audit!.metadata.impactHash).toBe(current.fingerprint); expect(audit!.metadata.previousVersionId).toBe(target.headVersionId)
    expect(requests).toHaveLength(1)
  })
  test('candidate, target and graph changes invalidate an update preview and source removal is explicit', async () => {
    const { base, content, record, candidate, target, document, request } = await updateFixture()
    const preview = await service.candidateUpdatePreview(actor, record.id, candidate.id, request)
    await admin.createEntity(actor, { primaryBaseId: base.id, kind: 'rule', content: { ...content, title: 'Changes graph' } }, 'graph-change')
    await expect(service.updateCandidateExisting(actor, record.id, candidate.id, { ...request, fingerprint: preview.fingerprint }, 'stale-graph')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    const next = await service.candidateUpdatePreview(actor, record.id, candidate.id, request)
    await admin.createEntityVersion(actor, target.id, { expectedRevision: 1, content: { ...content, summary: 'Concurrent target edit' } }, 'target-change')
    await expect(service.updateCandidateExisting(actor, record.id, candidate.id, { ...request, fingerprint: next.fingerprint }, 'stale-target')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    const targetRequest = { ...request, expectedTargetRevision: 2 }, beforeEdit = await service.candidateUpdatePreview(actor, record.id, candidate.id, targetRequest)
    await service.editCandidate(actor, record.id, candidate.id, { expectedRevision: 1, proposal: { ...candidate.proposal, notes: 'Concurrent candidate edit' } }, 'candidate-change')
    await expect(service.updateCandidateExisting(actor, record.id, candidate.id, { ...targetRequest, fingerprint: beforeEdit.fingerprint }, 'stale-candidate')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    const only = { ...targetRequest, expectedRevision: 2, sourcePolicy: 'candidate_only' }, current = await service.candidateUpdatePreview(actor, record.id, candidate.id, only)
    expect(current.proposed.sources.map(source => source.spanId)).toEqual([document.spans[0]!.id])
    const path = `/admin/knowledge/imports/${record.id}/candidates/${candidate.id}`
    const send = (suffix: string, value: unknown, token = 'admin') => app.request(`${path}/${suffix}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(value) })
    expect((await send('update-existing', { ...only, fingerprint: current.fingerprint }, 'user')).status).toBe(403)
    expect((await send('update-existing', { ...only, fingerprint: '0'.repeat(64) })).status).toBe(409)
    const response = await send('update-preview', only); expect(response.status).toBe(200)
    expect((await send('update-existing', { ...only, fingerprint: current.fingerprint })).status).toBe(200)
    expect((await admin.getEntity(actor, target.id)).version.content.sources.map(source => source.spanId)).toEqual([document.spans[0]!.id])
    expect((await service.candidate(actor, record.id, candidate.id)).decision).toBe('accepted')
    const repeated = await send('update-existing', { ...only, expectedRevision: 3, fingerprint: current.fingerprint }); expect(repeated.status).toBe(409); expect(await repeated.json()).toMatchObject({ error: { code: 'KNOWLEDGE_REFERENCE_PROTECTED' } })
  })

  test('splitting candidates preserves lineage, requires explicit endpoint assignments and commits once with exact downstream versions', async () => {
    const { record, candidate, list, base } = await updateFixture()
    if (candidate.proposal?.kind !== 'entity') throw new Error('Expected entity')
    const { kind: _kind, key: _key, ...fields } = candidate.proposal
    const relation = list.find(item => item.kind === 'relation')!, other = list.filter(item => item.kind === 'entity')[1]!
    const outputs = ['Retain the original rule', 'Retain the exception'].map(title => ({ ...fields, primaryBaseId: base.id, content: { ...fields.content, title, content: { ...fields.content.content, principle: title } } }))
    const request = { operationKey: crypto.randomUUID(), kind: 'split', sources: [{ id: candidate.id, expectedRevision: 1 }], outputs, relations: [], reason: 'Separate the principle and its exception for review' }
    const missing = await service.restructurePreview(actor, record.id, request)
    expect(missing.canApply).toBe(false); expect(missing.blockers).toContainEqual({ code: 'missing_assignment', candidateId: relation.id, outputIndex: null })
    expect(await client`SELECT id FROM knowledge_candidate_restructures WHERE import_id=${record.id}`).toHaveLength(0)
    const assigned = { ...request, relations: [{ id: relation.id, expectedRevision: 1, action: 'rewrite', fromOutput: 1, toOutput: null }] }, preview = await service.restructurePreview(actor, record.id, assigned)
    expect(preview.canApply).toBe(true); expect(preview.relations[0]!.after!.fromKey).toBe(preview.outputs[1]!.temporaryKey)
    expect((await service.restructurePreview(actor, record.id, assigned)).fingerprint).toBe(preview.fingerprint)
    const outcomes = await Promise.all([service.restructureCandidates(actor, record.id, { request: assigned, fingerprint: preview.fingerprint }, 'split-one'), service.restructureCandidates(actor, record.id, { request: assigned, fingerprint: preview.fingerprint }, 'split-two')])
    expect(outcomes[0]!.preview.operationId).toBe(outcomes[1]!.preview.operationId)
    const original = await service.candidate(actor, record.id, candidate.id), rewritten = await service.candidate(actor, record.id, relation.id)
    expect(original.replacedByIds).toEqual(preview.outputs.map(output => output.id)); expect(original.supersededByRestructureId).toBe(preview.operationId); expect(original.raw).toEqual(candidate.raw); expect(original.proposal).toEqual(candidate.proposal)
    expect(original.decision).toBe('rejected'); expect(rewritten.raw).toEqual(relation.raw); expect(rewritten.revision).toBe(2)
    for (const output of preview.outputs) { const current = await service.candidate(actor, record.id, output.id); expect(current.derivedFromIds).toEqual([candidate.id]); expect(current.decision).toBe('pending'); expect(current.materializedEntityVersionId).toBeNull() }
    await expect(service.decideCandidate(actor, record.id, candidate.id, { expectedRevision: 2, decision: 'pending', reason: 'Cannot reopen a replaced record' }, 'reopen')).rejects.toMatchObject({ code: 'KNOWLEDGE_REFERENCE_PROTECTED' })
    await expect((async () => { await client`UPDATE knowledge_import_candidates SET revision=revision+1 WHERE id=${candidate.id}` })()).rejects.toMatchObject({ code: '23514' })
    await expect((async () => { await client`DELETE FROM knowledge_import_candidates WHERE id=${candidate.id}` })()).rejects.toMatchObject({ code: '23514' })
    await expect((async () => { await client`DELETE FROM knowledge_candidate_restructures WHERE id=${preview.operationId}` })()).rejects.toMatchObject({ code: '23514' })
    const accepted = await service.acceptCandidate(actor, record.id, preview.outputs[1]!.id, { expectedRevision: 1 }, 'split-output'), acceptedOther = await service.acceptCandidate(actor, record.id, other.id, { expectedRevision: 1 }, 'other-endpoint')
    const revision = Number((await client`SELECT revision FROM knowledge_graph_state WHERE namespace='platform'`)[0]!.revision)
    const acceptedRelation = await service.acceptCandidate(actor, record.id, relation.id, { expectedRevision: 2, expectedGraphRevision: revision }, 'rewritten-relation')
    expect((await client`SELECT from_version_id,to_version_id FROM knowledge_relation_versions WHERE id=${acceptedRelation.materializedRelationVersionId}`)[0]).toEqual({ from_version_id: accepted.materializedEntityVersionId, to_version_id: acceptedOther.materializedEntityVersionId })
    expect((await service.candidate(actor, record.id, preview.outputs[0]!.id)).decision).toBe('pending')
    expect((await service.candidateRestructure(actor, record.id, preview.operationId)).preview).toEqual(preview)
    await expect(service.restructureCandidates(actor, record.id, { request: { ...assigned, reason: 'Different operation under same key' }, fingerprint: preview.fingerprint }, 'changed-key')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    expect(await client`SELECT id FROM knowledge_candidate_restructures WHERE import_id=${record.id}`).toHaveLength(1); expect(requests).toHaveLength(1)
  })
  test('merging candidates exposes self relations and duplicate rewrites instead of silently deleting or connecting same-title entries', async () => {
    const { input, document, base } = await fixture(), value = envelope(document.spans[0]!.id, document.spans[0]!.quote)
    value.entities[0]!.content.extractorConfidence = 0.91
    value.entities.push({ ...value.entities[0]!, key: 'e2' })
    value.relations.push({ ...value.relations[0]!, key: 'edge-one', fromKey: 'e0', toKey: 'e2' }, { ...value.relations[0]!, key: 'edge-two', fromKey: 'e1', toKey: 'e2' })
    respond = () => JSON.stringify(value)
    const record = await service.start(actor, input, 'start-merge'), claim = (await jobs.claim('merge-worker', ['extract'], 60000))!
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const list = (await service.candidates(actor, record.id, {})).items, entities = list.filter(item => item.kind === 'entity'), relations = list.filter(item => item.kind === 'relation')
    const proposal = entities[0]!.proposal!
    if (proposal.kind !== 'entity') throw new Error('Expected entity')
    const { kind: _kind, key: _key, ...fields } = proposal
    const request = { operationKey: crypto.randomUUID(), kind: 'merge', sources: entities.slice(0, 2).map(item => ({ id: item.id, expectedRevision: 1 })), outputs: [{ ...fields, primaryBaseId: base.id, content: { ...fields.content, title: 'Merged rule with reviewed evidence' } }], relations: relations.map((item, index) => ({ id: item.id, expectedRevision: 1, action: 'rewrite', fromOutput: 0, toOutput: index === 0 ? 0 : null })), reason: 'Consolidate two source statements with explicit edge decisions' }
    const preview = await service.restructurePreview(actor, record.id, request)
    expect(preview.canApply).toBe(false); expect(preview.relations.find(item => item.candidateId === relations[0]!.id)!.issues.some(issue => issue.code === 'SELF_RELATION')).toBe(true)
    expect(preview.outputs[0]!.proposal).toMatchObject({ content: { extractorConfidence: null } }); expect(preview.sources[0]!.proposal).toMatchObject({ content: { extractorConfidence: 0.91 } })
    expect(preview.blockers.filter(item => item.code === 'duplicate_relation')).toHaveLength(2)
    await expect(service.restructureCandidates(actor, record.id, { request, fingerprint: preview.fingerprint }, 'blocked-merge')).rejects.toMatchObject({ code: 'KNOWLEDGE_CONDITION_INVALID' })
    expect(await client`SELECT id FROM knowledge_candidate_restructures WHERE import_id=${record.id}`).toHaveLength(0)
    const fixed = { ...request, relations: [{ id: relations[0]!.id, expectedRevision: 1, action: 'reject' }, request.relations[1]!, { id: relations[2]!.id, expectedRevision: 1, action: 'reject' }] }
    const ready = await service.restructurePreview(actor, record.id, fixed)
    expect(ready.canApply).toBe(true)
    await service.restructureCandidates(actor, record.id, { request: fixed, fingerprint: ready.fingerprint }, 'merge')
    const merged = await service.candidate(actor, record.id, ready.outputs[0]!.id)
    expect(merged.derivedFromIds).toEqual(entities.slice(0, 2).map(item => item.id))
    expect((await service.candidate(actor, record.id, relations[0]!.id)).decision).toBe('rejected')
    const kept = await service.candidate(actor, record.id, relations[1]!.id)
    expect(kept.proposal).toMatchObject({ fromKey: merged.temporaryKey, toKey: entities[2]!.temporaryKey, condition: relations[1]!.proposal?.kind === 'relation' ? relations[1]!.proposal.condition : null })
    expect(await service.candidate(actor, record.id, entities[2]!.id)).toEqual(entities[2]!)
  })
  test('restructure CAS, evidence checks and deferred database constraints prevent partial or stale candidate transformations', async () => {
    const { record, candidate, list, base } = await updateFixture()
    if (candidate.proposal?.kind !== 'entity') throw new Error('Expected entity')
    const { kind: _kind, key: _key, ...fields } = candidate.proposal, relation = list.find(item => item.kind === 'relation')!
    const request = { operationKey: crypto.randomUUID(), kind: 'split', sources: [{ id: candidate.id, expectedRevision: 1 }], outputs: ['First', 'Second'].map(title => ({ ...fields, primaryBaseId: base.id, content: { ...fields.content, title } })), relations: [{ id: relation.id, expectedRevision: 1, action: 'rewrite', fromOutput: 0, toOutput: null }], reason: 'Review the split' }
    const invalid = { ...request, outputs: request.outputs.map(item => ({ ...item, evidence: [{ ...item.evidence[0]!, quote: 'Invented evidence' }] })) }, bad = await service.restructurePreview(actor, record.id, invalid)
    expect(bad.canApply).toBe(false); expect(bad.outputs.every(item => item.issues.some(issue => issue.code === 'INVALID_QUOTE'))).toBe(true)
    await expect(service.restructureCandidates(actor, record.id, { request: invalid, fingerprint: bad.fingerprint }, 'invalid')).rejects.toMatchObject({ code: 'KNOWLEDGE_CONDITION_INVALID' })
    const preview = await service.restructurePreview(actor, record.id, request)
    await service.editCandidate(actor, record.id, relation.id, { expectedRevision: 1, proposal: { ...relation.proposal, rationale: 'New relation explanation' } }, 'concurrent-edge')
    await expect(service.restructureCandidates(actor, record.id, { request, fingerprint: preview.fingerprint }, 'stale-edge')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    const fresh = { ...request, relations: [{ ...request.relations[0]!, expectedRevision: 2 }] }, current = await service.restructurePreview(actor, record.id, fresh)
    await service.editCandidate(actor, record.id, candidate.id, { expectedRevision: 1, proposal: { ...candidate.proposal, notes: 'New source curation' } }, 'concurrent-source')
    await expect(service.restructureCandidates(actor, record.id, { request: fresh, fingerprint: current.fingerprint }, 'stale-source')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    expect(await client`SELECT id FROM knowledge_candidate_restructures WHERE import_id=${record.id}`).toHaveLength(0)
    const hash = 'a'.repeat(64)
    await expect((async () => { await client`INSERT INTO knowledge_candidate_restructures(id,import_id,kind,source_candidate_ids,output_candidate_ids,request_hash,preview_hash,snapshot_json,created_by) VALUES ('incomplete-operation',${record.id},'split',${[candidate.id]},${['missing-one','missing-two']},${hash},${hash},'{}','admin')` })()).rejects.toMatchObject({ code: '23514' })
    expect((await service.candidate(actor, record.id, candidate.id)).supersededByRestructureId).toBeNull()
  })

  test('stable entity merge explicitly rebinds pending relations using new exact references and preserves accepted candidate history', async () => {
    const { record, list, candidate, target } = await updateFixture()
    const first = await service.acceptCandidate(actor, record.id, candidate.id, { expectedRevision: candidate.revision, expectedGraphRevision: null }, 'accept-first-merge-source')
    const secondCandidate = list.find(item => item.kind === 'entity' && item.id !== candidate.id)!
    const second = await service.acceptCandidate(actor, record.id, secondCandidate.id, { expectedRevision: secondCandidate.revision, expectedGraphRevision: null }, 'accept-second-merge-endpoint')
    const source = await admin.getEntity(actor, first.materializedEntityId!), relation = list.find(item => item.kind === 'relation')!
    const request = { operationKey: crypto.randomUUID(), target: { id: target.id, expectedRevision: target.revision }, sources: [{ id: source.id, expectedRevision: source.revision }], content: target.version.content, reason: 'Merge accepted source without rewriting accepted history' }
    const initial = await admin.mergePreview(actor, request)
    expect(initial.candidateRelations).toHaveLength(1); expect(initial.blockers).toContainEqual({ code: 'missing_candidate_decision', id: relation.id })
    const ready = await admin.mergePreview(actor, { ...request, candidateRelations: [{ id: relation.id, expectedRevision: relation.revision, action: 'rebind' }] })
    expect(ready.canApply).toBe(true); expect(ready.proposed.sources).toHaveLength(2)
    const result = await admin.merge(actor, { request: ready.request, fingerprint: ready.fingerprint }, 'merge-accepted-source')
    expect(result.candidateIds).toHaveLength(1)
    expect(await service.candidate(actor, record.id, first.id)).toEqual(first)
    expect(await service.candidate(actor, record.id, second.id)).toEqual(second)
    const proxy = await service.candidate(actor, record.id, result.candidateIds[0]!)
    expect(proxy).toMatchObject({ decision: 'accepted', materializedEntityId: target.id, materializedEntityVersionId: result.entityVersionId })
    const rebound = await service.candidate(actor, record.id, relation.id)
    expect(rebound).toMatchObject({ decision: 'pending', revision: relation.revision + 1, raw: relation.raw, proposal: { fromKey: proxy.temporaryKey, toKey: second.temporaryKey, extractorConfidence: null } })
    const graphRevision = Number((await client`SELECT revision FROM knowledge_graph_state WHERE namespace='platform'`)[0]!.revision)
    const accepted = await service.acceptCandidate(actor, record.id, rebound.id, { expectedRevision: rebound.revision, expectedGraphRevision: graphRevision }, 'accept-rebound')
    expect((await graph.get(actor, accepted.materializedRelationId!)).version.content).toMatchObject({ fromVersionId: result.entityVersionId, toVersionId: second.materializedEntityVersionId })
    expect((await admin.getEntity(actor, source.id)).mergedIntoId).toBe(target.id)
  })

  test('merge blocks collapsed pending self relations and invalidates a preview when candidate content changes', async () => {
    const { record, list, candidate } = await updateFixture()
    const accepted = []
    for (const item of list.filter(item => item.kind === 'entity')) accepted.push(await service.acceptCandidate(actor, record.id, item.id, { expectedRevision: item.revision, expectedGraphRevision: null }, 'accept-merge-cycle'))
    const target = await admin.getEntity(actor, accepted[0]!.materializedEntityId!), source = await admin.getEntity(actor, accepted[1]!.materializedEntityId!), relation = list.find(item => item.kind === 'relation')!
    const request = { operationKey: crypto.randomUUID(), target: { id: target.id, expectedRevision: 1 }, sources: [{ id: source.id, expectedRevision: 1 }], content: target.version.content, reason: 'Merge endpoint identities with a pending self edge', candidateRelations: [{ id: relation.id, expectedRevision: 1, action: 'rebind' }] }
    const blocked = await admin.mergePreview(actor, request)
    expect(blocked.blockers).toContainEqual({ code: 'candidate_self_relation', id: relation.id })
    await expect(admin.merge(actor, { request: blocked.request, fingerprint: blocked.fingerprint }, 'blocked-self')).rejects.toMatchObject({ code: 'KNOWLEDGE_RELATION_INVALID' })
    const ready = await admin.mergePreview(actor, { ...request, candidateRelations: [{ id: relation.id, expectedRevision: 1, action: 'reject' }] })
    expect(ready.canApply).toBe(true)
    const edited = await service.editCandidate(actor, record.id, relation.id, { expectedRevision: 1, proposal: { ...relation.proposal, rationale: 'Concurrent source interpretation' } }, 'concurrent-relation')
    await expect(admin.merge(actor, { request: ready.request, fingerprint: ready.fingerprint }, 'stale-candidate')).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    expect((await admin.getEntity(actor, source.id)).archivedAt).toBeNull()
    const fresh = await admin.mergePreview(actor, { ...request, candidateRelations: [{ id: relation.id, expectedRevision: edited.revision, action: 'reject' }] })
    const result = await admin.merge(actor, { request: fresh.request, fingerprint: fresh.fingerprint }, 'reject-self')
    expect(result.candidateIds).toEqual([])
    expect((await service.candidate(actor, record.id, relation.id)).decision).toBe('rejected')
    expect((await service.candidate(actor, record.id, candidate.id)).decision).toBe('accepted')
    expect((await admin.getEntity(actor, source.id)).mergeHistory[0]!.targetVersionId).toBe(result.entityVersionId)
  })

  test('batch classification keeps source candidates unchanged, reports per-item conflicts, and creates independently reviewed exact relations once', async () => {
    const { base, record, list, candidate } = await updateFixture()
    const concept = await admin.createEntity(actor, { primaryBaseId: base.id, kind: 'concept', content: { ...(candidate.proposal!.kind === 'entity' ? candidate.proposal!.content : {}), title: 'Controlled facial performance', projections: [] } }, 'classification-concept')
    const second = list.find(item => item.kind === 'entity' && item.id !== candidate.id)!, originalRelation = list.find(item => item.kind === 'relation')!
    await service.editCandidate(actor, record.id, second.id, { expectedRevision: 1, proposal: second.proposal }, 'stale-classification-source')
    const input = { items: [candidate, second, originalRelation].map(item => ({ id: item.id, expectedRevision: 1 })), change: { kind: 'classify', operationKey: crypto.randomUUID(), concept: { entityId: concept.id, versionId: concept.headVersionId, expectedRevision: 1 }, condition: null, reason: 'Curator maps these instructions to facial performance' } }
    const revision = Number((await client`SELECT revision FROM knowledge_graph_state WHERE namespace='platform'`)[0]!.revision)
    const responses = await Promise.all([service.batchCandidates(actor, record.id, input, 'classification-one'), service.batchCandidates(actor, record.id, input, 'classification-two')])
    expect(responses[0]).toEqual(responses[1]); const results = responses[0]!.results
    expect(results.map(item => item.ok)).toEqual([true, false, false]); expect(results[1]!.code).toBe('KNOWLEDGE_REVISION_CONFLICT'); expect(results[2]!.code).toBe('KNOWLEDGE_CONDITION_INVALID')
    expect(await service.candidate(actor, record.id, candidate.id)).toEqual(candidate)
    expect(Number((await client`SELECT revision FROM knowledge_graph_state WHERE namespace='platform'`)[0]!.revision)).toBe(revision)
    const classification = await service.candidate(actor, record.id, results[0]!.relationCandidateId!), reference = await service.candidate(actor, record.id, results[0]!.referenceCandidateId!)
    expect(classification).toMatchObject({ decision: 'pending', issues: [], proposal: { relationType: 'classified_as', origin: 'curator_assertion', fromKey: candidate.temporaryKey, toKey: reference.temporaryKey, extractorConfidence: null } })
    expect(classification.proposal!.evidence).toEqual(candidate.proposal!.evidence)
    expect(reference).toMatchObject({ decision: 'accepted', materializedEntityId: concept.id, materializedEntityVersionId: concept.headVersionId, reference: { purpose: 'classification', entityId: concept.id, versionId: concept.headVersionId } })
    expect((await admin.getEntity(actor, concept.id)).versions).toHaveLength(1)
    expect((await service.candidates(actor, record.id, {})).total).toBe(list.length + 2)
    await expect(service.acceptCandidate(actor, record.id, classification.id, { expectedRevision: 1, expectedGraphRevision: revision }, 'premature-classification')).rejects.toMatchObject({ code: 'KNOWLEDGE_DEPENDENCY_MISSING' })
    const duplicate = await service.batchCandidates(actor, record.id, { ...input, items: [input.items[0]], change: { ...input.change, operationKey: crypto.randomUUID() } }, 'duplicate-classification')
    expect(duplicate.results[0]!.code).toBe('KNOWLEDGE_RELATION_DUPLICATE')
    const accepted = await service.acceptCandidate(actor, record.id, candidate.id, { expectedRevision: 1, expectedGraphRevision: null }, 'accept-classified-entry')
    const linked = await service.acceptCandidate(actor, record.id, classification.id, { expectedRevision: 1, expectedGraphRevision: revision + 1 }, 'accept-classification')
    expect((await graph.get(actor, linked.materializedRelationId!)).version).toMatchObject({ reviewState: 'draft', content: { fromVersionId: accepted.materializedEntityVersionId, toVersionId: concept.headVersionId } })
    expect((await admin.getEntity(actor, concept.id)).reviewState).toBe('draft')
    const retriedAfterAcceptance = await service.batchCandidates(actor, record.id, input, 'retry-original-receipt')
    expect(retriedAfterAcceptance.results[0]).toEqual(results[0])
  })
  test('classification pins concept versions, rejects stale or invalid selections and preserves distinct conditional candidates', async () => {
    const { base, record, candidate } = await updateFixture()
    if (candidate.proposal?.kind !== 'entity') throw new Error('Entity fixture required')
    const concept = await admin.createEntity(actor, { primaryBaseId: base.id, kind: 'concept', content: { ...candidate.proposal.content, title: 'Voice control', projections: [] } }, 'concept')
    const change = { kind: 'classify', operationKey: crypto.randomUUID(), concept: { entityId: concept.id, versionId: concept.headVersionId, expectedRevision: 1 }, reason: 'Classify by explicit source scope', condition: { all: [{ field: 'stage', op: 'eq', value: 'video_prompt' }, { field: 'speech.mode', op: 'eq', value: 'synchronous' }] } }
    const items = [{ id: candidate.id, expectedRevision: 1 }]
    const first = await service.batchCandidates(actor, record.id, { items, change }, 'conditional-classification')
    expect(first.results[0]!.ok).toBe(true)
    const reordered = await service.batchCandidates(actor, record.id, { items, change: { ...change, operationKey: crypto.randomUUID(), condition: { all: [...change.condition.all].reverse() } } }, 'same-condition')
    expect(reordered.results[0]!.code).toBe('KNOWLEDGE_RELATION_DUPLICATE')
    const parallel = await service.batchCandidates(actor, record.id, { items, change: { ...change, operationKey: crypto.randomUUID(), condition: null } }, 'unconditional-classification')
    expect(parallel.results[0]!.ok).toBe(true); expect(parallel.results[0]!.referenceCandidateId).toBe(first.results[0]!.referenceCandidateId)
    const referenceBefore = await service.candidate(actor, record.id, first.results[0]!.referenceCandidateId!)
    const revised = await admin.createEntityVersion(actor, concept.id, { expectedRevision: 1, content: { ...concept.version.content, title: 'Revised voice concept' } }, 'change-concept')
    const count = (await service.candidates(actor, record.id, {})).total
    const stale = await service.batchCandidates(actor, record.id, { items, change: { ...change, operationKey: crypto.randomUUID() } }, 'stale-concept')
    expect(stale.results[0]!.code).toBe('KNOWLEDGE_REVISION_CONFLICT'); expect((await service.candidates(actor, record.id, {})).total).toBe(count)
    const oldRelation = await service.candidate(actor, record.id, first.results[0]!.relationCandidateId!)
    await service.decideCandidate(actor, record.id, oldRelation.id, { expectedRevision: 1, decision: 'rejected', reason: 'Replace the old concept version explicitly' }, 'reject-stale-classification')
    const replacement = await service.batchCandidates(actor, record.id, { items, change: { ...change, operationKey: crypto.randomUUID(), concept: { entityId: revised.id, versionId: revised.headVersionId, expectedRevision: 2 } } }, 'current-concept')
    expect(replacement.results[0]!.ok).toBe(true); expect(replacement.results[0]!.referenceCandidateId).not.toBe(first.results[0]!.referenceCandidateId)
    expect(await service.candidate(actor, record.id, referenceBefore.id)).toEqual(referenceBefore)
    const protectedResult = await service.batchCandidates(actor, record.id, { items: [{ id: referenceBefore.id, expectedRevision: 1 }], change: { ...change, operationKey: crypto.randomUUID() } }, 'cannot-classify-reference')
    expect(protectedResult.results[0]!.code).toBe('KNOWLEDGE_REFERENCE_PROTECTED')
    await expect(service.batchCandidates({ ...actor, role: 'user' }, record.id, { items, change }, 'forged-classification')).rejects.toMatchObject({ status: 403 })
  })

  test('classification cannot certify invalid evidence, use a non-concept target or write through an archived concept', async () => {
    const { base, record, candidate, list, target } = await updateFixture()
    if (candidate.proposal?.kind !== 'entity') throw new Error('Entity fixture required')
    const concept = await admin.createEntity(actor, { primaryBaseId: base.id, kind: 'concept', content: { ...candidate.proposal.content, title: 'Verified taxonomy selection', projections: [] } }, 'concept')
    const invalid = await service.editCandidate(actor, record.id, candidate.id, { expectedRevision: 1, proposal: { ...candidate.proposal, evidence: candidate.proposal.evidence.map(evidence => ({ ...evidence, quote: 'An invented quotation' })) } }, 'invalid-evidence')
    const change = { kind: 'classify', operationKey: crypto.randomUUID(), concept: { entityId: concept.id, versionId: concept.headVersionId, expectedRevision: 1 }, reason: 'Classification is not evidence approval' }
    const badSource = await service.batchCandidates(actor, record.id, { items: [{ id: invalid.id, expectedRevision: invalid.revision }], change }, 'invalid-source-classification')
    expect(badSource.results[0]!.code).toBe('KNOWLEDGE_CONDITION_INVALID')
    expect((await service.candidate(actor, record.id, candidate.id)).issues).toEqual(invalid.issues)
    const valid = list.find(item => item.kind === 'entity' && item.id !== candidate.id)!, items = [{ id: valid.id, expectedRevision: 1 }]
    const wrongKind = await service.batchCandidates(actor, record.id, { items, change: { ...change, concept: { entityId: target.id, versionId: target.headVersionId, expectedRevision: 1 } } }, 'wrong-kind-classification')
    expect(wrongKind.results[0]!.code).toBe('KNOWLEDGE_CONDITION_INVALID')
    const invalidText = await service.batchCandidates(actor, record.id, { items, change: { ...change, reason: 'bad text' + String.fromCharCode(0) } }, 'invalid-reason')
    expect(invalidText.results[0]!.code).toBe('KNOWLEDGE_CONDITION_INVALID')
    await admin.archiveEntity(actor, concept.id, { expectedRevision: 1, impactHash: (await admin.entityImpact(actor, concept.id)).fingerprint, reason: 'Retire classification target' }, 'archive-concept')
    const archived = await service.batchCandidates(actor, record.id, { items, change: { ...change, concept: { ...change.concept, expectedRevision: 2 } } }, 'archived-classification')
    expect(archived.results[0]!.code).toBe('KNOWLEDGE_REFERENCE_PROTECTED')
    expect((await service.candidates(actor, record.id, {})).total).toBe(list.length)
    expect(await client`SELECT id FROM knowledge_audit_events WHERE action='candidate.classify' AND target_id IN (${candidate.id},${valid.id})`).toHaveLength(0)
  })

})
