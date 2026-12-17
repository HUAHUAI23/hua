/** Localized model catalog and BYOK connection settings contribution for the Desktop Client. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import connectionsRemote from '@hua/connections/remote'
import generationRemote from '@hua/generation/remote'
import { ModelsSettingsSection, type ModelsSettingsActions } from './ModelsSettingsSection.tsx'
import { en, zh, type ModelsSettingsLocaleKey } from './locales.ts'

export { ConnectionFormModal, type ConnectionFormModalProps } from './ConnectionFormModal.tsx'
export { DeleteConnectionDialog, type DeleteConnectionDialogProps } from './DeleteConnectionDialog.tsx'
export {
  ModelsSettingsSection,
  type ModelsSettingsActions,
  type ModelsSettingsSectionProps,
} from './ModelsSettingsSection.tsx'
export {
  CONNECTION_KINDS,
  FORMAT_PRESETS,
  buildCatalogEntries,
  createInitialFormValues,
  filterCatalogEntries,
  filterConnections,
  isMaskedBaseUrl,
  kindLocaleKey,
  mapUpsertErrorKey,
  parseModelsText,
  toggleModelInText,
  validateConnectionForm,
  type CapabilityFilter,
  type CatalogModelEntry,
  type ConnectionFormErrors,
  type ConnectionFormValidationResult,
  type ConnectionFormValues,
  type ConnectionUpsertPayload,
  type FormatPreset,
} from './connection-form-domain.ts'
export {
  DEFAULT_CAPABILITY_SOURCES,
  applyHealthUpdate,
  countEnabledByokConnections,
  formatHealthScore,
  formatLatencyMs,
  healthLocaleKey,
  toConnectionTestErrorState,
  toConnectionTestState,
  type CapabilitySource,
  type CapabilitySourceMap,
  type ConnectionTestState,
} from './connection-health-domain.ts'
export { en, zh, type ModelsSettingsLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'settings.huaModels': ModelsSettingsLocaleKey }
}

/** Settings section slot identifier registered in `settings.section`. */
export const HUA_MODELS_SETTINGS_SECTION_ID = 'hua-models'

const NS = 'settings.huaModels'

/** Required Client services for settings slot registration, localization, and Host remotes. */
export const inject = ['slots', 'locale', 'remote']

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) {
    const error = new Error(result.error.message) as Error & { code?: string }
    error.code = result.error.code
    throw error
  }
  return result.value
}

/**
 * Mount the connections and generation Host remotes and register the Hua models settings section.
 * @param ctx - Client Cordis context.
 * @returns Cleanup releasing mounted remote descriptors.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const disposeConnections = await ctx.remote.$mount(connectionsRemote)
  try {
    const disposeGeneration = await ctx.remote.$mount(generationRemote)
    try {
      ctx.inject(['remote.connections', 'remote.generation'], register)
      return async () => { await Promise.all([disposeConnections(), disposeGeneration()]) }
    } catch (error) {
      await disposeGeneration()
      throw error
    }
  } catch (error) {
    await disposeConnections()
    throw error
  }
}

function register(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'hua-ui-settings-models: locales')
  const t = ctx.locale.bind(NS) as (key: ModelsSettingsLocaleKey) => string

  const actions: ModelsSettingsActions = {
    listModels: () => ctx.remote.generation.models().then(unwrap),
    listConnections: () => ctx.remote.connections.list().then(unwrap),
    upsertConnection: input => ctx.remote.connections.upsert(input).then(unwrap),
    removeConnection: id => ctx.remote.connections.remove(id).then(unwrap),
    testConnection: id => ctx.remote.connections.test(id).then(unwrap),
    getCapabilitySource: kind => ctx.remote.connections.sourceFor(kind).then(unwrap),
    setCapabilitySource: (kind, source) => ctx.remote.connections.setSourceFor(kind, source).then(unwrap),
    followHealth: async function* (signal) {
      const stream = ctx.remote.connections.followHealth(signal)
      for await (const update of stream) {
        yield update
      }
    },
  }

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: HUA_MODELS_SETTINGS_SECTION_ID,
    order: 15,
    label: () => t('nav'),
    inject: () => ({ actions, t }),
  }, ModelsSettingsSection))
}
