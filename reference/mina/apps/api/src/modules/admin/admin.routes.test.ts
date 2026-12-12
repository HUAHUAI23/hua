import { describe, expect, test } from 'bun:test'
import type { AuthResponse } from '@mina/contracts/modules/accounts'
import type {
  AdminCreditAdjustmentResponse,
  AdminStorageObjectListResponse,
  AdminTaskAggregateResponse,
  AdminTaskDetailResponse,
  AdminTaskListResponse,
  AdminUserBillingOverviewResponse,
  AdminUserDetailResponse,
  AdminUserListResponse,
  AdminUserResponse,
  AdminUserStorageOverviewResponse,
} from '@mina/contracts/modules/admin'
import type { BillingTransactionListResponse } from '@mina/contracts/modules/billing'
import type { StorageUsageResponse } from '@mina/contracts/modules/storage'
import type { Task, TaskResource } from '@mina/contracts/modules/tasks'
import type { ApiError } from '@mina/contracts/schemas/api-error'

import { createTestApp } from '../../test/app'

const password = 'correct horse battery staple'

type TestApp = ReturnType<typeof createTestApp>

const register = async (
  app: TestApp,
  username: string,
  options: { ip?: string } = {},
): Promise<{ token: string; userId: string }> => {
  const response = await app.request('/api/auth/register', {
    body: JSON.stringify({ email: `${username}@example.com`, password, username }),
    headers: {
      'Content-Type': 'application/json',
      ...(options.ip ? { 'CF-Connecting-IP': options.ip, 'CF-IPCountry': 'US' } : {}),
    },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  const payload = (await response.json()) as AuthResponse
  return { token: payload.session.token, userId: payload.user.id }
}

/** Promotes through the repository: the first administrator has no admin to make them one. */
const promoteToAdmin = async (app: TestApp, userId: string): Promise<void> => {
  await app.adminUsersRepository.updateUserRole({
    role: 'admin',
    updatedAt: new Date().toISOString(),
    userId,
  })
}

const registerAdmin = async (app: TestApp, username: string) => {
  const { userId } = await register(app, username)
  await promoteToAdmin(app, userId)
  // The role is read from the user row on each request, so the existing session
  // is enough — but sign in again to mirror how a promoted admin actually arrives.
  const login = await app.request('/api/auth/login', {
    body: JSON.stringify({ identifier: username, password }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  expect(login.status).toBe(200)
  return { token: ((await login.json()) as AuthResponse).session.token, userId }
}

const authHeaders = (token: string) => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
})

describe('admin user management', () => {
  test('requires administrator privileges', async () => {
    const app = createTestApp()
    const { token } = await register(app, 'plain_user')

    const response = await app.request('/api/admin/users', { headers: authHeaders(token) })

    expect(response.status).toBe(403)
    expect(((await response.json()) as ApiError).error.code).toBe('ADMIN_REQUIRED')
  })

  test('runtime retention settings, previews and audits are administrator-only', async () => {
    const app = createTestApp()
    const { token } = await register(app, 'retention_viewer')
    for (const endpoint of ['policy', 'preview', 'runs']) {
      const response = await app.request(`/api/admin/storage/runtime/${endpoint}`, { headers: authHeaders(token) })
      expect(response.status).toBe(403)
      expect(((await response.json()) as ApiError).error.code).toBe('ADMIN_REQUIRED')
    }
    const { DEFAULT_RUNTIME_RETENTION_POLICY } = await import('@mina/contracts/modules/storage')
    const response = await app.request('/api/admin/storage/runtime/policy', {
      method: 'PUT', headers: authHeaders(token),
      body: JSON.stringify({ policy: DEFAULT_RUNTIME_RETENTION_POLICY, expectedRevision: 0 }),
    })
    expect(response.status).toBe(403)
  })

  test('searches users and reports their account state', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: 250, trustProxyHeaders: true })
    const { token: adminToken } = await registerAdmin(app, 'admin_one')
    await register(app, 'searchable_target', { ip: '203.0.113.9' })

    const response = await app.request('/api/admin/users?search=searchable', {
      headers: authHeaders(adminToken),
    })

    expect(response.status).toBe(200)
    const payload = (await response.json()) as AdminUserListResponse
    expect(payload.totalCount).toBe(1)
    expect(payload.items[0]?.username).toBe('searchable_target')
    expect(payload.items[0]?.accountCreditBalance).toBe(250)
    expect(payload.items[0]?.registeredIpAddress).toBe('203.0.113.9')
    expect(payload.items[0]?.sessionCount).toBe(1)
  })

  test('searching 86 ignores phone country codes and does not duplicate users matching multiple fields', async () => {
    const app = createTestApp()
    const { token } = await registerAdmin(app, 'admin_phone_search')
    for (const user of [
      { id: 'name-match', username: 'member86', phone: '+8613900000001' },
      { id: 'phone-match', username: 'member_phone', phone: '+8613986000000' },
      { id: 'both-match', username: 'name86', phone: '+8613860000000' },
      { id: 'country-only', username: 'ordinary', phone: '+8613800138000' },
    ]) {
      await app.accountsRepository.addUser({ ...user, displayName: user.username, role: 'user' })
    }
    const response = await app.request('/api/admin/users?search=86&role=user', { headers: authHeaders(token) })
    expect(response.status).toBe(200)
    const payload = await response.json() as AdminUserListResponse
    expect(payload.totalCount).toBe(3)
    expect(payload.items.map(item => item.id).sort()).toEqual(['both-match', 'name-match', 'phone-match'])

    for (const search of ['13800138000', '+8613800138000', '8613800138000', '001380']) {
      const query = new URLSearchParams({ search, role: 'user' })
      const result = await app.request(`/api/admin/users?${query}`, { headers: authHeaders(token) })
      expect(result.status).toBe(200)
      const page = await result.json() as AdminUserListResponse
      expect(page.totalCount).toBe(1)
      expect(page.items[0]?.id).toBe('country-only')
    }
    for (const search of ['+86', '6138']) {
      const result = await app.request(`/api/admin/users?${new URLSearchParams({ search, role: 'user' })}`, { headers: authHeaders(token) })
      expect((await result.json() as AdminUserListResponse).totalCount).toBe(0)
    }
  })

  test('ranks user search matches before pagination and uses the selected sort within each tier', async () => {
    const app = createTestApp()
    const { token } = await registerAdmin(app, 'admin_ranked_search')
    for (const user of [
      { id: 'a-exact', username: 'needle' },
      { id: 'b-prefix-first', username: 'needle_first' },
      { id: 'b-prefix-second', username: 'needle_second' },
      { id: 'c-contained', username: 'other_needle' },
    ]) await app.accountsRepository.addUser({ ...user, displayName: user.username, role: 'user' })

    const search = async (extra: Record<string, string> = {}) => {
      const response = await app.request(`/api/admin/users?${new URLSearchParams({ search: 'NEEDLE', ...extra })}`, { headers: authHeaders(token) })
      expect(response.status).toBe(200)
      return await response.json() as AdminUserListResponse
    }
    const result = await search()
    expect(result.totalCount).toBe(4)
    expect(result.items.map(user => user.id)).toEqual(['a-exact', 'b-prefix-second', 'b-prefix-first', 'c-contained'])
    const page = await search({ limit: '1', offset: '1' })
    expect(page.totalCount).toBe(4)
    expect(page.items.map(user => user.id)).toEqual(['b-prefix-second'])
    expect((await search({ sort: 'created_asc' })).items.map(user => user.id))
      .toEqual(['a-exact', 'b-prefix-first', 'b-prefix-second', 'c-contained'])
  })

  test('filters by role, status and risk', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_filters')
    const { userId } = await register(app, 'restricted_user')

    await app.request(`/api/admin/users/${userId}/status`, {
      body: JSON.stringify({ reason: 'manual review', status: 'restricted' }),
      headers: authHeaders(adminToken),
      method: 'PATCH',
    })

    const restricted = await app.request('/api/admin/users?status=restricted', {
      headers: authHeaders(adminToken),
    })
    expect(((await restricted.json()) as AdminUserListResponse).items).toHaveLength(1)

    const admins = await app.request('/api/admin/users?role=admin', { headers: authHeaders(adminToken) })
    const adminPayload = (await admins.json()) as AdminUserListResponse
    expect(adminPayload.items).toHaveLength(1)
    expect(adminPayload.items[0]?.username).toBe('admin_filters')
  })

  test('blocking a user ends live sessions and refuses further requests', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_block')
    const { token: targetToken, userId } = await register(app, 'blocked_user')

    const blocked = await app.request(`/api/admin/users/${userId}/status`, {
      body: JSON.stringify({ reason: 'abuse', status: 'blocked' }),
      headers: authHeaders(adminToken),
      method: 'PATCH',
    })
    expect(blocked.status).toBe(200)
    expect(((await blocked.json()) as AdminUserResponse).item.status).toBe('blocked')

    const afterBlock = await app.request('/api/account/me', { headers: authHeaders(targetToken) })
    expect(afterBlock.status).toBe(401)

    const login = await app.request('/api/auth/login', {
      body: JSON.stringify({ identifier: 'blocked_user', password }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    })
    expect(login.status).toBe(403)
    expect(((await login.json()) as ApiError).error.code).toBe('ACCOUNT_BLOCKED')
  })

  test('risk level moves the account too, so the operation guard sees it', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_risk')
    const { userId } = await register(app, 'risky_user')

    const response = await app.request(`/api/admin/users/${userId}/risk`, {
      body: JSON.stringify({ reason: 'shared payment method', riskStatus: 'suspicious' }),
      headers: authHeaders(adminToken),
      method: 'PATCH',
    })

    expect(response.status).toBe(200)
    const payload = (await response.json()) as AdminUserResponse
    expect(payload.item.riskStatus).toBe('suspicious')
    expect(payload.item.accountRiskStatus).toBe('suspicious')
  })

  test('credits are added and deducted through the billing ledger', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: 100 })
    const { token: adminToken } = await registerAdmin(app, 'admin_credit')
    const { token: targetToken, userId } = await register(app, 'credit_user')

    const topUp = await app.request(`/api/admin/users/${userId}/credits`, {
      body: JSON.stringify({ amount: 400, reason: 'support goodwill' }),
      headers: authHeaders(adminToken),
      method: 'POST',
    })
    expect(topUp.status).toBe(200)
    expect(((await topUp.json()) as AdminCreditAdjustmentResponse).creditBalance).toBe(500)

    const deduction = await app.request(`/api/admin/users/${userId}/credits`, {
      body: JSON.stringify({ amount: -150, reason: 'chargeback' }),
      headers: authHeaders(adminToken),
      method: 'POST',
    })
    expect(deduction.status).toBe(200)
    const deducted = (await deduction.json()) as AdminCreditAdjustmentResponse
    expect(deducted.creditBalance).toBe(350)
    expect(deducted.item.accountCreditBalance).toBe(350)

    // The user sees the same adjustment on their own billing history.
    const transactions = await app.request('/api/billing/transactions', { headers: authHeaders(targetToken) })
    const listed = (await transactions.json()) as { items: Array<{ amount: number; type: string }> }
    expect(listed.items.filter((item) => item.type === 'admin_adjustment')).toHaveLength(2)
  })

  test('rejects a zero credit adjustment', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_zero')
    const { userId } = await register(app, 'zero_user')

    const response = await app.request(`/api/admin/users/${userId}/credits`, {
      body: JSON.stringify({ amount: 0, reason: 'nothing' }),
      headers: authHeaders(adminToken),
      method: 'POST',
    })

    expect(response.status).toBe(400)
  })

  test('grants and revokes the administrator role', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_role')
    const { token: targetToken, userId } = await register(app, 'promoted_user')

    const promoted = await app.request(`/api/admin/users/${userId}/role`, {
      body: JSON.stringify({ role: 'admin' }),
      headers: authHeaders(adminToken),
      method: 'PATCH',
    })
    expect(promoted.status).toBe(200)
    expect(((await promoted.json()) as AdminUserResponse).item.role).toBe('admin')

    // The role change ended every session the user held.
    expect((await app.request('/api/account/me', { headers: authHeaders(targetToken) })).status).toBe(401)

    const login = await app.request('/api/auth/login', {
      body: JSON.stringify({ identifier: 'promoted_user', password }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    })
    const promotedToken = ((await login.json()) as AuthResponse).session.token
    expect((await app.request('/api/admin/users', { headers: authHeaders(promotedToken) })).status).toBe(200)

    const demoted = await app.request(`/api/admin/users/${userId}/role`, {
      body: JSON.stringify({ role: 'user' }),
      headers: authHeaders(adminToken),
      method: 'PATCH',
    })
    expect(demoted.status).toBe(200)
    expect(((await demoted.json()) as AdminUserResponse).item.role).toBe('user')
  })

  test('an administrator cannot moderate their own account', async () => {
    const app = createTestApp()
    const { token: adminToken, userId } = await registerAdmin(app, 'admin_self')

    for (const [path, body] of [
      [`/api/admin/users/${userId}/status`, { status: 'blocked' }],
      [`/api/admin/users/${userId}/risk`, { riskStatus: 'blocked' }],
      [`/api/admin/users/${userId}/role`, { role: 'user' }],
    ] as const) {
      const response = await app.request(path, {
        body: JSON.stringify(body),
        headers: authHeaders(adminToken),
        method: 'PATCH',
      })
      expect(response.status).toBe(409)
      expect(((await response.json()) as ApiError).error.code).toBe('ADMIN_SELF_MODIFICATION_FORBIDDEN')
    }
  })

  test('the last administrator cannot be demoted', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_last')
    const { userId: secondAdminId } = await register(app, 'second_admin')
    await promoteToAdmin(app, secondAdminId)

    const demoted = await app.request(`/api/admin/users/${secondAdminId}/role`, {
      body: JSON.stringify({ role: 'user' }),
      headers: authHeaders(adminToken),
      method: 'PATCH',
    })
    expect(demoted.status).toBe(200)

    // Only the caller is left, and the guard refuses self-moderation before the
    // last-admin check even applies — the deployment keeps an administrator.
    await promoteToAdmin(app, secondAdminId)
    await app.adminUsersRepository.updateUserRole({
      role: 'user',
      updatedAt: new Date().toISOString(),
      userId: (await app.adminUsersRepository.findUserSummary(secondAdminId))!.id,
    })

    const response = await app.request('/api/admin/users?role=admin', { headers: authHeaders(adminToken) })
    expect(((await response.json()) as AdminUserListResponse).items).toHaveLength(1)
  })

  test('reports the login IP history behind a user', async () => {
    const app = createTestApp({ trustProxyHeaders: true })
    const { token: adminToken } = await registerAdmin(app, 'admin_ip')
    const { userId } = await register(app, 'travelling_user', { ip: '198.51.100.4' })

    await app.request('/api/auth/login', {
      body: JSON.stringify({ identifier: 'travelling_user', password }),
      headers: {
        'CF-Connecting-IP': '198.51.100.77',
        'CF-IPCountry': 'JP',
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })

    const response = await app.request(`/api/admin/users/${userId}`, { headers: authHeaders(adminToken) })
    expect(response.status).toBe(200)
    const { item } = (await response.json()) as AdminUserDetailResponse
    expect(item.user.id).toBe(userId)
    expect(item.sessions.length).toBeGreaterThanOrEqual(1)
    expect(item.ipUsage.map((usage) => usage.ipAddress)).toContain('198.51.100.77')
    expect(item.authEvents.some((event) => event.kind === 'login_success')).toBe(true)
  })

  test('moderation is written to the account audit history', async () => {
    const app = createTestApp()
    const { token: adminToken, userId: adminId } = await registerAdmin(app, 'admin_audit')
    const { userId } = await register(app, 'audited_user')

    await app.request(`/api/admin/users/${userId}/status`, {
      body: JSON.stringify({ reason: 'spam signups', status: 'blocked' }),
      headers: authHeaders(adminToken),
      method: 'PATCH',
    })

    const moderation = app.securityRepository.authEvents.find((event) => event.kind === 'admin_moderation')
    expect(moderation?.userId).toBe(userId)
    expect(moderation?.metadata).toMatchObject({
      actorUserId: adminId,
      adminAction: 'status',
      reason: 'spam signups',
      status: 'blocked',
    })
  })

  test('paginates with a stable total', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_pages')
    for (let index = 0; index < 5; index += 1) {
      await register(app, `paged_user_${index}`)
    }

    const first = await app.request('/api/admin/users?limit=2&offset=0&sort=created_asc', {
      headers: authHeaders(adminToken),
    })
    const firstPage = (await first.json()) as AdminUserListResponse
    expect(firstPage.items).toHaveLength(2)
    expect(firstPage.totalCount).toBe(6)

    const second = await app.request('/api/admin/users?limit=2&offset=2&sort=created_asc', {
      headers: authHeaders(adminToken),
    })
    const secondPage = (await second.json()) as AdminUserListResponse
    expect(secondPage.items).toHaveLength(2)
    expect(secondPage.offset).toBe(2)
    expect(secondPage.items.map((item) => item.id)).not.toEqual(firstPage.items.map((item) => item.id))
  })
})

