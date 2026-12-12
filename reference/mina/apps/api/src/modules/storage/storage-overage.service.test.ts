import { describe, expect, test } from 'bun:test'

import { FakeMediaObjectRepository, FakeObjectStorage, FakeStorageRepository } from '../../test/doubles'
import { HttpError } from '../../lib/http/http-error'
import { MediaObjectService } from '../media/media-object.service'
import { resolveStorageEntitlement } from './storage-entitlement'
import { StorageLifecycleService } from './storage-lifecycle.service'
import type { StorageOverageStore, TrashOverageInput } from './storage-overage'

const DAY = 86_400_000
const GB = 1024 ** 3
const start = Date.parse('2026-06-01T00:00:00.000Z')

/** Holds the overage marks and records cleanups, standing in for the SQL the integration suite runs. */
class MemoryOverageStore implements StorageOverageStore {
  since = new Map<string, Date>()
  over: string[] = []
  trashed: TrashOverageInput[] = []
  restorable = 0
  constructor(private readonly now: () => number) {}
  async markOverQuota(accountId: string, over: boolean) {
    if (!over) { this.since.delete(accountId); return undefined }
    if (!this.since.has(accountId)) this.since.set(accountId, new Date(this.now()))
    return this.since.get(accountId)
  }
  async reconcileAll() {
    for (const id of this.over) if (!this.since.has(id)) this.since.set(id, new Date(this.now()))
    return this.over.map(accountId => ({ accountId, since: this.since.get(accountId)! }))
  }
  async trashOverage(input: TrashOverageInput) { this.trashed.push(input); return { affectedIds: ['newest'], byteSize: 1 } }
  async measureRestorable() { return this.restorable }
}

const scenario = (overview: { quotaBytes: number; usedBytes: number }) => {
  let now = start
  const mediaRepository = new FakeMediaObjectRepository()
  const objectStorage = new FakeObjectStorage()
  const media = new MediaObjectService(mediaRepository, objectStorage, { fetch: async () => { throw new Error('fetcher not configured') } })
  const repository = new FakeStorageRepository(mediaRepository)
  const store = new MemoryOverageStore(() => now)
  const state = { ...overview }
  const lifecycle = new StorageLifecycleService(repository, objectStorage, async (accountId) => ({
    planName: 'Free', quotaBytes: state.quotaBytes, usedBytes: state.usedBytes, quotaSource: 'tier' as const,
    ...(store.since.has(accountId) ? { overQuotaSince: store.since.get(accountId)!.toISOString() } : {}),
  }), undefined, { overage: store, now: () => now })
  return { lifecycle, store, state, media, advance: (ms: number) => { now += ms } }
}

