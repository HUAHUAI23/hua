/** Localized model catalog and BYOK connection settings contribution for the Desktop Client. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { BUILT_IN_VENDOR_PREFIX } from '@hua/connections/types'
import {
  GenerationPlugins, VendorBundleSection,
  type GenerationPluginActions, type VendorActions, type VendorBundleActions,
} from './GenerationPlugins.tsx'
import { VendorStopDialog } from './VendorStopDialog.tsx'
import { createVendorStop } from './vendor-stop.ts'
import { switchBundleRow, type VendorFocus } from './vendor-plugins-domain.ts'
import type {} from '@hua/ui-tasks/remote'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { PluginEntryId } from '@deepseek-ai/dsh-api-remotes/client'
import extensionsRemote from '@hua/preset-general/remote'
import { ExtensionSettings, type ExtensionActions } from './ExtensionSettings.tsx'
import connectionsRemote from '@hua/connections/remote'
import reviewRemote from '@hua/media-review/remote'
import generationRemote from '@hua/generation/remote'
import promptPacksRemote from '@hua/prompt-packs/remote'
import usageRemote from '@hua/usage/remote'
import { ModelManagement, ModelsSettingsSection, type ModelsSettingsActions } from './ModelsSettingsSection.tsx'
import { createPriceFocus, type PriceFocus } from './price-focus.ts'
import { createConnectionTests, type ConnectionTests } from './connection-tests.ts'
import { registerBilling } from './model-billing.tsx'
import { registerSettingsChrome } from './settings-chrome.tsx'
import { PromptModulesSettingsSection, PromptShortcut, type PromptModulesSettingsActions, type PromptModulesSettingsSectionProps } from './PromptModulesSettingsSection.tsx'
import { UsageSettingsSection, type UsageSettingsActions } from './UsageSettingsSection.tsx'
import type { PromptAbility, PromptFocus } from './prompt-modules-domain.ts'
import { en, zh, type ModelsSettingsLocaleKey } from './locales.ts'

export type { ModelBilling } from './model-billing.tsx'
export { ConnectionDialog, type ConnectionDialogProps } from './ConnectionDialog.tsx'
export { DeleteConnectionDialog, type DeleteConnectionDialogProps } from './DeleteConnectionDialog.tsx'
export { ModelPricesSection, type ModelPriceActions } from './ModelPricesSection.tsx'
export { createPriceFocus, type PriceFocus } from './price-focus.ts'
export { createConnectionTests, type ConnectionTests } from './connection-tests.ts'
export {
  cloudKinds,
  connectionRowStatus,
  connectionShares,
  healthNoticeKey,
  isLastInUse,
  keyTail,
  providerLine,
  sharePercents,
  type ConnectionRowStatus,
} from './connection-list-domain.ts'
export {
  PRICE_CURRENCIES,
  PRICE_RATE_FIELDS,
  createPriceDraft,
  filterPriceEntries,
  splitModelKey,
  validatePriceDraft,
  type PriceDraft,
  type PriceDraftResult,
  type PriceRateField,
} from './model-price-domain.ts'
export {
  ModelsSettingsSection,
  type ModelsSettingsActions,
  type ModelsSettingsSectionProps,
} from './ModelsSettingsSection.tsx'
export {
  UsageSettingsSection,
  type UsageSettingsActions,
  type UsageSettingsSectionProps,
} from './UsageSettingsSection.tsx'
export {
  PromptModulesSettingsSection,
  type PromptModulesSettingsActions,
  type PromptModulesSettingsSectionProps,
} from './PromptModulesSettingsSection.tsx'
export type { PromptAbility, PromptFocus } from './prompt-modules-domain.ts'
export {
  USAGE_SOURCE_FILTERS,
  USAGE_TIME_RANGES,
  extractUsageModelKeys,
  filterUsageRows,
  formatSuccessRate,
  formatUsageCost,
  formatUsageQuantity,
  resolveTimeRangeQuery,
  summarizeFilteredRows,
  type FilteredUsageMetrics,
  type PricedByokUsageRow,
  type UsageSourceFilter,
  type UsageTimeRange,
} from './usage-domain.ts'
export {
  CONNECTION_KINDS,
  buildCatalogEntries,
  connectionModels,
  filterCatalogEntries,
  filterConnections,
  kindLocaleKey,
  mapUpsertErrorKey,
  purposeHintLocaleKey,
  purposeLocaleKey,
  toggleConnectionPayload,
  type CapabilityFilter,
  type CatalogModelEntry,
  type ConnectionUpsertPayload,
} from './connection-form-domain.ts'
export {
  DEFAULT_CAPABILITY_SOURCES,
  applyHealthUpdate,
  countEnabledByokConnections,
  toConnectionTestState,
  type CapabilitySource,
  type CapabilitySourceMap,
  type ConnectionTestState,
} from './connection-health-domain.ts'
export { en, zh, type ModelsSettingsLocaleKey } from './locales.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Check saved credentials without exposing connection details.
     * @mode bail
     * @returns Whether any connection has a key.
     */
    'hua/models/has-key'(): Promise<boolean> | undefined
    /**
     * Refresh credential hints after settings load or a saved connection changes.
     * @mode emit
     */
    'hua/models/connections-changed'(): void

    /**
     * Open the active package at a canvas capability.
     * @mode emit
     * @param ability - Canvas action displayed by the assistant or its result card.
     * @param locale - Recorded tool language. The assistant menu uses the default task language.
     */
    'hua/prompts/open'(ability: PromptAbility, locale?: 'zh-Hans' | 'en'): void

    /**
     * Open the Models & connections settings page with one chat model's price editor.
     * @mode emit
     * @param modelKey - `provider/model` key, as carried by a missing-price error.
     */
    'hua/models/open-price'(modelKey: string): void
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    'hua.canvas.prompts': {
      kind: 'single'
      scope: 'root'
      owner: Required<Pick<PromptModulesSettingsSectionProps, 'renderLibrary'>>
    }
  }
  interface LocaleNamespaceMap { 'settings.huaModels': ModelsSettingsLocaleKey }
}

