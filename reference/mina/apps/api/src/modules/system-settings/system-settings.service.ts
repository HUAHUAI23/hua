import { AddSystemModelSchema, type AddSystemModel, SaveSystemProviderSchema, SystemProviderConfigSchema, type SaveSystemProvider, type SystemProvider, type SystemProviderConfig } from '@mina/contracts/modules/admin'
import { HttpError } from '../../lib/http/http-error'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import type { SystemProviderSource, SystemSettingsRepository } from './system-settings.repository'
import { BrowserAccessConfigSchema, SaveBrowserAccessSchema, type BrowserAccessView, type SaveBrowserAccess } from '@mina/contracts/modules/admin'

const conflict = () => new HttpError(409, 'SYSTEM_SETTINGS_CONFLICT', { fallbackMessage: 'Configuration changed. Reload before saving again.', messageKey: 'api_error_system_settings_conflict' })

export interface SystemProviderSettingsView {
  provider: SystemProvider
  source: 'env' | 'database'
  revision: number
  config: SystemProviderConfig
  updatedAt?: string
}

/**
 * How the platform offers each provider: enabled models, timeouts, language tiers and limits.
 * Endpoints and keys are the provider's channels (see `PlatformChannelsService`). No process
 * cache: each read sees the last committed configuration across workers.
 */
export class SystemSettingsService implements SystemProviderSource {
  constructor(private readonly repository: SystemSettingsRepository, private readonly defaults: Record<SystemProvider, SystemProviderConfig>, readonly encryptionAvailable: boolean, private readonly defaultAllowedOrigins: readonly string[]) {}
  async resolveBrowserOrigins(): Promise<string[]> {
    const row = await this.repository.getBrowserAccess()
    return [...(row?.config?.allowedOrigins ?? this.defaultAllowedOrigins)]
  }
  async browserAccess(actor: AuthActor): Promise<BrowserAccessView> {
    assertAdmin(actor)
    const row = await this.repository.getBrowserAccess()
    const defaults = BrowserAccessConfigSchema.parse({ allowedOrigins: this.defaultAllowedOrigins })
    return { source: row?.config ? 'database' : 'env', revision: row?.revision ?? 0,
      config: row?.config ?? structuredClone(defaults), defaults, ...(row ? { updatedAt: row.updatedAt } : {}) }
  }
  async saveBrowserAccess(actor: AuthActor, raw: SaveBrowserAccess): Promise<BrowserAccessView> {
    assertAdmin(actor)
    const input = SaveBrowserAccessSchema.parse(raw)
    if (!await this.repository.saveBrowserAccess({ ...input, revision: input.expectedRevision + 1, actorId: actor.userId, updatedAt: new Date().toISOString() })) throw conflict()
    return this.browserAccess(actor)
  }
  async resetBrowserAccess(actor: AuthActor, expectedRevision: number): Promise<BrowserAccessView> {
    assertAdmin(actor)
    if (!await this.repository.saveBrowserAccess({ config: null, expectedRevision, revision: expectedRevision + 1, actorId: actor.userId, updatedAt: new Date().toISOString() })) throw conflict()
    return this.browserAccess(actor)
  }
  async resolve(provider: SystemProvider): Promise<SystemProviderConfig> {
    const row = await this.repository.get(provider)
    return structuredClone(row?.config ?? this.defaults[provider])
  }
  /** Metadata and value come from the same row, so a concurrent update cannot mix revisions. */
  async providerView(provider: SystemProvider): Promise<SystemProviderSettingsView> {
    const row = await this.repository.get(provider)
    return { provider, revision: row?.revision ?? 0, source: row?.config ? 'database' : 'env',
      config: SystemProviderConfigSchema.parse(row?.config ?? this.defaults[provider]), ...(row ? { updatedAt: row.updatedAt } : {}) }
  }
  async models(actor: AuthActor) {
    assertAdmin(actor)
    return { items: await this.repository.listModels() }
  }
  /** The same catalogue, read by a platform service rather than by a request. */
  async listModelOptions() {
    return this.repository.listModels()
  }
  async addModel(actor: AuthActor, raw: AddSystemModel) {
    assertAdmin(actor)
    await this.repository.addModel(AddSystemModelSchema.parse(raw), actor.userId)
    return this.models(actor)
  }
  async save(actor: AuthActor, provider: SystemProvider, raw: SaveSystemProvider): Promise<void> {
    assertAdmin(actor)
    const input = SaveSystemProviderSchema.parse(raw)
    const current = await this.repository.get(provider)
    if ((current?.revision ?? 0) !== input.expectedRevision) throw conflict()
    if (provider === 'llm' && !input.config.mainModel) throw new HttpError(400, 'SYSTEM_SETTINGS_MODEL_REQUIRED', { fallbackMessage: 'A main model is required for the language service.', messageKey: 'api_error_system_settings_model_required' })
    if (!await this.repository.save({ provider, config: input.config, expectedRevision: input.expectedRevision, revision: input.expectedRevision + 1, actorId: actor.userId, updatedAt: new Date().toISOString() })) throw conflict()
  }
  async reset(actor: AuthActor, provider: SystemProvider, expectedRevision: number): Promise<void> {
    assertAdmin(actor)
    // Keep a tombstone revision: stale forms cannot recreate a deleted override (ABA).
    if (!await this.repository.save({ provider, config: null, expectedRevision, revision: expectedRevision + 1, actorId: actor.userId, updatedAt: new Date().toISOString() })) throw conflict()
  }
}
