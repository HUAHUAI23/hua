import { describe, expect, test } from 'bun:test'

import { FakePlatformSettingsRepository } from '../../test/doubles'
import type { AuthActor } from '../accounts/auth-context'
import { PlatformSettingsService } from './platform-settings.service'

const admin: AuthActor = { accountId: 'admin_account', role: 'admin', userId: 'admin_user' }
const user: AuthActor = { accountId: 'account_1', role: 'user', userId: 'user_1' }

describe('PlatformSettingsService', () => {
  test('uses revision compare-and-set and writes an audit event', async () => {
    const repository = new FakePlatformSettingsRepository()
    const service = new PlatformSettingsService(repository, {
      byokEnabled: true,
      systemCredentialsEnabled: true,
    })

    const updated = await service.update(admin, {
      systemCredentialsEnabled: false,
      expectedRevision: 0,
      force: false,
    })
    expect(updated.settings).toMatchObject({ systemCredentialsEnabled: false, revision: 1 })
    expect(repository.audits[0]).toMatchObject({
      action: 'platform.update',
      actorUserId: admin.userId,
      metadata: { force: false, revision: 1, systemCredentialsEnabled: false },
    })
    await expect(service.update(admin, {
      systemCredentialsEnabled: true,
      expectedRevision: 0,
      force: false,
    })).rejects.toMatchObject({ code: 'PLATFORM_SETTINGS_CONFLICT' })
  })

  test('requires admin and blocks non-forced shutdown when accounts are not BYOK-ready', async () => {
    const repository = new FakePlatformSettingsRepository()
    repository.readinessValue.missingByCapability.image = 1
    repository.readinessValue.activeSystemTaskCount = 2
    const service = new PlatformSettingsService(repository, {
      byokEnabled: true,
      systemCredentialsEnabled: true,
    })

    await expect(service.getReadiness(user)).rejects.toMatchObject({ code: 'ADMIN_REQUIRED' })
    await expect(service.update(admin, {
      systemCredentialsEnabled: false,
      expectedRevision: 0,
      force: false,
    })).rejects.toMatchObject({ code: 'PLATFORM_AI_NOT_READY' })
    expect((await service.update(admin, {
      systemCredentialsEnabled: false,
      expectedRevision: 0,
      force: true,
    })).settings.systemCredentialsEnabled).toBe(false)
  })

  test('honors the environment kill switch even when BYOK management is disabled', async () => {
    const service = new PlatformSettingsService(
      new FakePlatformSettingsRepository(),
      { byokEnabled: false, systemCredentialsEnabled: false },
    )

    expect(await service.getPublicSettings()).toMatchObject({
      byokEnabled: false,
      source: 'env',
      systemCredentialsEnabled: false,
      creditBillingEnabled: false,
    })
    await expect(service.assertOutboundAllowed()).rejects.toMatchObject({
      code: 'AI_SYSTEM_CREDENTIALS_DISABLED',
    })
  })

  test('keeps a persisted kill switch authoritative when BYOK management is disabled', async () => {
    const repository = new FakePlatformSettingsRepository()
    repository.settings = {
      systemCredentialsEnabled: false,
      revision: 4,
      updatedAt: new Date().toISOString(),
    }
    const service = new PlatformSettingsService(
      repository,
      { byokEnabled: false, systemCredentialsEnabled: true },
    )

    expect(await service.getPublicSettings()).toMatchObject({
      byokEnabled: false,
      source: 'database',
      revision: 4,
      systemCredentialsEnabled: false,
    })
    await expect(service.assertOutboundAllowed()).rejects.toMatchObject({
      code: 'AI_SYSTEM_CREDENTIALS_DISABLED',
    })
  })
})
