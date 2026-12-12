import { describe, expect, test } from 'bun:test'

import { FakeMediaObjectRepository, FakeObjectStorage, FakeStorageRepository } from '../../test/doubles'
import { MediaObjectService } from '../media/media-object.service'
import type { RemoteMediaFetcher } from '../media/remote-media-fetcher'
import { StorageLifecycleService } from './storage-lifecycle.service'

const missingFetcher: RemoteMediaFetcher = {
  fetch: async () => {
    throw new Error('fetcher not configured')
  },
}

const createScenario = (quotaBytes = 1_000_000) => {
  const mediaRepository = new FakeMediaObjectRepository()
  const storage = new FakeObjectStorage()
  const mediaObjectService = new MediaObjectService(mediaRepository, storage, missingFetcher)
  const repository = new FakeStorageRepository(mediaRepository)
  const lifecycle = new StorageLifecycleService(
    repository,
    storage,
    async () => ({ planName: 'Free', quotaBytes, usedBytes: 0 }),
  )
  return { lifecycle, mediaObjectService, mediaRepository, repository, storage }
}

const upload = async (
  mediaObjectService: MediaObjectService,
  options: { body?: string; parentMediaObjectId?: string } = {},
) =>
  mediaObjectService.createFromBuffer({
    accountId: 'account_1',
    body: new TextEncoder().encode(options.body ?? 'image-bytes'),
    kind: 'image',
    mimeType: 'image/png',
    origin: 'user_upload',
    ...(options.parentMediaObjectId ? { parentMediaObjectId: options.parentMediaObjectId } : {}),
    purpose: 'workflow_slot',
    retention: 'project_scoped',
  })

const setPolicy = async (lifecycle: StorageLifecycleService, policy: {
  autoPurgeEnabled?: boolean
  maxTrashRatio?: number
  purgeAfterDays: number
  trashGraceDays: number
}) => {
  const current = await lifecycle.resolvePolicy()
  return lifecycle.updatePolicy('user_admin', {
    autoPurgeEnabled: policy.autoPurgeEnabled ?? true,
    expectedRevision: current.revision,
    // Off unless a test is exercising it; otherwise the ceiling would quietly
    // expire the objects other tests are waiting to restore.
    maxTrashRatio: policy.maxTrashRatio ?? 0,
    purgeAfterDays: policy.purgeAfterDays,
    sweepBatchSize: 100,
    trashGraceDays: policy.trashGraceDays,
    overageCleanupEnabled: true,
    overageGraceDays: 30,
    overageRestoreDays: 7,
  })
}