/** Settings section slot identifier registered in `settings.section` for Models & connections. */
export const HUA_MODELS_SETTINGS_SECTION_ID = 'hua-models'

/** Settings section slot identifier registered in `settings.section` for Usage statistics. */
export const HUA_USAGE_SETTINGS_SECTION_ID = 'hua-usage'

const HUA_GENERATION_MODELS_SECTION_ID = 'hua-generation-models'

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
 * Mount the Host remotes for models, usage, prompts and user extensions.
 * @param ctx - Client Cordis context.
 * @returns Cleanup releasing mounted remote descriptors.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const mounted: Array<() => Promise<void>> = []
  const dispose = async () => { await Promise.all(mounted.map(unmount => unmount())) }
  try {
    for (const contribution of [connectionsRemote, reviewRemote, generationRemote, usageRemote, promptPacksRemote, extensionsRemote]) {
      mounted.push(await ctx.remote.$mount(contribution))
    }
    ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'hua-ui-settings-models: locales')
    registerSettingsChrome(ctx)
    const tests = createConnectionTests()
    const vendorFocus = createPriceFocus<VendorFocus>()
    ctx.inject(['remote.pluginManager', 'remote.connections', 'remote.mediaReview', 'remote.taskQueue'],
      scope => { registerGenerationPlugins(scope, vendorFocus) })
    ctx.inject(['remote.connections'], scope => { registerBilling(scope, tests) })
    ctx.inject(['remote.connections', 'remote.generation', 'remote.mediaReview'],
      scope => { registerModelsSection(scope, tests, vendorFocus) })
    ctx.inject(['remote.huaUsage'], registerUsageSection)
    ctx.inject(['remote.promptPacks'], registerPromptModulesSection)
    ctx.inject(['remote.huaExtensions', 'remote.mcpManager'], registerExtensions)
    return dispose
  } catch (error) {
    await dispose()
    throw error
  }
}

