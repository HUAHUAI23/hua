import '../../config/load-env'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleUserActivityRepository } from './user-activity.drizzle-repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `user_activity_test_${crypto.randomUUID().replaceAll('-', '')}`
const asOf = '2026-10-16T12:00:00.000Z'
const window = { from: '2026-10-10', to: '2026-10-16', asOf }

describe.skipIf(!databaseUrl)('user activity analytics against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let repository: DrizzleUserActivityRepository

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 1, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'auth_events', 'user_activity_visits', 'tasks', 'agent_llm_calls', 'billing_top_ups'])
    repository = new DrizzleUserActivityRepository(drizzle({ client }) as MinaDbClient)
  })
  afterAll(async () => {
    await client?.end()
    await admin?.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
    await admin?.end()
  })
  beforeEach(async () => {
    await client`truncate auth_events, user_activity_visits, tasks, agent_llm_calls, billing_top_ups, accounts, users cascade`
    for (const id of ['a', 'b', 'c', 'd']) {
      await client`insert into users (id, username, display_name, email, created_at) values (${`u_${id}`}, ${id}, ${`User ${id}`}, ${`${id}@example.com`}, ${`2026-10-${10 + ['a', 'b', 'c', 'd'].indexOf(id)}T01:00:00Z`})`
      await client`insert into accounts (id, owner_user_id, name, storage_root_prefix) values (${`a_${id}`}, ${`u_${id}`}, ${id}, ${`users/${id}`})`
    }
  })

  test('aggregates daily visits, effective activity, new users, tasks, AI calls, and top-ups', async () => {
    await client`insert into user_activity_visits (user_id, visit_date, first_visited_at) values
      ('u_a', '2026-10-10', '2026-10-10T00:00:00Z'), ('u_a', '2026-10-11', '2026-10-11T00:00:00Z'),
      ('u_b', '2026-10-16', '2026-10-16T11:00:00Z'), ('u_c', '2026-10-16', '2026-10-16T11:00:00Z')`
    await client`insert into tasks (id, account_id, kind, mode, provider, model, status, config, estimated_cost, usage_metric, estimated_usage_amount, created_at) values
      ('image_a', 'a_a', 'image_generation', 'sync', 'test', 'image', 'succeeded', '{}', 0, 'image', 1, '2026-10-10T01:00:00Z'),
      ('video_a', 'a_a', 'video_generation', 'async', 'test', 'video', 'failed', '{}', 0, 'duration_second', 1, '2026-10-11T01:00:00Z'),
      ('image_b', 'a_b', 'image_generation', 'sync', 'test', 'image', 'succeeded', '{}', 0, 'image', 1, '2026-10-16T11:00:00Z')`
    const llmCall = (id: string, accountId: string, startedAt: string, finishReason: string) => client`
      insert into agent_llm_calls (id, run_id, thread_id, account_id, message_id, step_id, purpose, request_system, request_messages, response_text, duration_ms, started_at, finished_at, finish_reason)
      values (${id}, ${`run_${id}`}, ${`thread_${id}`}, ${accountId}, ${`message_${id}`}, 'step', 'chat', '', '[]', '', 10, ${startedAt}, ${startedAt}, ${finishReason})`
    await llmCall('call_a', 'a_a', '2026-10-12T02:00:00Z', 'stop')
    await llmCall('call_c_pending', 'a_c', '2026-10-13T02:00:00Z', 'pending')
    await client`insert into billing_top_ups (id, account_id, provider, status, credit_amount, payment_amount, payment_currency, idempotency_key, completed_at) values
      ('topup_a', 'a_a', 'alipay', 'succeeded', 30, 30, 'CNY', 'topup-a', '2026-10-12T03:00:00Z'),
      ('topup_b_failed', 'a_b', 'alipay', 'failed', 80, 80, 'CNY', 'topup-b', '2026-10-12T03:00:00Z')`

    const result = await repository.overview(window)
    expect(result.summary).toMatchObject({ websiteVisitors: 3, activeUsers: 2, newUsers: 4, visitorToUseRate: 2 / 3,
      imageTasks: 2, videoTasks: 1, succeededTasks: 2, totalTasks: 3, aiCalls: 1, rechargeAmount: 30, rechargeUsers: 1 })
    expect(result.trend).toHaveLength(7)
    expect(result.trend[0]).toMatchObject({ date: '2026-10-10', websiteVisitors: 1, activeUsers: 1, newUsers: 1 })

    const users = await repository.users({ from: window.from, to: window.to, limit: 1, sort: 'recharge30dAmount', direction: 'desc' }, asOf)
    expect(users.items[0]).toMatchObject({ id: 'u_a', activeDays: 3, imageTasks: 1, videoTasks: 1, aiCalls: 1, recharge30dAmount: 30 })
    expect(users.nextCursor).toBeDefined()
    const next = await repository.users({ from: window.from, to: window.to, limit: 1, cursor: users.nextCursor, sort: 'recharge30dAmount', direction: 'desc' }, asOf)
    expect(next.items[0]?.id).toBe('u_b')
  })

  test('records a user once per UTC day and supports stable activity sorting cursors', async () => {
    await repository.recordVisit('u_a'); await repository.recordVisit('u_a')
    expect((await client`select count(*)::int as count from user_activity_visits where user_id = 'u_a'`)[0]?.count).toBe(1)
    await client`insert into tasks (id, account_id, kind, mode, provider, model, status, config, estimated_cost, usage_metric, estimated_usage_amount, created_at) values
      ('image_a', 'a_a', 'image_generation', 'sync', 'test', 'image', 'failed', '{}', 0, 'image', 1, '2026-10-10T01:00:00Z'),
      ('image_a_extra', 'a_a', 'image_generation', 'sync', 'test', 'image', 'failed', '{}', 0, 'image', 1, '2026-10-10T02:00:00Z'),
      ('image_b', 'a_b', 'image_generation', 'sync', 'test', 'image', 'failed', '{}', 0, 'image', 1, '2026-10-10T01:00:00Z')`
    const query = { from: window.from, to: window.to, limit: 1, sort: 'imageTasks' as const, direction: 'desc' as const }
    const first = await repository.users(query, asOf)
    const second = await repository.users({ ...query, cursor: first.nextCursor }, asOf)
    expect(first.items[0]?.id).toBe('u_a')
    expect(second.items[0]?.id).toBe('u_b')
  })
})
