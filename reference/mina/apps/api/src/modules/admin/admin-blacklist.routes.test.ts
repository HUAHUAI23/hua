import { describe, expect, test } from 'bun:test'
import type { AuthResponse } from '@mina/contracts/modules/accounts'
import type { AdminUserListResponse, AdminUserResponse } from '@mina/contracts/modules/admin'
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

const login = (app: TestApp, username: string) =>
  app.request('/api/auth/login', {
    body: JSON.stringify({ identifier: username, password }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })

const block = (app: TestApp, token: string, userId: string, body: unknown) =>
  app.request(`/api/admin/users/${userId}/block`, {
    body: JSON.stringify(body),
    headers: authHeaders(token),
    method: 'POST',
  })

describe('administration blacklist', () => {
  test('a permanent block stops sign-in and ends the live session', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'blacklistadmin')
    const target = await register(app, 'spammer')

    const blocked = await block(app, admin.token, target.userId, {
      durationHours: null,
      reason: 'Bulk abuse',
    })
    expect(blocked.status).toBe(200)
    const item = ((await blocked.json()) as AdminUserResponse).item
    expect(item.status).toBe('blocked')
    expect(item.blockedUntil).toBeUndefined()
    expect(item.blockedReason).toBe('Bulk abuse')
    expect(item.blockedByUserId).toBe(admin.userId)

    // The token they were already holding stops resolving, not just new logins.
    const session = await app.request('/api/auth/session', {
      headers: { Authorization: `Bearer ${target.token}` },
    })
    expect(session.status).toBe(401)

    const signIn = await login(app, 'spammer')
    expect(signIn.status).toBe(403)
    expect(((await signIn.json()) as ApiError).error.code).toBe('ACCOUNT_BLOCKED')
  })

  test('a timed block reports its deadline and lifts itself once it passes', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'timedadmin')
    const target = await register(app, 'timedout')

    const blocked = await block(app, admin.token, target.userId, {
      durationHours: 24,
      reason: 'Cooling off',
    })
    expect(blocked.status).toBe(200)
    const until = ((await blocked.json()) as AdminUserResponse).item.blockedUntil
    expect(until).toBeDefined()
    expect(Date.parse(until as string)).toBeGreaterThan(Date.now())

    const refused = await login(app, 'timedout')
    expect(refused.status).toBe(403)
    const error = (await refused.json()) as ApiError
    expect(error.error.code).toBe('ACCOUNT_BLOCKED')
    // The user is told when it lifts; a bare "blocked" is a support ticket.
    expect(error.error.params?.until).toBe(until as string)

    // Move the deadline into the past the way the clock would.
    await app.adminUsersRepository.blockUser({
      blockedByUserId: admin.userId,
      blockedUntil: new Date(Date.now() - 1000).toISOString(),
      now: new Date().toISOString(),
      reason: 'Cooling off',
      userId: target.userId,
    })

    const allowed = await login(app, 'timedout')
    expect(allowed.status).toBe(200)

    const summary = await app.adminUsersRepository.findUserSummary(target.userId)
    expect(summary?.status).toBe('active')
    expect(summary?.blockedUntil).toBeUndefined()
    expect(summary?.accountStatus).toBe('active')
  })

  test('unblocking clears the entry and lets the user back in', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'releaseadmin')
    const target = await register(app, 'released')

    await block(app, admin.token, target.userId, { durationHours: 72, reason: 'Review' })
    const unblocked = await app.request(`/api/admin/users/${target.userId}/block`, {
      body: JSON.stringify({ reason: 'Appeal accepted' }),
      headers: authHeaders(admin.token),
      method: 'DELETE',
    })
    expect(unblocked.status).toBe(200)
    const item = ((await unblocked.json()) as AdminUserResponse).item
    expect(item.status).toBe('active')
    expect(item.blockedUntil).toBeUndefined()
    expect(item.blockedReason).toBeUndefined()
    expect(item.blockedAt).toBeUndefined()

    expect((await login(app, 'released')).status).toBe(200)
  })

  test('the blacklist filter separates bans still in force from lapsed ones', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'filteradmin')
    const permanent = await register(app, 'permabanned')
    const timed = await register(app, 'timedbanned')
    const lapsed = await register(app, 'lapsedban')

    await block(app, admin.token, permanent.userId, { durationHours: null, reason: 'Fraud' })
    await block(app, admin.token, timed.userId, { durationHours: 24, reason: 'Spam' })
    await app.adminUsersRepository.blockUser({
      blockedByUserId: admin.userId,
      blockedUntil: new Date(Date.now() - 60_000).toISOString(),
      now: new Date().toISOString(),
      reason: 'Old',
      userId: lapsed.userId,
    })

    const read = async (block: string): Promise<string[]> => {
      const response = await app.request(`/api/admin/users?block=${block}`, {
        headers: authHeaders(admin.token),
      })
      expect(response.status).toBe(200)
      return ((await response.json()) as AdminUserListResponse).items.map((item) => item.id)
    }

    expect((await read('in_force')).sort()).toEqual([permanent.userId, timed.userId].sort())
    expect(await read('permanent')).toEqual([permanent.userId])
    expect(await read('temporary')).toEqual([timed.userId])
    expect(await read('expired')).toEqual([lapsed.userId])
  })

  test('an administrator cannot block themselves out of the console', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'selfadmin')

    const response = await block(app, admin.token, admin.userId, {
      durationHours: null,
      reason: 'Oops',
    })
    expect(response.status).toBe(409)
    expect(((await response.json()) as ApiError).error.code).toBe('ADMIN_SELF_MODIFICATION_FORBIDDEN')
  })

  test('blocking requires an administrator', async () => {
    const app = createTestApp()
    const caller = await register(app, 'ordinary')
    const target = await register(app, 'victim')

    const response = await block(app, caller.token, target.userId, {
      durationHours: 24,
      reason: 'No authority',
    })
    expect(response.status).toBe(403)
  })

  test('moving a user off blocked through the status control clears the entry', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'statusadmin')
    const target = await register(app, 'statususer')

    await block(app, admin.token, target.userId, { durationHours: null, reason: 'Held' })
    const restored = await app.request(`/api/admin/users/${target.userId}/status`, {
      body: JSON.stringify({ status: 'active' }),
      headers: authHeaders(admin.token),
      method: 'PATCH',
    })
    expect(restored.status).toBe(200)
    expect(((await restored.json()) as AdminUserResponse).item.blockedAt).toBeUndefined()
  })
})

