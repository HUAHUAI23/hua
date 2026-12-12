// Isolated browser integration fixture: real PostgreSQL, real HTTP routes and
// actual filesystem objects. Authentication is deterministic test-only input.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { KnowledgeEntityContentSchema } from '@mina/contracts/modules/knowledge'
import { Hono } from 'hono'
import { normalizePostgresUrl } from '../db/database-url'
import { createKnowledgeTables } from './db/create-knowledge-tables'
import { HttpError } from '../lib/http/http-error'
import type { AccountsService } from '../modules/accounts/accounts.service'
import type { AuthActor } from '../modules/accounts/auth-context'
import { textHash } from '../modules/knowledge/domain/content-fingerprint'
import { KnowledgeGraphService } from '../modules/knowledge/knowledge-graph.service'
import { DrizzleKnowledgeGraphRepository } from '../modules/knowledge/repositories/drizzle-knowledge-graph.repository'
import { KnowledgeIngestionService } from '../modules/knowledge/knowledge-ingestion.service'
import { DrizzleKnowledgeJobsRepository } from '../modules/knowledge/repositories/drizzle-knowledge-jobs.repository'
import { DrizzleKnowledgeIngestionRepository } from '../modules/knowledge/repositories/drizzle-knowledge-ingestion.repository'
import { KnowledgeWorker } from '../modules/knowledge/workers/knowledge-worker'
import { IngestKnowledgeSource } from '../modules/knowledge/workers/ingest-knowledge-source'
import { ExtractKnowledgeSource } from '../modules/knowledge/workers/extract-knowledge-source'
import { KnowledgeExtractionService } from '../modules/knowledge/knowledge-extraction.service'
import { KnowledgeModelProfilesService } from '../modules/knowledge/knowledge-model-profiles.service'
import { DrizzleKnowledgeExtractionRepository } from '../modules/knowledge/repositories/drizzle-knowledge-extraction.repository'
import { DrizzleKnowledgeCandidatesRepository } from '../modules/knowledge/repositories/drizzle-knowledge-candidates.repository'
import { DrizzleKnowledgeModelProfilesRepository } from '../modules/knowledge/repositories/drizzle-knowledge-model-profiles.repository'
import { DrizzleKnowledgePlatformCallsRepository } from '../modules/knowledge/repositories/drizzle-knowledge-platform-calls.repository'
import { DrizzleKnowledgeUsageRepository } from '../modules/knowledge/repositories/drizzle-knowledge-usage.repository'
import { KnowledgeUsageService } from '../modules/knowledge/knowledge-usage.service'
import { PlatformKnowledgeModel } from '../modules/knowledge/providers/platform-knowledge-model'
import { AesGcmSecretBox } from '../lib/crypto/secret-box'
import { ModelProviderQueue } from '../lib/ai/provider-queue'
import type { KnowledgeDocumentStore } from '../modules/knowledge/providers/knowledge-document.port'
import { KnowledgeAdminService } from '../modules/knowledge/knowledge-admin.service'
import { createKnowledgeAdminRoutes } from '../modules/knowledge/knowledge-admin.routes'
import { DrizzleKnowledgeContentRepository } from '../modules/knowledge/repositories/drizzle-knowledge-content.repository'