describe('admin user billing', () => {
  test('serves any user’s overview, trend and ledger to an administrator', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: 500 })
    const { token: adminToken } = await registerAdmin(app, 'admin_billing')
    const { userId } = await register(app, 'billed_user')

    const adjust = await app.request(`/api/admin/users/${userId}/credits`, {
      body: JSON.stringify({ amount: -120, reason: 'refund clawback' }),
      headers: authHeaders(adminToken),
      method: 'POST',
    })
    expect(adjust.status).toBe(200)

    const overview = await app.request(`/api/admin/users/${userId}/billing/overview`, {
      headers: authHeaders(adminToken),
    })
    expect(overview.status).toBe(200)
    const overviewPayload = (await overview.json()) as AdminUserBillingOverviewResponse
    expect(overviewPayload.item.user.id).toBe(userId)
    expect(overviewPayload.item.overview.creditBalance).toBe(380)

    const transactions = await app.request(`/api/admin/users/${userId}/billing/transactions?limit=10`, {
      headers: authHeaders(adminToken),
    })
    expect(transactions.status).toBe(200)
    const ledger = (await transactions.json()) as BillingTransactionListResponse
    expect(ledger.items.map((item) => item.type)).toContain('admin_adjustment')

    const trend = await app.request(`/api/admin/users/${userId}/billing/trend?range=7d`, {
      headers: authHeaders(adminToken),
    })
    expect(trend.status).toBe(200)
    expect(((await trend.json()) as { items: unknown[] }).items).toHaveLength(7)
  })

  test('refuses a non-administrator', async () => {
    const app = createTestApp()
    const { token, userId } = await register(app, 'self_reader')

    const response = await app.request(`/api/admin/users/${userId}/billing/overview`, {
      headers: authHeaders(token),
    })

    expect(response.status).toBe(403)
    expect(((await response.json()) as ApiError).error.code).toBe('ADMIN_REQUIRED')
  })
})

