import { describe, expect, test } from 'bun:test'
import type { AuthResponse } from '@mina/contracts/modules/accounts'
import type {
  StorageCleanupPreviewResponse,
  StorageCleanupRunListResponse,
  StorageCleanupRunResponse,
  StorageMutationResponse,
  StorageObjectListResponse,
  StorageOrphanScanResponse,
  StorageRetentionPolicyResponse,
} from '@mina/contracts/modules/storage'
import type { ApiError } from '@mina/contracts/schemas/api-error'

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

const registerAdmin = async (app: TestApp, username: string) => {
  const registered = await register(app, username)
  await app.adminUsersRepository.updateUserRole({
    role: 'admin',
    updatedAt: new Date().toISOString(),
    userId: registered.userId,
  })
  const login = await app.request('/api/auth/login', {
    body: JSON.stringify({ identifier: username, password }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  return { ...registered, token: ((await login.json()) as AuthResponse).session.token }
}

const authHeaders = (token: string) => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
})

const seedMedia = async (app: TestApp, accountId: string, id: string, byteSize = 1_000) => {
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

const savePolicy = async (
  app: TestApp,
  token: string,
  policy: { expectedRevision: number; purgeAfterDays: number; trashGraceDays: number },
) => {
  const response = await app.request('/api/admin/storage/policy', {
    body: JSON.stringify({
      autoPurgeEnabled: true,
      expectedRevision: policy.expectedRevision,
      maxTrashRatio: 0,
      purgeAfterDays: policy.purgeAfterDays,
      sweepBatchSize: 100,
      trashGraceDays: policy.trashGraceDays,
    }),
    headers: authHeaders(token),
    method: 'PUT',
  })
  return response
}

describe('storage retention policy', () => {
  test('storage previews require an administrator, target ownership and available bytes', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'preview_admin')
    const owner = await register(app, 'preview_owner')
    const other = await register(app, 'preview_other')
    await seedMedia(app, owner.accountId, 'preview-image')
    const path = `/api/admin/users/${owner.userId}/storage/objects/preview-image/content`
    expect((await app.request(path)).status).toBe(401)
    expect((await app.request(path, { headers: authHeaders(owner.token) })).status).toBe(403)
    const response = await app.request(path, { headers: { Cookie: `mina_session=${admin.token}` } })
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toContain('preview-image')
    expect(response.headers.get('cache-control')).toContain('private')
    expect((await app.request(path.replace(owner.userId, other.userId), { headers: authHeaders(admin.token) })).status).toBe(404)
    const ownPath = '/api/account/storage/objects/preview-image/content'
    expect((await app.request(ownPath, { headers: { Cookie: `mina_session=${owner.token}` } })).status).toBe(302)
    expect((await app.request(ownPath, { headers: authHeaders(other.token) })).status).toBe(404)
    await app.request('/api/account/storage/objects/delete', { method: 'POST', headers: authHeaders(owner.token), body: JSON.stringify({ ids: ['preview-image'] }) })
    expect((await app.request(path, { headers: authHeaders(admin.token) })).status).toBe(302)
    await app.request('/api/account/storage/objects/expire', { method: 'POST', headers: authHeaders(owner.token), body: JSON.stringify({ ids: ['preview-image'] }) })
    expect((await app.request(path, { headers: authHeaders(admin.token) })).status).toBe(404)
    expect((await app.request(ownPath, { headers: authHeaders(owner.token) })).status).toBe(404)
  })

  test('requires administrator privileges', async () => {
    const app = createTestApp()
    const { token } = await register(app, 'policy_plain_user')

    const response = await app.request('/api/admin/storage/policy', { headers: authHeaders(token) })

    expect(response.status).toBe(403)
    expect(((await response.json()) as ApiError).error.code).toBe('ADMIN_REQUIRED')
  })

  test('starts on the platform default and saves under a revision', async () => {
    const app = createTestApp()
    const { token } = await registerAdmin(app, 'policy_admin')

    const initial = await app.request('/api/admin/storage/policy', { headers: authHeaders(token) })
    const before = ((await initial.json()) as StorageRetentionPolicyResponse).item
    expect(before.source).toBe('default')
    expect(before.revision).toBe(0)
    expect(before.policy.trashGraceDays).toBe(7)

    const saved = await savePolicy(app, token, { expectedRevision: 0, purgeAfterDays: 60, trashGraceDays: 3 })
    expect(saved.status).toBe(200)
    const after = ((await saved.json()) as StorageRetentionPolicyResponse).item
    expect(after.source).toBe('database')
    expect(after.revision).toBe(1)
    expect(after.policy.purgeAfterDays).toBe(60)
  })

  test('refuses a save that was written against a stale revision', async () => {
    const app = createTestApp()
    const { token } = await registerAdmin(app, 'policy_conflict_admin')
    await savePolicy(app, token, { expectedRevision: 0, purgeAfterDays: 60, trashGraceDays: 3 })

    const stale = await savePolicy(app, token, { expectedRevision: 0, purgeAfterDays: 90, trashGraceDays: 1 })

    expect(stale.status).toBe(409)
    expect(((await stale.json()) as ApiError).error.code).toBe('STORAGE_POLICY_CONFLICT')
  })

  test('does not move a deadline a file was already given', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'policy_freeze_admin')
    const owner = await register(app, 'policy_freeze_owner')
    await savePolicy(app, admin.token, { expectedRevision: 0, purgeAfterDays: 30, trashGraceDays: 7 })
    await seedMedia(app, owner.accountId, 'media_frozen')
    await app.request('/api/account/storage/objects/delete', {
      body: JSON.stringify({ ids: ['media_frozen'] }),
      headers: authHeaders(owner.token),
      method: 'POST',
    })
    const listed = await app.request('/api/account/storage/objects?state=in_bin', {
      headers: authHeaders(owner.token),
    })
    const before = ((await listed.json()) as StorageObjectListResponse).items[0]?.restorableUntil

    await savePolicy(app, admin.token, { expectedRevision: 1, purgeAfterDays: 30, trashGraceDays: 1 })

    const again = await app.request('/api/account/storage/objects?state=in_bin', {
      headers: authHeaders(owner.token),
    })
    const after = ((await again.json()) as StorageObjectListResponse).items[0]
    expect(after?.restorableUntil).toBe(before as string)
    expect(after?.lifecycleState).toBe('trashed')
  })
})