function registerGenerationPlugins(ctx: Context, focus: PriceFocus<VendorFocus>): void {
  const vendors = () => ctx.remote.connections.vendorPlugins().then(unwrap)
  const stop = createVendorStop(vendors, ids => ctx.remote.taskQueue.pausedByVendors(ids).then(unwrap))
  ctx.effect(() => () => { stop.answer(false) }, 'hua-ui-settings-models: vendor stop')
  // 插件页的整包、组件开关和卸载走同一个确认。
  ctx.on('plugin-manager/before-stop', async (request, next) => await stop.confirm(request) && next())
  const vendorActions: VendorActions = {
    vendors,
    reviewers: () => ctx.remote.mediaReview.reviewedVendors().then(unwrap),
    open: request => {
      focus.request(request)
      ctx.emit('settings/open-section', HUA_GENERATION_MODELS_SECTION_ID)
    },
    subscribe: refresh => {
      const stops = [ctx.remote.$on('plugin-manager/changed', refresh), ctx.on('hua/models/connections-changed', refresh)]
      return () => { for (const dispose of stops) dispose() }
    },
    confirmStop: (modules, name) => stop.confirm({ action: 'disable', modules }, name),
  }
  const setEntry = async (id: PluginEntryId, enabled: boolean) =>
    unwrap(await ctx.remote.pluginManager.setPluginEnabled(id, enabled)).application
  const bundleActions: VendorBundleActions = {
    ...vendorActions,
    switchRow: (bundle, row, enabled) => switchBundleRow({
      setBundle: async (name, next) => unwrap(await ctx.remote.pluginManager.setBundleEnabled(name, next)).application,
      list: async () => unwrap(await ctx.remote.pluginManager.listPlugins()),
      setEntry,
    }, bundle, row, enabled),
  }
  const actions: GenerationPluginActions = {
    ...vendorActions,
    list: async () => unwrap(await ctx.remote.pluginManager.listPlugins())
      .filter(row => row.patchId?.startsWith(BUILT_IN_VENDOR_PREFIX)),
    change: setEntry,
    resolveText: text => ctx.locale.resolveText(text),
  }
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item', id: 'hua-generation-vendors', order: 10, locale: NS,
    label: () => t('generationPlugins'), inject: () => ({ actions }),
  }, GenerationPlugins))
  ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
    name: 'plugins.detail.section', id: 'hua-generation-vendors', locale: NS,
    inject: () => ({ actions: bundleActions }),
  }, VendorBundleSection))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'hua.vendor.stop', order: 62,
    inject: () => ({ stop, t }),
  }, VendorStopDialog))
}

function registerExtensions(ctx: Context): void {
  const t = ctx.locale.bind(NS) as (key: ModelsSettingsLocaleKey) => string
  const actions: ExtensionActions = {
    skills: () => ctx.remote.huaExtensions.listSkills().then(unwrap),
    install: (...args) => ctx.remote.huaExtensions.installSkill(...args).then(unwrap),
    change: (...args) => ctx.remote.huaExtensions.changeSkill(...args).then(unwrap),
    status: signal => ctx.remote.mcpManager.watch(signal),
    save: input => ctx.remote.huaExtensions.installServer(input).then(unwrap),
    changeServer: (...args) => ctx.remote.huaExtensions.changeServer(...args).then(unwrap),
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'hua-extensions', order: 18,
    label: () => t('extensions'), inject: () => ({ actions, t }),
  }, ExtensionSettings))
}