describe('StorageLifecycleService', () => {
  test('in-use market covers cannot be trashed along with other files', async () => {
    const { lifecycle, mediaObjectService, repository } = createScenario()
    const cover = await mediaObjectService.createFromBuffer({
      accountId: 'account_1', body: new Uint8Array([1]), kind: 'image', mimeType: 'image/webp',
      origin: 'user_upload', purpose: 'market_cover', retention: 'library',
    })
    const ordinary = await upload(mediaObjectService)
    repository.countReferences = async id => id === cover.id ? [{ surface: 'market_listing', count: 1, samples: ['Package'] }] : []
    await expect(lifecycle.trash({ accountId: 'account_1', actorUserId: 'user_1', ids: [ordinary.id, cover.id], origin: 'user' }))
      .rejects.toMatchObject({ status: 409, code: 'STORAGE_OBJECT_IN_USE' })
    expect((await mediaObjectService.getReadyMediaObject('account_1', cover.id)).status).toBe('ready')
    expect((await mediaObjectService.getReadyMediaObject('account_1', ordinary.id)).status).toBe('ready')
  })

  test('scheduled empty scans keep counters without inserting cleanup runs', async () => {
    const { lifecycle, repository } = createScenario()
    await setPolicy(lifecycle, { purgeAfterDays: 0, trashGraceDays: 0 })
    expect(await lifecycle.sweep()).toBeUndefined()
    expect(await lifecycle.sweep()).toBeUndefined()
    expect((await repository.listCleanupRuns({ limit: 10, offset: 0 })).totalCount).toBe(0)
    expect(lifecycle.getScheduledSweepStats()).toMatchObject({ scanned: 2, empty: 2 })
    expect(lifecycle.getScheduledSweepStats().lastScannedAt).toBeDefined()
  })

  test('scheduled deletion still records its audit result', async () => {
    const { lifecycle, mediaObjectService, repository } = createScenario()
    await setPolicy(lifecycle, { purgeAfterDays: 0, trashGraceDays: 0 })
    const object = await upload(mediaObjectService)
    await lifecycle.trash({ accountId: 'account_1', actorUserId: 'user_1', ids: [object.id], origin: 'user' })
    expect((await lifecycle.sweep())?.objectCount).toBe(1)
    expect((await repository.listCleanupRuns({ limit: 10, offset: 0 })).totalCount).toBe(1)
  })

  test('moves an object and everything derived from it into the recycle bin', async () => {
    const { lifecycle, mediaObjectService } = createScenario()
    const video = await upload(mediaObjectService, { body: 'video-bytes' })
    const cover = await upload(mediaObjectService, { body: 'cover', parentMediaObjectId: video.id })

    const result = await lifecycle.trash({
      accountId: 'account_1',
      actorUserId: 'user_1',
      ids: [video.id],
      origin: 'user',
    })

    expect(result.affectedCount).toBe(2)
    expect(result.skippedIds).toEqual([])
    const usage = await lifecycle.getUsage('account_1')
    expect(usage.usedBytes).toBe(0)
    expect(usage.trashObjectCount).toBe(2)
    expect(usage.trashBytes).toBe(video.byteSize + cover.byteSize)
  })

  test('freezes the restore deadline against later policy changes', async () => {
    const { lifecycle, mediaObjectService, repository } = createScenario()
    await setPolicy(lifecycle, { purgeAfterDays: 30, trashGraceDays: 7 })
    const object = await upload(mediaObjectService)
    await lifecycle.trash({ accountId: 'account_1', actorUserId: 'user_1', ids: [object.id], origin: 'user' })
    const before = await repository.findObject('account_1', object.id)

    await setPolicy(lifecycle, { purgeAfterDays: 30, trashGraceDays: 1 })

    const after = await repository.findObject('account_1', object.id)
    expect(after?.restorableUntil).toBe(before?.restorableUntil as string)
    expect(after?.lifecycleState).toBe('trashed')
  })

  test('restores a trashed object but refuses one whose window has closed', async () => {
    const { lifecycle, mediaObjectService } = createScenario()
    await setPolicy(lifecycle, { purgeAfterDays: 30, trashGraceDays: 7 })
    const restorable = await upload(mediaObjectService, { body: 'first' })
    const expired = await upload(mediaObjectService, { body: 'second' })
    await lifecycle.trash({
      accountId: 'account_1',
      actorUserId: 'user_1',
      ids: [restorable.id, expired.id],
      origin: 'user',
    })
    await lifecycle.expire({ accountId: 'account_1', actorUserId: 'user_1', ids: [expired.id] })

    const result = await lifecycle.restore({
      accountId: 'account_1',
      actorUserId: 'user_1',
      ids: [restorable.id, expired.id],
    })

    expect(result.affectedCount).toBe(1)
    expect(result.skippedIds).toEqual([expired.id])
    const usage = await lifecycle.getUsage('account_1')
    expect(usage.usedBytes).toBe(restorable.byteSize)
    expect(usage.pendingPurgeObjectCount).toBe(1)
  })

  test('keeps bytes until the retention window has passed, then reclaims them', async () => {
    const { lifecycle, mediaObjectService, repository, storage } = createScenario()
    await setPolicy(lifecycle, { purgeAfterDays: 30, trashGraceDays: 0 })
    const object = await upload(mediaObjectService)
    await lifecycle.trash({ accountId: 'account_1', actorUserId: 'user_1', ids: [object.id], origin: 'user' })

    const held = await lifecycle.runCleanup({ scope: 'platform', trigger: 'manual' })
    expect(held.objectCount).toBe(0)
    expect(storage.getObjectForTest(object.storageKey)).toBeDefined()

    await setPolicy(lifecycle, { purgeAfterDays: 0, trashGraceDays: 0 })
    const reclaimed = await lifecycle.runCleanup({ scope: 'platform', trigger: 'manual' })

    expect(reclaimed.objectCount).toBe(1)
    expect(reclaimed.byteSize).toBe(object.byteSize)
    expect(reclaimed.status).toBe('succeeded')
    expect(storage.getObjectForTest(object.storageKey)).toBeUndefined()
    expect((await repository.findObject('account_1', object.id))?.lifecycleState).toBe('purged')
  })

  test('reports what a cleanup would reclaim before it runs', async () => {
    const { lifecycle, mediaObjectService } = createScenario()
    await setPolicy(lifecycle, { purgeAfterDays: 0, trashGraceDays: 0 })
    const object = await upload(mediaObjectService)
    await lifecycle.trash({ accountId: 'account_1', actorUserId: 'user_1', ids: [object.id], origin: 'user' })

    const preview = await lifecycle.previewCleanup()

    expect(preview.eligibleObjectCount).toBe(1)
    expect(preview.eligibleBytes).toBe(object.byteSize)
    expect(preview.pendingPurgeObjectCount).toBe(1)
    expect(preview.policy.purgeAfterDays).toBe(0)
  })

  test('refuses to start a second cleanup while one is still running', async () => {
    const { lifecycle, repository } = createScenario()
    await repository.createCleanupRun({
      graceDays: 7,
      id: 'storage_cleanup_live',
      retentionDays: 30,
      scope: 'platform',
      startedAt: new Date().toISOString(),
      trigger: 'manual',
    })

    await expect(lifecycle.runCleanup({ scope: 'platform', trigger: 'manual' })).rejects.toMatchObject({
      code: 'STORAGE_CLEANUP_ALREADY_RUNNING',
      status: 409,
    })
  })

  test('stands down rather than competing with a run already in flight', async () => {
    const { lifecycle, repository } = createScenario()
    await repository.createCleanupRun({
      graceDays: 7,
      id: 'storage_cleanup_live',
      retentionDays: 30,
      scope: 'platform',
      startedAt: new Date().toISOString(),
      trigger: 'manual',
    })

    expect(await lifecycle.sweep()).toBeUndefined()
  })

  test('does not sweep when automatic cleanup is switched off', async () => {
    const { lifecycle, mediaObjectService, storage } = createScenario()
    await setPolicy(lifecycle, { autoPurgeEnabled: false, purgeAfterDays: 0, trashGraceDays: 0 })
    const object = await upload(mediaObjectService)
    await lifecycle.trash({ accountId: 'account_1', actorUserId: 'user_1', ids: [object.id], origin: 'user' })

    expect(await lifecycle.sweep()).toBeUndefined()
    expect(storage.getObjectForTest(object.storageKey)).toBeDefined()
  })

  test('empties the recycle bin without touching the bytes', async () => {
    const { lifecycle, mediaObjectService, storage } = createScenario()
    await setPolicy(lifecycle, { purgeAfterDays: 30, trashGraceDays: 7 })
    const object = await upload(mediaObjectService)
    await lifecycle.trash({ accountId: 'account_1', actorUserId: 'user_1', ids: [object.id], origin: 'user' })

    const result = await lifecycle.emptyTrash('account_1')

    expect(result.affectedCount).toBe(1)
    expect(storage.getObjectForTest(object.storageKey)).toBeDefined()
    const usage = await lifecycle.getUsage('account_1')
    expect(usage.trashObjectCount).toBe(0)
    expect(usage.pendingPurgeObjectCount).toBe(1)
  })

  test('stops the recycle bin from holding more than its share of the quota', async () => {
    // A bin ceiling of one byte per quota byte, against an account whose quota
    // is smaller than the two files it deletes.
    const { lifecycle, mediaObjectService, repository } = createScenario(8)
    await setPolicy(lifecycle, { maxTrashRatio: 1, purgeAfterDays: 30, trashGraceDays: 7 })
    const older = await upload(mediaObjectService, { body: 'aaaaaa' })
    const newer = await upload(mediaObjectService, { body: 'bbbbbb' })

    await lifecycle.trash({ accountId: 'account_1', actorUserId: 'user_1', ids: [older.id], origin: 'user' })
    await lifecycle.trash({ accountId: 'account_1', actorUserId: 'user_1', ids: [newer.id], origin: 'user' })

    // The oldest deletion loses the rest of its grace; the newest keeps it.
    expect((await repository.findObject('account_1', older.id))?.lifecycleState).toBe('pending_purge')
    expect((await repository.findObject('account_1', newer.id))?.lifecycleState).toBe('trashed')
  })

  test('leaves the recycle bin alone when the ceiling is switched off', async () => {
    const { lifecycle, mediaObjectService, repository } = createScenario(8)
    await setPolicy(lifecycle, { maxTrashRatio: 0, purgeAfterDays: 30, trashGraceDays: 7 })
    const first = await upload(mediaObjectService, { body: 'aaaaaa' })
    const second = await upload(mediaObjectService, { body: 'bbbbbb' })

    await lifecycle.trash({
      accountId: 'account_1',
      actorUserId: 'user_1',
      ids: [first.id, second.id],
      origin: 'user',
    })

    expect((await repository.findObject('account_1', first.id))?.lifecycleState).toBe('trashed')
    expect((await repository.findObject('account_1', second.id))?.lifecycleState).toBe('trashed')
  })

  test('reports stored objects that no row accounts for, and only deletes when asked', async () => {
    const { lifecycle, storage } = createScenario()
    await storage.putObject({
      accountId: 'account_1',
      body: new TextEncoder().encode('orphan'),
      objectName: 'media_orphan/original.png',
      scope: 'media',
    })

    const reported = await lifecycle.scanOrphans('account_1', { deleteOrphans: false, minimumAgeMinutes: 0 })
    expect(reported.orphanCount).toBe(1)
    expect(reported.deleted).toBe(false)
    expect(storage.getObjectForTest('users/account_1/media/media_orphan/original.png')).toBeDefined()

    const removed = await lifecycle.scanOrphans('account_1', { deleteOrphans: true, minimumAgeMinutes: 0 })
    expect(removed.orphanCount).toBe(1)
    expect(storage.getObjectForTest('users/account_1/media/media_orphan/original.png')).toBeUndefined()
  })

  test('does not treat a file it has a row for as an orphan', async () => {
    const { lifecycle, mediaObjectService } = createScenario()
    await upload(mediaObjectService)

    const result = await lifecycle.scanOrphans('account_1', { deleteOrphans: true, minimumAgeMinutes: 0 })

    expect(result.orphanCount).toBe(0)
    expect(result.scannedCount).toBe(1)
  })

  test('counts canvas nodes among what still points at a file', async () => {
    const { lifecycle, mediaObjectService, repository } = createScenario()
    const object = await upload(mediaObjectService)
    await lifecycle.projectCanvasReferences({
      references: [{ mediaObjectId: object.id, nodeId: 'node_1' }],
      workflowId: 'workflow_1',
    })

    expect(repository.listCanvasReferencesForTest('workflow_1')).toEqual([
      { mediaObjectId: object.id, nodeId: 'node_1' },
    ])
  })
})
