import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { MinaDbClient } from './client'
import { normalizePostgresUrl } from './database-url'
import { upgradeAgentEditing } from './upgrade-agent-editing'
import { createSchemaTables } from '../test/db/create-schema-tables'
import { DrizzleViewingRepository } from '../modules/media-viewing/viewing.repository'
import { MediaJobsRepository } from '../modules/media-preview/media-jobs.repository'
import { TakesRepository } from '../modules/production-editing/takes.repository'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const suffix = crypto.randomUUID().replaceAll('-', '')
const tables = ['accounts', 'media_objects', 'agent_sessions']
const additions = ['media_viewings', 'media_processing_jobs']

describe.skipIf(!url)('agent editing additive upgrade and media lifecycle', () => {
  let admin: postgres.Sql, upgraded: postgres.Sql, fresh: postgres.Sql, db: MinaDbClient
  const shape = async (client: postgres.Sql) => ({
    columns: (await client`SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema=current_schema() ORDER BY table_name, column_name`).map(row => Object.values(row).join('|')),
    constraints: (await client`SELECT conname FROM pg_constraint WHERE connamespace=current_schema()::regnamespace ORDER BY conname`).map(row => row.conname),
    indexes: (await client`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname=current_schema() ORDER BY indexname`).map(row => String(row.indexdef).replaceAll(/editing_upgrade_[a-z0-9_]+\./g, '')),
  })
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} })
    const open = async (name: string) => {
      await admin.unsafe(`CREATE SCHEMA "${name}"`)
      const scoped = new URL(normalizePostgresUrl(url!)); scoped.searchParams.set('search_path', name)
      return postgres(scoped.toString(), { max: 2, prepare: false, onnotice: () => {} })
    }
    upgraded = await open(`editing_upgrade_old_${suffix}`); fresh = await open(`editing_upgrade_new_${suffix}`)
    await createSchemaTables(upgraded, tables)
    await upgraded`ALTER TABLE agent_sessions DROP COLUMN settings`
    await createSchemaTables(fresh, [...tables, ...additions])
    await upgraded`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('account', 'user', 'Test', 'test/account')`
    await upgraded`INSERT INTO agent_sessions (id, account_id, user_id, thread_id, agent_key, plan) VALUES ('session', 'account', 'user', 'thread', 'production', '[{"id":"keep"}]'::jsonb)`
    db = drizzle({ client: upgraded }) as MinaDbClient
  })
  afterAll(async () => {
    await upgraded?.end({ timeout: 1 }); await fresh?.end({ timeout: 1 })
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "editing_upgrade_old_${suffix}" CASCADE`)
      await admin.unsafe(`DROP SCHEMA IF EXISTS "editing_upgrade_new_${suffix}" CASCADE`)
      await admin.end({ timeout: 1 })
    }
  })
  const media = (id: string) => upgraded`INSERT INTO media_objects (id, account_id, kind, status, bucket, storage_key, url, origin, purpose, retention, duration_seconds)
    VALUES (${id}, 'account', 'video', 'ready', 'test', ${id}, ${'s3://test/' + id}, 'system_generated', 'task_output', 'project_scoped', 5)`

  test('matches a fresh schema, repeats safely and preserves session decisions', async () => {
    await upgradeAgentEditing(upgraded)
    expect(await shape(upgraded)).toEqual(await shape(fresh))
    await upgraded`UPDATE agent_sessions SET settings='{"reviewRounds":5,"editing":"advanced"}'::jsonb WHERE id='session'`
    await upgradeAgentEditing(upgraded)
    expect((await upgraded`SELECT settings, plan FROM agent_sessions WHERE id='session'`)[0]).toEqual({ settings: { reviewRounds: 5, editing: 'advanced' }, plan: [{ id: 'keep' }] })
    expect(await shape(upgraded)).toEqual(await shape(fresh))
  })

  test('cache identity and durable leases deduplicate work and follow parent deletion', async () => {
    await media('source')
    const repository = new DrizzleViewingRepository(db), jobs = new MediaJobsRepository(db)
    const key = { accountId: 'account', mediaObjectId: 'source', rangeFromMs: 0, rangeToMs: 5000, density: 'scan', model: 'vision', method: 'frames' as const }
    const observation = { picture: [], defects: [], usable: [], sound: { speech: [], pauses: [], recognized: false }, summary: 'Cached' }
    await repository.save({ ...key, result: observation }); await repository.save({ ...key, result: observation })
    expect(await repository.find(key)).toMatchObject({ result: observation })
    expect(await repository.find({ ...key, model: 'another' })).toBeUndefined()
    expect((await upgraded`SELECT count(*)::int AS count FROM media_viewings`)[0]?.count).toBe(1)
    const input = { accountId: 'account', mediaObjectId: 'source', key: 'source:preview', kind: 'preview' }
    await jobs.enqueue(input); await jobs.enqueue(input)
    const first = await jobs.claim('preview')
    expect(first).toMatchObject({ status: 'running', attempt: 1 })
    expect(await jobs.claim('preview')).toBeUndefined()
    expect(await jobs.renew(first!)).toBe(true)
    await upgraded`UPDATE media_processing_jobs SET lease_until=now()-interval '1 second' WHERE id=${first!.id}`
    const successor = await jobs.claim('preview')
    expect(successor).toMatchObject({ id: first!.id, attempt: 2 })
    expect(await jobs.finish(first!)).toBe(false)
    expect(await jobs.finish(successor!)).toBe(true)
    await upgraded`DELETE FROM media_objects WHERE id='source'`
    expect((await upgraded`SELECT count(*)::int AS count FROM media_viewings`)[0]?.count).toBe(0)
    expect((await upgraded`SELECT count(*)::int AS count FROM media_processing_jobs`)[0]?.count).toBe(0)
  })

  test('take pages include deleted materials, isolate accounts and draft only available current outputs', async () => {
    await upgraded`CREATE TABLE tasks (id text PRIMARY KEY, account_id text, status text, output jsonb)`
    await upgraded`CREATE TABLE workflow_run_node_tasks (workflow_id text, workflow_run_id text, node_id text, task_id text, created_at timestamptz)`
    await upgraded`CREATE TABLE workflow_run_node_states (workflow_run_id text, node_id text, input_digest text)`
    await media('take-live')
    for (const [index, account, mediaId] of [[1, 'account', 'take-live'], [2, 'account', 'take-deleted'], [3, 'other', 'take-foreign']] as const) {
      await upgraded`INSERT INTO tasks VALUES (${'task-' + index}, ${account}, 'succeeded', ${JSON.stringify({ resources: [{ id: 'output', kind: 'video', mediaObjectId: mediaId }] })}::text::jsonb)`
      await upgraded`INSERT INTO workflow_run_node_tasks VALUES ('workflow', ${'run-' + index}, 'node', ${'task-' + index}, ${new Date(1_700_000_000_000 + index * 1000).toISOString()}::timestamptz)`
      await upgraded`INSERT INTO workflow_run_node_states VALUES (${'run-' + index}, 'node', 'old')`
    }
    const repository = new TakesRepository(db), scope = { accountId: 'account', projectId: 'project', episodeId: 'episode', workflowId: 'workflow' }
    const nodes = [{ nodeId: 'node', shotId: 'shot', order: 1, digest: 'new', currentTaskId: 'task-1', currentResourceId: 'output' }]
    const page = await repository.list(scope, nodes, { limit: 1 })
    expect(page.items).toMatchObject([{ mediaObjectId: 'take-deleted', missing: true, stale: true }])
    expect(page.nextCursor).toBeString()
    expect(await repository.list(scope, nodes, { limit: 1, cursor: page.nextCursor })).toMatchObject({ items: [{ mediaObjectId: 'take-live', current: true, durationMs: 5000 }] })
    expect(await repository.draft(scope, nodes)).toMatchObject({ clips: [{ take: { mediaObjectId: 'take-live' }, in: 0, out: 5000 }] })
    await upgraded`UPDATE media_objects SET deleted_at=now() WHERE id='take-live'`
    expect((await repository.draft(scope, nodes)).clips).toEqual([])
  })

  test('a watched take splits the draft at its measured cuts, is counted as watched and is found whatever end its viewing recorded', async () => {
    await upgraded`UPDATE media_objects SET deleted_at=null WHERE id='take-live'`
    const viewings = new DrizzleViewingRepository(db)
    const observation = { picture: [], defects: [], usable: [{ from: 0, to: 2, note: 'clean' }], sound: { speech: [], pauses: [], recognized: false }, summary: 'Two compositions', cuts: [2] }
    const key = { accountId: 'account', mediaObjectId: 'take-live', rangeFromMs: 0, rangeToMs: 4_968, density: 'scan:500:512:v1', model: 'vision', method: 'frames' as const }
    await viewings.save({ ...key, whole: true, result: observation })
    expect(await viewings.find({ ...key, rangeToMs: 5_000, whole: true })).toMatchObject({ rangeToMs: 4_968, result: { cuts: [2] } })
    expect(await viewings.find({ ...key, rangeToMs: 5_000 })).toBeUndefined()
    const repository = new TakesRepository(db), scope = { accountId: 'account', projectId: 'project', episodeId: 'episode', workflowId: 'workflow' }
    const nodes = [{ nodeId: 'node', shotId: 'shot', order: 1, digest: 'new', currentTaskId: 'task-1', currentResourceId: 'output' }]
    expect((await repository.draft(scope, nodes)).clips).toMatchObject([
      { id: 'clip_shot_1', in: 0, out: 2_000, take: { mediaObjectId: 'take-live' } },
      { id: 'clip_shot_2', in: 2_000, out: 5_000, take: { mediaObjectId: 'take-live' } },
    ])
    expect(await repository.counts(scope, nodes)).toEqual(new Map([['shot', { count: 2, watched: 1 }]]))
    const observed = await repository.observations(scope, ['take-live', 'take-deleted'], 'economy')
    expect([...observed.keys()]).toEqual(['take-live'])
    expect((await repository.observations(scope, ['take-live'], 'quality')).size).toBe(0)
  })
})
