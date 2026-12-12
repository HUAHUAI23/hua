import { describe, expect, test } from 'bun:test'

import type { MinaDbClient } from '../../db/client'
import { RuntimeTuningService, runtimeTuningDefaults } from '../system-settings/runtime-tuning.service'
import type { StoredRuntimeTuning, StoredSettingRow } from '../system-settings/system-settings.repository'
import { GROWTH_SETTING_KEYS, GrowthSettingsService, defaultInvitePolicy } from './growth-settings.service'
import type { DrizzleInvitesRepository } from './invites.repository'
import { InvitesService } from './invites.service'
import type { QuotaRepository } from './quota.repository'
import { QuotaService } from './quota.service'

/** Any touch fails the test: with growth off nothing may reach storage. */
const untouchable = <T extends object>(): T => new Proxy({} as T, {
  get: (_, property) => { throw new Error(`Unexpected access to ${String(property)} while growth is off.`) },
})
const row = (key: string, config: unknown, revision = 1): StoredSettingRow => ({ key, config, revision, updatedAt: '2026-10-06T00:00:00.000Z' })

describe('growth master switch', () => {
  test('is off until a saved row turns it on, and quotas follow it', () => {
    const settings = new GrowthSettingsService(untouchable<MinaDbClient>())
    expect(settings.enabled()).toBe(false)
    expect(settings.quotaActive()).toBe(false)
    settings.applyRows([row('growth.enabled', { enabled: true })])
    expect(settings.enabled()).toBe(true)
    expect(settings.quotaActive()).toBe(true)
    settings.applyRows([row('growth.quota-enforcement', { enabled: false })])
    expect(settings.quotaActive()).toBe(false)
    // An older read arriving late never undoes a newer value.
    settings.applyRows([row('growth.enabled', { enabled: false }, 0)])
    expect(settings.enabled()).toBe(true)
  })

  test('rides on the runtime-tuning refresh: one statement, no query of its own', async () => {
    const settings = new GrowthSettingsService(untouchable<MinaDbClient>())
    const reads: Array<readonly string[] | 'runtime-only'> = []
    const runtime: StoredRuntimeTuning | undefined = undefined
    const tuning = new RuntimeTuningService({
      getRuntimeTuning: async () => { reads.push('runtime-only'); return runtime },
      getRuntimeTuningWith: async keys => { reads.push(keys); return { runtime, rows: [row('growth.enabled', { enabled: true })] } },
      saveRuntimeTuning: async () => true,
    }, runtimeTuningDefaults(), { companion: { keys: GROWTH_SETTING_KEYS, apply: rows => settings.applyRows(rows) } })
    await tuning.refresh()
    expect(reads).toEqual([GROWTH_SETTING_KEYS])
    expect(settings.enabled()).toBe(true)
  })

  test('a disabled quota service touches no storage on any path', async () => {
    const quota = new QuotaService(untouchable<QuotaRepository>(), () => false)
    expect(quota.enabled()).toBe(false)
    expect(await quota.consumeTask('account', 'video')).toBeUndefined()
    await quota.assertTokens('account')
    await quota.recordTokens('account', 5_000, 'call')
    await quota.refundTask('account', 'image', undefined)
  })

  test('with growth off an invite code is ignored and no invitation is read or written', async () => {
    const invites = new InvitesService(untouchable<DrizzleInvitesRepository>(), () => defaultInvitePolicy(), () => undefined, undefined, () => false)
    await invites.onRegistered({ accountId: 'account', userId: 'user', inviteCode: 'Ab3xK9pQ', phoneVerified: true })
    await invites.onPhoneVerified('user')
    await invites.settleStranded()
    expect(await invites.publicInvite('Ab3xK9pQ')).toEqual({ valid: false })
  })
})
