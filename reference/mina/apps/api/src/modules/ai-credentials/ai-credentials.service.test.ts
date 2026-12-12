import { describe, expect, test } from 'bun:test'
import { CreateAiCredentialSchema } from '@mina/contracts/modules/ai-credentials'

import { AesGcmSecretBox, parseSecretKeyring } from '../../lib/crypto/secret-box'
import { FakeAiCredentialsRepository, FakePlatformSettingsRepository } from '../../test/doubles'
import type { AuthActor } from '../accounts/auth-context'
import { AiCredentialsService } from './ai-credentials.service'
import type { CredentialHttpTransport, SafeCredentialResponse } from './credential-http-transport'
import { AccountAiCredentialResolver } from './credential-resolver'
import { PlatformSettingsService } from './platform-settings.service'

const actor: AuthActor = { accountId: 'account_1', role: 'user', userId: 'user_1' }
const otherActor: AuthActor = { accountId: 'account_2', role: 'user', userId: 'user_2' }
const keyring = parseSecretKeyring('1', `1:${Buffer.alloc(32, 7).toString('base64')}`)

const createSubject = (response: SafeCredentialResponse | Error | CredentialHttpTransport['request'] = {
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: Buffer.from('{"models":[{"name":"models/gemini-2.5-flash"}]}'),
}) => {
  const credentials = new FakeAiCredentialsRepository()
  const platformRepository = new FakePlatformSettingsRepository()
  const platform = new PlatformSettingsService(platformRepository, {
    byokEnabled: true,
    systemCredentialsEnabled: true,
  })
  const secretBox = new AesGcmSecretBox(keyring)
  const requests: Parameters<CredentialHttpTransport['request']>[0][] = []
  const transport: CredentialHttpTransport = {
    async request(input) {
      requests.push(input)
      if (response instanceof Error) throw response
      if (typeof response === 'function') return response(input)
      return response
    },
  }
  const validatedEndpoints: string[] = []
  const service = new AiCredentialsService(credentials, secretBox, platform, transport, async (url) => {
    validatedEndpoints.push(url)
  })
  const resolver = new AccountAiCredentialResolver(credentials, secretBox, platform)
  return { credentials, platform, platformRepository, requests, resolver, service, validatedEndpoints }
}