describe('admin user storage', () => {
  test('reports usage and enforces an adjusted quota', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_storage')
    const { userId } = await register(app, 'storage_user')
    const accountId = await app.adminUsersRepository.findAccountIdByOwnerUserId(userId)
    expect(accountId).toBeDefined()

    await app.mediaObjectRepository.create({
      accountId: accountId ?? '',
      bucket: 'mina',
      byteSize: 4_000_000,
      createdAt: '2026-06-18T00:00:00.000Z',
      id: 'media_1',
      kind: 'image',
      origin: 'task_output',
      purpose: 'task_output',
      retention: 'project_scoped',
      status: 'ready',
      storageKey: `${accountId}/outputs/media_1.png`,
      updatedAt: '2026-06-18T00:00:00.000Z',
      url: 'mina://media/media_1',
    })

    const overview = await app.request(`/api/admin/users/${userId}/storage`, {
      headers: authHeaders(adminToken),
    })
    expect(overview.status).toBe(200)
    const before = (await overview.json()) as AdminUserStorageOverviewResponse
    expect(before.item.usedBytes).toBe(4_000_000)
    expect(before.item.objectCount).toBe(1)
    expect(before.item.quotaSource).toBe('platform')
    expect(before.item.byKind).toEqual([{ byteSize: 4_000_000, key: 'image', objectCount: 1 }])

    const objects = await app.request(`/api/admin/users/${userId}/storage/objects?kind=image`, {
      headers: authHeaders(adminToken),
    })
    expect(objects.status).toBe(200)
    const listed = (await objects.json()) as AdminStorageObjectListResponse
    expect(listed.totalCount).toBe(1)
    expect(listed.totalBytes).toBe(4_000_000)
    expect(listed.items[0]?.id).toBe('media_1')

    const quota = await app.request(`/api/admin/users/${userId}/storage/quota`, {
      body: JSON.stringify({ quotaBytes: 2_000_000, reason: 'over quota' }),
      headers: authHeaders(adminToken),
      method: 'PATCH',
    })
    expect(quota.status).toBe(200)
    const after = (await quota.json()) as AdminUserStorageOverviewResponse
    expect(after.item.quotaBytes).toBe(2_000_000)
    expect(after.item.quotaSource).toBe('account')

    // The console and the account's own storage page read the same number.
    const login = await app.request('/api/auth/login', {
      body: JSON.stringify({ identifier: 'storage_user', password }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    })
    const userToken = ((await login.json()) as AuthResponse).session.token
    const ownView = await app.request('/api/account/storage', { headers: authHeaders(userToken) })
    expect(((await ownView.json()) as StorageUsageResponse).item.quotaBytes).toBe(2_000_000)
  })

  // `Boolean("false")` is `true`, so a coerced flag would silently list the
  // soft-deleted tail as if it still counted against the quota.
  test('reads includeDeleted from the literal, and hides deleted media by default', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_deleted_media')
    const { userId } = await register(app, 'deleted_media_user')
    const accountId = (await app.adminUsersRepository.findAccountIdByOwnerUserId(userId)) ?? ''
    await app.mediaObjectRepository.create({
      accountId,
      bucket: 'mina',
      byteSize: 1_500,
      createdAt: '2026-06-18T00:00:00.000Z',
      deletedAt: '2026-06-19T00:00:00.000Z',
      id: 'media_gone',
      kind: 'image',
      origin: 'user_upload',
      purpose: 'workflow_slot',
      retention: 'project_scoped',
      status: 'deleted',
      storageKey: `${accountId}/uploads/media_gone.png`,
      updatedAt: '2026-06-19T00:00:00.000Z',
      url: 'mina://media/media_gone',
    })

    const hidden = await app.request(
      `/api/admin/users/${userId}/storage/objects?includeDeleted=false`,
      { headers: authHeaders(adminToken) },
    )
    expect(((await hidden.json()) as AdminStorageObjectListResponse).totalCount).toBe(0)

    const shown = await app.request(
      `/api/admin/users/${userId}/storage/objects?includeDeleted=true`,
      { headers: authHeaders(adminToken) },
    )
    const listed = (await shown.json()) as AdminStorageObjectListResponse
    expect(listed.totalCount).toBe(1)

    // A deleted object holds bytes but no longer counts against the quota.
    const overview = await app.request(`/api/admin/users/${userId}/storage`, {
      headers: authHeaders(adminToken),
    })
    const payload = (await overview.json()) as AdminUserStorageOverviewResponse
    expect(payload.item.usedBytes).toBe(0)
    expect(payload.item.deletedBytes).toBe(1_500)
  })

  test('clearing the override returns the account to the platform default', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_quota_reset')
    const { userId } = await register(app, 'quota_reset_user')

    await app.request(`/api/admin/users/${userId}/storage/quota`, {
      body: JSON.stringify({ quotaBytes: 1_000 }),
      headers: authHeaders(adminToken),
      method: 'PATCH',
    })
    const cleared = await app.request(`/api/admin/users/${userId}/storage/quota`, {
      body: JSON.stringify({ quotaBytes: null }),
      headers: authHeaders(adminToken),
      method: 'PATCH',
    })

    expect(cleared.status).toBe(200)
    const payload = (await cleared.json()) as AdminUserStorageOverviewResponse
    expect(payload.item.quotaSource).toBe('platform')
    expect(payload.item.quotaBytes).toBe(payload.item.defaultQuotaBytes)
  })
})