describe('storage cleanup', () => {
  test('previews what is reclaimable and reclaims only that', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'cleanup_admin')
    const owner = await register(app, 'cleanup_owner')
    // No grace and no retention, so the deletion is immediately reclaimable.
    await savePolicy(app, admin.token, { expectedRevision: 0, purgeAfterDays: 0, trashGraceDays: 0 })
    await seedMedia(app, owner.accountId, 'media_sweep', 4_000)
    await app.request('/api/account/storage/objects/delete', {
      body: JSON.stringify({ ids: ['media_sweep'] }),
      headers: authHeaders(owner.token),
      method: 'POST',
    })

    const preview = await app.request('/api/admin/storage/cleanup/preview', {
      headers: authHeaders(admin.token),
    })
    expect(((await preview.json()) as StorageCleanupPreviewResponse).item).toMatchObject({
      eligibleBytes: 4_000,
      eligibleObjectCount: 1,
    })

    const run = await app.request('/api/admin/storage/cleanup/runs', {
      body: JSON.stringify({ reason: 'reclaiming space' }),
      headers: authHeaders(admin.token),
      method: 'POST',
    })
    expect(run.status).toBe(201)
    expect(((await run.json()) as StorageCleanupRunResponse).item).toMatchObject({
      byteSize: 4_000,
      objectCount: 1,
      scope: 'platform',
      status: 'succeeded',
      trigger: 'manual',
    })

    const history = await app.request('/api/admin/storage/cleanup/runs', {
      headers: authHeaders(admin.token),
    })
    expect(((await history.json()) as StorageCleanupRunListResponse).totalCount).toBe(1)

    const purged = await app.request('/api/account/storage/objects?state=purged', {
      headers: authHeaders(owner.token),
    })
    expect(((await purged.json()) as StorageObjectListResponse).items[0]?.id).toBe('media_sweep')
  })

  test('leaves a file alone while its retention window is still open', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'cleanup_waiting_admin')
    const owner = await register(app, 'cleanup_waiting_owner')
    await savePolicy(app, admin.token, { expectedRevision: 0, purgeAfterDays: 30, trashGraceDays: 0 })
    await seedMedia(app, owner.accountId, 'media_waiting')
    await app.request('/api/account/storage/objects/delete', {
      body: JSON.stringify({ ids: ['media_waiting'] }),
      headers: authHeaders(owner.token),
      method: 'POST',
    })

    const run = await app.request('/api/admin/storage/cleanup/runs', {
      body: JSON.stringify({}),
      headers: authHeaders(admin.token),
      method: 'POST',
    })

    expect(((await run.json()) as StorageCleanupRunResponse).item.objectCount).toBe(0)
  })
})

describe('administrator storage moderation', () => {
  test('deletes an account’s files into that account’s own recycle bin', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'moderation_admin')
    const owner = await register(app, 'moderation_owner')
    await seedMedia(app, owner.accountId, 'media_moderated', 2_500)

    const deleted = await app.request(`/api/admin/users/${owner.userId}/storage/objects/delete`, {
      body: JSON.stringify({ ids: ['media_moderated'], reason: 'account over quota' }),
      headers: authHeaders(admin.token),
      method: 'POST',
    })

    expect(deleted.status).toBe(200)
    expect(((await deleted.json()) as StorageMutationResponse).item.affectedCount).toBe(1)

    // The owner can undo it, which is the point of doing it this way.
    const restored = await app.request('/api/account/storage/objects/restore', {
      body: JSON.stringify({ ids: ['media_moderated'] }),
      headers: authHeaders(owner.token),
      method: 'POST',
    })
    expect(((await restored.json()) as StorageMutationResponse).item.affectedCount).toBe(1)
  })

  test('reports stored files that no row accounts for without deleting them', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'orphan_admin')
    const owner = await register(app, 'orphan_owner')
    await app.storage.putObject({
      accountId: owner.accountId,
      body: new TextEncoder().encode('unaccounted'),
      objectName: 'media_orphan/original.png',
      scope: 'media',
    })

    const response = await app.request(`/api/admin/users/${owner.userId}/storage/orphans`, {
      body: JSON.stringify({ deleteOrphans: false, minimumAgeMinutes: 0 }),
      headers: authHeaders(admin.token),
      method: 'POST',
    })

    expect(response.status).toBe(200)
    const result = ((await response.json()) as StorageOrphanScanResponse).item
    expect(result.orphanCount).toBe(1)
    expect(result.deleted).toBe(false)
    expect(result.samples[0]).toContain('media_orphan')
  })
})
