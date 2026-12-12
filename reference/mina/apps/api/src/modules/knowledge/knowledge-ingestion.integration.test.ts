import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { Hono } from 'hono'
import { KnowledgeJobDetailSchema, KnowledgeUploadPreviewSchema, type KnowledgeDocumentVersion } from '@mina/contracts/modules/knowledge'
import { drizzle } from 'drizzle-orm/postgres-js'
import { normalizePostgresUrl } from '../../db/database-url'
import { createKnowledgeTables } from '../../test/db/create-knowledge-tables'
import { HttpError } from '../../lib/http/http-error'
import { FakeObjectStorage } from '../../test/doubles/storage/fake-object-storage'
import { pdf, docx } from '../../test/builders/document-attachments'
import type { AuthActor } from '../accounts/auth-context'
import type { AccountsService } from '../accounts/accounts.service'
import { DrizzleKnowledgeContentRepository } from './repositories/drizzle-knowledge-content.repository'
import { DrizzleKnowledgeJobsRepository } from './repositories/drizzle-knowledge-jobs.repository'
import { DrizzleKnowledgeIngestionRepository } from './repositories/drizzle-knowledge-ingestion.repository'
import { KnowledgeIngestInputSchema } from './repositories/knowledge-ingestion.repository'
import { PlatformKnowledgeDocumentStore } from './providers/platform-knowledge-document-store'
import { KnowledgeAdminService } from './knowledge-admin.service'
import { KnowledgeIngestionService } from './knowledge-ingestion.service'
import { createKnowledgeAdminRoutes } from './knowledge-admin.routes'
import { IngestKnowledgeSource } from './workers/ingest-knowledge-source'
import { KnowledgeWorker } from './workers/knowledge-worker'
import { contentFingerprint, textHash } from './domain/content-fingerprint'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const actor: AuthActor = { userId: 'admin', accountId: 'admin-account', role: 'admin' }
const until = async (predicate: () => Promise<boolean>) => { const deadline = Date.now() + 5000; while (!await predicate()) { if (Date.now() > deadline) throw new Error('Timed out waiting for knowledge task.'); await Bun.sleep(20) } }
describe.skipIf(!url)('knowledge source ingestion on PostgreSQL', () => {
  const schema = `knowledge_ingest_${crypto.randomUUID().replaceAll('-', '')}`
  const objects = new FakeObjectStorage('test', 'platform'), store = new PlatformKnowledgeDocumentStore(objects)
  let control: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, content: DrizzleKnowledgeContentRepository, admin: KnowledgeAdminService, jobs: DrizzleKnowledgeJobsRepository, repository: DrizzleKnowledgeIngestionRepository, service: KnowledgeIngestionService, handler: IngestKnowledgeSource, app: Hono
  const metadata = async () => ({ baseId: (await admin.createBase(actor, { key: `base-${crypto.randomUUID()}`, content: { name: 'Sources', enabledStages: ['video_prompt'] } }, 'base')).id, title: 'Source manual', sourceMetadata: { usageNotes: 'Test source', missingSections: ['Chapter 2 was not supplied'] } })
  const upload = async (value: unknown, file: File, token = 'admin') => { const body = new FormData(); body.set('metadata', JSON.stringify(value)); body.set('file', file); return app.request('/admin/knowledge/uploads', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body }) }
  const preview = async (file: File, query = '') => { const body = new FormData(); body.set('file', file); return app.request(`/admin/knowledge/uploads/preview${query}`, { method: 'POST', headers: { Authorization: 'Bearer admin' }, body }) }
  beforeAll(async () => {
    control = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} }); await control.unsafe(`CREATE SCHEMA "${schema}"`)
    const parsed = new URL(normalizePostgresUrl(url!)); parsed.searchParams.set('search_path', `${schema},public`)
    client = postgres(parsed.toString(), { max: 5, prepare: false, onnotice: () => {} })
    await client.unsafe('CREATE TABLE chat_assistant_runs(id text primary key); CREATE TABLE agent_llm_calls(id text primary key, prompt_source text not null);'); await createKnowledgeTables(client)
    const db = drizzle({ client }); content = new DrizzleKnowledgeContentRepository(db); admin = new KnowledgeAdminService(content, store); jobs = new DrizzleKnowledgeJobsRepository(db); repository = new DrizzleKnowledgeIngestionRepository(db)
    service = new KnowledgeIngestionService(repository, jobs, content, store); handler = new IngestKnowledgeSource(jobs, repository, store)
    const accounts = { getActorForSessionToken: async (token: string) => ({ ...actor, role: token === 'admin' ? 'admin' : 'user' }) } as unknown as AccountsService
    app = new Hono().onError((error, c) => error instanceof HttpError ? c.json({ error: { code: error.code } }, error.status) : c.json({ error: { code: 'INTERNAL', message: error.message } }, 500)).route('/admin/knowledge', createKnowledgeAdminRoutes(admin, accounts, undefined, undefined, service))
  }, 30000)
  beforeEach(async () => { await client`TRUNCATE knowledge_jobs CASCADE` })
  afterAll(async () => { if (client) await client.end(); if (control) { await control.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await control.end() } })

  test('multipart upload is idempotent, preserves the exact raw file, and creates anchored source spans', async () => {
    const input = await metadata(), text = '# 表演\n\n微笑🙂保持闭唇。\n例外：最后 0.4 秒可以说话。\n\n## 限制\n\n此例只适用于指定模型。'
    const file = new File([text], 'manual.md', { type: 'text/markdown' })
    const responses = await Promise.all([upload(input, file), upload(input, file)])
    expect(responses.map(r => r.status)).toEqual([202, 202])
    const parsedJobs = await Promise.all(responses.map(async r => KnowledgeJobDetailSchema.parse(await r.json())))
    const first = parsedJobs[0]!, second = parsedJobs[1]!
    expect(first.id).toBe(second.id); expect(first.state).toBe('queued'); expect(first.total).toBe(1)
    expect(JSON.stringify(first)).not.toContain('objectKey')
    const worker = new KnowledgeWorker(jobs, { ingest: handler }, { pollMs: 20 })
    try { worker.start(); await until(async () => (await jobs.get(first.id))?.state === 'succeeded') } finally { worker.stop(); expect(await worker.drain(1000)).toBe(true) }
    const detail = await service.detail(actor, first.id)
    expect(detail.succeeded).toBe(1); expect(detail.sourceVersions).toHaveLength(1)
    const source = detail.sourceVersions[0]!, version = await admin.getDocumentVersion(actor, source.documentId, source.versionId)
    expect(version.text).toBe(text); expect(version.originalHash).toBe(textHash(text))
    expect(version.parserVersion).toBe('document-text-v1:text:knowledge-segments-v2')
    expect(version.sourceMetadata.missingSections).toEqual(['Chapter 2 was not supplied'])
    const evidence = version.spans.find(span => span.quote.includes('例外'))!
    expect(evidence.quote).toContain('保持闭唇'); expect(evidence.headingPath).toEqual(['表演'])
    expect(Array.from(text).slice(evidence.charStart, evidence.charEnd).join('')).toBe(evidence.quote)
    expect(version.spans.every(span => span.pageStart === null)).toBe(true)
    const download = await app.request(`/admin/knowledge/documents/${source.documentId}/versions/${source.versionId}/download`, { headers: { Authorization: 'Bearer admin' } })
    expect(download.status).toBe(200); expect(download.headers.get('Content-Disposition')).toContain('knowledge-source.md'); expect(await download.text()).toBe(text)
    expect(await client`SELECT id FROM knowledge_entities WHERE primary_base_id=${input.baseId}`).toHaveLength(0)
    const listed = await service.list(actor, { kind: 'ingest', state: 'succeeded', pageSize: 1 })
    expect(listed.total).toBe(1); expect(listed.items[0]?.id).toBe(first.id)
  })
  test('duplicate previews match exact original bytes across bases and historical versions without storing files or creating jobs', async () => {
    const input = await metadata(), text = `🙂 Exact source ${crypto.randomUUID()}\r\nKeep the exception.`
    const first = await admin.createDocument(actor, { ...input, text }, 'first')
    const second = await admin.createDocumentVersion(actor, first.documentId, { title: 'Duplicate observation', sourceMetadata: input.sourceMetadata, text, expectedRevision: 1 }, 'second')
    const third = await admin.createDocumentVersion(actor, first.documentId, { title: 'Current title', sourceMetadata: input.sourceMetadata, text: 'A different head', expectedRevision: 2 }, 'third')
    const otherInput = await metadata(), other = await admin.createDocument(actor, { ...otherInput, title: 'Another provenance', text }, 'other')
    const before = await objects.listObjects({ accountId: 'knowledge' })
    const response = await preview(new File([text], 'renamed.PDF', { type: 'application/octet-stream' }))
    expect(response.status).toBe(200); expect(response.headers.get('Cache-Control')).toContain('no-store')
    const result = KnowledgeUploadPreviewSchema.parse(await response.json())
    expect(result.originalHash).toBe(textHash(text)); expect(result.total).toBe(2)
    expect(result.items.find(item => item.document.id === first.documentId)).toMatchObject({ document: { headVersionId: third.id, revision: 3, title: 'Current title' }, version: { id: second.id, title: 'Duplicate observation', version: 2 }, base: { id: input.baseId, name: 'Sources' } })
    expect(result.items.some(item => item.document.id === other.documentId)).toBe(true)
    expect(JSON.stringify(result)).not.toContain('objectKey'); expect(JSON.stringify(result)).not.toContain('extractedText')
    expect((await service.previewUpload(actor, {}, new File([text.replaceAll('\r\n', '\n')], 'normalized.txt'))).total).toBe(0)
    expect(await objects.listObjects({ accountId: 'knowledge' })).toEqual(before)
    expect(await client`SELECT id FROM knowledge_jobs`).toHaveLength(0)
    await expect(service.previewUpload({ ...actor, role: 'user' }, {}, new File([text], 'private.txt'))).rejects.toMatchObject({ status: 403 })
  })
  test('matching source selection is explicit, checks current head before enqueue and preserves history', async () => {
    const input = await metadata(), text = `Duplicate with separate provenance ${crypto.randomUUID()}`, file = new File([text], 'original.txt')
    const original = await admin.createDocument(actor, { ...input, text }, 'original')
    const matched = (await service.previewUpload(actor, {}, file)).items[0]!
    const current = await admin.createDocumentVersion(actor, original.documentId, { title: 'Concurrent source', text: 'Current source body', sourceMetadata: input.sourceMetadata, expectedRevision: 1 }, 'concurrent')
    expect((await upload({ ...input, documentId: matched.document.id, expectedRevision: matched.document.revision }, file)).status).toBe(409)
    expect(await client`SELECT id FROM knowledge_jobs`).toHaveLength(0)
    const foreign = await metadata()
    expect((await upload({ ...input, baseId: foreign.baseId, documentId: original.documentId, expectedRevision: 2 }, file)).status).toBe(404)
    const selected = (await service.previewUpload(actor, {}, file)).items[0]!
    const job = await service.upload(actor, { ...input, title: 'Explicit linked version', sourceMetadata: { ...input.sourceMetadata, author: 'New curator' }, documentId: selected.document.id, expectedRevision: selected.document.revision }, file)
    const claim = (await jobs.claim('linked-duplicate', ['ingest'], 60000))!
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const saved = (await service.detail(actor, job.id)).sourceVersions[0]!, linked = await admin.getDocumentVersion(actor, saved.documentId, saved.versionId)
    expect(linked.documentId).toBe(original.documentId); expect(linked.version).toBe(3); expect(linked.originalHash).toBe(original.originalHash); expect(linked.sourceMetadata.author).toBe('New curator')
    expect((await admin.getDocumentVersion(actor, original.documentId, current.id)).text).toBe('Current source body')
    expect((await admin.getDocumentVersion(actor, original.documentId, original.id)).sourceMetadata.author).toBe('')
    const separate = await service.upload(actor, { ...input, title: 'Independent provenance' }, file)
    const separateClaim = (await jobs.claim('separate-duplicate', ['ingest'], 60000))!
    await handler.run(separateClaim, new AbortController().signal); await jobs.finish(separateClaim.lease)
    expect((await service.detail(actor, separate.id)).sourceVersions[0]!.documentId).not.toBe(original.documentId)
  })
  test('duplicate lookup paginates document identities and includes archived matches without allowing new versions', async () => {
    const input = await metadata(), text = `Paged duplicates ${crypto.randomUUID()}`, file = new File([text], 'source.txt')
    const sources: KnowledgeDocumentVersion[] = []
    for (let i = 0; i < 12; i++) sources.push(await admin.createDocument(actor, { ...input, title: `Source ${i}`, text }, `source-${i}`))
    await client`UPDATE knowledge_documents SET archived_at=clock_timestamp() WHERE id=${sources[0]!.documentId}`
    const first = await service.previewUpload(actor, {}, file), second = await service.previewUpload(actor, { page: 2 }, file)
    expect(first.total).toBe(12); expect(first.items).toHaveLength(10); expect(second.items).toHaveLength(2)
    expect(new Set([...first.items, ...second.items].map(item => item.document.id)).size).toBe(12)
    const archived = [...first.items, ...second.items].find(item => item.document.id === sources[0]!.documentId)!
    expect(archived.document.archivedAt).not.toBeNull()
    expect((await upload({ ...input, documentId: archived.document.id, expectedRevision: archived.document.revision }, file)).status).toBe(404)
    await client`UPDATE knowledge_bases SET archived_at=clock_timestamp() WHERE id=${input.baseId}`
    expect((await service.previewUpload(actor, {}, file)).items.every(item => item.base.archivedAt !== null)).toBe(true)
    expect((await upload({ ...input, documentId: sources[1]!.documentId, expectedRevision: 1 }, file)).status).toBe(404)
    expect((await preview(file, '?page=0')).status).toBe(400)
    expect((await preview(file, '?unexpected=1')).status).toBe(400)
    expect(await client`SELECT id FROM knowledge_jobs`).toHaveLength(0)
  })
  test('new source parsing preserves a long sentence while queued v1 tasks retain their fixed original segmentation', async () => {
    const text = '🙂'.repeat(4105), current = await service.upload(actor, await metadata(), new File([text], 'current.txt'))
    const active = (await jobs.claim('current', ['ingest'], 60000))!
    expect(KnowledgeIngestInputSchema.parse(active.job.inputSnapshot).parserVersion).toBe('document-text-v1:text:knowledge-segments-v2')
    await handler.run(active, new AbortController().signal); await jobs.finish(active.lease)
    const source = (await service.detail(actor, current.id)).sourceVersions[0]!, version = await admin.getDocumentVersion(actor, source.documentId, source.versionId)
    expect(version.spans).toHaveLength(1); expect(version.spans[0]!.quote).toBe(text); expect(version.spans[0]!.charEnd).toBe(4105)
    const stored = await store.storeRaw(new TextEncoder().encode(text), 'txt', 'text/plain')
    const input = KnowledgeIngestInputSchema.parse({ ...await metadata(), ...stored, format: 'knowledge-ingest-v1', actorId: actor.userId, name: 'legacy.txt', mimeType: 'text/plain', parserVersion: 'document-text-v1:text:knowledge-segments-v1' })
    const hash = contentFingerprint(input), legacy = await jobs.enqueue({ kind: 'ingest', targetId: input.baseId, inputSnapshot: input, idempotencyKey: `ingest:${hash}`, items: [{ key: 'parse', inputHash: hash }] })
    const claim = (await jobs.claim('legacy', ['ingest'], 60000))!
    await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
    const result = (await service.detail(actor, legacy.id)).sourceVersions[0]!, original = await admin.getDocumentVersion(actor, result.documentId, result.versionId)
    expect(original.parserVersion).toBe(input.parserVersion); expect(original.spans.map(span => span.charEnd)).toEqual([4000, 4105])
    expect(original.spans.map(span => span.quote).join('')).toBe(text)
    expect(original.originalHash).toBe(version.originalHash)
  })
  test('recovery fences an expired parser and reuses the committed parse checkpoint', async () => {
    const job = await service.upload(actor, await metadata(), new File(['Stable source 🙂'], 'manual.txt'))
    const old = (await jobs.claim('old', ['ingest'], 60000))!
    await jobs.startItem(old.lease, 'parse')
    await client`UPDATE knowledge_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${job.id}`
    const current = (await jobs.claim('replacement', ['ingest'], 60000))!
    const snapshot = KnowledgeIngestInputSchema.parse(old.job.inputSnapshot)
    await expect(repository.completeParsed(old.lease, snapshot, 'late old result')).rejects.toMatchObject({ code: 'KNOWLEDGE_LEASE_LOST' })
    await handler.run(current, new AbortController().signal)
    // Simulate death after the artifact/checkpoint commit, before job completion.
    await client`UPDATE knowledge_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${job.id}`
    const final = (await jobs.claim('after-commit', ['ingest'], 60000))!
    await handler.run(final, new AbortController().signal); await jobs.finish(final.lease)
    const result = await service.detail(actor, job.id)
    expect(result.state).toBe('succeeded'); expect(result.sourceVersions).toHaveLength(1)
    expect(await client`SELECT id FROM knowledge_documents WHERE base_id=${snapshot.baseId}`).toHaveLength(1)
    expect((await admin.getDocument(actor, result.sourceVersions[0]!.documentId)).versions).toHaveLength(1)
  })
  test('actual PDF and Word originals parse without inventing per-span page locations', async () => {
    for (const [name, bytes, expected] of [['reference.pdf', pdf('A source document'), 'A source document'], ['reference.docx', await docx(), 'First paragraph\nSecond paragraph']] as const) {
      const job = await service.upload(actor, await metadata(), new File([new Uint8Array(bytes)], name, { type: 'application/octet-stream' }))
      const claim = (await jobs.claim('file-parser', ['ingest'], 60000))!
      await handler.run(claim, new AbortController().signal); await jobs.finish(claim.lease)
      const source = (await service.detail(actor, job.id)).sourceVersions[0]!
      const version = await admin.getDocumentVersion(actor, source.documentId, source.versionId)
      expect(version.text).toBe(expected); expect(version.spans.every(span => span.pageStart === null && span.pageEnd === null)).toBe(true)
      const original = await admin.readDocument(actor, source.documentId, source.versionId)
      expect(original.filename).toBe(`knowledge-source.${name.split('.').pop()}`)
      expect(Buffer.from(original.body).equals(Buffer.from(bytes))).toBe(true)
    }
  })
  test('cancellation and changed source heads reject result publication without partial document versions', async () => {
    const input = await metadata()
    const original = await admin.createDocument(actor, { ...input, text: 'First version' }, 'first')
    const job = await service.upload(actor, { ...input, documentId: original.documentId, expectedRevision: 1 }, new File(['Second version'], 'second.txt'))
    const claim = (await jobs.claim('worker', ['ingest'], 60000))!
    await admin.createDocumentVersion(actor, original.documentId, { title: input.title, text: 'Concurrent curator edit', sourceMetadata: input.sourceMetadata, expectedRevision: 1 }, 'concurrent')
    await expect(handler.run(claim, new AbortController().signal)).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    expect((await admin.getDocument(actor, original.documentId)).versions).toHaveLength(2)
    expect((await service.detail(actor, job.id)).sourceVersions).toHaveLength(0)
    await jobs.fail(claim.lease, 'KNOWLEDGE_REVISION_CONFLICT')
    const canceled = await service.upload(actor, await metadata(), new File(['Canceled'], 'canceled.txt'))
    const canceledClaim = (await jobs.claim('cancel-worker', ['ingest'], 60000))!
    await jobs.startItem(canceledClaim.lease, 'parse'); await service.cancel(actor, canceled.id)
    await expect(repository.completeParsed(canceledClaim.lease, KnowledgeIngestInputSchema.parse(canceledClaim.job.inputSnapshot), 'Canceled')).rejects.toMatchObject({ code: 'KNOWLEDGE_LEASE_LOST' })
    await jobs.finish(canceledClaim.lease)
    expect((await service.detail(actor, canceled.id)).sourceVersions).toHaveLength(0)
    expect((await service.retry(actor, canceled.id)).state).toBe('queued')
  })
  test('binary text, unreadable PDFs and tampered objects fail explicitly with no source artifact', async () => {
    for (const file of [new File([new Uint8Array([0, 1, 2, 3])], 'binary.txt'), new File(['not a PDF'], 'bad.pdf')]) {
      const job = await service.upload(actor, await metadata(), file)
      const claim = (await jobs.claim('parser', ['ingest'], 60000))!
      await expect(handler.run(claim, new AbortController().signal)).rejects.toMatchObject({ code: 'ATTACHMENT_PARSE_FAILED' })
      await jobs.fail(claim.lease, 'ATTACHMENT_PARSE_FAILED')
      expect((await service.detail(actor, job.id)).sourceVersions).toHaveLength(0)
    }
    const job = await service.upload(actor, await metadata(), new File(['original'], 'tamper.txt'))
    const claim = (await jobs.claim('parser', ['ingest'], 60000))!, snapshot = KnowledgeIngestInputSchema.parse(claim.job.inputSnapshot)
    await objects.putObject({ accountId: 'knowledge', scope: 'uploads', objectName: snapshot.objectKey.split('/').pop()!, body: 'modified', contentType: 'text/plain' })
    await expect(handler.run(claim, new AbortController().signal)).rejects.toMatchObject({ code: 'KNOWLEDGE_SOURCE_HASH_MISMATCH' })
    expect((await service.detail(actor, job.id)).sourceVersions).toHaveLength(0)
  })
  test('permissions precede multipart parsing and all task actions; unsupported and oversized files are rejected', async () => {
    for (const [method, path] of [['POST', '/uploads'], ['POST', '/uploads/preview'], ['GET', '/jobs'], ['GET', '/jobs/unknown'], ['GET', '/jobs/unknown/retry-preview'], ['POST', '/jobs/unknown/cancel'], ['POST', '/jobs/unknown/retry']] as const) {
      const response = await app.request(`/admin/knowledge${path}`, { method, headers: { Authorization: 'Bearer user', 'Content-Type': 'multipart/form-data' }, ...(method === 'POST' ? { body: 'malformed body' } : {}) })
      expect(response.status).toBe(403); expect(response.headers.get('Cache-Control')).toContain('no-store')
    }
    const input = await metadata()
    expect((await upload(input, new File(['file'], 'script.exe'))).status).toBe(422)
    expect((await upload(input, new File([new Uint8Array(8 * 1024 * 1024 + 1)], 'large.txt'))).status).toBe(413)
    expect((await preview(new File(['file'], 'script.exe'))).status).toBe(422)
    const empty = await preview(new File([], 'empty.txt')); expect({ status: empty.status, body: await empty.json() }).toMatchObject({ status: 413, body: { error: { code: 'ATTACHMENT_TOO_LARGE' } } })
    expect((await preview(new File([new Uint8Array(8 * 1024 * 1024 + 1)], 'large.txt'))).status).toBe(413)
    const body = new FormData(); body.set('metadata', '{invalid'); body.set('file', new File(['text'], 'text.txt'))
    expect((await app.request('/admin/knowledge/uploads', { method: 'POST', headers: { Authorization: 'Bearer admin' }, body })).status).toBe(400)
    expect(await client`SELECT id FROM knowledge_jobs`).toHaveLength(0)
  })
})