/** 只在本窗口等待对应厂商注册，不保留探测地址、密钥或文档。 */
function registerRelayAssistant(ctx: Context, vendorFocus: PriceFocus<VendorFocus>) {
  const pending = new Set<string>()
  ctx.effect(() => {
    const openInstalled = async () => {
      // 安装通知也可能来自别的对话。查询失败时仍可在生成服务页手动选择插件。
      const result = await ctx.remote.connections.vendors().catch(() => undefined)
      if (!result?.ok) return
      const vendor = result.value.find(item => item.service?.group === 'relay' && pending.has(item.id))
      if (!vendor) return
      pending.delete(vendor.id)
      vendorFocus.request({ vendorId: vendor.id })
      ctx.emit('settings/open-section', HUA_GENERATION_MODELS_SECTION_ID)
    }
    const stop = ctx.remote.$on('plugin-manager/changed', ({ reason }) => {
      if (reason === 'install' && pending.size) void openInstalled()
    })
    return () => { pending.clear(); stop() }
  }, 'hua-ui-settings-models: relay installation')
  return (docsUrl: string) => {
    const workspace = ctx.get('uiWorkspace')
    if (!workspace) return false
    const vendorId = 'relay' + Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => byte.toString(16).padStart(2, '0')).join('')
    const prompt = ctx.locale.bind(NS)('relayPrompt').replace('{vendorId}', vendorId) + docsUrl
    workspace.startSession(undefined, { prompt, whenDraftExists: 'append' })
    pending.add(vendorId)
    return true
  }
}

function registerModelsSection(ctx: Context, tests: ConnectionTests, vendorFocus: PriceFocus<VendorFocus>): void {
  const t = ctx.locale.bind(NS) as (key: ModelsSettingsLocaleKey) => string

  ctx.on('hua/models/has-key', async () => (await actions.listConnections()).some(item => item.credentialConfigured))
  const changed = () => { ctx.emit('hua/models/connections-changed') }
  const actions: ModelsSettingsActions = {
    // The gateway counts positional arguments before omitting undefined fields on the wire.
    review: {
      language: () => ctx.locale.getLocale().active.startsWith('zh') ? 'zh' : 'en',
      settings: id => ctx.remote.mediaReview.settings(id).then(unwrap),
      configure: async input => {
        try {
          return unwrap(await ctx.remote.mediaReview.configure(input))
        } finally { changed() }
      },
    },
    listModels: () => ctx.remote.generation.models(undefined).then(unwrap),
    listConnections: () => ctx.remote.connections.list(undefined).then(unwrap),
    probeChat: input => ctx.remote.connections.probeChat(input).then(unwrap),
    assist: registerRelayAssistant(ctx, vendorFocus),
    probeRelay: input => ctx.remote.connections.probeRelay(input).then(unwrap),
    customChatModels: input => ctx.remote.connections.customChatModels(input).then(unwrap),
    listVendors: () => ctx.remote.connections.vendors().then(unwrap),
    upsertConnection: async input => {
      const saved = unwrap(await ctx.remote.connections.upsert(input))
      if (input.kind === 'llm') ctx.get('modelDirectories')?.refreshCatalog()
      changed()
      return saved
    },
    setModelShare: async (id, model, percent) => {
      unwrap(await ctx.remote.connections.setModelShare(id, model, percent))
      changed()
    },
    removeConnection: async id => {
      unwrap(await ctx.remote.connections.removeConnection(id))
      changed()
    },
    testConnection: id => ctx.remote.connections.test(id).then(unwrap),
    getCapabilitySource: kind => ctx.remote.connections.sourceFor(kind).then(unwrap),
    setCapabilitySource: (kind, source) => ctx.remote.connections.setSourceFor(kind, source).then(unwrap),
    listChatModelPrices: () => ctx.remote.connections.listChatModelPrices().then(unwrap),
    getModelPrice: (provider, model) => ctx.remote.connections.getModelPrice(provider, model).then(unwrap),
    saveModelPrice: input => ctx.remote.connections.saveModelPrice(input).then(unwrap),
    removeModelPrice: (provider, model) => ctx.remote.connections.removeModelPrice(provider, model).then(unwrap),
    followHealth: async function* (signal) {
      const stream = ctx.remote.connections.followHealth(signal)
      for await (const update of stream) {
        yield update
      }
    },
  }

  const modelFocus = createPriceFocus<{ missing: string, provider: string | undefined }>()
  ctx.slots.inject('conversation.input.model.manage', () => ctx.slots.register({
    name: 'conversation.input.model.manage',
    inject: () => ({
      t,
      open: (request: Parameters<typeof modelFocus.request>[0]) => {
        if (request.missing) modelFocus.request(request)
        else modelFocus.consume()
        ctx.emit('settings/open-section', HUA_MODELS_SETTINGS_SECTION_ID)
      },
    }),
  }, ModelManagement))
  const priceFocus = createPriceFocus()
  changed()
  ctx.on('hua/models/open-price', modelKey => {
    priceFocus.request(modelKey)
    ctx.emit('settings/open-section', HUA_MODELS_SETTINGS_SECTION_ID)
  })

  for (const [id, page, label] of [
    [HUA_MODELS_SETTINGS_SECTION_ID, 'assistant', 'nav'],
    [HUA_GENERATION_MODELS_SECTION_ID, 'generation', 'generationNav'],
  ] as const) {
    ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section', id, order: 15,
      label: () => t(label),
      inject: () => ({ page, actions, priceFocus, modelFocus, vendorFocus, tests, t, billing: ctx.get('huaModelBilling') }),
    }, ModelsSettingsSection))
  }
}

