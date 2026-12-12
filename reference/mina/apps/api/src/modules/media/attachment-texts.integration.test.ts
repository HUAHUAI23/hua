import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { runAttachmentMigrationCli } from '../../test/db/run-attachment-migration'
import type { MinaDbClient } from '../../db/client'
import { attachmentTexts } from '../../db/schema'
import { migrateChatAttachmentTexts, upgradeAttachmentTexts } from '../../db/upgrade-attachment-texts'
import { attachmentTextHash } from './attachment-text.repository'
import { DrizzleAttachmentTextRepository } from './attachment-text.drizzle-repository'
import { DrizzleChatRepository } from '../chat/chat.drizzle-repository'
import { ChatAttachmentReader } from '../chat/chat-attachment-reader'
import { ChatFilePartSchema } from '@mina/contracts/modules/chat'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `attachment_text_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('immutable attachment bodies in PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, repository: DrizzleAttachmentTextRepository, db: MinaDbClient
  const queries: string[] = []
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 3, onnotice: () => {}, debug: (_connection, query) => { queries.push(query) } })
    await createSchemaTables(client, ['accounts', 'media_objects', 'chat_threads', 'chat_messages', 'chat_message_parts', 'chat_assistant_runs', 'chat_run_steps'])
    await upgradeAttachmentTexts(client)
    await upgradeAttachmentTexts(client)
    db = drizzle({ client }) as MinaDbClient
    repository = new DrizzleAttachmentTextRepository(db)
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('a', 'user-a', 'A', 'a'), ('b', 'user-b', 'B', 'b')`
    await client`INSERT INTO media_objects (id, account_id, kind, status, bucket, storage_key, url, origin, purpose, retention)
      VALUES ('media-a', 'a', 'file', 'ready', 'test', 'a', 'local:a', 'upload', 'chat_attachment', 'persistent'),
      ('media-b', 'b', 'file', 'ready', 'test', 'b', 'local:b', 'upload', 'chat_attachment', 'persistent')`
  })
  beforeEach(async () => {
    await client`TRUNCATE chat_message_parts, chat_messages, chat_threads, chat_assistant_runs, chat_run_steps, attachment_texts CASCADE`
    queries.length = 0
  })
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })
  const input = (text = '正文😀', accountId = 'a') => ({ accountId, mediaObjectId: `media-${accountId}`, sourceHash: attachmentTextHash('source'), parserKey: 'document-text-v1:text', document: { text } })
  const seedPart = async (id: string, content: Record<string, unknown>, accountId = 'a') => {
    await client`INSERT INTO chat_threads (id, account_id) VALUES (${accountId}, ${accountId}) ON CONFLICT DO NOTHING`
    await client`INSERT INTO chat_messages (id, account_id, thread_id, role, status, order_index) VALUES (${id}, ${accountId}, ${accountId}, 'user', 'sent', ${id.charCodeAt(0)})`
    await client`INSERT INTO chat_message_parts (id, message_id, type, order_index, content) VALUES (${id}, ${id}, 'file', 0, ${JSON.stringify(content)}::jsonb)`
  }
  const part = (text: string) => ({ type: 'file', name: '文档.txt', mediaObjectId: 'media-a', extracted: { text }, byteSize: 500000, legacyMetadata: { preserve: true } })

  test('concurrent identical saves deduplicate; account/media/parser identity stays isolated', async () => {
    const saved = await Promise.all(Array.from({ length: 12 }, () => repository.save(input())))
    expect(new Set(saved.map(ref => ref.id)).size).toBe(1)
    expect(saved[0]?.characters).toBe(4)
    expect(await repository.read('a', 'media-a', saved[0]!)).toEqual(input().document)
    await expect(repository.read('b', 'media-a', saved[0]!)).rejects.toMatchObject({ code: 'ATTACHMENT_TEXT_NOT_FOUND' })
    await expect(repository.read('a', 'media-b', saved[0]!)).rejects.toMatchObject({ code: 'ATTACHMENT_TEXT_NOT_FOUND' })
    await expect(repository.save({ ...input(), accountId: 'b' })).rejects.toMatchObject({ code: 'ATTACHMENT_TEXT_NOT_FOUND' })
    expect((await repository.save(input('正文😀', 'b'))).id).not.toBe(saved[0]!.id)
    expect((await repository.save({ ...input(), parserKey: 'document-text-v2:text' })).id).not.toBe(saved[0]!.id)
    expect((await db.select().from(attachmentTexts)).length).toBe(3)
  })

  test('lookup selects only metadata; source tombstones keep the historical snapshot readable', async () => {
    const ref = await repository.save(input('大'.repeat(100000)))
    queries.length = 0
    expect(await repository.find(input())).toEqual(ref)
    expect(queries.at(-1)).not.toContain('"text"')
    expect(await repository.find({ ...input(), accountId: 'b' })).toBeUndefined()
    await client`UPDATE media_objects SET purged_at = now(), deleted_at = now() WHERE id = 'media-a'`
    expect((await repository.read('a', 'media-a', ref)).text.length).toBe(100000)
    expect(await repository.find({ ...input(), parserKey: 'another-parser' })).toBeUndefined()
  })

  test('reference corruption, body corruption and invalid database values fail closed', async () => {
    const ref = await repository.save(input())
    for (const patch of [{ characters: 1 }, { contentHash: 'f'.repeat(64) }, { pages: 5 }]) {
      await expect(repository.read('a', 'media-a', { ...ref, ...patch })).rejects.toMatchObject({ code: 'ATTACHMENT_TEXT_CORRUPT' })
    }
    for (const query of [client`UPDATE attachment_texts SET characters = 0 WHERE id = ${ref.id}`,
      client`UPDATE attachment_texts SET pages = 0 WHERE id = ${ref.id}`,
      client`UPDATE attachment_texts SET source_hash = 'bad' WHERE id = ${ref.id}`]) {
      const error = await query.then(() => undefined, error => error)
      expect(error).toMatchObject({ code: '23514' })
    }
    await client`UPDATE attachment_texts SET text = 'corrupt' WHERE id = ${ref.id}`
    await expect(repository.read('a', 'media-a', ref)).rejects.toMatchObject({ code: 'ATTACHMENT_TEXT_CORRUPT' })
    await expect(repository.save(input())).rejects.toMatchObject({ code: 'ATTACHMENT_TEXT_CORRUPT' })
  })

  test('bounded migration preserves exact Unicode text and metadata, reduces actual history payload and is reversible', async () => {
    const original = part('文档😀'.repeat(25000))
    await seedPart('a', original)
    await seedPart('b', original)
    const chat = new DrizzleChatRepository(db)
    const before = await chat.listMessages({ threadId: 'a', limit: 50 })
    const result = await migrateChatAttachmentTexts(client, 'separate', { batchSize: 1 })
    expect(result).toMatchObject({ changed: 2, batches: 2 })
    expect((await db.select().from(attachmentTexts)).length).toBe(1)
    const after = await chat.listMessages({ threadId: 'a', limit: 50 })
    expect(Buffer.byteLength(JSON.stringify(after))).toBeLessThan(Buffer.byteLength(JSON.stringify(before)) / 50)
    console.log('ATTACHMENT_STORAGE_OBSERVATION', JSON.stringify({ messages: 2, charactersPerAttachment: 100000,
      beforeHistoryJsonBytes: Buffer.byteLength(JSON.stringify(before)), afterHistoryJsonBytes: Buffer.byteLength(JSON.stringify(after)),
      immutableBodyRows: 1, realAiCalls: 0, limitation: 'Synthetic PostgreSQL history fixture; uncompressed JSON bytes, not throughput, disk savings or capacity.' }))
    const migrated = ChatFilePartSchema.parse(after.items[0]!.parts[0])
    expect(migrated.extracted).toBeUndefined()
    expect(migrated.extractedRef!.characters).toBe(100000)
    expect(await repository.read('a', 'media-a', migrated.extractedRef!)).toEqual(original.extracted)
    // Building the real model input must work without re-reading/re-extracting the source.
    const reader = new ChatAttachmentReader({ readBody: async () => { throw new Error('No source reads expected') } }, { attachmentTexts: repository })
    expect(await reader.toUserContent('a', [migrated])).toBe(`[Attached file: 文档.txt]\n${original.extracted.text}`)
    expect((await migrateChatAttachmentTexts(client, 'separate')).changed).toBe(0)
    expect((await migrateChatAttachmentTexts(client, 'restore', { batchSize: 1 })).changed).toBe(2)
    const restored = await client`SELECT content FROM chat_message_parts ORDER BY id`
    expect(restored.map(row => row.content)).toEqual([original, original])
    expect((await migrateChatAttachmentTexts(client, 'restore')).changed).toBe(0)
    expect((await migrateChatAttachmentTexts(client, 'separate')).changed).toBe(2)
    expect((await db.select().from(attachmentTexts)).length).toBe(1)
  })

  test('a failed page is atomic; earlier committed pages can be resumed without body loss', async () => {
    await seedPart('a', part('first'))
    await seedPart('b', part('second'))
    await seedPart('c', { ...part('foreign'), mediaObjectId: 'media-b' })
    const progress: string[] = []
    await expect(migrateChatAttachmentTexts(client, 'separate', { batchSize: 2, onProgress: result => progress.push(result.afterId) })).rejects.toThrow('chat part c')
    expect(progress).toEqual(['b'])
    const rows = await client`SELECT id, content FROM chat_message_parts ORDER BY id`
    expect(rows[0]!.content).not.toHaveProperty('extracted')
    expect(rows[1]!.content).not.toHaveProperty('extracted')
    expect(rows[2]!.content).toHaveProperty('extracted')
    await client`UPDATE chat_message_parts SET content = ${JSON.stringify(part('third'))}::jsonb WHERE id = 'c'`
    expect((await migrateChatAttachmentTexts(client, 'separate')).changed).toBe(1)
    await migrateChatAttachmentTexts(client, 'restore')
    expect((await client`SELECT count(*)::int AS count FROM chat_message_parts WHERE content ? 'extracted'`)[0]!.count).toBe(3)
  })

  test('copy/reference updates roll back together and invalid legacy fields are preserved for repair', async () => {
    await seedPart('a', part('valid'))
    await seedPart('b', { ...part('invalid'), extracted: { text: 'invalid', unrecognized: true } })
    await expect(migrateChatAttachmentTexts(client, 'separate')).rejects.toThrow('chat part b')
    expect((await db.select().from(attachmentTexts)).length).toBe(0)
    expect((await client`SELECT content FROM chat_message_parts WHERE id = 'a'`)[0]!.content).toEqual(part('valid'))
    expect((await client`SELECT content FROM chat_message_parts WHERE id = 'b'`)[0]!.content.extracted.unrecognized).toBe(true)
  })

  test('restore supports newly created reference-only messages and rejects corrupted referenced bodies', async () => {
    const ref = await repository.save({ ...input(), document: { text: 'new snapshot', pages: 3 } })
    await seedPart('a', { type: 'file', name: 'new.pdf', mediaObjectId: 'media-a', extractedRef: ref })
    await client`UPDATE attachment_texts SET text = 'corrupt' WHERE id = ${ref.id}`
    await expect(migrateChatAttachmentTexts(client, 'restore')).rejects.toThrow('chat part a')
    expect((await client`SELECT content FROM chat_message_parts WHERE id = 'a'`)[0]!.content).toHaveProperty('extractedRef')
    await client`UPDATE attachment_texts SET text = 'new snapshot' WHERE id = ${ref.id}`
    expect((await migrateChatAttachmentTexts(client, 'restore')).changed).toBe(1)
    expect((await client`SELECT content FROM chat_message_parts WHERE id = 'a'`)[0]!.content).toEqual({ type: 'file', name: 'new.pdf', mediaObjectId: 'media-a', extracted: { text: 'new snapshot', pages: 3 } })
  })

  test('the standalone CLI and Drizzle clients preserve JSON object types in both migration directions', async () => {
    const original = part('Unicode 原文😀')
    await seedPart('cli-part', original)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    const result = await runAttachmentMigrationCli(scoped.toString(), '--backfill-chat', '--writers-stopped')
    expect(result.exitCode).toBe(0)
    const migrated = (await client`SELECT content FROM chat_message_parts WHERE id = 'cli-part'`)[0]!.content
    expect(migrated).toMatchObject({ type: 'file', extractedRef: expect.any(Object) })
    expect(migrated).not.toHaveProperty('extracted')
    const restored = await runAttachmentMigrationCli(scoped.toString(), '--restore-chat', '--writers-stopped')
    expect(restored.exitCode).toBe(0)
    expect((await client`SELECT content FROM chat_message_parts WHERE id = 'cli-part'`)[0]!.content).toEqual(original)
  }, 10000)
})
