import { describe, expect, test } from 'bun:test'
import type { AuthResponse } from '@mina/contracts/modules/accounts'
import type { ChatThreadResponse } from '@mina/contracts/modules/chat'
import type { MediaObjectResponse } from '@mina/contracts/modules/media/media-object'
import type { WorkflowResponse } from '@mina/contracts/modules/workflows'
import type { ApiError } from '@mina/contracts/schemas/api-error'

import { createTestApp } from '../../test/app'

const password = 'correct horse battery staple'

const register = async (
  app: ReturnType<typeof createTestApp>,
  username: string,
  options: { creditBalance?: number; ip?: string } = {},
) => {
  const response = await app.request('/api/auth/register', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(options.ip ? { 'CF-Connecting-IP': options.ip, 'CF-IPCountry': 'US', 'User-Agent': 'security-test' } : {}),
    },
    body: JSON.stringify({
      email: `${username}@example.com`,
      password,
      username,
    }),
  })
  const payload = (await response.json()) as AuthResponse
  if (options.creditBalance !== undefined) {
    const actor = await app.accountsService.getActorForSessionToken(payload.session.token)
    app.billingRepository.seedBalance(actor.accountId, options.creditBalance)
  }
  return { payload, response }
}

const createWorkflow = async (
  app: ReturnType<typeof createTestApp>,
  token: string,
  name = `workflow-${crypto.randomUUID()}`,
): Promise<string> => {
  const response = await app.request('/api/workflows', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      edges: [],
      name,
      nodes: [],
    }),
  })
  expect(response.status).toBe(201)
  const payload = (await response.json()) as WorkflowResponse
  return payload.item.id
}

