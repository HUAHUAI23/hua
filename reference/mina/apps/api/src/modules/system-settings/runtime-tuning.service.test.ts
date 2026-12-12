import { describe, expect, test } from 'bun:test'
import { apiEnv } from '../../config/env'
import { InMemoryRealtimeHub } from '../../lib/realtime/realtime-bridge'
import { FakeSystemSettingsRepository } from '../../test/doubles/system-settings/fake-system-settings.repository'
import type { AuthActor } from '../accounts/auth-context'
import { RuntimeTuningService, runtimeTuningDefaults } from './runtime-tuning.service'

const admin: AuthActor = { accountId: 'account_admin', role: 'admin', userId: 'user_admin' }
const member: AuthActor = { accountId: 'account_member', role: 'user', userId: 'user_member' }
const defaults = runtimeTuningDefaults({ ...apiEnv, chatMaxConcurrentRuns: 48, taskPollBatchSize: 5000, taskPollDefaultIntervalSeconds: 10, taskPollMaxIntervalSeconds: 5 })
const changed = (base = defaults) => ({ ...base, chat: { ...base.chat, maxConcurrentRuns: 12, agentRunsPerAccount: 5 }, tasks: { ...base.tasks, pollIntervalSeconds: 20, pollMaxIntervalSeconds: 90 } })

describe('RuntimeTuningService', () => {
  test('brings environment values inside the editable ranges', () => {
    expect(defaults.tasks.claimBatchSize).toBe(1000)
    // The longest wait can never undercut the interval, even from a mistyped environment.
    expect(defaults.tasks.pollMaxIntervalSeconds).toBe(10)
  })

  test('serves defaults, applies a save at once, and restores the defaults on reset', async () => {
    const service = new RuntimeTuningService(new FakeSystemSettingsRepository(), defaults)
    expect(service.current().chat.maxConcurrentRuns).toBe(48)
    await expect(service.view(member)).rejects.toMatchObject({ status: 403 })
    const initial = await service.view(admin)
    expect(initial).toMatchObject({ source: 'env', revision: 0, propagationSeconds: 15 })

    const saved = await service.save(admin, { expectedRevision: 0, config: changed() })
    expect(saved).toMatchObject({ source: 'database', revision: 1 })
    expect(service.current().chat.maxConcurrentRuns).toBe(12)
    expect(service.current().chat.agentRunsPerAccount).toBe(5)
    expect(service.current().tasks.pollIntervalSeconds).toBe(20)

    await expect(service.save(admin, { expectedRevision: 0, config: defaults })).rejects.toMatchObject({ status: 409, code: 'SYSTEM_SETTINGS_CONFLICT' })
    const reset = await service.reset(admin, 1)
    expect(reset).toMatchObject({ source: 'env', revision: 2 })
    expect(service.current().chat.maxConcurrentRuns).toBe(48)
  })

  test('rejects a polling ceiling below the interval', async () => {
    const service = new RuntimeTuningService(new FakeSystemSettingsRepository(), defaults)
    await expect(service.save(admin, { expectedRevision: 0, config: { ...defaults, tasks: { ...defaults.tasks, pollIntervalSeconds: 60, pollMaxIntervalSeconds: 30 } } }))
      .rejects.toThrow()
  })

  test('another replica picks the change up on refresh, at once when announced, and never steps back', async () => {
    const repository = new FakeSystemSettingsRepository(), hub = new InMemoryRealtimeHub()
    const saving = new RuntimeTuningService(repository, defaults, { bridge: hub.create() })
    const announced = new RuntimeTuningService(repository, defaults, { bridge: hub.create(), refreshMs: 60_000 })
    const polling = new RuntimeTuningService(repository, defaults)
    announced.start()
    try {
      await saving.save(admin, { expectedRevision: 0, config: changed() })
      for (let attempt = 0; attempt < 100 && announced.current().chat.maxConcurrentRuns !== 12; attempt += 1) await new Promise(resolve => setTimeout(resolve, 5))
      expect(announced.current().chat.maxConcurrentRuns).toBe(12)

      expect(polling.current().chat.maxConcurrentRuns).toBe(48)
      await polling.refresh()
      expect(polling.current().chat.maxConcurrentRuns).toBe(12)
    } finally { announced.stop() }

    // A slow read returning an older revision must not undo a newer one.
    const stale = { config: null, revision: 0, updatedAt: new Date(0).toISOString() }
    const slow = new RuntimeTuningService({ getRuntimeTuning: async () => stale, saveRuntimeTuning: repository.saveRuntimeTuning.bind(repository) }, defaults)
    await slow.save(admin, { expectedRevision: 1, config: changed() })
    await slow.refresh()
    expect(slow.current().chat.maxConcurrentRuns).toBe(12)
  })
})