import { KnowledgePublicationService } from '../modules/knowledge/knowledge-publication.service'
import { KnowledgeLabService } from '../modules/knowledge/knowledge-lab.service'
import { KnowledgeRuntimeService } from '../modules/knowledge/knowledge-runtime.service'
import { DrizzleKnowledgePublicationRepository } from '../modules/knowledge/repositories/drizzle-knowledge-publication.repository'
import { DrizzleKnowledgeIndexRepository } from '../modules/knowledge/repositories/drizzle-knowledge-index.repository'
import { DrizzleKnowledgeLabRepository } from '../modules/knowledge/repositories/drizzle-knowledge-lab.repository'
import { DrizzleKnowledgeRuntimeRepository } from '../modules/knowledge/repositories/drizzle-knowledge-runtime.repository'
import { BuildKnowledgeIndex } from '../modules/knowledge/workers/build-knowledge-index'
import { EvaluateKnowledge } from '../modules/knowledge/workers/evaluate-knowledge'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
if (!url || process.env.NODE_ENV !== 'test') throw new Error('This fixture requires NODE_ENV=test and a disposable MINA_POSTGRES_TEST_DATABASE_URL.')
const schema = `knowledge_browser_${crypto.randomUUID().replaceAll('-', '')}`
const control = postgres(normalizePostgresUrl(url), { max: 1, prepare: false, onnotice: () => {} })
await control.unsafe(`CREATE SCHEMA "${schema}"`)
const parsed = new URL(normalizePostgresUrl(url)); parsed.searchParams.set('search_path', `${schema},public`)
const client = postgres(parsed.toString(), { max: 5, prepare: false, onnotice: () => {} })
const directory = await mkdtemp(join(tmpdir(), 'mina-knowledge-browser-'))
await client.unsafe('CREATE TABLE chat_assistant_runs(id text primary key); CREATE TABLE agent_llm_calls(id text primary key, prompt_source text not null);')
await createKnowledgeTables(client)
const contentRepository = new DrizzleKnowledgeContentRepository(drizzle({ client }))
const store: KnowledgeDocumentStore = {
  async storeText(text) { const objectKey = crypto.randomUUID(); const body = Buffer.from(text); await writeFile(join(directory, objectKey), body); const stored = await readFile(join(directory, objectKey)); if (!stored.equals(body)) throw new Error('Source read-back mismatch'); return { objectKey, originalHash: textHash(text) } },
  async storeRaw(body, extension) { const { createHash } = await import('node:crypto'); const originalHash = createHash('sha256').update(body).digest('hex'); const objectKey = `${originalHash}.${extension}`; await writeFile(join(directory, objectKey), body); return { objectKey, originalHash } },
  async read(key) { if (!/^[a-f0-9-]+(?:\.(pdf|docx?|txt|md))?$/.test(key)) throw new Error('Invalid fixture key'); return { body: await readFile(join(directory, key)), contentType: 'text/plain' } },
  async discard(key) { if (!/^[a-f0-9-]+(?:\.(pdf|docx?|txt|md))?$/.test(key)) throw new Error('Invalid fixture key'); await rm(join(directory, key), { force: true }) },
}
const service = new KnowledgeAdminService(contentRepository, store)
const jobs = new DrizzleKnowledgeJobsRepository(drizzle({ client })), ingestionRepository = new DrizzleKnowledgeIngestionRepository(drizzle({ client }))
const profiles = new DrizzleKnowledgeModelProfilesRepository(drizzle({ client })), calls = new DrizzleKnowledgePlatformCallsRepository(drizzle({ client }))
const box = new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(5)]]) })
const profileService = new KnowledgeModelProfilesService(profiles, box, async () => {})
const failedModels = new Set<string>()
// Real SDK serialization and ledger; this process can never contact a supplier.
const model = new PlatformKnowledgeModel(profiles, calls, box, { async assertOutboundAllowed() {} }, { async request(input) {
  const body = JSON.parse(input.body as string) as { model: string; messages: { content: string }[]; input?: string | string[]; dimensions?: number }
  if (body.input !== undefined) return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ object: 'list', model: body.model, data: [{ object: 'embedding', index: 0, embedding: [1, ...Array((body.dimensions ?? 3) - 1).fill(0)] }], usage: { prompt_tokens: 100, total_tokens: 100 } })) }
  if (body.model.startsWith('unknown-once-') && !failedModels.has(body.model)) { failedModels.add(body.model); throw new Error('Fixture response interrupted after dispatch.') }
  let response: unknown = { entities: [], relations: [], missingSections: [], observations: [] }
  if (body.model.startsWith('curation-')) {
    const prompt = JSON.parse(body.messages[1]!.content) as { OWNED: { id: string; quote: string }[]; CATALOG?: { key: string }[] }, span = prompt.OWNED[0]!
    response = {
      entities: (body.model.startsWith('curation-batch-') ? Array.from({ length: 27 }, (_, index) => `Batch candidate ${String(index).padStart(2, '0')}`) : ['Keep the exception', 'Retain identity', 'Check unsupported claim']).map((title, index) => ({ kind: 'entity', key: `entry_${index}`, entityKind: 'rule', content: KnowledgeEntityContentSchema.parse({ title, content: { principle: 'Retain the original rule and its exception.' }, applicability: { stages: ['video_prompt'] }, provenanceKind: 'documented', projections: [{ stage: 'video_prompt', slot: 'performance', text: 'Keep the rule and exception together.' }] }), evidence: [{ spanId: span.id, quote: index === 2 ? 'The original never said this.' : span.quote }] })),
      relations: [{ kind: 'relation', key: 'dependency', relationType: 'requires', fromKey: 'entry_0', toKey: 'entry_1', origin: 'documented', rationale: 'Preserve these rules together.', evidence: [{ spanId: span.id, quote: span.quote }] }, ...(body.model.startsWith('curation-catalog-') && prompt.CATALOG?.[0] ? [{ kind: 'relation', key: 'category', relationType: 'classified_as', fromKey: 'entry_0', toKey: prompt.CATALOG[0].key, origin: 'inferred', rationale: 'Classify the source instruction under its selected concept.', evidence: [{ spanId: span.id, quote: span.quote }] }] : [])],
      missingSections: ['Chapter 2 was not provided'], observations: [],
    }
  }
  return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ id: crypto.randomUUID(), object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(response) }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 } })) }
} }, new ModelProviderQueue(4), new ModelProviderQueue(2), { dailyUsd: 25, jobUsd: 5 })
const extractionRepository = new DrizzleKnowledgeExtractionRepository(drizzle({ client }))
const labRepository = new DrizzleKnowledgeLabRepository(drizzle({ client })), runtime = new KnowledgeRuntimeService(new DrizzleKnowledgeRuntimeRepository(drizzle({ client })), model, { async assertOutboundAllowed() {} })
const worker = new KnowledgeWorker(jobs, { ingest: new IngestKnowledgeSource(jobs, ingestionRepository, store), extract: new ExtractKnowledgeSource(jobs, extractionRepository, model), index: new BuildKnowledgeIndex(jobs, new DrizzleKnowledgeIndexRepository(drizzle({ client })), model), evaluate: new EvaluateKnowledge(jobs, labRepository, runtime) }, { pollMs: 100 })
const ingestion = new KnowledgeIngestionService(ingestionRepository, jobs, contentRepository, store, () => { void worker.tick() })
const extraction = new KnowledgeExtractionService(extractionRepository, new DrizzleKnowledgeCandidatesRepository(drizzle({ client })), () => { void worker.tick() })
const usage = new KnowledgeUsageService(new DrizzleKnowledgeUsageRepository(drizzle({ client })), { dailyUsd: 25, jobUsd: 5 })
worker.start()
const revoked = new Set<string>()
const actor = (token: string): AuthActor => ({ userId: token, accountId: `account-${token}`, role: token.startsWith('admin-') && !revoked.has(token) ? 'admin' : 'user' })
const app = new Hono().onError((error, c) => error instanceof HttpError ? c.json({ error: { code: error.code, message: error.fallbackMessage } }, error.status) : (console.error(error), c.json({ error: { code: 'INTERNAL', message: 'Fixture request failed.' } }, 500)))
  .get('/health', c => c.json({ ok: true }))
  .post('/api/test/revoke', async c => { revoked.add((await c.req.json()).token); return c.json({ ok: true }) })
  .route('/api/admin/knowledge', createKnowledgeAdminRoutes(service, { getActorForSessionToken: async (token: string) => actor(token) } as unknown as AccountsService, new KnowledgeGraphService(new DrizzleKnowledgeGraphRepository(drizzle({ client }))), profileService, ingestion, extraction, usage, new KnowledgePublicationService(new DrizzleKnowledgePublicationRepository(drizzle({ client })), () => { void worker.tick() }), new KnowledgeLabService(labRepository, runtime, () => { void worker.tick() })))
const server = Bun.serve({ hostname: '127.0.0.1', port: 3136, fetch: app.fetch })
let stopping = false
async function shutdown() {
  if (stopping) return; stopping = true
  worker.stop(); await server.stop(true); if (!await worker.drain(5000)) worker.abort(); await worker.drain(1000); await client.end(); await control.unsafe(`DROP SCHEMA "${schema}" CASCADE`); await control.end(); await rm(directory, { recursive: true, force: true }); process.exit(0)
}
process.on('SIGTERM', () => void shutdown()); process.on('SIGINT', () => void shutdown())
