import { describe, expect, test } from 'bun:test'
import {
  AccountBillingOverviewSchema,
  AccountProfileResponseSchema,
  ChangePasswordResponseSchema,
} from '@mina/contracts/modules/accounts'
import { StorageUsageResponseSchema } from '@mina/contracts/modules/storage'

import { PRIVATE_CONTENT_CACHE_CONTROL, PRIVATE_CONTENT_VARY } from '../../lib/http/private-content-redirect'
import { createTestApp } from '../../test/app'
import { DEFAULT_ACCOUNT_CREDIT_BALANCE } from './accounts.data'

const readAuthToken = (value: unknown): string => {
  if (
    value &&
    typeof value === 'object' &&
    'session' in value &&
    value.session &&
    typeof value.session === 'object' &&
    'token' in value.session &&
    typeof value.session.token === 'string'
  ) {
    return value.session.token
  }
  throw new Error('Registration response did not include a session token.')
}

const registerWithUser = async (app: ReturnType<typeof createTestApp>) => {
  const response = await app.request('/api/auth/register', {
    body: JSON.stringify({
      displayName: 'Original Name',
      email: `account-${crypto.randomUUID()}@example.com`,
      password: 'correct horse battery staple',
      username: `account_${crypto.randomUUID().slice(0, 8)}`,
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  expect(response.headers.get('set-cookie')).toContain('mina_session=')
  expect(response.headers.get('set-cookie')).toContain('HttpOnly')
  const body = await response.json()
  return {
    token: readAuthToken(body),
    userId: (body as { user: { id: string } }).user.id,
  }
}

const register = async (app: ReturnType<typeof createTestApp>): Promise<string> => (await registerWithUser(app)).token

const authHeaders = (token: string) => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
})

const createWorkflow = async (app: ReturnType<typeof createTestApp>, token: string): Promise<string> => {
  const response = await app.request('/api/workflows', {
    body: JSON.stringify({ edges: [], name: 'Avatar shared canvas', nodes: [] }),
    headers: authHeaders(token),
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return ((await response.json()) as { item: { id: string } }).item.id
}

const createInvite = async (
  app: ReturnType<typeof createTestApp>,
  token: string,
  workflowId: string,
): Promise<string> => {
  const response = await app.request('/api/collab/invites', {
    body: JSON.stringify({ resourceType: 'workflow', resourceId: workflowId, role: 'viewer' }),
    headers: authHeaders(token),
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return ((await response.json()) as { item: { token: string } }).item.token
}

const acceptInvite = async (
  app: ReturnType<typeof createTestApp>,
  token: string,
  inviteToken: string,
): Promise<void> => {
  const response = await app.request(`/api/collab/invites/${inviteToken}/accept`, {
    headers: { Authorization: `Bearer ${token}` },
    method: 'POST',
  })
  expect(response.status).toBe(200)
}

describe('account management routes', () => {
  test('requires authentication for account profile', async () => {
    const app = createTestApp()

    const response = await app.request('/api/account/me')

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({
      error: { code: 'UNAUTHENTICATED' },
    })
  })

  test('returns and updates the current account profile', async () => {
      const app = createTestApp({ defaultRegisteredCreditBalance: DEFAULT_ACCOUNT_CREDIT_BALANCE })
    const token = await register(app)

    const initialResponse = await app.request('/api/account/me', {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(initialResponse.status).toBe(200)
    const initialProfile = AccountProfileResponseSchema.parse(await initialResponse.json())
    expect(initialProfile.user.displayName).toBe('Original Name')

    const updateResponse = await app.request('/api/account/profile', {
      body: JSON.stringify({ displayName: 'Updated Name' }),
      headers: authHeaders(token),
      method: 'PATCH',
    })
    expect(updateResponse.status).toBe(200)
    const updatedProfile = AccountProfileResponseSchema.parse(await updateResponse.json())
    expect(updatedProfile.user.displayName).toBe('Updated Name')
  })

  test('changes password after validating the current password', async () => {
    const app = createTestApp()
    const token = await register(app)

    const invalidResponse = await app.request('/api/account/password', {
      body: JSON.stringify({
        currentPassword: 'wrong password',
        newPassword: 'new correct horse battery staple',
      }),
      headers: authHeaders(token),
      method: 'PATCH',
    })
    expect(invalidResponse.status).toBe(401)
    expect(await invalidResponse.json()).toMatchObject({
      error: { code: 'ACCOUNT_CURRENT_PASSWORD_INVALID' },
    })

    const updateResponse = await app.request('/api/account/password', {
      body: JSON.stringify({
        currentPassword: 'correct horse battery staple',
        newPassword: 'new correct horse battery staple',
      }),
      headers: authHeaders(token),
      method: 'PATCH',
    })
    expect(updateResponse.status).toBe(200)
    expect(ChangePasswordResponseSchema.parse(await updateResponse.json())).toEqual({ success: true })
  })

  test('persists preferred locale through account preferences', async () => {
    const app = createTestApp()
    const token = await register(app)

    const response = await app.request('/api/account/preferences', {
      body: JSON.stringify({ preferredLocale: 'zh-Hans' }),
      headers: authHeaders(token),
      method: 'PATCH',
    })

    expect(response.status).toBe(200)
    const payload = AccountProfileResponseSchema.parse(await response.json())
    expect(payload.user.preferredLocale).toBe('zh-Hans')
  })

  test('persists the theme and keeps it when a later save leaves it out', async () => {
    const app = createTestApp()
    const token = await register(app)

    const saved = await app.request('/api/account/preferences', {
      body: JSON.stringify({ preferredLocale: 'en', preferredTheme: 'dark' }),
      headers: authHeaders(token),
      method: 'PATCH',
    })
    expect(saved.status).toBe(200)
    expect(AccountProfileResponseSchema.parse(await saved.json()).user.preferredTheme).toBe('dark')

    const localeOnly = await app.request('/api/account/preferences', {
      body: JSON.stringify({ preferredLocale: 'zh-Hans' }),
      headers: authHeaders(token),
      method: 'PATCH',
    })
    const payload = AccountProfileResponseSchema.parse(await localeOnly.json())
    expect(payload.user).toMatchObject({ preferredLocale: 'zh-Hans', preferredTheme: 'dark' })
  })

  test('uploads avatar and redirects stable avatar content without exposing a signed URL in profile JSON', async () => {
    const app = createTestApp()
    const owner = await registerWithUser(app)
    const guest = await registerWithUser(app)
    const outsider = await registerWithUser(app)
    const unrelated = await registerWithUser(app)
    const form = (bytes: number[]) => {
      const data = new FormData()
      data.set('file', new File([new Uint8Array(bytes)], 'avatar.png', { type: 'image/png' }))
      return data
    }

    const response = await app.request('/api/account/avatar', {
      body: form([1, 2, 3]),
      headers: { Authorization: `Bearer ${guest.token}` },
      method: 'POST',
    })

    expect(response.status).toBe(200)
    const payload = AccountProfileResponseSchema.parse(await response.json())
    expect(payload.user.avatarUpdatedAt).toBeTruthy()

    const profileResponse = await app.request('/api/account/me', {
      headers: { Authorization: `Bearer ${guest.token}` },
    })
    const profile = AccountProfileResponseSchema.parse(await profileResponse.json())
    expect(profile.user.avatarUpdatedAt).toBe(payload.user.avatarUpdatedAt)

    const contentResponse = await app.request('/api/account/avatar/content', {
      headers: { Authorization: `Bearer ${guest.token}` },
      redirect: 'manual',
    })
    expect(contentResponse.status).toBe(302)
    expect(contentResponse.headers.get('location')).toMatch(/^fake:\/\//)
    expect(contentResponse.headers.get('cache-control')).toBe(PRIVATE_CONTENT_CACHE_CONTROL)
    expect(contentResponse.headers.get('pragma')).toBeNull()
    expect(contentResponse.headers.get('vary')?.split(',').map((value) => value.trim())).toEqual(
      expect.arrayContaining(PRIVATE_CONTENT_VARY.split(',').map((value) => value.trim())),
    )
    expect(contentResponse.headers.get('referrer-policy')).toBe('no-referrer')
    expect(contentResponse.headers.get('x-content-type-options')).toBe('nosniff')

    const cookieContentResponse = await app.request('/api/account/avatar/content', {
      headers: { Cookie: `mina_session=${guest.token}` },
      redirect: 'manual',
    })
    expect(cookieContentResponse.status).toBe(302)
    expect(cookieContentResponse.headers.get('location')).toMatch(/^fake:\/\//)

    const workflowId = await createWorkflow(app, owner.token)
    const inviteToken = await createInvite(app, owner.token, workflowId)
    await acceptInvite(app, guest.token, inviteToken)
    const scopedQuery = `resourceType=workflow&resourceId=${encodeURIComponent(workflowId)}`

    const userContentResponse = await app.request(`/api/account/users/${encodeURIComponent(guest.userId)}/avatar/content?${scopedQuery}`, {
      headers: { Authorization: `Bearer ${owner.token}` },
      redirect: 'manual',
    })
    expect(userContentResponse.status).toBe(302)
    expect(userContentResponse.headers.get('location')).toMatch(/^fake:\/\//)
    expect(userContentResponse.headers.get('cache-control')).toBe(PRIVATE_CONTENT_CACHE_CONTROL)

    const outsiderResponse = await app.request(`/api/account/users/${encodeURIComponent(guest.userId)}/avatar/content?${scopedQuery}`, {
      headers: { Authorization: `Bearer ${outsider.token}` },
      redirect: 'manual',
    })
    expect(outsiderResponse.status).toBe(404)

    const unrelatedAvatarResponse = await app.request('/api/account/avatar', {
      body: form([4, 5, 6]),
      headers: { Authorization: `Bearer ${unrelated.token}` },
      method: 'POST',
    })
    expect(unrelatedAvatarResponse.status).toBe(200)
    const unrelatedResponse = await app.request(`/api/account/users/${encodeURIComponent(unrelated.userId)}/avatar/content?${scopedQuery}`, {
      headers: { Authorization: `Bearer ${owner.token}` },
      redirect: 'manual',
    })
    expect(unrelatedResponse.status).toBe(404)

    const queryTokenContentResponse = await app.request(
      `/api/account/avatar/content?token=${encodeURIComponent(guest.token)}`,
      { redirect: 'manual' },
    )
    expect(queryTokenContentResponse.status).toBe(401)
    expect(await queryTokenContentResponse.json()).toMatchObject({
      error: { code: 'UNAUTHENTICATED' },
    })
  })

  test('registration seeds a generated avatar so a new account never falls back to initials', async () => {
    const app = createTestApp()
    const { token, userId } = await registerWithUser(app)

    const profileResponse = await app.request('/api/account/me', {
      headers: { Authorization: `Bearer ${token}` },
    })
    const profile = AccountProfileResponseSchema.parse(await profileResponse.json())
    expect(profile.user.avatarUpdatedAt).toBeTruthy()

    const contentResponse = await app.request('/api/account/avatar/content', {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'manual',
    })
    expect(contentResponse.status).toBe(302)
    expect(contentResponse.headers.get('location')).toContain(`avatars/${userId}/`)
    expect(contentResponse.headers.get('location')).toMatch(/\.svg$/)
  })

  test('returns not found for missing avatar content', async () => {
    const app = createTestApp()
    const { token, userId } = await registerWithUser(app)
    const workflowId = await createWorkflow(app, token)
    // Only accounts created before avatars were generated at registration reach this path.
    app.accountsRepository.removeUserAvatarForTest(userId)

    const response = await app.request('/api/account/avatar/content', {
      headers: { Authorization: `Bearer ${token}` },
    })

    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({
      error: { code: 'ACCOUNT_AVATAR_NOT_FOUND' },
    })

    const userResponse = await app.request(
      `/api/account/users/${encodeURIComponent(userId)}/avatar/content?resourceType=workflow&resourceId=${encodeURIComponent(workflowId)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    )
    expect(userResponse.status).toBe(404)
    expect(await userResponse.json()).toMatchObject({
      error: { code: 'ACCOUNT_AVATAR_NOT_FOUND' },
    })
  })

  test('rejects unsupported avatar MIME types', async () => {
    const app = createTestApp()
    const token = await register(app)
    const form = new FormData()
    form.set('file', new File([new Uint8Array([1, 2, 3])], 'avatar.txt', { type: 'text/plain' }))

    const response = await app.request('/api/account/avatar', {
      body: form,
      headers: { Authorization: `Bearer ${token}` },
      method: 'POST',
    })

    expect(response.status).toBe(415)
    expect(await response.json()).toMatchObject({
      error: { code: 'ACCOUNT_AVATAR_TYPE_UNSUPPORTED' },
    })
  })

  test('rejects missing and oversized avatar files', async () => {
    const app = createTestApp()
    const token = await register(app)
    const missingForm = new FormData()

    const missingResponse = await app.request('/api/account/avatar', {
      body: missingForm,
      headers: { Authorization: `Bearer ${token}` },
      method: 'POST',
    })

    expect(missingResponse.status).toBe(422)
    expect(await missingResponse.json()).toMatchObject({
      error: { code: 'ACCOUNT_AVATAR_FILE_REQUIRED' },
    })

    const oversizedForm = new FormData()
    oversizedForm.set(
      'file',
      new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'avatar.png', { type: 'image/png' }),
    )

    const oversizedResponse = await app.request('/api/account/avatar', {
      body: oversizedForm,
      headers: { Authorization: `Bearer ${token}` },
      method: 'POST',
    })

    expect(oversizedResponse.status).toBe(413)
    expect(await oversizedResponse.json()).toMatchObject({
      error: { code: 'ACCOUNT_AVATAR_UPLOAD_TOO_LARGE' },
    })

    const contentLengthResponse = await app.request('/api/account/avatar', {
      body: oversizedForm,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Length': String((3 * 1024 * 1024) + 1),
      },
      method: 'POST',
    })

    expect(contentLengthResponse.status).toBe(413)
    expect(await contentLengthResponse.json()).toMatchObject({
      error: { code: 'ACCOUNT_AVATAR_UPLOAD_TOO_LARGE' },
    })
  })

  test('returns storage and billing overviews', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: DEFAULT_ACCOUNT_CREDIT_BALANCE })
    const token = await register(app)

    const storageResponse = await app.request('/api/account/storage', {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(storageResponse.status).toBe(200)
    const storage = StorageUsageResponseSchema.parse(await storageResponse.json()).item
    expect(storage).toMatchObject({
      pendingPurgeBytes: 0,
      planName: 'Free',
      quotaBytes: 1024 * 1024 * 1024,
      trashBytes: 0,
      usedBytes: 0,
    })

    const billingResponse = await app.request('/api/account/billing', {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(billingResponse.status).toBe(200)
    const billing = AccountBillingOverviewSchema.parse(await billingResponse.json())
    expect(billing).toEqual({
      billingStatus: 'active',
      creditBalance: DEFAULT_ACCOUNT_CREDIT_BALANCE,
      currency: 'credit',
      planName: 'Free',
    })
  })
})
