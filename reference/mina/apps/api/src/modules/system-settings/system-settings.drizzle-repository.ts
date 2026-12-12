import { AccountGenerationDefaultsConfigSchema } from '@mina/contracts/modules/admin'
import type { StoredAccountGenerationDefaults } from './system-settings.repository'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { BrowserAccessConfigSchema, RuntimeTuningConfigSchema, SystemProviderConfigSchema, type SystemProvider, type AddSystemModel } from '@mina/contracts/modules/admin'
import type { MinaDbClient } from '../../db/client'
import { authEvents, systemSettings, systemModelOptions } from '../../db/schema'
import type { StoredBrowserAccess, StoredRuntimeTuning, StoredSettingRow, StoredSystemSetting, SystemSettingsRepository } from './system-settings.repository'

const accountGenerationDefaultsKey = 'ai.account-generation-defaults'
const browserAccessKey = 'web.browser-access'
const runtimeTuningKey = 'runtime.tuning'

const runtimeTuningFromRow = (row: typeof systemSettings.$inferSelect): StoredRuntimeTuning => {
  // A row written by an older build can miss a newer field: treat it as no override.
  const parsed = row.config === null ? null : RuntimeTuningConfigSchema.safeParse(row.config)
  return { config: parsed?.success ? parsed.data : null, revision: row.revision, updatedAt: row.updatedAt.toISOString() }
}

