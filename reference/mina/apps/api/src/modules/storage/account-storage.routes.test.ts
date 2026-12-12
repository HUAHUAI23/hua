import { describe, expect, test } from 'bun:test'
import type { AuthResponse } from '@mina/contracts/modules/accounts'
import type {
  StorageMutationResponse,
  StorageObjectListResponse,
  StorageObjectUsageResponse,
  StorageUsageResponse,
} from '@mina/contracts/modules/storage'

import { createTestApp } from '../../test/app'

const password = 'correct horse battery staple'

type TestApp = ReturnType<typeof createTestApp>

const register = async (app: TestApp, username: string) => {
  const response = await app.request('/api/auth/register', {
    body: JSON.stringify({ email: `${username}@example.com`, password, username }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  const payload = (await response.json()) as AuthResponse
  const accountId = await app.adminUsersRepository.findAccountIdByOwnerUserId(payload.user.id)
  return { accountId: accountId ?? '', token: payload.session.token, userId: payload.user.id }
}

const authHeaders = (token: string) => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
})

const seedMedia = async (
  app: TestApp,
  accountId: string,
  id: string,
  byteSize = 1_000,
): Promise<void> => {
  await app.mediaObjectRepository.create({
    accountId,
    bucket: 'mina',
    byteSize,
    createdAt: '2026-06-18T00:00:00.000Z',
    id,
    kind: 'image',
    origin: 'user_upload',
    purpose: 'workflow_slot',
    retention: 'project_scoped',
    status: 'ready',
    storageKey: `users/${accountId}/media/${id}/original.png`,
    updatedAt: '2026-06-18T00:00:00.000Z',
    url: `mina://media/${id}`,
  })
}

const readUsage = async (app: TestApp, token: string) => {
  const response = await app.request('/api/account/storage', { headers: authHeaders(token) })
  expect(response.status).toBe(200)
  return ((await response.json()) as StorageUsageResponse).item
}

describe('account storage', () => {
  test('reports the live set, the recycle bin and the grace period separately', async () => {
    const app = createTestApp()
    const { accountId, token } = await register(app, 'storage_overview')
    await seedMedia(app, accountId, 'media_kept', 2_000)
    await seedMedia(app, accountId, 'media_binned', 3_000)

    const deleted = await app.request('/api/account/storage/objects/delete', {
      body: JSON.stringify({ ids: ['media_binned'] }),
      headers: authHeaders(token),
      method: 'POST',
    })
    expect(deleted.status).toBe(200)
    expect(((await deleted.json()) as StorageMutationResponse).item).toMatchObject({
      affectedCount: 1,
      byteSize: 3_000,
      skippedIds: [],
    })

    const usage = await readUsage(app, token)
    // Deleting frees the quota immediately; the bytes are reported next to it
    // rather than inside it, so the holding cost stays visible.
    expect(usage.usedBytes).toBe(2_000)
    expect(usage.trashBytes).toBe(3_000)
    expect(usage.trashObjectCount).toBe(1)
    expect(usage.graceDays).toBeGreaterThan(0)
  })

  test('lists the live set and the recycle bin from the same endpoint', async () => {
    const app = createTestApp()
    const { accountId, token } = await register(app, 'storage_lists')
    await seedMedia(app, accountId, 'media_live')
    await seedMedia(app, accountId, 'media_trash')
    await app.request('/api/account/storage/objects/delete', {
      body: JSON.stringify({ ids: ['media_trash'] }),
      headers: authHeaders(token),
      method: 'POST',
    })

    const live = await app.request('/api/account/storage/objects?state=live', {
      headers: authHeaders(token),
    })
    const bin = await app.request('/api/account/storage/objects?state=in_bin', {
      headers: authHeaders(token),
    })

    const liveItems = ((await live.json()) as StorageObjectListResponse).items
    const binItems = ((await bin.json()) as StorageObjectListResponse).items
    expect(liveItems.map((item) => item.id)).toEqual(['media_live'])
    expect(liveItems[0]?.lifecycleState).toBe('live')
    expect(binItems.map((item) => item.id)).toEqual(['media_trash'])
    expect(binItems[0]?.lifecycleState).toBe('trashed')
    expect(binItems[0]?.restorableUntil).toBeDefined()
  })

  test('restores a file from the bin and refuses one whose window has closed', async () => {
    const app = createTestApp()
    const { accountId, token } = await register(app, 'storage_restore')
    await seedMedia(app, accountId, 'media_back')
    await seedMedia(app, accountId, 'media_gone')
    await app.request('/api/account/storage/objects/delete', {
      body: JSON.stringify({ ids: ['media_back', 'media_gone'] }),
      headers: authHeaders(token),
      method: 'POST',
    })
    await app.request('/api/account/storage/objects/expire', {
      body: JSON.stringify({ ids: ['media_gone'] }),
      headers: authHeaders(token),
      method: 'POST',
    })

    const restored = await app.request('/api/account/storage/objects/restore', {
      body: JSON.stringify({ ids: ['media_back', 'media_gone'] }),
      headers: authHeaders(token),
      method: 'POST',
    })

    expect(restored.status).toBe(200)
    const result = ((await restored.json()) as StorageMutationResponse).item
    expect(result.affectedCount).toBe(1)
    expect(result.skippedIds).toEqual(['media_gone'])
    const usage = await readUsage(app, token)
    expect(usage.usedBytes).toBe(1_000)
    expect(usage.pendingPurgeObjectCount).toBe(1)
  })

  test('emptying the bin ends every open restore window at once', async () => {
    const app = createTestApp()
    const { accountId, token } = await register(app, 'storage_empty')
    await seedMedia(app, accountId, 'media_one')
    await seedMedia(app, accountId, 'media_two')
    await app.request('/api/account/storage/objects/delete', {
      body: JSON.stringify({ ids: ['media_one', 'media_two'] }),
      headers: authHeaders(token),
      method: 'POST',
    })

    const emptied = await app.request('/api/account/storage/trash/empty', {
      headers: authHeaders(token),
      method: 'POST',
    })

    expect(emptied.status).toBe(200)
    expect(((await emptied.json()) as StorageMutationResponse).item.affectedCount).toBe(2)
    const usage = await readUsage(app, token)
    expect(usage.trashObjectCount).toBe(0)
    expect(usage.pendingPurgeObjectCount).toBe(2)
  })

  test('refuses to touch another account’s files', async () => {
    const app = createTestApp()
    const owner = await register(app, 'storage_owner')
    const stranger = await register(app, 'storage_stranger')
    await seedMedia(app, owner.accountId, 'media_private')

    const attempt = await app.request('/api/account/storage/objects/delete', {
      body: JSON.stringify({ ids: ['media_private'] }),
      headers: authHeaders(stranger.token),
      method: 'POST',
    })

    expect(attempt.status).toBe(200)
    // Nothing matched, so nothing changed: the route is account-scoped, and a
    // file that is not yours is simply not in the set it can act on.
    expect(((await attempt.json()) as StorageMutationResponse).item).toMatchObject({
      affectedCount: 0,
      skippedIds: ['media_private'],
    })
    expect((await readUsage(app, owner.token)).usedBytes).toBe(1_000)
  })

  test('reports what still points at a file before it is deleted', async () => {
    const app = createTestApp()
    const { accountId, token } = await register(app, 'storage_usage')
    await seedMedia(app, accountId, 'media_referenced')

    const response = await app.request('/api/account/storage/objects/media_referenced/usage', {
      headers: authHeaders(token),
    })

    expect(response.status).toBe(200)
    const usage = ((await response.json()) as StorageObjectUsageResponse).item
    expect(usage.mediaObjectId).toBe('media_referenced')
    // Canvas references live in Yjs updates, so the count is never claimed to
    // be exhaustive.
    expect(usage.canvasReferencesApproximate).toBe(true)
  })

  test('reads a media object that is only in the recycle bin as missing', async () => {
    const app = createTestApp()
    const { accountId, token } = await register(app, 'storage_read_deleted')
    await seedMedia(app, accountId, 'media_hidden')
    await app.request('/api/account/storage/objects/delete', {
      body: JSON.stringify({ ids: ['media_hidden'] }),
      headers: authHeaders(token),
      method: 'POST',
    })

    const response = await app.request('/api/media-objects/media_hidden', {
      headers: authHeaders(token),
    })

    expect(response.status).toBe(404)
  })
})