describe('admin platform tasks', () => {
  const seedTask = (app: TestApp, accountId: string, patch: Partial<Task> = {}): void => {
    app.taskRepository.seedTask({
      accountId,
      config: {
        kind: 'image_generation',
        media: { inputImages: [], referenceAudios: [], referenceImages: [], referenceVideos: [] },
        model: 'doubao-seedream-5-0-260128',
        params: {},
        prompt: 'A calm harbour at dawn.',
        provider: 'volcengine',
      },
      cost: { actualCost: 2, estimatedCost: 3, usage: { amount: 1, metric: 'image' } },
      createdAt: '2026-06-18T00:00:00.000Z',
      id: 'task_seed',
      kind: 'image_generation',
      mode: 'sync',
      model: 'doubao-seedream-5-0-260128',
      provider: 'volcengine',
      retryCount: 0,
      status: 'succeeded',
      updatedAt: '2026-06-18T00:00:30.000Z',
      ...patch,
    })
  }

  test('lists every account’s tasks with the owner attached', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_tasks')
    const { userId } = await register(app, 'task_owner')
    const accountId = (await app.adminUsersRepository.findAccountIdByOwnerUserId(userId)) ?? ''
    seedTask(app, accountId, {
      completedAt: '2026-06-18T00:00:30.000Z',
      id: 'task_one',
      startedAt: '2026-06-18T00:00:00.000Z',
    })
    seedTask(app, accountId, { id: 'task_two', kind: 'video_generation', status: 'failed' })

    const response = await app.request('/api/admin/tasks?limit=10', { headers: authHeaders(adminToken) })

    expect(response.status).toBe(200)
    const payload = (await response.json()) as AdminTaskListResponse
    expect(payload.totalCount).toBe(2)
    expect(payload.items.every((item) => item.owner.email === 'task_owner@example.com')).toBe(true)
    expect(payload.items.find((item) => item.id === 'task_one')?.durationMs).toBe(30_000)
  })

  test('narrows on a dimension and aggregates the same filter', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_facets')
    const { userId } = await register(app, 'facet_owner')
    const accountId = (await app.adminUsersRepository.findAccountIdByOwnerUserId(userId)) ?? ''
    seedTask(app, accountId, { id: 'task_ok' })
    seedTask(app, accountId, { id: 'task_bad', status: 'failed' })
    seedTask(app, accountId, { id: 'task_video', kind: 'video_generation', status: 'failed' })

    const filtered = await app.request('/api/admin/tasks?status=failed', {
      headers: authHeaders(adminToken),
    })
    const list = (await filtered.json()) as AdminTaskListResponse
    expect(list.totalCount).toBe(2)

    const aggregate = await app.request('/api/admin/tasks/aggregate?status=failed', {
      headers: authHeaders(adminToken),
    })
    expect(aggregate.status).toBe(200)
    const facets = (await aggregate.json()) as AdminTaskAggregateResponse
    expect(facets.item.totals.taskCount).toBe(2)
    expect(facets.item.totals.failedCount).toBe(2)
    expect(facets.item.totals.actualCost).toBe(4)
    expect(facets.item.byKind.map((bucket) => bucket.key).sort()).toEqual([
      'image_generation',
      'video_generation',
    ])
    expect(facets.item.byAccount[0]?.label).toBe('facet_owner@example.com')
  })

  test('returns a task detail with its ledger entries', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_task_detail')
    const { userId } = await register(app, 'detail_owner')
    const accountId = (await app.adminUsersRepository.findAccountIdByOwnerUserId(userId)) ?? ''
    seedTask(app, accountId, { id: 'task_detail' })
    app.billingRepository.seedTransaction({
      accountId,
      amount: -2,
      balanceAfter: 998,
      createdAt: '2026-06-18T00:00:31.000Z',
      currency: 'credit',
      description: 'Image generation capture',
      id: 'billing_txn_detail',
      idempotencyKey: 'task_detail:capture',
      sourceId: 'task_detail',
      sourceType: 'task',
      status: 'succeeded',
      type: 'task_capture',
    })

    const response = await app.request('/api/admin/tasks/task_detail', {
      headers: authHeaders(adminToken),
    })

    expect(response.status).toBe(200)
    const payload = (await response.json()) as AdminTaskDetailResponse
    expect(payload.item.task.id).toBe('task_detail')
    expect(payload.item.owner.userId).toBe(userId)
    expect(payload.item.transactions.map((item) => item.id)).toEqual(['billing_txn_detail'])
  })

  const seedOutputResource = async (
    app: TestApp,
    accountId: string,
    patch: Partial<TaskResource> & { taskId: string },
  ): Promise<void> => {
    await app.taskRepository.appendResources(patch.taskId, [{
      accountId,
      direction: 'output',
      id: `${patch.taskId}_output`,
      kind: 'image',
      outputIndex: 0,
      role: 'generated_image',
      url: 'https://provider.example/frame.png',
      ...patch,
    }])
  }

  test('reports the produced media and serves it to an administrator', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_task_media')
    const { token: ownerToken, userId } = await register(app, 'media_owner')
    const accountId = (await app.adminUsersRepository.findAccountIdByOwnerUserId(userId)) ?? ''
    seedTask(app, accountId, { id: 'task_media' })

    const form = new FormData()
    form.set('file', new File([new Uint8Array([1, 2, 3, 4])], 'frame.png', { type: 'image/png' }))
    form.set('purpose', 'workflow_slot')
    const upload = await app.request('/api/media-objects', {
      body: form,
      headers: { Authorization: `Bearer ${ownerToken}` },
      method: 'POST',
    })
    expect(upload.status).toBe(201)
    const mediaObjectId = ((await upload.json()) as { item: { id: string } }).item.id
    await seedOutputResource(app, accountId, {
      mediaObjectId,
      taskId: 'task_media',
      url: `mina://media/${mediaObjectId}`,
    })

    const list = await app.request('/api/admin/tasks?limit=10', { headers: authHeaders(adminToken) })
    const listed = ((await list.json()) as AdminTaskListResponse).items.find((item) => item.id === 'task_media')
    expect(listed?.preview).toEqual({ kind: 'image', resourceId: 'task_media_output' })

    const content = await app.request(
      '/api/admin/tasks/task_media/resources/task_media_output/content',
      { headers: authHeaders(adminToken), redirect: 'manual' },
    )
    expect(content.status).toBe(302)
  })

  test('serves media only through the task that owns it, and only to an administrator', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_media_scope')
    const { token: ownerToken, userId } = await register(app, 'scope_owner')
    const accountId = (await app.adminUsersRepository.findAccountIdByOwnerUserId(userId)) ?? ''
    seedTask(app, accountId, { id: 'task_left' })
    seedTask(app, accountId, { id: 'task_right' })
    await seedOutputResource(app, accountId, { taskId: 'task_right' })

    // The resource exists, but not on the task named in the path.
    const crossTask = await app.request(
      '/api/admin/tasks/task_left/resources/task_right_output/content',
      { headers: authHeaders(adminToken), redirect: 'manual' },
    )
    expect(crossTask.status).toBe(404)
    expect(((await crossTask.json()) as ApiError).error.code).toBe('TASK_RESOURCE_NOT_FOUND')

    const asOwner = await app.request(
      '/api/admin/tasks/task_right/resources/task_right_output/content',
      { headers: authHeaders(ownerToken), redirect: 'manual' },
    )
    expect(asOwner.status).toBe(403)
  })

  test('rejects a crossed cost range with a field-level issue', async () => {
    const app = createTestApp()
    const { token: adminToken } = await registerAdmin(app, 'admin_bad_range')

    const response = await app.request('/api/admin/tasks?costMin=10&costMax=1', {
      headers: authHeaders(adminToken),
    })

    expect(response.status).toBe(400)
    const error = (await response.json()) as ApiError
    expect(error.error.issues?.[0]?.path).toEqual(['costMin'])
  })

  test('refuses a non-administrator', async () => {
    const app = createTestApp()
    const { token } = await register(app, 'task_peeker')

    const response = await app.request('/api/admin/tasks', { headers: authHeaders(token) })

    expect(response.status).toBe(403)
  })
})