describe('storage overage', () => {
  test('resolution: a tier without its own space gives the platform default, and the fallback is said only when smaller', () => {
    const platform = { quotaBytes: GB, planName: 'Free' }
    expect(resolveStorageEntitlement({ overrideBytes: null, memberTier: { name: 'Plus', storageQuotaBytes: null }, memberEndsAt: null,
      defaultTier: { name: 'Base', storageQuotaBytes: 2 * GB }, overQuotaSince: null }, platform)).toMatchObject({ quotaBytes: GB, quotaSource: 'platform', planName: 'Plus' })
    expect(resolveStorageEntitlement({ overrideBytes: null, memberTier: { name: 'Pro', storageQuotaBytes: 3 * GB }, memberEndsAt: new Date(start),
      defaultTier: { name: 'Base', storageQuotaBytes: null }, overQuotaSince: null }, platform)).toMatchObject({ quotaBytes: 3 * GB, fallback: { quotaBytes: GB } })
    expect(resolveStorageEntitlement({ overrideBytes: 10 * GB, memberTier: { name: 'Pro', storageQuotaBytes: 3 * GB }, memberEndsAt: new Date(start),
      defaultTier: null, overQuotaSince: null }, platform)).not.toHaveProperty('fallback')
  })

  test('the deadline starts when the account went over and does not move on later reads; back within, it is gone', async () => {
    const { lifecycle, store, state, advance, media } = scenario({ quotaBytes: 5, usedBytes: 11 })
    await media.createFromBuffer({ accountId: 'account_1', body: new TextEncoder().encode('image-bytes'), kind: 'image', mimeType: 'image/png',
      origin: 'user_upload', purpose: 'workflow_slot', retention: 'project_scoped' })
    const first = await lifecycle.getUsage('account_1')
    expect(first).toMatchObject({ quotaSource: 'tier', overageGraceDays: 30,
      overage: { since: new Date(start).toISOString(), excessBytes: 6, cleanupAt: new Date(start + 30 * DAY).toISOString() } })
    advance(DAY)
    expect((await lifecycle.getUsage('account_1')).overage?.cleanupAt).toBe(new Date(start + 30 * DAY).toISOString())
    state.quotaBytes = 100
    expect((await lifecycle.getUsage('account_1')).overage).toBeUndefined()
    expect(store.since.has('account_1')).toBe(false)
  })

  test('the sweep cleans only accounts whose grace period has run out, and re-reads the quota first', async () => {
    const { lifecycle, store, state, advance } = scenario({ quotaBytes: GB, usedBytes: 2 * GB })
    const current = await lifecycle.resolvePolicy()
    await lifecycle.updatePolicy('admin', { ...current.policy, overageRestoreDays: 15, expectedRevision: current.revision })
    store.over = ['account_1']
    expect(await lifecycle.sweepOverage()).toMatchObject({ overCount: 1, cleanedAccounts: 0 })
    advance(29 * DAY)
    expect(await lifecycle.sweepOverage()).toMatchObject({ cleanedAccounts: 0 })
    advance(DAY)
    expect(await lifecycle.sweepOverage()).toMatchObject({ cleanedAccounts: 1 })
    expect(store.trashed[0]).toMatchObject({ accountId: 'account_1', quotaBytes: GB })
    // Moved files get the overage restore window, not the ordinary recycle-bin grace.
    expect(Date.parse(store.trashed[0]!.restorableUntilIso) - Date.parse(store.trashed[0]!.timestampIso)).toBe(15 * DAY)
    // A membership bought before the sweep reached the account is honoured.
    store.trashed = []
    state.quotaBytes = 3 * GB
    await lifecycle.sweepOverage()
    expect(store.trashed).toEqual([])
  })

  test('with cleanup switched off the marks are kept but nothing is moved', async () => {
    const { lifecycle, store, advance } = scenario({ quotaBytes: GB, usedBytes: 2 * GB })
    const current = await lifecycle.resolvePolicy()
    await lifecycle.updatePolicy('admin', { ...current.policy, overageCleanupEnabled: false, expectedRevision: current.revision })
    store.over = ['account_1']
    advance(365 * DAY)
    expect(await lifecycle.sweepOverage()).toMatchObject({ overCount: 1, cleanedAccounts: 0 })
    expect(store.since.has('account_1')).toBe(true)
    expect(store.trashed).toEqual([])
    expect((await lifecycle.getUsage('account_1')).overageGraceDays).toBeUndefined()
  })

  test('an owner cannot restore past the quota; an administrator can', async () => {
    const { lifecycle, store } = scenario({ quotaBytes: GB, usedBytes: GB - 10 })
    store.restorable = 100
    const refused = await lifecycle.restore({ accountId: 'account_1', actorUserId: 'user_1', ids: ['media_1'] }).catch(error => error)
    expect(refused).toBeInstanceOf(HttpError)
    expect((refused as HttpError).code).toBe('STORAGE_RESTORE_OVER_QUOTA')
    expect(await lifecycle.restore({ accountId: 'account_1', actorUserId: 'admin', ids: ['media_1'], ignoreQuota: true })).toMatchObject({ affectedCount: 0 })
    store.restorable = 5
    expect(await lifecycle.restore({ accountId: 'account_1', actorUserId: 'user_1', ids: ['media_1'] })).toMatchObject({ affectedCount: 0 })
  })
})