describe('security controls', () => {
  test('registration records source context and login writes session source context', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: 0, trustProxyHeaders: true })
    const { payload } = await register(app, 'source_user', { ip: '203.0.113.10', creditBalance: 1 })
    const user = await app.accountsService.getActorForSessionToken(payload.session.token)

    const storedUser = await app.accountsService.getCurrentSession(payload.session.token)
    expect(storedUser.user.id).toBe(user.userId)
    const persistedUser = await app.accountsRepository.findUserById(user.userId)
    expect(persistedUser?.registeredIpAddress).toBe('203.0.113.10')
    expect(persistedUser?.registeredCountry).toBe('US')
    expect(persistedUser?.registeredUserAgent).toBe('security-test')
    expect(app.securityRepository.authEvents.some((event) =>
      event.kind === 'register_success' &&
      event.ipAddress === '203.0.113.10' &&
      event.country === 'US' &&
      event.userAgent === 'security-test',
    )).toBe(true)

    const loginResponse = await app.request('/api/auth/login', {
      method: 'POST',
      headers: {
        'CF-Connecting-IP': '203.0.113.11',
        'CF-IPCountry': 'CA',
        'Content-Type': 'application/json',
        'User-Agent': 'login-agent',
      },
      body: JSON.stringify({ identifier: 'source_user', password }),
    })
    expect(loginResponse.status).toBe(200)
    const loginPayload = (await loginResponse.json()) as AuthResponse
    expect(app.securityRepository.authEvents.some((event) =>
      event.kind === 'login_success' &&
      event.ipAddress === '203.0.113.11' &&
      event.userAgent === 'login-agent',
    )).toBe(true)
    const session = await app.accountsRepository.findSessionByIdForTest(loginPayload.session.id)
    expect(session?.ipAddress).toBe('203.0.113.11')
    expect(session?.country).toBe('CA')
    expect(session?.userAgent).toBe('login-agent')
  })

  test('registration ignores proxy source headers until trusted proxy mode is enabled', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: 0 })
    const { payload } = await register(app, 'untrusted_source_user', { ip: '203.0.113.12', creditBalance: 1 })
    const actor = await app.accountsService.getActorForSessionToken(payload.session.token)
    const persistedUser = await app.accountsRepository.findUserById(actor.userId)

    expect(persistedUser?.registeredIpAddress).toBeUndefined()
    expect(persistedUser?.registeredCountry).toBeUndefined()
    expect(persistedUser?.registeredUserAgent).toBe('security-test')
    expect(app.securityRepository.authEvents.some((event) =>
      event.kind === 'register_success' &&
      event.ipAddress === '203.0.113.12'
    )).toBe(false)
  })

  test('login locks after three consecutive bad passwords', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: 0 })
    await register(app, 'lock_user', { creditBalance: 1 })

    for (let index = 0; index < 3; index += 1) {
      const response = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'lock_user', password: 'wrong password' }),
      })
      expect(response.status).toBe(401)
    }

    const lockedResponse = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'lock_user', password }),
    })
    const lockedPayload = (await lockedResponse.json()) as ApiError
    expect(lockedResponse.status).toBe(423)
    expect(lockedPayload.error.code).toBe('ACCOUNT_LOCKED')
  })

  test('registration rate limits and blocks repeated registrations from one ip', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: 0, trustProxyHeaders: true })
    for (let index = 0; index < 3; index += 1) {
      const { response } = await register(app, `ip_user_${index}`, { ip: '203.0.113.20' })
      expect(response.status).toBe(201)
    }

    const blocked = await app.request('/api/auth/register', {
      method: 'POST',
      headers: {
        'CF-Connecting-IP': '203.0.113.20',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: 'ip_user_blocked@example.com',
        password,
        username: 'ip_user_blocked',
      }),
    })
    const payload = (await blocked.json()) as ApiError
    expect(blocked.status).toBe(429)
    expect(payload.error.code).toBe('REGISTRATION_RATE_LIMITED')
  })

  test('registration rate limiting ignores spoofed leftmost forwarded IP values', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: 0, trustedProxyHops: 2, trustProxyHeaders: true })
    for (let index = 0; index < 3; index += 1) {
      const response = await app.request('/api/auth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `198.51.100.${index + 10}, 203.0.113.30, 10.0.0.1`,
        },
        body: JSON.stringify({
          email: `xff_spoof_${index}@example.com`,
          password,
          username: `xff_spoof_${index}`,
        }),
      })
      expect(response.status).toBe(201)
    }

    const blocked = await app.request('/api/auth/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.99, 203.0.113.30, 10.0.0.1',
      },
      body: JSON.stringify({
        email: 'xff_spoof_blocked@example.com',
        password,
        username: 'xff_spoof_blocked',
      }),
    })
    const payload = (await blocked.json()) as ApiError
    expect(blocked.status).toBe(429)
    expect(payload.error.code).toBe('REGISTRATION_RATE_LIMITED')
    expect(app.securityRepository.authEvents.filter((event) =>
      event.kind === 'register_attempt' &&
      event.ipAddress === '203.0.113.30',
    )).toHaveLength(4)
  })

  test('zero-balance accounts can create presigned upload urls but cannot start paid chat assistant runs', async () => {
    const app = createTestApp({
      defaultRegisteredCreditBalance: 0,
      assistantChatResponder: {
        isEnabled: () => true,
        async streamAssistantMessage() {
          return { parts: [{ type: 'text', text: 'unused' }], status: 'sent' }
        },
      },
    })
    const { payload } = await register(app, 'zero_balance_user')
    const headers = {
      Authorization: `Bearer ${payload.session.token}`,
      'Content-Type': 'application/json',
    }

    const presignedResponse = await app.request('/api/media-objects/presigned-upload', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        byteSize: 16,
        kind: 'image',
        mimeType: 'image/png',
        purpose: 'workflow_slot',
        retention: 'project_scoped',
      }),
    })
    expect(presignedResponse.status).toBe(201)

    app.billingRepository.seedBalance((await app.accountsService.getActorForSessionToken(payload.session.token)).accountId, 1)
    const threadResponse = await app.request('/api/chat/threads', {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'Guarded thread' }),
    })
    const thread = (await threadResponse.json()) as ChatThreadResponse
    app.billingRepository.seedBalance(thread.item.accountId, 0)

    const chatResponse = await app.request(`/api/chat/threads/${thread.item.id}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        parts: [{ type: 'text', text: 'Generate something' }],
      }),
    })
    expect(chatResponse.status).toBe(402)
  })

  test('zero-balance accounts can upload asset library files', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: 0 })
    const { payload } = await register(app, 'zero_asset_user')
    const form = new FormData()
    form.set('file', new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'asset.png', { type: 'image/png' }))

    const response = await app.request('/api/assets/upload', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${payload.session.token}`,
      },
      body: form,
    })
    expect(response.status).toBe(201)
  })

  test('zero-balance accounts can upload avatars or media objects', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: 0 })
    const { payload } = await register(app, 'zero_upload_user')
    const headers = { Authorization: `Bearer ${payload.session.token}` }

    const avatarForm = new FormData()
    avatarForm.set('file', new File([new Uint8Array([1, 2, 3])], 'avatar.png', { type: 'image/png' }))
    const avatarResponse = await app.request('/api/account/avatar', {
      method: 'POST',
      headers,
      body: avatarForm,
    })
    expect(avatarResponse.status).toBe(200)

    const mediaForm = new FormData()
    mediaForm.set('file', new File([new Uint8Array([1, 2, 3])], 'media.png', { type: 'image/png' }))
    const mediaResponse = await app.request('/api/media-objects', {
      method: 'POST',
      headers,
      body: mediaForm,
    })
    expect(mediaResponse.status).toBe(201)
  })

  test('zero-balance accounts cannot create tasks', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: 0 })
    const { payload } = await register(app, 'zero_task_user')

    const response = await app.request('/api/tasks', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${payload.session.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        config: {
          kind: 'image_generation',
          media: {
            inputImages: [],
            referenceAudios: [],
            referenceImages: [],
            referenceVideos: [],
          },
          model: 'dev-image',
          params: {
            count: 1,
            size: '1024x1024',
          },
          prompt: 'image',
          provider: 'dev',
        },
      }),
    })
    const error = (await response.json()) as ApiError
    expect(response.status).toBe(402)
    expect(error.error.code).toBe('INSUFFICIENT_CREDITS')
  })

  test('restricted accounts cannot create presigned upload urls even when funded', async () => {
    const app = createTestApp()
    const { payload } = await register(app, 'restricted_user', { creditBalance: 10 })
    const actor = await app.accountsService.getActorForSessionToken(payload.session.token)
    app.securityRepository.setAccountSecurityState({
      accountId: actor.accountId,
      accountRiskStatus: 'suspicious',
      accountStatus: 'active',
      ownerUserId: actor.userId,
      userRiskStatus: 'normal',
      userStatus: 'active',
    })

    const response = await app.request('/api/media-objects/presigned-upload', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${payload.session.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        byteSize: 16,
        kind: 'image',
        mimeType: 'image/png',
        purpose: 'workflow_slot',
        retention: 'project_scoped',
      }),
    })
    const error = (await response.json()) as ApiError
    expect(response.status).toBe(403)
    expect(error.error.code).toBe('ACCOUNT_RESTRICTED')
  })

  test('restricted collaborators cannot spend or upload under a healthy owner account', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: 0 })
    const owner = await register(app, 'shared_owner', { creditBalance: 10 })
    const collaborator = await register(app, 'shared_collaborator', { creditBalance: 10 })
    const ownerActor = await app.accountsService.getActorForSessionToken(owner.payload.session.token)
    const collaboratorActor = await app.accountsService.getActorForSessionToken(collaborator.payload.session.token)
    const workflowId = await createWorkflow(app, owner.payload.session.token, 'Shared guarded workflow')

    await app.collaborationRepository.upsertCollaborator({
      resourceId: workflowId,
      resourceType: 'workflow',
      role: 'editor',
      timestamp: new Date().toISOString(),
      userId: collaboratorActor.userId,
    })
    app.securityRepository.setAccountSecurityState({
      accountId: ownerActor.accountId,
      accountRiskStatus: 'normal',
      accountStatus: 'active',
      ownerUserId: ownerActor.userId,
      userRiskStatus: 'normal',
      userStatus: 'active',
    })
    app.securityRepository.setAccountSecurityState({
      accountId: collaboratorActor.accountId,
      accountRiskStatus: 'suspicious',
      accountStatus: 'active',
      ownerUserId: collaboratorActor.userId,
      userRiskStatus: 'normal',
      userStatus: 'active',
    })

    const collaboratorHeaders = {
      Authorization: `Bearer ${collaborator.payload.session.token}`,
      'Content-Type': 'application/json',
    }
    const threadResponse = await app.request('/api/chat/threads', {
      method: 'POST',
      headers: collaboratorHeaders,
      body: JSON.stringify({ title: 'Owner billed thread', workflowId }),
    })
    expect(threadResponse.status).toBe(201)
    const thread = (await threadResponse.json()) as ChatThreadResponse

    const chatResponse = await app.request(`/api/chat/threads/${thread.item.id}/messages`, {
      method: 'POST',
      headers: collaboratorHeaders,
      body: JSON.stringify({
        parts: [{ type: 'text', text: 'Spend owner credits' }],
      }),
    })
    const chatError = (await chatResponse.json()) as ApiError
    expect(chatResponse.status).toBe(403)
    expect(chatError.error.code).toBe('ACCOUNT_RESTRICTED')

    const mediaForm = new FormData()
    mediaForm.set('workflowId', workflowId)
    mediaForm.set('file', new File([new Uint8Array([1, 2, 3])], 'shared.png', { type: 'image/png' }))
    const mediaResponse = await app.request('/api/media-objects', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${collaborator.payload.session.token}`,
        'X-Mina-Workflow-Id': workflowId,
      },
      body: mediaForm,
    })
    const mediaError = (await mediaResponse.json()) as ApiError
    expect(mediaResponse.status).toBe(403)
    expect(mediaError.error.code).toBe('ACCOUNT_RESTRICTED')

    const runResponse = await app.request(`/api/workflows/${workflowId}/runs`, {
      method: 'POST',
      headers: collaboratorHeaders,
      body: JSON.stringify({ selectedNodeId: 'missing-node' }),
    })
    const runError = (await runResponse.json()) as ApiError
    expect(runResponse.status).toBe(403)
    expect(runError.error.code).toBe('ACCOUNT_RESTRICTED')
  })

  test('zero-balance collaborators can upload media to a funded owner canvas', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: 0 })
    const owner = await register(app, 'owner_pays_upload_owner', { creditBalance: 10 })
    const collaborator = await register(app, 'owner_pays_upload_collaborator', { creditBalance: 0 })
    const ownerActor = await app.accountsService.getActorForSessionToken(owner.payload.session.token)
    const collaboratorActor = await app.accountsService.getActorForSessionToken(collaborator.payload.session.token)
    const workflowId = await createWorkflow(app, owner.payload.session.token, 'Owner pays media upload')

    await app.collaborationRepository.upsertCollaborator({
      resourceId: workflowId,
      resourceType: 'workflow',
      role: 'editor',
      timestamp: new Date().toISOString(),
      userId: collaboratorActor.userId,
    })

    const mediaForm = new FormData()
    mediaForm.set('workflowId', workflowId)
    mediaForm.set('file', new File([new Uint8Array([1, 2, 3])], 'shared.png', { type: 'image/png' }))

    const response = await app.request('/api/media-objects', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${collaborator.payload.session.token}`,
        'X-Mina-Workflow-Id': workflowId,
      },
      body: mediaForm,
    })

    expect(response.status).toBe(201)
    const media = (await response.json()) as MediaObjectResponse
    expect(media.item.accountId).toBe(ownerActor.accountId)
    expect(media.item.createdByUserId).toBe(collaboratorActor.userId)
  })

  test('media uploads reject oversized requests before multipart parsing', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: 0 })
    const { payload } = await register(app, 'media_content_length_user', { creditBalance: 10 })
    const form = new FormData()
    form.set('file', new File([new Uint8Array([1, 2, 3])], 'media.png', { type: 'image/png' }))

    const response = await app.request('/api/media-objects', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${payload.session.token}`,
        'Content-Length': String((101 * 1024 * 1024) + 1),
      },
      body: form,
    })
    const error = (await response.json()) as ApiError
    expect(response.status).toBe(413)
    expect(error.error.code).toBe('MEDIA_UPLOAD_TOO_LARGE')
  })

  test('complete-upload verifies real object size and fails mismatches', async () => {
    const app = createTestApp()
    const { payload } = await register(app, 'upload_verify_user', { creditBalance: 10 })
    const headers = {
      Authorization: `Bearer ${payload.session.token}`,
      'Content-Type': 'application/json',
    }
    const presignedResponse = await app.request('/api/media-objects/presigned-upload', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        byteSize: 16,
        kind: 'image',
        mimeType: 'image/png',
        purpose: 'workflow_slot',
        retention: 'project_scoped',
      }),
    })
    const presigned = (await presignedResponse.json()) as MediaObjectResponse & { storageKey: string }
    app.storage.putObjectForTest(presigned.storageKey, {
      body: new Uint8Array(32),
      contentType: 'image/png',
    })

    const completeResponse = await app.request(`/api/media-objects/${presigned.item.id}/complete-upload`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ storageKey: presigned.storageKey }),
    })
    const error = (await completeResponse.json()) as ApiError
    expect(completeResponse.status).toBe(422)
    expect(error.error.code).toBe('MEDIA_UPLOAD_SIZE_MISMATCH')
    expect(app.storage.getObjectForTest(presigned.storageKey)).toBeUndefined()
  })

  test('complete-upload verifies declared checksums when storage returns one', async () => {
    const app = createTestApp()
    const { payload } = await register(app, 'upload_checksum_user', { creditBalance: 10 })
    const headers = {
      Authorization: `Bearer ${payload.session.token}`,
      'Content-Type': 'application/json',
    }
    const presignedResponse = await app.request('/api/media-objects/presigned-upload', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        byteSize: 16,
        checksumSha256: 'expected-checksum',
        kind: 'image',
        mimeType: 'image/png',
        purpose: 'workflow_slot',
        retention: 'project_scoped',
      }),
    })
    const presigned = (await presignedResponse.json()) as MediaObjectResponse & { storageKey: string }
    app.storage.putObjectForTest(presigned.storageKey, {
      body: new Uint8Array(16),
      checksum: 'different-checksum',
      contentType: 'image/png',
    })

    const completeResponse = await app.request(`/api/media-objects/${presigned.item.id}/complete-upload`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ storageKey: presigned.storageKey }),
    })
    const error = (await completeResponse.json()) as ApiError
    expect(completeResponse.status).toBe(422)
    expect(error.error.code).toBe('MEDIA_UPLOAD_CHECKSUM_MISMATCH')
    expect(app.storage.getObjectForTest(presigned.storageKey)).toBeUndefined()
  })

  test('complete-upload accepts uploads when the account balance reaches zero after signing', async () => {
    const app = createTestApp()
    const { payload } = await register(app, 'upload_balance_lost_user', { creditBalance: 10 })
    const actor = await app.accountsService.getActorForSessionToken(payload.session.token)
    const headers = {
      Authorization: `Bearer ${payload.session.token}`,
      'Content-Type': 'application/json',
    }
    const presignedResponse = await app.request('/api/media-objects/presigned-upload', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        byteSize: 16,
        kind: 'image',
        mimeType: 'image/png',
        purpose: 'workflow_slot',
        retention: 'project_scoped',
      }),
    })
    expect(presignedResponse.status).toBe(201)
    const presigned = (await presignedResponse.json()) as MediaObjectResponse & { storageKey: string }
    app.storage.putObjectForTest(presigned.storageKey, {
      body: new Uint8Array(16),
      contentType: 'image/png',
    })
    app.billingRepository.seedBalance(actor.accountId, 0)

    const completeResponse = await app.request(`/api/media-objects/${presigned.item.id}/complete-upload`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ storageKey: presigned.storageKey }),
    })
    expect(completeResponse.status).toBe(200)
    expect(app.storage.getObjectForTest(presigned.storageKey)).toBeDefined()
  })
})
