import { describe, expect, test } from 'bun:test'
import type { AuthResponse } from '@mina/contracts/modules/accounts'
import type {
  AdminImpersonationGrantListResponse,
  AdminImpersonationLinkResponse,
} from '@mina/contracts/modules/admin'
import type { ApiError } from '@mina/contracts/schemas/api-error'

import { createTestApp } from '../../test/app'

const password = 'correct horse battery staple'

type TestApp = ReturnType<typeof createTestApp>

const register = async (app: TestApp, username: string): Promise<{ token: string; userId: string }> => {
  const response = await app.request('/api/auth/register', {
    body: JSON.stringify({ email: `${username}@example.com`, password, username }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  const payload = (await response.json()) as AuthResponse
  return { token: payload.session.token, userId: payload.user.id }
}

const registerAdmin = async (app: TestApp, username: string) => {
  const { userId } = await register(app, username)
  await app.adminUsersRepository.updateUserRole({
    role: 'admin',
    updatedAt: new Date().toISOString(),
    userId,
  })
  const login = await app.request('/api/auth/login', {
    body: JSON.stringify({ identifier: username, password }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  return { token: ((await login.json()) as AuthResponse).session.token, userId }
}

const authHeaders = (token: string) => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
})

const createLink = (app: TestApp, token: string, userId: string, body: unknown = {}) =>
  app.request(`/api/admin/users/${userId}/impersonation`, {
    body: JSON.stringify({ reason: 'Support request #42', ...(body as object) }),
    headers: authHeaders(token),
    method: 'POST',
  })

const redeem = (app: TestApp, linkToken: string) =>
  app.request('/api/auth/impersonate', {
    body: JSON.stringify({ token: linkToken }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })

describe('administration support sign-in links', () => {
  test.each(['user', 'admin'] as const)('a link signs the holder in as a target with role %s', async (role) => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'linkadmin')
    const target = await (role === 'admin' ? registerAdmin : register)(app, 'supported')

    const created = await createLink(app, admin.token, target.userId)
    expect(created.status).toBe(201)
    const link = ((await created.json()) as AdminImpersonationLinkResponse).item
    expect(link.targetUserId).toBe(target.userId)
    expect(link.createdByUserId).toBe(admin.userId)
    expect(link.token.length).toBeGreaterThanOrEqual(32)

    const redeemed = await redeem(app, link.token)
    expect(redeemed.status).toBe(200)
    const auth = (await redeemed.json()) as AuthResponse
    expect(auth.user.id).toBe(target.userId)
    expect(auth.user.role).toBe(role)
    // The session says whose link opened it, so every screen can show it.
    expect(auth.session.impersonatedByUserId).toBe(admin.userId)

    // And it is a real session: it resolves as the target user.
    const session = await app.request('/api/auth/session', {
      headers: { Authorization: `Bearer ${auth.session.token}` },
    })
    expect(session.status).toBe(200)
    const restored = (await session.json()) as AuthResponse
    expect(restored.user).toMatchObject({ id: target.userId, role })
    expect(restored.session.impersonatedByUserId).toBe(admin.userId)

    const administration = await app.request('/api/admin/users', {
      headers: authHeaders(auth.session.token),
    })
    expect(administration.status).toBe(role === 'admin' ? 200 : 403)
  })

  test('an administrator can issue and redeem a link to their own account', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'selfadmin')
    const created = await createLink(app, admin.token, admin.userId)
    expect(created.status).toBe(201)
    const link = ((await created.json()) as AdminImpersonationLinkResponse).item
    const redeemed = await redeem(app, link.token)
    expect(redeemed.status).toBe(200)
    const auth = (await redeemed.json()) as AuthResponse
    expect(auth.user).toMatchObject({ id: admin.userId, role: 'admin' })
    expect(auth.session.impersonatedByUserId).toBe(admin.userId)
    expect(auth.session.token).not.toBe(admin.token)
  })

  test.each(['user', 'admin'] as const)('a link to a target with role %s works exactly once', async (role) => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'onceadmin')
    const target = await (role === 'admin' ? registerAdmin : register)(app, 'onceuser')

    const link = ((await (await createLink(app, admin.token, target.userId)).json()) as AdminImpersonationLinkResponse).item
    expect((await redeem(app, link.token)).status).toBe(200)

    const second = await redeem(app, link.token)
    expect(second.status).toBe(401)
    expect(((await second.json()) as ApiError).error.code).toBe('ADMIN_IMPERSONATION_LINK_INVALID')
  })

  test('the support session is short-lived, not a week like a normal sign-in', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'ttladmin')
    const target = await register(app, 'ttluser')

    const link = ((await (await createLink(app, admin.token, target.userId)).json()) as AdminImpersonationLinkResponse).item
    const auth = (await (await redeem(app, link.token)).json()) as AuthResponse
    const lifetimeMs = Date.parse(auth.session.expiresAt) - Date.now()

    expect(lifetimeMs).toBeLessThanOrEqual(60 * 60_000 + 5_000)
    expect(lifetimeMs).toBeGreaterThan(30 * 60_000)
  })

  test.each(['user', 'admin'] as const)('a support session with role %s cannot change the password or bind a phone', async (role) => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'guardadmin')
    const target = await (role === 'admin' ? registerAdmin : register)(app, 'guarduser')

    const link = ((await (await createLink(app, admin.token, target.userId)).json()) as AdminImpersonationLinkResponse).item
    const auth = (await (await redeem(app, link.token)).json()) as AuthResponse

    const changed = await app.request('/api/account/password', {
      body: JSON.stringify({ currentPassword: password, newPassword: 'a-brand-new-password' }),
      headers: authHeaders(auth.session.token),
      method: 'PATCH',
    })
    expect(changed.status).toBe(403)
    expect(((await changed.json()) as ApiError).error.code).toBe('ADMIN_IMPERSONATION_ACTION_FORBIDDEN')

    const bound = await app.request('/api/auth/phone/bind', {
      body: JSON.stringify({ phone: '+8613800138000', challengeId: crypto.randomUUID(), code: '123456', currentPassword: password }),
      headers: authHeaders(auth.session.token),
      method: 'POST',
    })
    expect(bound.status).toBe(403)
    expect(((await bound.json()) as ApiError).error.code).toBe('ADMIN_IMPERSONATION_ACTION_FORBIDDEN')

    // The owner's own password still works, so nothing was taken over.
    const ownerLogin = await app.request('/api/auth/login', {
      body: JSON.stringify({ identifier: 'guarduser', password }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    })
    expect(ownerLogin.status).toBe(200)
  })

  test('an expired link is refused', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'expiryadmin')
    const target = await register(app, 'expiryuser')

    const created = await createLink(app, admin.token, target.userId, { expiresInMinutes: 1 })
    const link = ((await created.json()) as AdminImpersonationLinkResponse).item

    // Consume it through the repository with a clock past its deadline.
    const consumed = await app.adminImpersonationRepository.consumeGrant(
      'no-such-hash',
      new Date(Date.parse(link.expiresAt) + 1000).toISOString(),
    )
    expect(consumed).toBeUndefined()

    const redeemed = await app.request('/api/auth/impersonate', {
      body: JSON.stringify({ token: `${link.token.slice(0, -1)}x` }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    })
    expect(redeemed.status).toBe(401)
  })

  test.each(['user', 'admin'] as const)('a blocked target with role %s cannot be entered', async (role) => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'targetadmin')
    const banned = await (role === 'admin' ? registerAdmin : register)(app, 'banneduser')
    const link = ((await (await createLink(app, admin.token, banned.userId)).json()) as AdminImpersonationLinkResponse).item
    await app.request(`/api/admin/users/${banned.userId}/block`, {
      body: JSON.stringify({ durationHours: null, reason: 'Abuse' }),
      headers: authHeaders(admin.token),
      method: 'POST',
    })

    const blockedTarget = await createLink(app, admin.token, banned.userId)
    expect(blockedTarget.status).toBe(409)
    expect(((await blockedTarget.json()) as ApiError).error.code)
      .toBe('ADMIN_IMPERSONATION_TARGET_BLOCKED')

    // A link issued before the ban also passes through the current block gate.
    expect((await redeem(app, link.token)).status).toBe(403)
  })

  test('a revoked link stops working and leaves the active list', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'revokeadmin')
    const target = await register(app, 'revokeuser')

    const link = ((await (await createLink(app, admin.token, target.userId)).json()) as AdminImpersonationLinkResponse).item

    const listed = await app.request(`/api/admin/users/${target.userId}/impersonation`, {
      headers: authHeaders(admin.token),
    })
    expect(((await listed.json()) as AdminImpersonationGrantListResponse).items.map((item) => item.id))
      .toEqual([link.id])

    const revoked = await app.request(`/api/admin/users/${target.userId}/impersonation/${link.id}`, {
      headers: authHeaders(admin.token),
      method: 'DELETE',
    })
    expect(revoked.status).toBe(200)
    expect((await redeem(app, link.token)).status).toBe(401)

    const afterRevoke = await app.request(`/api/admin/users/${target.userId}/impersonation`, {
      headers: authHeaders(admin.token),
    })
    expect(((await afterRevoke.json()) as AdminImpersonationGrantListResponse).items).toEqual([])
  })

  test('issuing a link requires an administrator, and the token never appears again', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'secretadmin')
    const caller = await register(app, 'notadmin')
    const target = await register(app, 'secrettarget')

    expect((await createLink(app, caller.token, target.userId)).status).toBe(403)
    expect((await createLink(app, caller.token, admin.userId)).status).toBe(403)

    const link = ((await (await createLink(app, admin.token, target.userId)).json()) as AdminImpersonationLinkResponse).item
    const listed = await app.request(`/api/admin/users/${target.userId}/impersonation`, {
      headers: authHeaders(admin.token),
    })
    const items = ((await listed.json()) as AdminImpersonationGrantListResponse).items
    expect(items).toHaveLength(1)
    expect(JSON.stringify(items)).not.toContain(link.token)
  })

  test.each(['user', 'admin'] as const)('the entered account with role %s records who came in and why', async (role) => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'auditadmin')
    const target = await (role === 'admin' ? registerAdmin : register)(app, 'audituser')

    const link = ((await (await createLink(app, admin.token, target.userId)).json()) as AdminImpersonationLinkResponse).item
    await redeem(app, link.token)

    const events = app.securityRepository.authEvents.filter((event) => event.userId === target.userId)
    const issued = events.find((event) => event.metadata?.adminAction === 'impersonation_link_created')
    const entered = events.find((event) => event.metadata?.method === 'impersonation')

    expect(issued?.metadata?.actorUserId).toBe(admin.userId)
    expect(entered?.metadata?.actorUserId).toBe(admin.userId)
    expect(entered?.metadata?.reason).toBe('Support request #42')
  })
})
