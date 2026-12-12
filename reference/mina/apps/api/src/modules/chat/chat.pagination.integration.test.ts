import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import type { MinaDbClient } from '../../db/client'
import { chatThreads, chatMessages, chatMessageParts } from '../../db/schema'
import { DrizzleChatRepository } from './chat.drizzle-repository'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `chat_pagination_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('chat history pagination in PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, repository: DrizzleChatRepository
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 2, onnotice: () => {} })
    await createSchemaTables(client, ['chat_threads', 'chat_messages', 'chat_message_parts', 'chat_run_steps', 'chat_assistant_runs'])
    const db = drizzle({ client }) as MinaDbClient
    repository = new DrizzleChatRepository(db)
    await db.insert(chatThreads).values([{ id: 'one', accountId: 'a' }, { id: 'two', accountId: 'b' }])
    await db.insert(chatMessages).values(Array.from({ length: 101 }, (_, index) => ({ id: `m${index + 1}`,
      accountId: index === 100 ? 'b' : 'a', threadId: index === 100 ? 'two' : 'one', role: 'user' as const, orderIndex: index + 1 })))
    await db.insert(chatMessageParts).values(Array.from({ length: 101 }, (_, index) => ({ id: `p${index + 1}`,
      messageId: `m${index + 1}`, orderIndex: 0, type: 'text' as const, content: { type: 'text' as const, text: 'fixture' } })))
  })
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })
  test('two pages load all 100 messages without duplication', async () => {
    const first = await repository.listMessages({ threadId: 'one', limit: 50 })
    const second = await repository.listMessages({ threadId: 'one', limit: 50, cursor: first.nextCursor! })
    expect(first.nextCursor).toBe('m51')
    expect(first.items.map(item => item.orderIndex)).toEqual(Array.from({ length: 50 }, (_, i) => i + 51))
    expect(second.items.map(item => item.orderIndex)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1))
    expect(second.nextCursor).toBeUndefined()
    expect(new Set([...first.items, ...second.items].map(item => item.id)).size).toBe(100)
  })
  test('a cursor from another thread cannot expose that thread', async () => {
    const page = await repository.listMessages({ threadId: 'one', limit: 50, cursor: 'm101' })
    expect(page.items.every(item => item.threadId === 'one')).toBe(true)
    expect(page.items.some(item => item.id === 'm101')).toBe(false)
    // The service rejects this invalid cursor; even direct repository use stays in scope.
  })
  test('message status and attempt identity advance together without loading generated response bodies', async () => {
    await client`insert into chat_messages (id, account_id, thread_id, role, status, order_index)
      values ('assistant', 'a', 'one', 'assistant', 'streaming', 102)`
    await client`insert into chat_message_parts (id, message_id, order_index, type, content)
      values ('assistant-part', 'assistant', 0, 'text', '{"type":"text","text":""}'::jsonb)`
    await client`insert into chat_assistant_runs (id, account_id, thread_id, user_id, user_message_id, assistant_message_id, status, attempt_count, generated_response)
      values ('run', 'a', 'one', 'user', 'm1', 'assistant', 'queued', 0, ${JSON.stringify({ parts: [{ type: 'text', text: 'x'.repeat(20000) }] })}::jsonb)`
    expect(await repository.findMessageById({ messageId: 'assistant', threadId: 'one' })).toMatchObject({ status: 'streaming', generation: { runId: 'run', attempt: 1 } })
    await client`update chat_assistant_runs set status = 'failed', attempt_count = 1 where id = 'run'`
    await client`update chat_messages set status = 'failed' where id = 'assistant'`
    expect(await repository.findMessageById({ messageId: 'assistant', threadId: 'one' })).toMatchObject({ status: 'failed', generation: { runId: 'run', attempt: 1 } })
    await client.begin(async sql => {
      await sql`update chat_assistant_runs set status = 'queued' where id = 'run'`
      await sql`update chat_messages set status = 'retrying' where id = 'assistant'`
    })
    const message = (await repository.listMessages({ threadId: 'one', limit: 1 })).items[0]!
    expect(message).toMatchObject({ status: 'retrying', generation: { runId: 'run', attempt: 2 } })
    expect('generatedResponse' in message).toBe(false)
    await client`update chat_assistant_runs set status = 'running', attempt_count = 2 where id = 'run'`
    expect((await repository.findMessageById({ messageId: 'assistant', threadId: 'one' }))?.generation).toEqual({ runId: 'run', attempt: 2 })
    // Legacy inconsistent links cannot supply another tenant's run metadata.
    await client`insert into chat_assistant_runs (id, account_id, thread_id, user_id, user_message_id, assistant_message_id, status, attempt_count, updated_at)
      values ('foreign-run', 'b', 'two', 'foreign-user', 'm101', 'assistant', 'failed', 999, '2099-01-01')`
    expect((await repository.findMessageById({ messageId: 'assistant', threadId: 'one' }))?.generation).toEqual({ runId: 'run', attempt: 2 })
  })
})
