import type { AccountGenerationDefaultsConfig } from '@mina/contracts/modules/admin'
import type { BrowserAccessConfig, RuntimeTuningConfig, SystemProvider, SystemProviderConfig, SystemModelOption, AddSystemModel } from '@mina/contracts/modules/admin'
export interface StoredSystemSetting {
  provider: SystemProvider
  config: SystemProviderConfig | null
  revision: number
  updatedAt: string
}
export interface SystemSettingsRepository {
  getAccountGenerationDefaults(): Promise<StoredAccountGenerationDefaults | undefined>
  saveAccountGenerationDefaults(input: StoredAccountGenerationDefaults & { expectedRevision: number; actorId: string }): Promise<boolean>
  getBrowserAccess(): Promise<StoredBrowserAccess | undefined>
  saveBrowserAccess(input: StoredBrowserAccess & { expectedRevision: number; actorId: string }): Promise<boolean>
  getRuntimeTuning(): Promise<StoredRuntimeTuning | undefined>
  /** The runtime tuning plus other settings rows, in one statement; see `RuntimeTuningService`. */
  getRuntimeTuningWith?(keys: readonly string[]): Promise<{ runtime: StoredRuntimeTuning | undefined; rows: StoredSettingRow[] }>
  saveRuntimeTuning(input: StoredRuntimeTuning & { expectedRevision: number; actorId: string }): Promise<boolean>
  listModels(): Promise<SystemModelOption[]>
  addModel(input: AddSystemModel, actorId: string): Promise<void>
  get(provider: SystemProvider): Promise<StoredSystemSetting | undefined>
  save(input: StoredSystemSetting & { expectedRevision: number; actorId: string }): Promise<boolean>
}
/** `config: null` is a reset: the environment defaults apply, and the revision keeps counting. */
export interface StoredRuntimeTuning {
  config: RuntimeTuningConfig | null
  revision: number
  updatedAt: string
}
export interface StoredBrowserAccess {
  config: BrowserAccessConfig | null
  revision: number
  updatedAt: string
}
/** A provider's effective service settings: the stored row, else the environment's. */
export interface SystemProviderSource {
  resolve(provider: SystemProvider): Promise<SystemProviderConfig>
}
/** A raw settings row, handed to the module that owns its key. */
export interface StoredSettingRow {
  key: string
  config: unknown
  revision: number
  updatedAt: string
}

export interface StoredAccountGenerationDefaults {
  config: AccountGenerationDefaultsConfig
  revision: number
  updatedAt: string
}