export class DrizzleSystemSettingsRepository implements SystemSettingsRepository {
  constructor(private readonly db: MinaDbClient) {}
  async getAccountGenerationDefaults(): Promise<StoredAccountGenerationDefaults | undefined> {
    const [row] = await this.db.select().from(systemSettings).where(eq(systemSettings.key, accountGenerationDefaultsKey))
    return row ? { config: AccountGenerationDefaultsConfigSchema.parse(row.config), revision: row.revision, updatedAt: row.updatedAt.toISOString() } : undefined
  }
  async saveAccountGenerationDefaults(input: StoredAccountGenerationDefaults & { expectedRevision: number; actorId: string }) {
    return this.db.transaction(async tx => {
      const values = { config: input.config, secret: null, revision: input.revision, updatedAt: new Date(input.updatedAt), updatedByUserId: input.actorId }
      const changed = input.expectedRevision === 0
        ? await tx.insert(systemSettings).values({ key: accountGenerationDefaultsKey, ...values }).onConflictDoNothing().returning({ key: systemSettings.key })
        : await tx.update(systemSettings).set(values).where(and(eq(systemSettings.key, accountGenerationDefaultsKey), eq(systemSettings.revision, input.expectedRevision))).returning({ key: systemSettings.key })
      if (!changed.length) return false
      await tx.insert(authEvents).values({ id: `auth_event_${crypto.randomUUID()}`, kind: 'admin_moderation', userId: input.actorId,
        metadata: { action: 'account_generation_defaults.update', revision: input.revision, config: input.config } })
      return true
    })
  }
  async getBrowserAccess(): Promise<StoredBrowserAccess | undefined> {
    const [row] = await this.db.select().from(systemSettings).where(eq(systemSettings.key, browserAccessKey))
    return row ? { config: row.config === null ? null : BrowserAccessConfigSchema.parse(row.config), revision: row.revision, updatedAt: row.updatedAt.toISOString() } : undefined
  }
  async saveBrowserAccess(input: StoredBrowserAccess & { expectedRevision: number; actorId: string }) {
    return this.db.transaction(async tx => {
      const values = { config: input.config, secret: null, revision: input.revision, updatedAt: new Date(input.updatedAt), updatedByUserId: input.actorId }
      const changed = input.expectedRevision === 0
        ? await tx.insert(systemSettings).values({ key: browserAccessKey, ...values }).onConflictDoNothing().returning({ key: systemSettings.key })
        : await tx.update(systemSettings).set(values).where(and(eq(systemSettings.key, browserAccessKey), eq(systemSettings.revision, input.expectedRevision))).returning({ key: systemSettings.key })
      if (!changed.length) return false
      await tx.insert(authEvents).values({ id: `auth_event_${crypto.randomUUID()}`, kind: 'admin_moderation', userId: input.actorId,
        metadata: { action: input.config ? 'browser_access.update' : 'browser_access.reset', revision: input.revision, allowedOrigins: input.config?.allowedOrigins ?? null } })
      return true
    })
  }
  async getRuntimeTuning(): Promise<StoredRuntimeTuning | undefined> {
    const [row] = await this.db.select().from(systemSettings).where(eq(systemSettings.key, runtimeTuningKey))
    return row ? runtimeTuningFromRow(row) : undefined
  }
  async getRuntimeTuningWith(keys: readonly string[]): Promise<{ runtime: StoredRuntimeTuning | undefined; rows: StoredSettingRow[] }> {
    const rows = await this.db.select().from(systemSettings).where(inArray(systemSettings.key, [runtimeTuningKey, ...keys]))
    const runtime = rows.find(row => row.key === runtimeTuningKey)
    return {
      runtime: runtime ? runtimeTuningFromRow(runtime) : undefined,
      rows: rows.filter(row => row.key !== runtimeTuningKey)
        .map(row => ({ key: row.key, config: row.config, revision: row.revision, updatedAt: row.updatedAt.toISOString() })),
    }
  }
  async saveRuntimeTuning(input: StoredRuntimeTuning & { expectedRevision: number; actorId: string }) {
    return this.db.transaction(async tx => {
      const values = { config: input.config, secret: null, revision: input.revision, updatedAt: new Date(input.updatedAt), updatedByUserId: input.actorId }
      const changed = input.expectedRevision === 0
        ? await tx.insert(systemSettings).values({ key: runtimeTuningKey, ...values }).onConflictDoNothing().returning({ key: systemSettings.key })
        : await tx.update(systemSettings).set(values).where(and(eq(systemSettings.key, runtimeTuningKey), eq(systemSettings.revision, input.expectedRevision))).returning({ key: systemSettings.key })
      if (!changed.length) return false
      await tx.insert(authEvents).values({ id: `auth_event_${crypto.randomUUID()}`, kind: 'admin_moderation', userId: input.actorId,
        metadata: { action: input.config ? 'runtime_tuning.update' : 'runtime_tuning.reset', revision: input.revision, config: input.config } })
      return true
    })
  }
  async listModels() {
    return this.db.select({ provider: systemModelOptions.provider, capability: systemModelOptions.capability, modelId: systemModelOptions.modelId, label: systemModelOptions.label, origin: systemModelOptions.origin })
      .from(systemModelOptions).orderBy(asc(systemModelOptions.origin), asc(systemModelOptions.label))
  }
  async addModel(input: AddSystemModel, actorId: string) {
    await this.db.transaction(async tx => {
      const inserted = await tx.insert(systemModelOptions).values({ ...input, origin: 'custom', createdByUserId: actorId }).onConflictDoNothing().returning()
      if (inserted.length) await tx.insert(authEvents).values({ id: `auth_event_${crypto.randomUUID()}`, kind: 'admin_moderation', userId: actorId,
        metadata: { action: 'system_models.add', provider: input.provider, capability: input.capability, modelId: input.modelId } })
    })
  }
  async get(provider: SystemProvider) {
    const [row] = await this.db.select().from(systemSettings).where(eq(systemSettings.key, `ai.${provider}`))
    // Rows saved before channels still carry endpoints and keys; parsing keeps only service settings.
    return row ? { provider, config: row.config === null ? null : SystemProviderConfigSchema.parse(row.config), revision: row.revision, updatedAt: row.updatedAt.toISOString() } : undefined
  }
  async save(input: StoredSystemSetting & { expectedRevision: number; actorId: string }) {
    return this.db.transaction(async tx => {
      const key = `ai.${input.provider}`
      const values = { config: input.config, secret: null, revision: input.revision, updatedAt: new Date(input.updatedAt), updatedByUserId: input.actorId }
      const changed = input.expectedRevision === 0
        ? await tx.insert(systemSettings).values({ key, ...values }).onConflictDoNothing().returning({ key: systemSettings.key })
        : await tx.update(systemSettings).set(values).where(and(eq(systemSettings.key, key), eq(systemSettings.revision, input.expectedRevision))).returning({ key: systemSettings.key })
      if (!changed.length) return false
      const config = input.config
      if (config) {
        const groups = input.provider === 'llm'
          ? [{ capability: 'llm' as const, models: [config.mainModel, config.chatModel, config.fastModel, config.judgeModel,
            ...Object.values(config.accountModelDefaults ?? {}).filter((model): model is string => Boolean(model))] }]
          : [{ capability: 'image' as const, models: config.imageModels }, { capability: 'video' as const, models: config.videoModels }]
        for (const group of groups) for (const modelId of new Set(group.models.filter(Boolean))) {
          await tx.insert(systemModelOptions).values({ provider: input.provider, capability: group.capability, modelId, label: modelId, origin: 'custom', createdByUserId: input.actorId }).onConflictDoNothing()
        }
      }
      await tx.insert(authEvents).values({ id: `auth_event_${crypto.randomUUID()}`, kind: 'admin_moderation', userId: input.actorId,
        metadata: { action: input.config ? 'system_settings.update' : 'system_settings.reset', provider: input.provider, revision: input.revision } })
      return true
    })
  }
}