describe('administration credit adjustment limits', () => {
  test('an amount past what the ledger can hold is a field error, not a failed write', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'creditadmin')
    const target = await register(app, 'credituser')

    const response = await app.request(`/api/admin/users/${target.userId}/credits`, {
      body: JSON.stringify({ amount: 1e15, reason: 'Fat finger' }),
      headers: authHeaders(admin.token),
      method: 'POST',
    })
    expect(response.status).toBe(400)
    const error = (await response.json()) as ApiError
    expect(error.error.code).toBe('VALIDATION_FAILED')
    expect(error.error.issues?.[0]?.path).toContain('amount')
  })

  test('two in-range top-ups that would overflow the balance are refused cleanly', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'ceilingadmin')
    const target = await register(app, 'ceilinguser')

    const topUp = (amount: number) =>
      app.request(`/api/admin/users/${target.userId}/credits`, {
        body: JSON.stringify({ amount, reason: 'Top up' }),
        headers: authHeaders(admin.token),
        method: 'POST',
      })

    expect((await topUp(9_000_000_000)).status).toBe(200)
    const second = await topUp(9_000_000_000)
    expect(second.status).toBe(422)
    expect(((await second.json()) as ApiError).error.code).toBe('BILLING_CREDIT_LIMIT_EXCEEDED')
  })

  test('more than six decimal places is refused rather than silently rounded', async () => {
    const app = createTestApp()
    const admin = await registerAdmin(app, 'precisionadmin')
    const target = await register(app, 'precisionuser')

    const response = await app.request(`/api/admin/users/${target.userId}/credits`, {
      body: JSON.stringify({ amount: 0.12345678, reason: 'Too precise' }),
      headers: authHeaders(admin.token),
      method: 'POST',
    })
    expect(response.status).toBe(400)
  })
})
