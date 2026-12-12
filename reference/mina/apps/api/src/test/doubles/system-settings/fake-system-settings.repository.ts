import type { StoredAccountGenerationDefaults } from '../../../modules/system-settings/system-settings.repository'
import type { SystemProvider, AddSystemModel, SystemModelOption } from '@mina/contracts/modules/admin'
import type { StoredBrowserAccess, StoredRuntimeTuning, StoredSystemSetting, SystemSettingsRepository } from '../../../modules/system-settings/system-settings.repository'
export class FakeSystemSettingsRepository implements SystemSettingsRepository {
  accountGenerationDefaults: StoredAccountGenerationDefaults | undefined
  async getAccountGenerationDefaults() { return structuredClone(this.accountGenerationDefaults) }
  async saveAccountGenerationDefaults(input: StoredAccountGenerationDefaults & { expectedRevision: number; actorId: string }) {
    if ((this.accountGenerationDefaults?.revision ?? 0) !== input.expectedRevision) return false
    this.accountGenerationDefaults = structuredClone({ config: input.config, revision: input.revision, updatedAt: input.updatedAt })
    return true
  }
  browserAccess: StoredBrowserAccess | undefined
  async getBrowserAccess() { return structuredClone(this.browserAccess) }
  async saveBrowserAccess(input: StoredBrowserAccess & { expectedRevision: number; actorId: string }) {
    if ((this.browserAccess?.revision ?? 0) !== input.expectedRevision) return false
    this.browserAccess = structuredClone(input)
    return true
  }
  runtimeTuning: StoredRuntimeTuning | undefined
  async getRuntimeTuning() { return structuredClone(this.runtimeTuning) }
  async saveRuntimeTuning(input: StoredRuntimeTuning & { expectedRevision: number; actorId: string }) {
    if ((this.runtimeTuning?.revision ?? 0) !== input.expectedRevision) return false
    this.runtimeTuning = structuredClone({ config: input.config, revision: input.revision, updatedAt: input.updatedAt })
    return true
  }
  readonly models: SystemModelOption[] = []
  async listModels() { return structuredClone(this.models) }
  async addModel(input: AddSystemModel, _actorId: string) {
    if (!this.models.some(item => item.provider === input.provider && item.capability === input.capability && item.modelId === input.modelId)) this.models.push({ ...input, origin: 'custom' })
  }
  readonly rows = new Map<SystemProvider, StoredSystemSetting>()
  async get(provider: SystemProvider) { return structuredClone(this.rows.get(provider)) }
  async save(input: StoredSystemSetting & { expectedRevision: number; actorId: string }) {
    if ((this.rows.get(input.provider)?.revision ?? 0) !== input.expectedRevision) return false
    this.rows.set(input.provider, structuredClone(input)); return true
  }
}