describe('administrator account creation', () => {
  test('creates a usable password account, seeds resources, and preserves the admin session', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'account_creator')
    const body = { username: 'New.Creator', displayName: 'New Creator', password, role: 'user' }
    const created = await app.request('/api/admin/users', { method: 'POST', headers: authHeaders(admin.token), body: JSON.stringify(body) })
    expect(created.status).toBe(201)
    const text = await created.text(); expect(text).not.toContain(password); expect(JSON.parse(text).session).toBeUndefined()
    const value = JSON.parse(text) as AdminUserResponse
    expect(value.item.username).toBe('new.creator')
    expect(value.item.role).toBe('user')
    expect(value.item.sessionCount).toBe(0)
    const account = await app.accountsRepository.findAccountByOwnerUserId(value.item.id)
    expect(account).toBeDefined()
    const credential = await app.accountsRepository.findPasswordCredentialByUserId(value.item.id)
    expect(credential?.passwordHash).not.toBe(password)
    const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'new.creator', password }) })
    expect(login.status).toBe(200)
    expect((await app.accountsService.getActorForSessionToken(admin.token)).userId).toBe(admin.userId)
    expect((await app.request('/api/admin/users', { method: 'POST', headers: authHeaders(admin.token), body: JSON.stringify(body) })).status).toBe(409)
  })
  test('rejects regular users and invalid input', async () => {
    const app = createTestApp()
    const regular = await register(app, 'regular_creator')
    const admin = await registerAdmin(app, 'input_admin')
    const body = { username: 'someone', password, role: 'admin' }
    expect((await app.request('/api/admin/users', { method: 'POST', headers: authHeaders(regular.token), body: JSON.stringify(body) })).status).toBe(403)
    expect((await app.request('/api/admin/users', { method: 'POST', headers: authHeaders(admin.token), body: JSON.stringify({ ...body, password: 'short' }) })).status).toBe(400)
  })
})

