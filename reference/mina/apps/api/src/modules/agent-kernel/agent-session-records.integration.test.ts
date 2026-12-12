import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'

import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleAgentKernelRepository } from './agent-kernel.drizzle-repository'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `agent_session_records_${crypto.randomUUID().replaceAll('-', '')}`

describe.skipIf(!url)('session gate and job pages on PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, repository: DrizzleAgentKernelRepository

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(url!), { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(normalizePostgresUrl(url!)); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 4, onnotice: () => {} })
    await createSchemaTables(client, ['chat_threads', 'agent_sessions', 'agent_session_gates', 'agent_session_jobs', 'agent_session_items'])
    await client`INSERT INTO chat_threads (id, account_id) VALUES ('thread', 'acct'), ('thread_other', 'acct')`
    repository = new DrizzleAgentKernelRepository(drizzle({ client }) as MinaDbClient)
    for (const [id, threadId] of [['session', 'thread'], ['other', 'thread_other']]) {
      await repository.createSession({ id: id!, accountId: 'acct', userId: 'user', threadId: threadId!, agentKey: 'demo', agentVersion: 1, autonomy: 'auto', workMode: 'conversation' })
    }
  })

  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`)
      await admin.end({ timeout: 1 })
    }
  })

  test('context reads bounded chronological pages from either end without losing the original user request', async () => {
    const session = (await repository.findSessionById('session'))!
    await repository.appendItems(session, [{ kind: 'user', payload: { text: 'Keep the chosen model.' } },
      ...Array.from({ length: 1099 }, (_, index) => ({ kind: 'notice' as const, payload: { text: `Fact ${index}` } }))])
    const oldest = await repository.readContextItems(session.id, 0, 'oldest')
    const newest = await repository.readContextItems(session.id, 0, 'newest')
    expect(oldest.items).toHaveLength(512)
    expect(newest.items).toHaveLength(512)
    expect(oldest.hasMore).toBe(true)
    expect(newest.hasMore).toBe(true)
    expect(oldest.items[0]?.seq).toBe(1)
    expect(oldest.items.at(-1)?.seq).toBe(512)
    expect(newest.items[0]?.seq).toBe(589)
    expect(newest.items.at(-1)?.seq).toBe(1100)
    expect((await repository.findLatestUserItem(session.id))?.payload.text).toBe('Keep the chosen model.')
    const tail = await repository.readContextItems(session.id, 1000, 'oldest')
    expect(tail.items).toHaveLength(100)
    expect(tail.hasMore).toBe(false)
    expect(await repository.readContextItems('other', 0, 'newest')).toEqual({ items: [], hasMore: false })
    expect((await repository.readItemPage(session.id, { afterSeq: 0, limit: 1 }))[0]?.payload.text).toBe('Keep the chosen model.')
  })

  test('pages walk every record newest first without skipping ties at microsecond timestamps; filters and counts hold', async () => {
    // Twelve gates and jobs share three timestamps with microsecond parts: a millisecond cursor would skip or repeat them.
    for (let index = 0; index < 12; index += 1) {
      const at = `2026-11-24 10:00:0${Math.floor(index / 4)}.123456+00`
      await client`INSERT INTO agent_session_gates (id, session_id, account_id, kind, status, payload, created_at)
        VALUES (${`gate_${String(index).padStart(2, '0')}`}, 'session', 'acct', 'question', ${index % 5 === 0 ? 'open' : 'answered'}, ${JSON.stringify({ title: `Q${index}`, summary: '' })}::text::jsonb, ${at}::timestamptz)`
      await client`INSERT INTO agent_session_jobs (id, session_id, account_id, call_id, pack, tool, args, title, status, total_targets, started_at)
        VALUES (${`job_${String(index).padStart(2, '0')}`}, 'session', 'acct', ${`call_${index}`}, 'demo', 'generate', '{}'::jsonb, ${`Job ${index}`}, ${index === 11 ? 'running' : 'succeeded'}, 1, ${at}::timestamptz)`
    }
    await client`INSERT INTO agent_session_gates (id, session_id, account_id, kind, status, payload) VALUES ('gate_elsewhere', 'other', 'acct', 'question', 'answered', '{"title":"x","summary":""}'::jsonb)`

    const walk = async (page: (after?: string) => Promise<Array<{ id: string }>>) => {
      const seen: string[] = []
      for (let after: string | undefined, guard = 0; guard < 20; guard += 1) {
        const rows = await page(after)
        if (!rows.length) break
        seen.push(...rows.map(row => row.id))
        after = rows.at(-1)!.id
      }
      return seen
    }
    const expected = (prefix: string) => Array.from({ length: 12 }, (_, index) => `${prefix}_${String(11 - index).padStart(2, '0')}`)
    expect(await walk(after => repository.pageGates('session', { limit: 5, ...(after ? { after } : {}) }))).toEqual(expected('gate'))
    expect(await walk(after => repository.pageJobs('session', { limit: 5, ...(after ? { after } : {}) }))).toEqual(expected('job'))

    expect((await repository.pageGates('session', { settled: true, limit: 50 })).every(gate => gate.status !== 'open')).toBe(true)
    expect((await repository.pageGates('session', { settled: true, limit: 50 }))).toHaveLength(9)
    expect((await repository.pageJobs('session', { settled: true, limit: 3 })).map(job => job.id)).toEqual(['job_10', 'job_09', 'job_08'])
    expect((await repository.pageGates('session', { ids: ['gate_02', 'gate_elsewhere'], limit: 50 })).map(gate => gate.id)).toEqual(['gate_02'])
    expect(await repository.pageGates('session', { ids: [], limit: 50 })).toEqual([])
    expect(await repository.pageGates('session', { after: 'gate_elsewhere', limit: 50 })).toEqual([])
    expect(await repository.countRecords('session')).toEqual({ gates: 12, jobs: 12 })
  })
})
