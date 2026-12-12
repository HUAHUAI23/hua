import { describe, expect, test } from 'bun:test'
import { AccountGenerationDefaultsViewSchema } from '@mina/contracts/modules/admin'
import { GenerationProfileResponseSchema, getDefaultGenerationProfile } from '@mina/contracts/modules/agent/generation-profile'
import { createTestApp } from '../../test/app'
import { FakeSystemSettingsRepository } from '../../test/doubles/system-settings/fake-system-settings.repository'

const path = '/api/admin/system-settings/account-generation-defaults'
async function scenario(repository = new FakeSystemSettingsRepository()) {
  const app = createTestApp({ accountGenerationDefaultsRepository: repository })
  const admin = await app.accountsService.register({ username: 'operator', email: 'operator@example.test', password: 'test-password-safe' })
  await app.adminUsersRepository.updateUserRole({ userId: admin.user.id, role: 'admin', updatedAt: new Date().toISOString() })
  const user = await app.accountsService.register({ username: 'regular', email: 'regular@example.test', password: 'test-password-safe' })
  const headers = { Authorization: `Bearer ${admin.session.token}`, 'Content-Type': 'application/json' }
  const userHeaders = { Authorization: `Bearer ${user.session.token}`, 'Content-Type': 'application/json' }
  const save = (config: unknown, expectedRevision = 0) => app.request(path, { method: 'PUT', headers, body: JSON.stringify({ config, expectedRevision }) })
  const resolve = async () => GenerationProfileResponseSchema.parse(await (await app.request('/api/agent/generation-profile', { headers: userHeaders })).json()).item
  return { app, headers, userHeaders, save, resolve, repository }
}

describe('platform account generation defaults', () => {
  test('requires administrator role for both reading and saving, and keeps built-in defaults until configured', async () => {
    const { app, headers, userHeaders, resolve } = await scenario()
    expect((await app.request(path)).status).toBe(401)
    expect((await app.request(path, { headers: userHeaders })).status).toBe(403)
    expect((await app.request(path, { method: 'PUT', headers: userHeaders, body: JSON.stringify({ expectedRevision: 0, config: { platformImageDefaults: null, platformVideoDefaults: null, imageDefaults: null, videoDefaults: null } }) })).status).toBe(403)
    const view = AccountGenerationDefaultsViewSchema.parse(await (await app.request(path, { headers })).json())
    expect(view.config).toEqual({ platformImageDefaults: null, platformVideoDefaults: null, imageDefaults: null, videoDefaults: null })
    expect(view.revision).toBe(0)
    expect(view.models.some(model => model.kind === 'image_generation')).toBe(true)
    expect(view.models.some(model => model.kind === 'video_generation')).toBe(true)
    expect(view.models.some(model => model.provider === 'dev')).toBe(false)
    expect(await resolve()).toEqual(getDefaultGenerationProfile())
  })

  test('persists validated defaults, refreshes unconfigured accounts, detects stale saves and restores each kind independently', async () => {
    const { save, resolve, repository } = await scenario()
    const builtin = getDefaultGenerationProfile()
    const imageDefaults = { ...builtin.imageDefaults, size: '2848x1600' }
    const videoDefaults = { ...builtin.videoDefaults, defaultDurationSeconds: 8, resolution: '1080p' }
    const response = await save({ platformImageDefaults: imageDefaults, platformVideoDefaults: videoDefaults, imageDefaults: null, videoDefaults: null })
    expect(response.status).toBe(200)
    const view = AccountGenerationDefaultsViewSchema.parse(await response.json())
    expect(view.revision).toBe(1)
    expect(view.config.platformImageDefaults?.params.size).toBe('2848x1600')
    expect(view.config.platformVideoDefaults?.params).toMatchObject({ durationSeconds: 8, resolution: '1080p' })
    expect((await resolve()).videoDefaults).toEqual(view.config.platformVideoDefaults!)
    expect((await save({ platformImageDefaults: imageDefaults, platformVideoDefaults: videoDefaults, imageDefaults: null, videoDefaults: null })).status).toBe(409)
    // A second app instance reads the persisted setting rather than local process state.
    const other = await scenario(repository)
    expect((await other.resolve()).imageDefaults).toEqual(view.config.platformImageDefaults!)
    expect((await save({ platformImageDefaults: null, platformVideoDefaults: videoDefaults, imageDefaults: null, videoDefaults: null }, 1)).status).toBe(200)
    expect((await resolve()).imageDefaults).toEqual(builtin.imageDefaults)
    expect((await resolve()).videoDefaults.defaultDurationSeconds).toBe(8)
    expect((await save({ platformImageDefaults: null, platformVideoDefaults: null, imageDefaults: null, videoDefaults: null }, 2)).status).toBe(200)
    expect(await resolve()).toEqual(builtin)
  })

  test('preserves explicit account preferences when platform defaults change', async () => {
    const { app, userHeaders, save, resolve } = await scenario()
    const builtin = getDefaultGenerationProfile()
    const accountVideo = { ...builtin.videoDefaults, defaultDurationSeconds: 6 }
    const saved = await app.request('/api/agent/generation-profile', { method: 'PUT', headers: userHeaders, body: JSON.stringify({ videoDefaults: accountVideo }) })
    expect(saved.status).toBe(200)
    const account = GenerationProfileResponseSchema.parse(await saved.json()).item
    expect((await save({ platformImageDefaults: null, platformVideoDefaults: { ...builtin.videoDefaults, defaultDurationSeconds: 10 }, imageDefaults: null, videoDefaults: null })).status).toBe(200)
    expect(await resolve()).toEqual(account)
  })

  test('rejects unknown models and invalid model parameters without changing stored configuration', async () => {
    const { save, repository } = await scenario()
    const builtin = getDefaultGenerationProfile()
    for (const imageDefaults of [
      { ...builtin.imageDefaults, model: 'unknown-model' },
      { ...builtin.imageDefaults, providerName: 'dev', model: 'dev-image' },
      { ...builtin.imageDefaults, size: 'invalid-size' },
    ]) expect((await save({ platformImageDefaults: imageDefaults, platformVideoDefaults: null, imageDefaults: null, videoDefaults: null })).status).toBe(422)
    expect((await save({ platformImageDefaults: null, platformVideoDefaults: { ...builtin.videoDefaults, resolution: 'invalid-resolution' }, imageDefaults: null, videoDefaults: null })).status).toBe(422)
    expect(repository.accountGenerationDefaults).toBeUndefined()
  })
})
