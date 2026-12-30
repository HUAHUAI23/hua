import { expect, test } from 'bun:test'
import type { Task } from '@mina/contracts/modules/tasks'
import { IMAGE_SYNC_JOB_RETENTION_DAYS, StoryAssetImageSyncService } from './story-asset-image-sync.service'
import { StoryAssetImageSyncFailure, type ImageSyncNotice } from './story-asset-image-sync.store'

const notice: ImageSyncNotice = { accountId: 'owner', assetId: 'hero', scope: { type: 'workflow', id: 'canvas' } }
function repository() {
  return {
    promoteCompletedTasks: async (_ids?: readonly string[]) => {},
    cleanup: async (_cutoff: Date) => 0,
    deferFailure: async (_id: number) => {},
    syncNext: async (): Promise<ImageSyncNotice | null | undefined> => undefined,
  }
}
test('recovery is single-flight and shutdown drains the admitted synchronization', async () => {
  const store = repository(); let release!: (value: ImageSyncNotice) => void, calls = 0, notified = 0
  let admitted!: () => void
  const entered = new Promise<void>(resolve => { admitted = resolve })
  const pending = new Promise<ImageSyncNotice>(resolve => { release = resolve })
  store.syncNext = async () => { calls++; admitted(); return pending }
  const service = new StoryAssetImageSyncService(store, { publishChanged: async () => { notified++ } })
  const first = service.advance(); expect(service.advance()).toBe(first)
  await entered
  service.stop(); const drained = service.drain(); release(notice); await drained
  expect(calls).toBe(1); expect(notified).toBe(1)
  await service.advance(); expect(calls).toBe(1)
})
test('a failure defers its own job without preventing later work', async () => {
  const store = repository(), deferred: number[] = []; let calls = 0, notified = 0
  store.syncNext = async () => { if (++calls === 1) throw new StoryAssetImageSyncFailure(42, new Error('synthetic')); return calls === 2 ? notice : undefined }
  store.deferFailure = async id => { deferred.push(id) }
  await new StoryAssetImageSyncService(store, { publishChanged: async () => { notified++ } }).advance()
  expect(deferred).toEqual([42]); expect(notified).toBe(1)
})
test('notification loss cannot retry a committed synchronization', async () => {
  const store = repository(); let calls = 0, deferred = 0
  store.syncNext = async () => ++calls === 1 ? notice : undefined
  store.deferFailure = async () => { deferred++ }
  await new StoryAssetImageSyncService(store, { publishChanged: async () => { throw new Error('synthetic') } }).advance()
  expect(calls).toBe(2); expect(deferred).toBe(0)
})
test('each batch is bounded and empty recovery is throttled independently of readiness polling', async () => {
  const store = repository(); let calls = 0, promoted = 0, cleaned = 0, now = 1_000_000
  store.syncNext = async () => { calls++; return notice }
  store.promoteCompletedTasks = async () => { promoted++ }
  store.cleanup = async cutoff => { expect(cutoff.getTime()).toBe(now - IMAGE_SYNC_JOB_RETENTION_DAYS * 86_400_000); cleaned++; return 0 }
  const service = new StoryAssetImageSyncService(store, { publishChanged: async () => {} }, () => now)
  await service.advance(); expect(calls).toBe(20)
  await service.advance(); expect(calls).toBe(40); expect(promoted).toBe(1); expect(cleaned).toBe(1)
  now += 30_000; await service.advance(); expect(promoted).toBe(2); expect(cleaned).toBe(1)
  now += 15 * 60_000; await service.advance(); expect(cleaned).toBe(2)
})
test('the independent timer starts once and stops admitting work', async () => {
  const store = repository(); let calls = 0
  store.syncNext = async () => { calls++; return undefined }
  const service = new StoryAssetImageSyncService(store, { publishChanged: async () => {} })
  service.start(); service.start(); await service.drain(); service.stop()
  expect(calls).toBe(1); await service.advance(); expect(calls).toBe(1)
})
test('task completion wakes only relevant tasks and cannot leak synchronization failures to generation', async () => {
  const store = repository(), ids: (readonly string[])[] = []
  store.promoteCompletedTasks = async selected => { if (selected) { ids.push(selected); throw new Error('synthetic temporary database loss') } }
  const service = new StoryAssetImageSyncService(store, { publishChanged: async () => {} })
  service.notifyTasksSettled([{ id: 'running', kind: 'image_generation', status: 'running' },
    { id: 'done', kind: 'image_generation', status: 'succeeded' }, { id: 'video', kind: 'video_generation', status: 'succeeded' }] as Task[])
  await service.drain(); expect(ids).toEqual([['done']])
  service.stop(); service.notifyTasksSettled([{ id: 'late', kind: 'image_generation', status: 'succeeded' }] as Task[])
  expect(ids).toHaveLength(1)
})
test('a constraint the attachment breaks ends that job at once instead of retrying it for ever', async () => {
  const deferred: number[] = [], conflicts: number[] = []; let calls = 0
  const store = { ...repository(), skipConflict: async (id: number) => { conflicts.push(id) } }
  // As postgres-js reports it, wrapped by the query layer.
  const violation = Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505', constraint_name: 'story_asset_images_variant_primary_uidx' })
  store.syncNext = async () => {
    calls++
    if (calls === 1) throw new StoryAssetImageSyncFailure(7, new Error('Failed query', { cause: violation }))
    if (calls === 2) throw new StoryAssetImageSyncFailure(8, new Error('connection reset'))
    return undefined
  }
  store.deferFailure = async id => { deferred.push(id) }
  await new StoryAssetImageSyncService(store, { publishChanged: async () => {} }).advance()
  expect(conflicts).toEqual([7])
  expect(deferred).toEqual([8])
})
