import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { upgradeMediaReviewDiagnostics } from '../../db/upgrade-media-review-diagnostics'
import { DrizzleMediaReviewRepository } from './media-review.drizzle-repository'
import type { ReviewAttachment } from './media-review.repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ??
  (process.env.MINA_ADMIN_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `media_review_test_${crypto.randomUUID().replaceAll('-', '')}`
const sealed = { ciphertext: 'c', iv: 'i', authTag: 't', keyVersion: 1 }
const space = { upstream: 'volcengine' as const, spaceKey: 'cn-beijing/default/group-1' }
const face: ReviewAttachment = { slot: 'referenceImages', slotIndex: 0, subjectKey: 'mo:face', mediaObjectId: 'face', kind: 'image' }

/**
 * Reuse rests on a partial unique index that `ON CONFLICT DO NOTHING` must respect, claims on
 * `SKIP LOCKED` leases, and release on "nothing uses it". The in-memory double cannot check any
 * of that, so this runs the real statements.
 */
describe.skipIf(!databaseUrl)('media review storage against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let repository: DrizzleMediaReviewRepository

  const insertTask = (id: string) => client`
    insert into tasks (id, account_id, kind, mode, provider, model, status, config, estimated_cost, usage_metric, estimated_usage_amount)
    values (${id}, 'account_1', 'video_generation', 'async', 'volcengine', 'doubao-seedance-2-0-260128', 'preparing', '{}'::jsonb, 1, 'duration_second', 5)`
  const reviewRows = () => client<{ id: string; status: string; attempts: number; release_at: Date | null }[]>`select id, status, attempts, release_at from media_reviews order by created_at`

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 2, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['tasks', 'media_review_bindings', 'media_reviews', 'media_review_uses'])
    repository = new DrizzleMediaReviewRepository(drizzle({ client }) as MinaDbClient)
  })

  afterAll(async () => {
    if (client) await client.end()
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
      await admin.end()
    }
  })

  test('a binding is saved in place and an outdated setup result is ignored', async () => {
    const connection = { type: 'platform_channel' as const, id: 'official' }
    const first = await repository.saveBinding({ id: 'binding_1', connection, upstream: 'volcengine', config: { projectName: 'default' }, secret: sealed, keyPreview: 'AK…01' })
    const second = await repository.saveBinding({ id: 'binding_other', connection, upstream: 'volcengine', config: { projectName: 'other' }, secret: sealed, keyPreview: 'AK…02' })
    expect(second).toMatchObject({ id: 'binding_1', revision: 2, status: 'checking', config: { projectName: 'other' } })
    expect(await repository.recordSetup(first.id, first.revision, { status: 'ready', spaceKey: 'stale', state: {} })).toBeUndefined()
    expect(await repository.recordSetup(second.id, second.revision, { status: 'ready', spaceKey: space.spaceKey, state: { groupId: 'group-1' } }))
      .toMatchObject({ status: 'ready', spaceKey: space.spaceKey })
    expect((await repository.listReadyBindings('volcengine', space.spaceKey)).map(binding => binding.id)).toEqual(['binding_1'])
    await repository.markUnavailable('binding_1', 'auth_failed')
    expect(await repository.listReadyBindings('volcengine', space.spaceKey)).toEqual([])
  })

  test('a binding keeps the upstream answer that stopped it, and forgets it once it works or is saved again', async () => {
    const connection = { type: 'platform_channel' as const, id: 'diagnosed' }
    const saved = await repository.saveBinding({ id: 'binding_diag', connection, upstream: 'volcengine', config: { projectName: 'default' }, secret: sealed, keyPreview: 'AK…03' })
    await repository.recordSetup(saved.id, saved.revision, { status: 'ready', spaceKey: 'cn-beijing/default/group-d', state: { groupId: 'group-d' } })
    const detail = { action: 'CreateAsset', httpStatus: 403, upstreamCode: 'AccessDenied', message: 'not authorized', requestId: 'req-1', at: '2026-11-24T08:46:45.130Z' }
    await repository.markUnavailable(saved.id, 'permission_denied', detail)
    expect(await repository.findBinding(connection)).toMatchObject({ status: 'unavailable', errorCode: 'permission_denied', errorDetail: detail })
    const [row] = await client`select jsonb_typeof(error_detail) as type from media_review_bindings where id = ${saved.id}`
    expect(row?.type).toBe('object')
    const rechecked = await repository.recordSetup(saved.id, saved.revision, { status: 'ready', spaceKey: 'cn-beijing/default/group-d', state: { groupId: 'group-d' } })
    expect(rechecked?.errorDetail).toBeUndefined()
    const failedSetup = await repository.recordSetup(saved.id, saved.revision, { status: 'unavailable', errorCode: 'space_unavailable', errorDetail: { ...detail, action: 'GetAssetGroup' } })
    expect(failedSetup?.errorDetail?.action).toBe('GetAssetGroup')
    const resaved = await repository.saveBinding({ id: 'binding_diag', connection, upstream: 'volcengine', config: { projectName: 'default' }, secret: sealed, keyPreview: 'AK…03' })
    expect(resaved.errorDetail).toBeUndefined()
  })

  test('the diagnostics upgrade adds the column to an older table and can run again', async () => {
    await client`alter table media_review_bindings drop column error_detail`
    await upgradeMediaReviewDiagnostics(client)
    await upgradeMediaReviewDiagnostics(client)
    const [column] = await client`select data_type from information_schema.columns where table_schema = ${schemaName} and table_name = 'media_review_bindings' and column_name = 'error_detail'`
    expect(column?.data_type).toBe('jsonb')
  })

  test('registers a medium once for every task that uses it, then moves it through submission and release', async () => {
    await insertTask('task_1')
    await insertTask('task_2')
    await repository.attach({ taskId: 'task_1', accountId: 'account_1', ...space, items: [face, { ...face, slot: 'firstFrame' }] })
    await repository.attach({ taskId: 'task_2', accountId: 'account_1', ...space, items: [face] })
    await repository.attach({ taskId: 'task_2', accountId: 'account_1', ...space, items: [face] })
    expect(await reviewRows()).toHaveLength(1)
    expect((await repository.usesOf('task_1')).map(use => use.slot).sort()).toEqual(['firstFrame', 'referenceImages'])

    const [claimed] = await repository.claimDue(10, 60)
    expect(claimed).toMatchObject({ status: 'submitting', attempts: 1 })
    expect((await repository.waitingTasks(claimed!.id)).sort()).toEqual(['task_1', 'task_2'])
    expect(await repository.claimDue(10, 60)).toEqual([])
    expect(await repository.updateReview({ ...claimed!, leaseToken: 'someone-else' }, { status: 'processing' })).toBe(false)
    expect(await repository.updateReview(claimed!, { status: 'processing', remoteId: 'asset-1', retryInSeconds: 0 })).toBe(true)
    const [watching] = await repository.claimDue(10, 60)
    expect(watching).toMatchObject({ status: 'processing', attempts: 1, remoteId: 'asset-1' })
    await repository.updateReview(watching!, { status: 'ready', ref: 'asset://asset-1' })
    expect((await repository.usesOf('task_2'))[0]?.review).toMatchObject({ status: 'ready', ref: 'asset://asset-1' })

    // One task finished: the other still holds the registration.
    await client`update tasks set status = 'succeeded' where id = 'task_1'`
    expect(await repository.waitingTasks(claimed!.id)).toEqual(['task_2'])
    await repository.sweepUses(0)
    expect((await reviewRows())[0]?.release_at).toBeNull()
    await client`update tasks set status = 'failed' where id = 'task_2'`
    await repository.sweepUses(0)
    const [releasing] = await repository.claimReleases(10, 60)
    expect(releasing).toMatchObject({ status: 'releasing', remoteId: 'asset-1' })

    // While it is being released a new task registers the medium afresh instead of reusing it.
    await insertTask('task_3')
    await repository.attach({ taskId: 'task_3', accountId: 'account_1', ...space, items: [face] })
    expect((await repository.usesOf('task_3'))[0]?.review.status).toBe('pending')
    await repository.deleteReleased(releasing!)
    expect((await reviewRows()).map(row => row.status)).toEqual(['pending'])
  })

  test('a registration made ahead of any task is submitted before its grace starts, and a task that ends releases its own (design 37)', async () => {
    const tail: ReviewAttachment = { slot: 'referenceImages', slotIndex: 0, subjectKey: 'mo:tail-37', mediaObjectId: 'tail-37', kind: 'image' }
    const ended: ReviewAttachment = { slot: 'referenceImages', slotIndex: 0, subjectKey: 'mo:ended-37', mediaObjectId: 'ended-37', kind: 'image' }
    await repository.attach({ accountId: 'account_1', ...space, items: [tail] })
    await insertTask('task_ended_37')
    await repository.attach({ taskId: 'task_ended_37', accountId: 'account_1', ...space, items: [ended] })
    await client`update tasks set status = 'cancelled' where id = 'task_ended_37'`
    await repository.sweepUses(600)
    const rows = await client<{ subject_key: string; status: string; release_at: Date | null }[]>`select subject_key, status, release_at from media_reviews where subject_key in ('mo:tail-37', 'mo:ended-37')`
    const bySubject = new Map(rows.map(row => [row.subject_key, row]))
    expect(bySubject.get('mo:tail-37')).toMatchObject({ status: 'pending', release_at: null })
    expect(bySubject.get('mo:ended-37')?.release_at).not.toBeNull()
    // Settled with nothing using it: its grace starts now.
    await client`update media_reviews set status = 'ready' where subject_key = 'mo:tail-37'`
    await repository.sweepUses(600)
    const [settled] = await client<{ release_at: Date | null }[]>`select release_at from media_reviews where subject_key = 'mo:tail-37'`
    expect(settled?.release_at).not.toBeNull()
  })
})