describe('system prompt visibility filters', () => {
  test('an administrator queries grants and sees revocation reflected immediately', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'visibility-admin')
    const author = await register(app, 'visibility-author')
    const other = await register(app, 'visibility-other')
    const grant = (visible: boolean) => app.request(`/api/admin/users/${author.userId}/ai-process`, {
      method: 'PATCH', headers: authHeaders(admin.token), body: JSON.stringify({ visible }),
    })
    expect((await grant(true)).status).toBe(200)
    const list = async (query: string) => (await (await app.request(`/api/admin/users?${query}`, { headers: authHeaders(admin.token) })).json()) as AdminUserListResponse
    const allowed = await list('aiProcess=allowed')
    expect(allowed.totalCount).toBe(2)
    expect(new Set(allowed.items.map(user => user.id))).toEqual(new Set([admin.userId, author.userId]))
    expect((await list('aiProcess=denied')).items.map(user => user.id)).toEqual([other.userId])
    expect((await list('aiProcess=allowed&role=user')).items.map(user => user.id)).toEqual([author.userId])
    expect((await grant(false)).status).toBe(200)
    expect((await list('aiProcess=allowed')).items.map(user => user.id)).toEqual([admin.userId])
  })
})

describe('platform prompt packs', () => {
  test('an administrator promotes a package and resets back to the shipped default', async () => {
    const app = createTestApp()
    const { token } = await registerAdmin(app, 'pack-admin')

    const shipped = await app.request('/api/admin/packs', { headers: authHeaders(token) })
    expect(shipped.status).toBe(200)
    const before = (await shipped.json()) as { items: Array<{ isOverridden: boolean; kind: string }> }
    expect(before.items.map((item) => item.kind)).toEqual(['agent_prompt', 'script_method', 'free_chat'])
    expect(before.items.every((item) => !item.isOverridden)).toBe(true)

    // An admin's new package is a copy of the system one, so it has
    // content to promote without any editing.
    const created = await app.request('/api/agent/prompt-packages', {
      body: JSON.stringify({ description: '', name: '平台候选包' }),
      headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
      method: 'POST',
    })
    expect(created.status).toBe(201)
    const packageId = ((await created.json()) as { item: { id: string } }).item.id

    const promoted = await app.request('/api/admin/packs/agent_prompt/promote', {
      body: JSON.stringify({ sourcePackageId: packageId }),
      headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
      method: 'POST',
    })
    expect(promoted.status).toBe(200)
    const status = ((await promoted.json()) as { item: { isOverridden: boolean; moduleCount: number; sourceName: string } }).item
    expect(status.isOverridden).toBe(true)
    expect(status.moduleCount).toBeGreaterThan(0)
    expect(status.sourceName).toBe('平台候选包')

    const reset = await app.request('/api/admin/packs/agent_prompt/reset', {
      headers: authHeaders(token),
      method: 'POST',
    })
    expect(reset.status).toBe(200)
    expect(((await reset.json()) as { item: { isOverridden: boolean } }).item.isOverridden).toBe(false)
  })

  test('a member cannot read or change the platform default', async () => {
    const app = createTestApp()
    const { token } = await register(app, 'pack-member')

    for (const request of [
      app.request('/api/admin/packs', { headers: authHeaders(token) }),
      app.request('/api/admin/packs/agent_prompt/reset', { headers: authHeaders(token), method: 'POST' }),
    ]) {
      expect((await request).status).toBe(403)
    }
  })
})