function registerUsageSection(ctx: Context): void {
  const t = ctx.locale.bind(NS) as (key: ModelsSettingsLocaleKey) => string

  const actions: UsageSettingsActions = {
    getBreakdown: query => ctx.remote.huaUsage.breakdown({ ...query, daily: true }).then(unwrap),
  }

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: HUA_USAGE_SETTINGS_SECTION_ID,
    order: 16,
    label: () => t('usageNav'),
    inject: () => ({ actions, t }),
  }, UsageSettingsSection))
}

function registerPromptModulesSection(ctx: Context): void {
  const t = ctx.locale.bind(NS) as (key: ModelsSettingsLocaleKey) => string

  const focus = createPriceFocus<PromptFocus>()
  ctx.on('hua/prompts/open', (ability, locale = 'zh-Hans') => {
    focus.request({ ability, locale })
  })
  const actions: PromptModulesSettingsActions = {
    catalog: (...args) => ctx.remote.promptPacks.catalog(...args).then(unwrap),
    readPackage: (...args) => ctx.remote.promptPacks.readPackage(...args).then(unwrap),
    preview: (...args) => ctx.remote.promptPacks.preview(...args).then(unwrap),
    createPackage: (...args) => ctx.remote.promptPacks.createPackage(...args).then(unwrap),
    copyPackage: (...args) => ctx.remote.promptPacks.copyPackage(...args).then(unwrap),
    updatePackage: (...args) => ctx.remote.promptPacks.updatePackage(...args).then(unwrap),
    deletePackage: (...args) => ctx.remote.promptPacks.deletePackage(...args).then(unwrap),
    activatePackage: (...args) => ctx.remote.promptPacks.activatePackage(...args).then(unwrap),
    importPackage: (...args) => ctx.remote.promptPacks.importPackage(...args).then(unwrap),
    exportPackage: (...args) => ctx.remote.promptPacks.exportPackage(...args).then(unwrap),
    replaceModules: (...args) => ctx.remote.promptPacks.replaceModules(...args).then(unwrap),
  }

  const inject = () => ({ actions, t, locale: ctx.locale.getLocale().active.startsWith('zh') ? 'zh-Hans' as const : 'en' as const })
  ctx.slots.inject('hua.canvas.prompts', () => ctx.slots.register({
    name: 'hua.canvas.prompts', inject,
  }, PromptModulesSettingsSection))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'hua.prompt.shortcut', order: 61,
    inject: () => ({ ...inject(), focus }),
  }, PromptShortcut))
}