describe('AiCredentialsService and AccountAiCredentialResolver', () => {
  test('deletion hides the connection, erases every version secret and blocks reuse without removing history', async () => {
    const subject = createSubject()
    const created = await subject.service.create(actor, { activate: false, apiKey: 'old-deletion-key', capability: 'image', provider: 'google', allowedModels: [], label: 'Delete me' })
    const oldVersionId = subject.credentials.credentials.get(created.id)!.currentVersionId
    await subject.service.update(actor, created.id, { newVersion: { apiKey: 'new-deletion-key', capability: 'image', provider: 'google', allowedModels: [] } })
    await expect(subject.service.delete(otherActor, created.id)).rejects.toMatchObject({ code: 'AI_CREDENTIAL_NOT_FOUND' })
    await subject.service.delete(actor, created.id)
    expect((await subject.service.overview(actor)).items).toEqual([])
    expect(subject.credentials.credentials.get(created.id)?.state).toBe('deleted')
    expect(subject.credentials.versions.size).toBe(2)
    for (const version of subject.credentials.versions.values()) {
      expect(version.sealedSecret).toMatchObject({ ciphertext: '', iv: '', authTag: '' })
      expect(version.revokedAt).toBeDefined()
      await expect(subject.resolver.resolvePinned({ accountId: actor.accountId, capability: 'image', expectedProvider: 'google', credentialVersionId: version.id })).rejects.toMatchObject({ code: 'AI_CREDENTIAL_REVOKED' })
    }
    await subject.service.reportSuccess(oldVersionId)
    expect(subject.credentials.versions.get(oldVersionId)?.verificationStatus).toBe('invalid')
    await expect(subject.service.update(actor, created.id, { label: 'Restore deleted' })).rejects.toMatchObject({ code: 'AI_CREDENTIAL_NOT_FOUND' })
    await expect(subject.service.verify(actor, created.id)).rejects.toMatchObject({ code: 'AI_CREDENTIAL_NOT_FOUND' })
    expect(subject.credentials.audits.at(-1)?.action).toBe('credential.delete')
    expect(JSON.stringify(subject.credentials.audits)).not.toContain('deletion-key')
  })

  test('repeated call successes write last-used once a minute; an auth failure lets the next success restore at once', async () => {
    const subject = createSubject()
    const created = await subject.service.create(actor, { activate: false, apiKey: 'throttle-key', capability: 'image', provider: 'google', allowedModels: [], label: 'Throttle' })
    const versionId = subject.credentials.credentials.get(created.id)!.currentVersionId
    let writes = 0
    const markVersionSuccess = subject.credentials.markVersionSuccess.bind(subject.credentials)
    subject.credentials.markVersionSuccess = async (id, now) => { writes += 1; return markVersionSuccess(id, now) }

    await subject.service.reportSuccess(versionId)
    await subject.service.reportSuccess(versionId)
    await subject.service.reportSuccess(versionId)
    expect(writes).toBe(1)

    await subject.service.reportAuthFailure(versionId, 'AI_PROVIDER_AUTH_FAILED')
    expect(subject.credentials.versions.get(versionId)?.verificationStatus).toBe('invalid')
    await subject.service.reportSuccess(versionId)
    expect(writes).toBe(2)
    expect(subject.credentials.versions.get(versionId)?.verificationStatus).toBe('verified')
  })

  test('deletion requires switching a selected connection and works for retired and revoked connections', async () => {
    const subject = createSubject()
    const created = await subject.service.create(actor, { activate: true, apiKey: 'selected-delete-key', capability: 'image', provider: 'google', allowedModels: [], label: 'Selected' })
    await expect(subject.service.delete(actor, created.id)).rejects.toMatchObject({ code: 'AI_CREDENTIAL_IN_USE' })
    expect((await subject.service.overview(actor)).items).toHaveLength(1)
    await subject.service.retire(actor, created.id, { source: 'system' })
    await subject.service.revoke(actor, created.id)
    await subject.service.delete(actor, created.id)
    expect((await subject.service.overview(actor)).items).toHaveLength(0)
    expect((await subject.service.overview(actor)).settings.find(item => item.capability === 'image')?.source).toBe('system')
  })

  test('returns only masked secret data and keeps audit metadata secret-free', async () => {
    const subject = createSubject()
    const secret = 'sk-sensitive-value'
    const created = await subject.service.create(actor, {
      activate: true,
      apiKey: secret,
      capability: 'llm',
      provider: 'openai_compatible',
      baseUrl: 'https://models.example.com/v1',
      label: 'Writing model',
      mainModel: 'writer-main',
      supportsStructuredOutputs: true,
    }, { ipAddress: '203.0.113.7', userAgent: 'test-agent' })

    expect(created.keyPreview).toBe('…alue')
    expect(JSON.stringify(created)).not.toContain(secret)
    expect(subject.validatedEndpoints).toEqual(['https://models.example.com/v1'])
    expect(JSON.stringify(subject.credentials.audits)).not.toContain(secret)
    expect(subject.credentials.audits[0]).toMatchObject({
      accountId: actor.accountId,
      action: 'credential.create',
      requestIp: '203.0.113.7',
      userAgent: 'test-agent',
    })
  })

  test('rotates by creating a new version while pinned work still decrypts the old version', async () => {
    const subject = createSubject()
    const created = await subject.service.create(actor, {
      activate: true,
      apiKey: 'google-key-old',
      capability: 'image',
      provider: 'google',
      allowedModels: ['imagen-old'],
      label: 'Image key',
    })
    const oldVersionId = subject.credentials.credentials.get(created.id)!.currentVersionId

    await subject.service.update(actor, created.id, {
      newVersion: {
        apiKey: 'google-key-new',
        capability: 'image',
        provider: 'google',
        allowedModels: ['imagen-new'],
      },
    })

    const active = await subject.resolver.resolveActive({
      accountId: actor.accountId,
      capability: 'image',
      provider: 'google',
    })
    const pinned = await subject.resolver.resolvePinned({
      accountId: actor.accountId,
      capability: 'image',
      expectedProvider: 'google',
      credentialVersionId: oldVersionId,
    })

    expect(active.source === 'user' && active.members.map(member => member.open().apiKey)).toEqual(['google-key-new'])
    expect(pinned).toMatchObject({
      source: 'user',
      apiKey: 'google-key-old',
      credentialVersionId: oldVersionId,
    })
    await expect(subject.resolver.resolvePinned({
      accountId: otherActor.accountId,
      capability: 'image',
      expectedProvider: 'google',
      credentialVersionId: oldVersionId,
    })).rejects.toMatchObject({ code: 'AI_CREDENTIAL_MISSING' })
  })

  test('keeps revocation terminal and rejects a stale current-version revoke', async () => {
    const subject = createSubject()
    const created = await subject.service.create(actor, {
      activate: false,
      apiKey: 'google-key-revocation',
      capability: 'image',
      provider: 'google',
      allowedModels: [],
      label: 'Revocation key',
    })
    const firstVersionId = subject.credentials.credentials.get(created.id)!.currentVersionId
    const revoked = await subject.service.revoke(actor, created.id)
    expect(revoked.revoked).toBe(true)
    await subject.service.reportSuccess(firstVersionId)
    expect(subject.credentials.versions.get(firstVersionId)).toMatchObject({
      verificationStatus: 'invalid',
      lastErrorCode: 'AI_CREDENTIAL_REVOKED',
    })
    // Testing a revoked key asks the upstream nothing and says what to do.
    await expect(subject.service.verify(actor, created.id)).rejects.toMatchObject({ code: 'AI_CREDENTIAL_REVOKED' })

    await subject.service.update(actor, created.id, {
      newVersion: {
        apiKey: 'google-key-rotated',
        capability: 'image',
        provider: 'google',
        allowedModels: [],
      },
    })
    const staleRevoke = await subject.credentials.revokeCurrent({
      accountId: actor.accountId,
      credentialId: created.id,
      credentialVersionId: firstVersionId,
      audit: {
        id: 'audit_stale_revoke',
        accountId: actor.accountId,
        action: 'credential.revoke',
        outcome: 'succeeded',
        metadata: {},
        createdAt: new Date().toISOString(),
      },
      now: new Date().toISOString(),
    })
    expect(staleRevoke).toBeUndefined()
    expect(subject.credentials.credentials.get(created.id)?.currentVersion.revokedAt).toBeUndefined()
    // A new key is a new version: the connection is no longer revoked.
    expect((await subject.service.overview(actor)).items.find(item => item.id === created.id)?.revoked).toBeUndefined()
  })

  test('enforces optimistic pool updates and keeps the last connection of a used pool', async () => {
    const subject = createSubject()
    const first = await subject.service.create(actor, {
      activate: true,
      apiKey: 'google-key-first',
      capability: 'video',
      provider: 'google',
      allowedModels: [],
      label: 'First',
    })
    const second = await subject.service.create(actor, {
      activate: false,
      apiKey: 'google-key-second',
      capability: 'video',
      provider: 'google',
      allowedModels: [],
      label: 'Second',
    })

    await expect(subject.service.updateSetting(actor, 'video', { source: 'user' }, 0))
      .rejects.toMatchObject({ code: 'AI_CREDENTIAL_SETTING_CONFLICT' })
    // Two connections share the pool: archiving one leaves the other serving.
    const retired = await subject.service.retire(actor, first.id, undefined)
    expect(retired.state).toBe('retired')
    // The last one may be paused too: the capability keeps using the account's connections and
    // has none until one is enabled again; nothing switches to the platform behind the person's back.
    const paused = await subject.service.retire(actor, second.id, undefined)
    expect(paused.state).toBe('retired')
    expect(await subject.credentials.getSetting(actor.accountId, 'video')).toMatchObject({ source: 'user' })
    await subject.service.restore(actor, second.id)
    await expect(subject.service.delete(actor, second.id)).rejects.toMatchObject({ code: 'AI_CREDENTIAL_IN_USE' })
    const last = await subject.service.retire(actor, second.id, { source: 'system' })
    expect(last.state).toBe('retired')
    expect(await subject.credentials.getSetting(actor.accountId, 'video')).toMatchObject({ source: 'system' })
    await expect(subject.service.updateSetting(actor, 'video', { source: 'user' }, 2))
      .rejects.toMatchObject({ code: 'AI_CREDENTIAL_MISSING' })
     // A retired connection can be brought back, and then serves the pool again.
    const restored = await subject.service.restore(actor, second.id)
    expect(restored.state).toBe('active')
    await expect(subject.service.restore(actor, second.id)).rejects.toMatchObject({ code: 'AI_CREDENTIAL_NOT_FOUND' })
    await expect(subject.service.updateSetting(actor, 'video', { source: 'user' }, 2)).resolves.toMatchObject({ source: 'user' })
  })

  test('pools every usable connection, re-balances them in one save, and routes each model only to keys that serve it', async () => {
    const subject = createSubject()
    const google = await subject.service.create(actor, {
      activate: true, apiKey: 'google-key-pool', capability: 'image', provider: 'google', allowedModels: [], label: 'Google',
    })
    const relayA = await subject.service.create(actor, {
      activate: false, apiKey: 'volc-key-a', capability: 'image', provider: 'volcengine', allowedModels: [], modelAliases: {}, label: 'Relay A',
    })
    const relayB = await subject.service.create(actor, {
      activate: false, apiKey: 'volc-key-b', capability: 'image', provider: 'volcengine', allowedModels: ['doubao-seedream-5-0-pro-260628'], modelAliases: {}, label: 'Relay B',
    })
    const setting = await subject.credentials.getSetting(actor.accountId, 'image')
    const saved = await subject.service.updateSetting(actor, 'image', { source: 'user', weights: { [relayA.id]: 60, [relayB.id]: 0 } }, setting!.revision)
    expect(saved).toEqual({ capability: 'image', source: 'user', revision: setting!.revision + 1 })
    const overview = await subject.service.overview(actor)
    expect(overview.items.find(item => item.id === relayA.id)).toMatchObject({ weight: 60, health: { state: 'healthy' } })
    expect(overview.items.find(item => item.id === relayB.id)?.weight).toBe(0)

    const seedreamPro = await subject.resolver.resolveActive({ accountId: actor.accountId, capability: 'image', provider: 'volcengine', model: 'doubao-seedream-5-0-pro-260628' })
    expect(seedreamPro.source === 'user' && seedreamPro.members.map(member => [member.credentialId, member.weight])).toEqual([[relayA.id, 60], [relayB.id, 0]])
    const seedream55 = await subject.resolver.resolveActive({ accountId: actor.accountId, capability: 'image', provider: 'volcengine', model: 'doubao-seedream-5-5-261028' })
    expect(seedream55.source === 'user' && seedream55.members.map(member => member.credentialId)).toEqual([relayA.id])
    const gemini = await subject.resolver.resolveActive({ accountId: actor.accountId, capability: 'image', provider: 'google', model: 'gemini-3-pro-image-preview' })
    expect(gemini.source === 'user' && gemini.members.map(member => member.credentialId)).toEqual([google.id])
    await expect(subject.resolver.resolveActive({ accountId: actor.accountId, capability: 'image', provider: 'openai', model: 'gpt-image-2.5-flare' }))
      .rejects.toMatchObject({ code: 'AI_CREDENTIAL_PROVIDER_MISMATCH' })

    const described = await subject.resolver.describe(actor.accountId)
    expect(described.image.members.map(member => member.provider).sort()).toEqual(['google', 'volcengine', 'volcengine'])
    await expect(subject.service.updateSetting(actor, 'image', { source: 'user', weights: { missing: 5 } }, saved.revision))
      .rejects.toMatchObject({ code: 'AI_CREDENTIAL_NOT_FOUND' })
  })

  test('marks 401 verification as invalid, audits failure, and does not call a user endpoint', async () => {
    const subject = createSubject({ status: 401, headers: {}, body: new Uint8Array() })
    const created = await subject.service.create(actor, {
      activate: false,
      apiKey: 'google-key-auth-fail',
      capability: 'image',
      provider: 'google',
      allowedModels: [],
      label: 'Broken image key',
    })

    const result = await subject.service.verify(actor, created.id)

    expect(result.credential).toMatchObject({
      verificationStatus: 'invalid',
      lastErrorCode: 'AI_PROVIDER_AUTH_FAILED',
    })
    expect(subject.requests[0]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/models')
    expect(subject.credentials.audits.at(-1)).toMatchObject({
      action: 'credential.verify', outcome: 'failed',
    })
  })

  test.each([
    [403, 'AI_PROVIDER_PERMISSION_DENIED'],
    [404, 'AI_PROVIDER_MODELS_NOT_FOUND'],
    [429, 'AI_PROVIDER_RATE_LIMITED'],
    [503, 'AI_PROVIDER_SERVER_ERROR'],
    [400, 'AI_PROVIDER_REQUEST_REJECTED'],
    [200, 'AI_PROVIDER_INVALID_RESPONSE'],
  ] as const)('verification preserves a useful diagnostic for status %s', async (status, code) => {
    const subject = createSubject({ status, headers: {}, body: Buffer.from('upstream-body-may-contain-secret') })
    const created = await subject.service.create(actor, { activate: false, apiKey: 'google-key-test-value', capability: 'image', provider: 'google', allowedModels: [], label: 'Test provider' })
    const result = await subject.service.verify(actor, created.id)
    expect(result.credential.lastErrorCode).toBe(code)
    // Only a 401 locks the credential; every other answer is a diagnostic the user can act on.
    expect(result.credential.verificationStatus).toBe('unverified')
    expect(JSON.stringify(result)).not.toContain('upstream-body')
    expect(subject.credentials.audits.at(-1)).toMatchObject({ outcome: 'failed' })
  })

  test('a relay whose site root serves its web page verifies through its domain\'s /v1/models', async () => {
    // As a new-api relay does: any path it does not route answers 200 with its web site.
    const subject = createSubject((input) => Promise.resolve(input.url === 'https://relay.example/v1/models'
      ? { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ data: [{ id: 'doubao-seedream-5-0-pro-260628' }] })) }
      : { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: Buffer.from('<!doctype html><title>Relay</title>') }))
    const created = await subject.service.create(actor, {
      activate: false, apiKey: 'relay-key-test-value', capability: 'image', provider: 'volcengine',
      allowedModels: [], modelAliases: {}, upstream: 'custom', baseUrl: 'https://relay.example', label: 'Relay',
      endpoints: { imageGeneration: '/volcengine/v3/images/generations' },
    })

    const result = await subject.service.verify(actor, created.id)

    expect(subject.requests.map((request) => request.url)).toEqual(['https://relay.example/v1/models'])
    expect(result.credential.verificationStatus).toBe('verified')
    expect(result.discoveredModels).toEqual(['doubao-seedream-5-0-pro-260628'])
  })

  test('without a model list, a relay is verified on its custom paths, without generating anything', async () => {
    // As the 蘑菇云 relay answers: its web site at unrouted paths, an API error for an empty request.
    const subject = createSubject((input) => Promise.resolve(input.url === 'https://relay.example/v1/videos/generations'
      ? { status: 400, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ error: { message: 'model is required' } })) }
      : { status: 404, headers: { 'content-type': 'text/plain' }, body: Buffer.from('404 page not found') }))
    const created = await subject.service.create(actor, {
      activate: false, apiKey: 'relay-key-test-value', capability: 'video', provider: 'volcengine', allowedModels: [], modelAliases: {},
      upstream: 'custom', baseUrl: 'https://relay.example/volcengine/v3', label: 'Relay',
      endpoints: { videoCreate: '/v1/videos/generations', videoQuery: '/v1/videos/generations/{id}' },
    })

    const result = await subject.service.verify(actor, created.id)

    expect(subject.requests.map((request) => [request.method ?? 'GET', request.url, request.body ?? null])).toEqual([
      ['GET', 'https://relay.example/v1/models', null],
      ['GET', 'https://relay.example/volcengine/v3/models', null],
      ['GET', 'https://relay.example/models', null],
      ['POST', 'https://relay.example/v1/videos/generations', '{}'],
    ])
    expect(result.credential).toMatchObject({ verificationStatus: 'verified' })
  })

  test('a custom path the relay does not serve is named as the problem', async () => {
    const subject = createSubject({ status: 404, headers: { 'content-type': 'text/plain' }, body: Buffer.from('404 page not found') })
    const created = await subject.service.create(actor, {
      activate: false, apiKey: 'relay-key-test-value', capability: 'image', provider: 'google', allowedModels: [],
      upstream: 'custom', baseUrl: 'https://relay.example/gemini', label: 'Relay', endpoints: { imageGeneration: '/gemini/v1beta/models/{model}:generate' },
    })

    const result = await subject.service.verify(actor, created.id)

    expect(subject.requests.at(-1)).toMatchObject({ method: 'POST', url: 'https://relay.example/gemini/v1beta/models/mina-connection-test:generate' })
    expect(subject.requests.at(-1)?.headers).toHaveProperty('x-goog-api-key', 'relay-key-test-value')
    expect(result.credential.lastErrorCode).toBe('AI_PROVIDER_PATH_NOT_FOUND')
  })

  test('a relay that lists no models anywhere is reachable, not failing, until a real call verifies it', async () => {
    const subject = createSubject({ status: 404, headers: {}, body: Buffer.from('404 page not found') })
    const created = await subject.service.create(actor, {
      activate: false, apiKey: 'relay-key-test-value', capability: 'image', provider: 'volcengine',
      allowedModels: [], modelAliases: {}, upstream: 'custom', baseUrl: 'https://relay.example/volcengine/v3', label: 'Relay',
    })

    const result = await subject.service.verify(actor, created.id)

    // Every place a relay might list models was asked before settling on the note.
    expect(subject.requests.map((request) => request.url)).toEqual(['https://relay.example/v1/models', 'https://relay.example/volcengine/v3/models', 'https://relay.example/models'])
    expect(result.credential).toMatchObject({ verificationStatus: 'unverified', lastErrorCode: 'AI_PROVIDER_MODELS_UNLISTED' })

    await subject.service.reportSuccess((await subject.credentials.findById(actor.accountId, created.id))!.currentVersionId)
    const [after] = (await subject.service.overview(actor)).items
    expect(after).toMatchObject({ verificationStatus: 'verified' })
    expect(after).not.toHaveProperty('lastErrorCode')
  })

  describe('a video gateway without a model list', () => {
    // As 蘑菇云's Seedance gateway answers: JSON 404 at every path it does not route, a JSON
    // "task not found" for a task lookup with a key, and 401 for the same lookup without one.
    const GATEWAY = 'https://gateway.example/api/v3'
    const TASK = `${GATEWAY}/contents/generations/tasks/mina-connection-test`
    const json = (status: number, body: unknown): SafeCredentialResponse => ({ status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(body)) })
    const gateway = (answer: { keyed?: SafeCredentialResponse; anonymous?: SafeCredentialResponse } = {}, task = TASK): CredentialHttpTransport['request'] => (input) => Promise.resolve(input.url !== task
      ? json(404, { error: { code: 'NotFound', message: 'Endpoint not found' } })
      : input.headers?.authorization
        ? answer.keyed ?? json(404, { error: { code: 'UpstreamError', message: 'task not found' } })
        : answer.anonymous ?? json(401, { error: { code: 'AuthenticationError', message: 'A Bearer key is required' } }))
    const relayVideo = { activate: false, apiKey: 'relay-key-test-value', capability: 'video' as const, provider: 'volcengine' as const, allowedModels: [], modelAliases: {}, upstream: 'custom' as const, baseUrl: GATEWAY, label: 'Relay' }

    test('is verified by looking up a task that cannot exist, with and without the key, and nothing else', async () => {
      const subject = createSubject(gateway())
      const created = await subject.service.create(actor, relayVideo)

      const result = await subject.service.verify(actor, created.id)

      expect(subject.requests.map((request) => [request.method ?? 'GET', request.url, Boolean(request.headers?.authorization)])).toEqual([
        ['GET', 'https://gateway.example/v1/models', true],
        ['GET', `${GATEWAY}/models`, true],
        ['GET', 'https://gateway.example/models', true],
        ['GET', TASK, true],
        ['GET', TASK, false],
      ])
      expect(result.credential).toMatchObject({ verificationStatus: 'verified' })
      expect(result.credential).not.toHaveProperty('lastErrorCode')
    })

    test('a 蘑菇云 video connection is checked the same way, on its own video task API', async () => {
      // 蘑菇云 answers a task that is not the key's with `task_not_found`, and a lookup without a key with 401.
      const task = 'https://gateway.example/v1/videos/generations/mina-connection-test'
      const subject = createSubject(gateway({ keyed: json(404, { error: { type: 'task_not_found', message: 'task not found' } }) }, task))
      const created = await subject.service.create(actor, {
        activate: false, apiKey: 'mogu-key-test-value', capability: 'video', provider: 'volcengine', upstream: 'mogu',
        allowedModels: [], modelAliases: {}, label: '蘑菇云', siteUrls: { video: 'https://gateway.example/v1' },
      })

      const result = await subject.service.verify(actor, created.id)

      expect(subject.requests.filter((request) => request.url === task)).toHaveLength(2)
      expect(result.credential).toMatchObject({ verificationStatus: 'verified' })
    })

    test('a key the task lookup rejects fails, though the paths it does not route never asked', async () => {
      const subject = createSubject(gateway({ keyed: json(401, { error: { code: 'AuthenticationError' } }) }))
      const created = await subject.service.create(actor, relayVideo)

      const result = await subject.service.verify(actor, created.id)

      expect(subject.requests.at(-1)).toMatchObject({ url: TASK })
      expect(result.credential).toMatchObject({ verificationStatus: 'invalid', lastErrorCode: 'AI_PROVIDER_AUTH_FAILED' })
    })

    test('a lookup that needs no key, or answers like an unrouted path, proves nothing and stays a note', async () => {
      for (const answer of [
        { anonymous: json(404, { error: { code: 'UpstreamError', message: 'task not found' } }) },
        { keyed: json(404, { error: { code: 'NotFound', message: 'Endpoint not found' } }) },
      ]) {
        const subject = createSubject(gateway(answer))
        const created = await subject.service.create(actor, relayVideo)

        const result = await subject.service.verify(actor, created.id)

        expect(result.credential).toMatchObject({ verificationStatus: 'unverified', lastErrorCode: 'AI_PROVIDER_MODELS_UNLISTED' })
      }
    })
  })

  test('verification distinguishes a timeout without leaking the transport exception', async () => {
    const subject = createSubject(Object.assign(new Error('internal url and secret details'), { code: 'AI_PROVIDER_TIMEOUT' }))
    const created = await subject.service.create(actor, { activate: false, apiKey: 'google-key-test-value', capability: 'image', provider: 'google', allowedModels: [], label: 'Test provider' })
    const result = await subject.service.verify(actor, created.id)
    expect(result.credential.lastErrorCode).toBe('AI_PROVIDER_TIMEOUT')
    expect(JSON.stringify(result)).not.toContain('internal url')
  })

  test('a media credential verifies against its own relay, asking the domain\'s /v1/models first and moving on until one answers', async () => {
    const subject = createSubject((input) => Promise.resolve(input.url === 'https://relay.example/api/v3/models'
      ? { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ data: [{ id: 'doubao-seedream-4-5-251128' }] })) }
      : { status: 412, headers: {}, body: Buffer.from('<html>not served here</html>') }))
    const created = await subject.service.create(actor, {
      activate: false, apiKey: 'relay-key-test-value', capability: 'image', provider: 'volcengine',
      allowedModels: [], modelAliases: {}, upstream: 'custom', baseUrl: 'https://relay.example/api/v3', label: 'Relay',
    })

    const result = await subject.service.verify(actor, created.id)

    expect(subject.validatedEndpoints).toEqual(['https://relay.example/api/v3'])
    expect(subject.requests.map((request) => request.url)).toEqual([
      'https://relay.example/v1/models',
      'https://relay.example/api/v3/models',
    ])
    expect(result.credential.verificationStatus).toBe('verified')
    expect(result.discoveredModels).toEqual(['doubao-seedream-4-5-251128'])
  })

  test('a relay with paths of its own checks only its address and keeps the paths of the connection use', async () => {
    const subject = createSubject()
    const created = await subject.service.create(actor, {
      activate: false, apiKey: 'relay-key-test-value', capability: 'video', provider: 'volcengine',
      allowedModels: [], modelAliases: { 'doubao-seedance-2-0-260128': 'seedance-2.0' }, label: 'Relay',
      upstream: 'custom', baseUrl: 'https://relay.example/volcengine/v3',
      endpoints: {
        videoCreate: '/v1/videos/generations',
        videoQuery: '/v1/videos/generations/{id}',
        // An image path on a video connection is never used, so it is not kept.
        imageGeneration: '/images',
      },
    })

    // A path cannot leave the relay's host, so the address is the only thing to check.
    expect(subject.validatedEndpoints).toEqual(['https://relay.example/volcengine/v3'])
    expect(created.providerConfig).toMatchObject({ endpoints: { videoCreate: '/v1/videos/generations', videoQuery: '/v1/videos/generations/{id}' } })
    expect(created.providerConfig).not.toHaveProperty('endpoints.imageGeneration')
  })

  test('a 蘑菇云 key needs no address, is tested only where its models are served, and has a changed address checked', async () => {
    const subject = createSubject({ status: 200, headers: {}, body: Buffer.from(JSON.stringify({ data: [{ id: 'doubao-seedream-5-0-lite-260128' }] })) })
    const image = await subject.service.create(actor, {
      activate: false, apiKey: 'mogu-key-test-value', capability: 'image', provider: 'volcengine', upstream: 'mogu',
      allowedModels: [], modelAliases: {}, label: '蘑菇云',
    })
    expect(image.providerConfig).toMatchObject({ upstream: 'mogu' })
    expect(image.providerConfig).not.toHaveProperty('baseUrl')
    await subject.service.verify(actor, image.id)
    // An image key is tested on the image site, not on the video gateway.
    expect(subject.requests.every((request) => new URL(request.url).host === '751855.wengaocloud.com')).toBe(true)
    expect(subject.validatedEndpoints).toEqual([])

    await subject.service.create(actor, {
      activate: false, apiKey: 'mogu-key-test-value', capability: 'video', provider: 'volcengine', upstream: 'mogu',
      allowedModels: [], modelAliases: {}, label: '蘑菇云视频', siteUrls: { video: 'https://gateway.example/api/v3' },
    })
    expect(subject.validatedEndpoints).toEqual(['https://gateway.example/api/v3'])
  })

  test('custom paths without a relay address are refused', async () => {
    const subject = createSubject()

    await expect(subject.service.create(actor, {
      activate: false, apiKey: 'relay-key-test-value', capability: 'image', provider: 'openai',
      allowedModels: [], modelAliases: {}, label: 'Official', endpoints: { imageEdit: '/v1/images/edits' },
    })).rejects.toThrow('Only a relay can use custom request paths')
  })

  test('a relay that rejects the key fails verification without probing further', async () => {
    const subject = createSubject({ status: 401, headers: {}, body: Buffer.from('Request denied by Key Auth check.') })
    const created = await subject.service.create(actor, {
      activate: false, apiKey: 'relay-key-test-value', capability: 'video', provider: 'volcengine',
      allowedModels: [], modelAliases: {}, upstream: 'custom', baseUrl: 'https://relay.example/api/v3', label: 'Relay',
    })

    const result = await subject.service.verify(actor, created.id)

    expect(subject.requests.map((request) => request.url)).toEqual(['https://relay.example/v1/models'])
    expect(result.credential.lastErrorCode).toBe('AI_PROVIDER_AUTH_FAILED')
    expect(result.credential.verificationStatus).toBe('invalid')
  })

  test('a media credential without a relay still verifies against the official API', async () => {
    const subject = createSubject()
    const created = await subject.service.create(actor, { activate: false, apiKey: 'google-key-test-value', capability: 'image', provider: 'google', allowedModels: [], label: 'Official' })

    await subject.service.verify(actor, created.id)

    expect(subject.validatedEndpoints).toEqual([])
    expect(subject.requests.map((request) => request.url)).toEqual(['https://generativelanguage.googleapis.com/v1beta/models'])
  })

  test('an OpenAI image credential lists models with a bearer key, officially or through its relay', async () => {
    const subject = createSubject({ status: 200, headers: {}, body: Buffer.from(JSON.stringify({ data: [{ id: 'gpt-image-2.5-flare' }, { id: 'gpt-5' }] })) })
    const official = await subject.service.create(actor, {
      activate: false, apiKey: 'sk-test-value-0001', capability: 'image', provider: 'openai',
      allowedModels: [], modelAliases: {}, label: 'OpenAI',
    })
    const relay = await subject.service.create(actor, {
      activate: false, apiKey: 'sk-test-value-0002', capability: 'image', provider: 'openai',
      allowedModels: ['gpt-image-2.5-flare'], modelAliases: { 'gpt-image-2.5-flare': 'relay-flare' }, upstream: 'custom', baseUrl: 'https://relay.example/v1', label: 'Relay',
    })

    const result = await subject.service.verify(actor, official.id)
    await subject.service.verify(actor, relay.id)

    expect(subject.requests.map((request) => [request.url, request.headers?.authorization])).toEqual([
      ['https://api.openai.com/v1/models', 'Bearer sk-test-value-0001'],
      ['https://relay.example/v1/models', 'Bearer sk-test-value-0002'],
    ])
    expect(result.discoveredModels).toEqual(['gpt-image-2.5-flare', 'gpt-5'])
    expect(relay.providerConfig).toEqual({
      capability: 'image', provider: 'openai', upstream: 'custom', allowedModels: ['gpt-image-2.5-flare'],
      modelAliases: { 'gpt-image-2.5-flare': 'relay-flare' }, baseUrl: 'https://relay.example/v1',
    })
    expect(() => CreateAiCredentialSchema.parse({ provider: 'openai', capability: 'video', apiKey: 'sk-test-value-0003', label: 'x', modelAliases: {} })).toThrow()
  })

  test('changing models keeps the saved key, but sending it to another address needs it typed again', async () => {
    const subject = createSubject()
    const base = { capability: 'llm', provider: 'openai_compatible', baseUrl: 'https://gateway.example/v1', supportsStructuredOutputs: true } as const
    const created = await subject.service.create(actor, { ...base, activate: true, apiKey: 'llm-key-original', mainModel: 'writer', label: 'Writer' })
    await subject.service.update(actor, created.id, { newVersion: { ...base, baseUrl: 'https://gateway.example/v1/', mainModel: 'glm-5.2', chatModel: 'gemini-3.7-flash' } })
    const active = await subject.resolver.resolveActive({ accountId: actor.accountId, capability: 'llm', provider: 'openai_compatible' })
    const member = active.source === 'user' ? active.members[0]!.open() : undefined
    expect(member?.apiKey).toBe('llm-key-original')
    expect(member?.providerConfig).toMatchObject({ mainModel: 'glm-5.2', chatModel: 'gemini-3.7-flash' })
    await expect(subject.service.update(actor, created.id, { newVersion: { ...base, baseUrl: 'https://elsewhere.example/v1', mainModel: 'glm-5.2' } }))
      .rejects.toMatchObject({ code: 'AI_CREDENTIAL_KEY_REQUIRED' })
    // A media connection too: its models change freely, its relay address does not.
    const image = await subject.service.create(actor, { activate: false, apiKey: 'relay-key-original', capability: 'image', provider: 'volcengine', upstream: 'custom',
      baseUrl: 'https://relay.example/api/v3', allowedModels: [], modelAliases: {}, label: 'Relay' })
    await subject.service.update(actor, image.id, { newVersion: { capability: 'image', provider: 'volcengine', upstream: 'custom', baseUrl: 'https://relay.example/api/v3',
      allowedModels: ['doubao-seedream-5-0-260128'], modelAliases: {} } })
    await expect(subject.service.update(actor, image.id, { newVersion: { capability: 'image', provider: 'volcengine', upstream: 'custom', baseUrl: 'https://relay.example/api/v3',
      allowedModels: [], modelAliases: {}, endpoints: { imageGeneration: '/other/images' } } })).rejects.toMatchObject({ code: 'AI_CREDENTIAL_KEY_REQUIRED' })
  })

  test.each([false, true])('LLM verification checks authentication without models or generation (legacy models: %s)', async legacyModels => {
    const subject = createSubject(async input => input.headers?.authorization
      ? { status: 400, headers: {}, body: Buffer.from('{"error":{"code":"MissingParameter","message":"Missing model parameter"}}') }
      : { status: 401, headers: {}, body: Buffer.from('{"error":{"code":"AuthenticationError"}}') })
    const created = await subject.service.create(actor, { activate: false, apiKey: 'test-llm-key', capability: 'llm', provider: 'openai_compatible',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3/', supportsStructuredOutputs: false, label: 'Writer',
      ...(legacyModels ? { mainModel: 'missing-model', chatModel: 'unpaid-model' } : {}) })
    await subject.service.reportAuthFailure(subject.credentials.credentials.get(created.id)!.currentVersionId, 'AI_PROVIDER_AUTH_FAILED')
    const result = await subject.service.verify(actor, created.id)
    expect(result.credential.verificationStatus).toBe('verified')
    expect(result.credential.lastErrorCode).toBeUndefined()
    expect(result.discoveredModels).toEqual([])
    expect(subject.requests).toHaveLength(2)
    for (const request of subject.requests) {
      expect(request).toMatchObject({ method: 'POST', url: 'https://ark.cn-beijing.volces.com/api/plan/v3/chat/completions', body: '{}' })
    }
    expect(subject.requests[0]!.headers?.authorization).toBe('Bearer test-llm-key')
    expect(subject.requests[1]!.headers).not.toHaveProperty('authorization')
    expect(subject.credentials.audits.at(-1)).toMatchObject({ outcome: 'succeeded' })
    expect(JSON.stringify(subject.credentials.audits)).not.toContain('test-llm-key')
  })

  test('LLM validation before authentication remains a notice and does not lock the connection', async () => {
    const subject = createSubject({ status: 400, headers: {}, body: Buffer.from('{"error":{"message":"model is required"}}') })
    const created = await subject.service.create(actor, { activate: true, apiKey: 'test-llm-key', capability: 'llm', provider: 'openai_compatible',
      baseUrl: 'https://gateway.example/v1', supportsStructuredOutputs: true, label: 'Writer' })
    const result = await subject.service.verify(actor, created.id)
    expect(result.credential).toMatchObject({ verificationStatus: 'unverified', lastErrorCode: 'AI_PROVIDER_AUTH_UNVERIFIED' })
    expect(subject.requests).toHaveLength(3)
    expect(await subject.resolver.resolveActive({ accountId: actor.accountId, capability: 'llm', provider: 'openai_compatible' })).toMatchObject({ source: 'user' })
    expect(subject.credentials.audits.at(-1)).toMatchObject({ outcome: 'failed', metadata: { errorCode: 'AI_PROVIDER_AUTH_UNVERIFIED' } })
  })

  test('the observed 蘑菇云 empty-model error verifies the key without needing credit or a model', async () => {
    const subject = createSubject(async input => input.headers?.authorization
      ? { status: 400, headers: {}, body: Buffer.from('{"error":{"type":"invalid_model","message":"model name is empty"}}') }
      : { status: 401, headers: {}, body: Buffer.from('{"error":{"type":"authentication_error","message":"missing or invalid Authorization header"}}') })
    const [created] = await subject.service.createBundle(actor, { upstream: 'mogu', label: '蘑菇云', apiKey: 'mogu-shared-key', uses: ['llm'] })
    const result = await subject.service.verify(actor, created!.id)
    expect(result.credential).toMatchObject({ verificationStatus: 'verified' })
    expect(result.credential.lastErrorCode).toBeUndefined()
    expect(subject.requests.map(request => [request.method, request.url, request.body])).toEqual([
      ['POST', 'https://751855.wengaocloud.com/v1/chat/completions', '{}'],
      ['POST', 'https://751855.wengaocloud.com/v1/chat/completions', '{}'],
    ])
    expect(subject.credentials.audits.at(-1)).toMatchObject({ outcome: 'succeeded' })
  })

  test('an unrecognized empty-request format verifies through a protected model list and clears the old error', async () => {
    const subject = createSubject(async input => {
      if (input.method === 'POST') return { status: 400, headers: {}, body: Buffer.from('{"error":{"type":"gateway_validation","message":"Invalid empty body"}}') }
      return input.headers?.authorization
        ? { status: 200, headers: {}, body: Buffer.from('{"data":[{"id":"writer"}]}') }
        : { status: 401, headers: {}, body: new Uint8Array() }
    })
    const [created] = await subject.service.createBundle(actor, { upstream: 'mogu', label: '蘑菇云', apiKey: 'mogu-shared-key', uses: ['llm'] })
    const versionId = subject.credentials.credentials.get(created!.id)!.currentVersionId
    await subject.service.reportFailure(versionId, 'AI_PROVIDER_REQUEST_REJECTED')
    const result = await subject.service.verify(actor, created!.id)
    expect(result.credential).toMatchObject({ verificationStatus: 'verified' })
    expect(result.credential.lastErrorCode).toBeUndefined()
    expect(result.discoveredModels).toEqual([])
    expect(subject.requests.map(request => request.url)).toEqual([
      'https://751855.wengaocloud.com/v1/chat/completions', 'https://751855.wengaocloud.com/v1/models', 'https://751855.wengaocloud.com/v1/models',
    ])
    expect(subject.requests[0]!.body).toBe('{}')
    expect(subject.requests[1]).not.toHaveProperty('body')
    expect(subject.requests[2]!.headers).not.toHaveProperty('authorization')
    expect(JSON.stringify(subject.credentials.audits)).not.toContain('mogu-shared-key')
  })

  test.each([false, true])('a model-restricted LLM test clears old failures and verifies the key (previously verified: %s)', async previouslyVerified => {
    let modelRefusal = false
    const subject = createSubject(async input => {
      if (input.method === 'POST') return { status: 403, headers: {}, body: Buffer.from(JSON.stringify({ error: {
        type: 'new_api_error', message: modelRefusal ? '该令牌无权访问模型  (request id: example)' : 'Account access denied',
      } })) }
      return input.headers?.authorization
        ? { status: 200, headers: {}, body: Buffer.from('{"data":[{"id":"writer"}]}') }
        : { status: 401, headers: {}, body: Buffer.from('{"error":{"message":"Invalid token"}}') }
    })
    const created = await subject.service.create(actor, { activate: true, apiKey: 'restricted-secret-key', capability: 'llm', provider: 'openai_compatible', baseUrl: 'https://gateway.example/v1', allowedModels: ['writer'], supportsStructuredOutputs: true, label: 'Restricted writer' })
    if (previouslyVerified) await subject.service.reportSuccess(subject.credentials.credentials.get(created.id)!.currentVersionId)
    expect((await subject.service.verify(actor, created.id)).credential.lastErrorCode).toBe('AI_PROVIDER_PERMISSION_DENIED')
    modelRefusal = true
    const result = await subject.service.verify(actor, created.id)
    expect(result.credential.verificationStatus).toBe('verified')
    expect(result.credential.lastErrorCode).toBeUndefined()
    expect(subject.credentials.audits.at(-1)).toMatchObject({ action: 'credential.verify', outcome: 'succeeded', metadata: { errorCode: null } })
    expect(await subject.resolver.resolveActive({ accountId: actor.accountId, capability: 'llm', model: 'writer' }))
      .toMatchObject({ source: 'user', billingMode: 'byok', members: [{ credentialId: created.id }] })
    expect(JSON.stringify([result, subject.credentials.audits])).not.toContain('restricted-secret-key')
  })

  test.each([
    ['models', false], ['models', true], ['models_auth', false], ['models_auth', true],
  ] as const)('a %s timeout preserves credential usability and stores safe diagnostics (verified: %s)', async (phase, previouslyVerified) => {
    let failing = true
    const subject = createSubject(async input => {
      if (input.method === 'POST') return { status: 403, headers: {}, body: Buffer.from('{"error":{"message":"该令牌无权访问模型 "}}') }
      if (failing && (phase === 'models' || !input.headers?.authorization)) {
        throw Object.assign(new Error('diagnostic-secret upstream-private-body'), { code: 'ETIMEDOUT' })
      }
      return input.headers?.authorization
        ? { status: 200, headers: {}, body: Buffer.from('{"data":[]}') }
        : { status: 401, headers: {}, body: Buffer.from('{}') }
    })
    const created = await subject.service.create(actor, { activate: true, apiKey: 'diagnostic-secret', capability: 'llm', provider: 'openai_compatible', baseUrl: 'https://gateway.example/v1', allowedModels: ['writer'], supportsStructuredOutputs: true, label: 'Writer' })
    if (previouslyVerified) await subject.service.reportSuccess(subject.credentials.credentials.get(created.id)!.currentVersionId)
    const errorCode = phase === 'models' ? 'AI_PROVIDER_MODELS_TIMEOUT' : 'AI_PROVIDER_MODELS_AUTH_TIMEOUT'
    const result = await subject.service.verify(actor, created.id)
    expect(result.credential).toMatchObject({ verificationStatus: previouslyVerified ? 'verified' : 'unverified', lastErrorCode: errorCode })
    const audit = subject.credentials.audits.at(-1)!
    expect(audit).toMatchObject({ outcome: 'failed', metadata: { errorCode, probe: { failureStage: phase } } })
    const probe = audit.metadata.probe as { attempts: { stage: string; errorCode?: string }[]; latencyMs: number }
    expect(probe.latencyMs).toBeGreaterThanOrEqual(0)
    expect(probe.attempts.filter(attempt => attempt.stage === phase)).toEqual([
      expect.objectContaining({ errorCode: 'AI_PROVIDER_TIMEOUT' }), expect.objectContaining({ errorCode: 'AI_PROVIDER_TIMEOUT' }),
    ])
    expect(JSON.stringify(audit)).not.toMatch(/diagnostic-secret|upstream-private-body|https:/)
    failing = false
    const recovered = await subject.service.verify(actor, created.id)
    expect(recovered.credential.verificationStatus).toBe('verified')
    expect(recovered.credential.lastErrorCode).toBeUndefined()
    expect(subject.credentials.audits.at(-1)).toMatchObject({ outcome: 'succeeded', metadata: { errorCode: null } })
  })

  test.each([
    [404, '{}', 'AI_PROVIDER_CHAT_NOT_FOUND'],
    [200, '{"data":[{"id":"writer"}]}', 'AI_PROVIDER_INVALID_CHAT_RESPONSE'],
    [200, '{"choices":[]}', 'AI_PROVIDER_INVALID_CHAT_RESPONSE'],
    [200, '<html>upstream-private-data</html>', 'AI_PROVIDER_INVALID_CHAT_RESPONSE'],
    [401, '{"error":"upstream-private-data"}', 'AI_PROVIDER_AUTH_FAILED'],
  ])('LLM verification rejects non-completions and classifies errors (%s)', async (status, body, code) => {
    const subject = createSubject({ status: Number(status), headers: {}, body: Buffer.from(String(body)) })
    const created = await subject.service.create(actor, { activate: false, apiKey: 'test-llm-key', capability: 'llm', provider: 'openai_compatible', baseUrl: 'https://gateway.example/v1', mainModel: 'writer', supportsStructuredOutputs: true, label: 'Writer' })
    const result = await subject.service.verify(actor, created.id)
    expect(result.credential.lastErrorCode).toBe(code)
    expect(result.credential.verificationStatus).not.toBe('verified')
    expect(subject.requests).toHaveLength(1)
    expect(JSON.stringify(result)).not.toContain('upstream-private-data')
    expect(subject.credentials.audits.at(-1)).toMatchObject({ outcome: 'failed' })
  })

  test('a relay web site at the address is reported as a wrong address, and a failure in use never retires the key', async () => {
    const subject = createSubject({ status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' }, body: Buffer.from('<!doctype html><html>upstream-private-data</html>') })
    const created = await subject.service.create(actor, { activate: false, apiKey: 'test-llm-key', capability: 'llm', provider: 'openai_compatible', baseUrl: 'https://gateway.example/V1', mainModel: 'writer', supportsStructuredOutputs: true, label: 'Writer' })
    const result = await subject.service.verify(actor, created.id)
    expect(result.credential.lastErrorCode).toBe('AI_PROVIDER_ENDPOINT_INVALID')
    expect(JSON.stringify(result)).not.toContain('upstream-private-data')

    // Seen during generation instead: shown on the connection, cleared by the next real answer.
    const versionId = subject.credentials.credentials.get(created.id)!.currentVersionId
    await subject.service.reportSuccess(versionId)
    await subject.service.reportFailure(versionId, 'AI_PROVIDER_ENDPOINT_INVALID')
    let version = subject.credentials.versions.get(versionId)!
    expect([version.verificationStatus, version.lastErrorCode]).toEqual(['verified', 'AI_PROVIDER_ENDPOINT_INVALID'])
    await subject.service.reportSuccess(versionId)
    version = subject.credentials.versions.get(versionId)!
    expect(version.lastErrorCode).toBeUndefined()
  })

  test('reserves verification attempts before provider calls and enforces the window limit', async () => {
    const subject = createSubject()
    const created = await subject.service.create(actor, {
      activate: false,
      apiKey: 'google-key-rate-limit',
      capability: 'image',
      provider: 'google',
      allowedModels: [],
      label: 'Rate limited key',
    })

    await Promise.all(Array.from({ length: 5 }, () => subject.service.verify(actor, created.id)))
    await expect(subject.service.verify(actor, created.id))
      .rejects.toMatchObject({ code: 'AI_CREDENTIAL_VERIFY_RATE_LIMITED' })
    expect(subject.requests).toHaveLength(5)
    expect(subject.credentials.audits.filter((audit) => audit.action === 'credential.verify'))
      .toHaveLength(5)
  })

  test('reports system capability failures as system bindings when the kill switch is off', async () => {
    const subject = createSubject()
    subject.platformRepository.settings = {
      systemCredentialsEnabled: false,
      revision: 1,
      updatedAt: new Date().toISOString(),
    }

    expect((await subject.resolver.describe(actor.accountId)).image).toMatchObject({
      source: 'system',
      billingMode: 'platform_credit',
      usable: false,
      errorCode: 'AI_SYSTEM_CREDENTIALS_DISABLED',
    })
  })

  test('disables new BYOK resolution while retaining pinned-version drain compatibility', async () => {
    const subject = createSubject()
    const created = await subject.service.create(actor, {
      activate: true,
      apiKey: 'google-key-for-drain',
      capability: 'image',
      provider: 'google',
      allowedModels: [],
      label: 'Drain key',
    })
    const pinnedVersionId = subject.credentials.credentials.get(created.id)!.currentVersionId
    const disabledPlatform = new PlatformSettingsService(
      subject.platformRepository,
      { byokEnabled: false, systemCredentialsEnabled: true },
    )
    const disabledResolver = new AccountAiCredentialResolver(
      subject.credentials,
      new AesGcmSecretBox(keyring),
      disabledPlatform,
    )

    await expect(disabledResolver.resolveActive({
      accountId: actor.accountId,
      capability: 'image',
      provider: 'google',
    })).resolves.toMatchObject({ source: 'system', billingMode: 'platform_credit' })
    await expect(disabledResolver.resolvePinned({
      accountId: actor.accountId,
      capability: 'image',
      expectedProvider: 'google',
      credentialVersionId: pinnedVersionId,
    })).resolves.toMatchObject({
      source: 'user',
      billingMode: 'byok',
      apiKey: 'google-key-for-drain',
    })
  })

  describe('蘑菇云 bundles', () => {
    const models = { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ data: [{ id: 'gpt-5-mini' }, { id: 'deepseek-v3' }] })) }
    const create = (subject: ReturnType<typeof createSubject>, extra: Record<string, unknown> = {}) => subject.service.createBundle(actor, {
      upstream: 'mogu', label: '蘑菇云', apiKey: 'mogu-shared-key', uses: ['image', 'video', 'llm'], llm: { mainModel: 'deepseek-v3' }, ...extra,
    })

    test('one key opens a connection per use and family, named, aliased and switched on together', async () => {
      const subject = createSubject(models)
      const items = await create(subject)
      expect(items.map((item) => [item.provider, item.capability])).toEqual([
        ['volcengine', 'image'], ['openai', 'image'], ['volcengine', 'video'], ['openai_compatible', 'llm'],
      ])
      expect(new Set(items.map((item) => item.bundleId)).size).toBe(1)
      expect(items.every((item) => item.label === '蘑菇云' && item.keyPreview === '…-key')).toBe(true)
    expect(items[0]!.providerConfig).toMatchObject({ upstream: 'mogu', modelAliases: {} })
    expect(items[1]!.providerConfig).toMatchObject({ upstream: 'mogu', modelAliases: {
      'gpt-image-2.5-flare': 'gpt-image-2.5-flare-economy',
      'gpt-image-2.5-sunburst': 'gpt-image-2.5-sunburst-economy',
    } })
      // Legacy input remains readable, but creating a connection injects no other defaults.
      expect(items[3]!.providerConfig).toMatchObject({ upstream: 'mogu', baseUrl: 'https://751855.wengaocloud.com/v1', mainModel: 'deepseek-v3' })
      expect((await subject.credentials.listSettings(actor.accountId)).map((setting) => [setting.capability, setting.source]).sort())
        .toEqual([['image', 'user'], ['llm', 'user'], ['video', 'user']])
      // The relay's own addresses are ours: nothing typed, nothing to check.
      expect(subject.validatedEndpoints).toEqual([])
    })

    test('a new bundle needs no language model defaults or model list to verify its connection', async () => {
      const subject = createSubject(async input => input.headers?.authorization
        ? { status: 400, headers: {}, body: Buffer.from('{"error":{"code":"MissingParameter"}}') }
        : { status: 401, headers: {}, body: new Uint8Array() })
      const items = await subject.service.createBundle(actor, { upstream: 'mogu', label: '蘑菇云', apiKey: 'mogu-shared-key', uses: ['llm'] })
      const llm = items.find(item => item.capability === 'llm')!
      expect(llm.providerConfig).not.toHaveProperty('mainModel')
      expect(llm.providerConfig).not.toHaveProperty('chatModel')
      expect((await subject.service.verify(actor, llm.id)).credential.verificationStatus).toBe('verified')
      expect(subject.requests.map(request => [request.method, request.body])).toEqual([['POST', '{}'], ['POST', '{}']])
    })

    test('one key serves every use without storing language model defaults', async () => {
      const subject = createSubject(models)
      const items = await create(subject, { llm: undefined })
      expect(items.every(item => item.keyPreview === '…-key')).toBe(true)
      const llm = items.find(item => item.capability === 'llm')!.providerConfig
      for (const role of ['mainModel', 'chatModel', 'fastModel', 'judgeModel']) expect(llm).not.toHaveProperty(role)
      await expect(subject.service.createBundle(actor, { upstream: 'mogu', uses: ['image'] } as never)).rejects.toThrow()
    })

    test('changes reuse the saved key on the relay’s own addresses, need it again for a typed one, and archive a use left out', async () => {
      const subject = createSubject(models)
      const items = await create(subject)
      const bundleId = items[0]!.bundleId!
      const llmBefore = items[3]!
      const changed = await subject.service.updateBundle(actor, bundleId, { llm: { mainModel: 'gpt-5-mini' } })
      const llmAfter = changed.find((item) => item.capability === 'llm')!
      expect(llmAfter.providerConfig).toMatchObject({ mainModel: 'gpt-5-mini' })
      expect(llmAfter.keyPreview).toBe(llmBefore.keyPreview)
      // Untouched members keep their version.
      expect(changed.find((item) => item.provider === 'volcengine' && item.capability === 'image')!.updatedAt).toBe(items[0]!.updatedAt)

      await expect(subject.service.updateBundle(actor, bundleId, { siteUrls: { video: 'https://gateway.example/api/v3' } }))
        .rejects.toMatchObject({ code: 'AI_CREDENTIAL_KEY_REQUIRED' })
      const moved = await subject.service.updateBundle(actor, bundleId, { siteUrls: { video: 'https://gateway.example/api/v3' }, apiKey: 'mogu-shared-new' })
      expect(moved.find((item) => item.capability === 'video')).toMatchObject({ keyPreview: '…-new', providerConfig: { siteUrls: { video: 'https://gateway.example/api/v3' } } })
      // The bundle keeps one key: a new one replaces it everywhere.
      expect(moved.filter((item) => item.state === 'active').every((item) => item.keyPreview === '…-new')).toBe(true)
      expect(subject.validatedEndpoints).toContain('https://gateway.example/api/v3')

      const narrowed = await subject.service.updateBundle(actor, bundleId, { uses: ['image', 'video'] })
      expect(narrowed.find((item) => item.capability === 'llm')?.state).toBe('retired')
      const widened = await subject.service.updateBundle(actor, bundleId, { uses: ['image', 'video', 'llm'], llm: { mainModel: 'deepseek-v3' } })
      expect(widened.filter((item) => item.capability === 'llm' && item.state === 'active')).toHaveLength(1)
    })

    test('lists the relay’s language models with a typed key or the bundle’s saved one', async () => {
      const subject = createSubject(models)
      expect(await subject.service.discoverModels(actor, { upstream: 'mogu', apiKey: 'mogu-typed-key' })).toEqual({ models: ['deepseek-v3', 'gpt-5-mini'] })
      expect(subject.requests.at(-1)).toMatchObject({ url: 'https://751855.wengaocloud.com/v1/models', headers: { authorization: 'Bearer mogu-typed-key' } })
      const items = await create(subject)
      await subject.service.discoverModels(actor, { upstream: 'mogu', bundleId: items[0]!.bundleId! })
      expect(subject.requests.at(-1)).toMatchObject({ headers: { authorization: 'Bearer mogu-shared-key' } })
      // A saved key never goes to an address someone typed.
      await expect(subject.service.discoverModels(actor, { upstream: 'mogu', bundleId: items[0]!.bundleId!, baseUrl: 'https://elsewhere.example/v1' }))
        .rejects.toMatchObject({ code: 'AI_CREDENTIAL_KEY_REQUIRED' })
    })
  })
})
