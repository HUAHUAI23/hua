import type {
CreateScriptPlaybookSchema,
SaveScriptPlaybookWorkflowSchema,
ImportScriptPlaybookSchema,
PlaybookStage,
ScriptPlaybook,
ScriptPlaybookChoice,
ScriptPlaybookChoicesQuery,
ScriptPlaybookEditorWorkflow,
ScriptPlaybookModule,
ScriptPlaybookModuleSummary,
ScriptPlaybookImportPreviewResponseSchema,
ScriptPromptPreview,
} from '@mina/contracts/modules/screenwriting'
import type { MarketShell } from '@mina/contracts/modules/market'
import type { z } from 'zod'
import type { MinaLocale } from '@mina/i18n'

import { HttpError } from '../../../lib/http/http-error'
import type { ScreenwritingPlaybooksRepository, ScriptPlaybookMarketRef, StoredScriptPlaybook } from '../playbooks.repository'
import type { ScriptMarketMethods } from './market-methods.port'
import type { ScriptPlaybookProvider } from './script-stages.service'
import type { ScriptCreationPlaybookProvider } from './scripts.service'
import type { ScriptRecord } from '../screenwriting.repository'
import { resolveScriptPlaybook,validateResolvedPlaybook, type ResolvedScriptPlaybook } from '../capability/playbook-resolution'
import { assembleScriptStepContext, scriptPromptSections } from '../capability/context-assembler'
import { SCRIPT_PLAYBOOK_TRANSFER_FORMAT, normalizeScriptStage } from '@mina/contracts/modules/screenwriting'
import { blankStage, stagePreset, stageTemplates } from '../method-pack/stage-presets'
import { freeCreationModules,isBuiltinScriptModuleKey } from '../method-pack/free-creation-modules'

type CreateInput = z.infer<typeof CreateScriptPlaybookSchema>
type ImportInput = z.infer<typeof ImportScriptPlaybookSchema>
type ImportPreview = z.infer<typeof ScriptPlaybookImportPreviewResponseSchema>
const nowIso = () => new Date().toISOString()
const createId = (prefix: string) => `${prefix}_${crypto.randomUUID()}`
/** A module as lists show it: everything but the instructions, which are read one module at a time. */
export const moduleSummary = (module: ScriptPlaybookModule): ScriptPlaybookModuleSummary => ({
  key: module.key, stage: module.stage, locale: module.locale, name: module.name, activateWhen: module.activateWhen,
  isEnabled: module.isEnabled, completeness: module.completeness, source: module.source, bodyLength: module.body.length,
})
const usedKeys = (stages: readonly PlaybookStage[]) => new Set(stages.flatMap(stage => stage.steps.flatMap(step => [...step.modules, ...step.mayActivate])))
const versionConflict = () => new HttpError(409, 'SCRIPT_PLAYBOOK_VERSION_CONFLICT', {
  fallbackMessage: 'The method was changed elsewhere. Reload it before saving.', messageKey: 'api_error_script_playbook_version_conflict',
})

/** The platform default layered over the compiled method pack. */
export interface ScriptPlatformDefaultReader {
  scriptOverrideRevision?(): Promise<string | undefined>
  scriptOverride(locale: string): Promise<{
    modules: unknown[]
    stageOrder: number[]
    stages: unknown[]
  } | undefined>
}

export class ScriptPlaybooksService implements ScriptPlaybookProvider, ScriptCreationPlaybookProvider {
  private readonly runtimeResolutionCache = new Map<string, { revision: string; value: ResolvedScriptPlaybook; size: number }>()
  private runtimeResolutionCacheSize = 0

  constructor(
    private readonly repository: ScreenwritingPlaybooksRepository,
    private readonly transactional = false,
    private readonly platformDefaults?: ScriptPlatformDefaultReader,
    private readonly market?: ScriptMarketMethods,
  ) {}

  /**
   * What the system method resolves to right now: the platform default
   * when one has been promoted for this locale, otherwise the compiled
   * method pack. A locale the promoted method never covered keeps the
   * compiled one, because a method authored in Chinese says nothing
   * about how the English pipeline should run.
   */
  private async systemMethod(locale: MinaLocale) {
    const override = await this.platformDefaults?.scriptOverride(locale)
    return override
      ? resolveScriptPlaybook(locale, {
          includeBuiltins: false,
          modules: override.modules as never,
          stageOrder: override.stageOrder,
          stages: override.stages as never,
        })
      : resolveScriptPlaybook(locale)
  }

  /**
   * One of this account's methods, shaped for promotion to the platform
   * default. The system method is not promotable — it is what a reset
   * returns to.
   */
  async promotableSnapshot(accountId: string, playbookId: string) {
    const playbook = await this.repository.find(accountId, playbookId)
    if (!playbook || playbook.isSystem || playbook.marketRef) {
      return undefined
    }
    const content = await this.resolved(accountId, playbookId)
    return {
      byLocale: {
        [playbook.locale]: {
          modules: content.modules,
          stageOrder: content.stages.map((stage) => stage.stage),
          stages: content.stages,
        },
      },
      name: playbook.name,
    }
  }

  async list(accountId: string, locale: MinaLocale = 'zh-Hans', isAdmin = false): Promise<ScriptPlaybook[]> {
    await this.ensureDefault(accountId, locale)
    const stored = (await this.repository.list(accountId)).filter(item => isAdmin || !item.isSystem)
    const shells = stored.flatMap(item => item.marketRef ? [{ packageId: item.id, ...item.marketRef }] : [])
    const described = shells.length && this.market ? await this.market.describe(accountId, shells) : new Map()
    return stored.flatMap(({ marketRef, ...item }) => {
      if (!marketRef) return [item]
      const market = described.get(item.id)
      return market ? [{ ...item, name: market.title, market }] : []
    })
  }

  async resolveForCreate(accountId: string, requestedPlaybookId?: string, locale: MinaLocale = 'zh-Hans') {
    if (!requestedPlaybookId) {
      const defaultMethod = await this.ensureDefault(accountId, locale)
      if (defaultMethod.marketRef?.trial) throw trialMethodLocked()
      return defaultMethod.id
    }
    const selected = await this.requireSelectable(accountId, requestedPlaybookId)
    if (selected.marketRef?.trial) throw trialMethodLocked()
    await this.assertAvailable(accountId, selected)
    return selected.id
  }

  async choices(accountId: string, query: ScriptPlaybookChoicesQuery, locale: MinaLocale = 'zh-Hans', isAdmin = false) {
    const defaultPlaybook = await this.ensureDefault(accountId, locale)
    const page = await this.repository.listChoices(accountId, query)
    const candidates = [defaultPlaybook, ...page.items]
    const markets = await this.describeMarkets(accountId, candidates)
    const defaultChoice = this.choice(defaultPlaybook, isAdmin, markets.get(defaultPlaybook.id))
    const items = page.items.map(item => this.choice(item, isAdmin, markets.get(item.id)))
    return { defaultItem: defaultChoice, items, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) }
  }

  async get(accountId: string, playbookId: string) {
    const item = await this.repository.find(accountId, playbookId)
    if (!item) throw this.notFound()
    return item
  }

  async create(accountId: string, input: CreateInput, isAdmin = false): Promise<ScriptPlaybook> {
    if (!this.transactional) return this.atomic(accountId, (service) => service.create(accountId, input, isAdmin))
    await this.ensureDefault(accountId, input.locale)
    const source = input.sourceId ? await this.requireVisible(accountId, input.sourceId, isAdmin) : undefined
    const locale = source?.locale ?? input.locale ?? 'zh-Hans'
    // Copying a public market method records where it came from, for reviewers.
    const origin = source?.marketRef && input.mode === 'fork' ? { listingId: source.marketRef.listingId } : undefined
    const item = await this.repository.create({
      accountId, description: input.description, id: createId('script_playbook'), locale, name: input.name, timestamp: nowIso(),
      ...(origin ? { origin } : {}),
    })
    // A new method starts blank for everyone; building on an existing one, the
    // system method included, is an explicit copy.
    const content = source && input.mode === 'fork' ? await this.resolved(accountId, source.id)
      : input.mode === 'fork' && isAdmin ? await this.systemMethod(locale)
      : { stages: [blankStage(locale, 1)], modules: [] }
    // A copy carries the modules its steps use; reference modules nobody uses stay in the built-in catalogue.
    const used = usedKeys(content.stages)
    content.modules = content.modules.filter(module => used.has(module.key))
    for (const stage of content.stages) await this.repository.saveStageOverride({ accountId, playbookId: item.id, id: createId('script_playbook_stage'), stage, timestamp: nowIso() })
    for (const module of content.modules) await this.repository.saveModuleOverride({ accountId, playbookId: item.id, id: createId('script_playbook_module'), module, timestamp: nowIso() })
    await this.repository.update({ accountId, playbookId: item.id, stageOrder: content.stages.map(stage => stage.stage), timestamp: nowIso() })
    return this.get(accountId, item.id)
  }

  async update(accountId: string, playbookId: string, input: { description?: string; name?: string }): Promise<ScriptPlaybook> {
    if (!this.transactional) return this.atomic(accountId, (service) => service.update(accountId, playbookId, input))
    await this.requireMutable(accountId, playbookId)
    const item = await this.repository.update({ accountId, playbookId, ...input, timestamp: nowIso() })
    if (!item) throw this.notFound()
    return item
  }

  async delete(accountId: string, playbookId: string): Promise<void> {
    if (!this.transactional) return this.atomic(accountId, (service) => service.delete(accountId, playbookId))
    // Removing a market shell only takes it off the list; the licence stays and can restore it.
    await this.requireOwn(accountId, playbookId)
    if (await this.repository.isBoundToScript(accountId, playbookId)) throw new HttpError(409, 'SCRIPT_PLAYBOOK_IN_USE', {
      fallbackMessage: 'This method package is still used by a script and cannot be deleted.',
    })
    if (!await this.repository.delete(accountId, playbookId, nowIso())) throw this.notFound()
  }

  async setDefault(accountId: string, playbookId: string): Promise<ScriptPlaybook> {
    if (!this.transactional) return this.atomic(accountId, (service) => service.setDefault(accountId, playbookId))
    const target = await this.requireOwn(accountId, playbookId)
    if (target.marketRef && !(await this.market?.resolve(accountId, target.marketRef))) throw marketUnavailable()
    const item = await this.repository.setDefault(accountId, playbookId, nowIso())
    if (!item) throw this.notFound()
    return item
  }

  async resolve(accountId: string, script: ScriptRecord) {
    // Only legacy scripts without a binding use the account default. Trial scripts retain their trial shell.
    const item = script.playbookId
      ? await this.get(accountId, script.playbookId)
      : await this.ensureDefault(accountId, script.locale)
    if (item.marketRef) {
      const market = await this.market?.resolve(accountId, item.marketRef)
      if (!market) return { ...await this.systemMethod(item.locale), promptSource: 'system' as const, playbookId: item.id }
      const resolved = { ...resolveScriptPlaybook(market.locale, { includeBuiltins: false, stageOrder: market.stageOrder,
        modules: market.modules, stages: market.stages }),
        promptSource: market.visibility === 'hidden' ? 'market_hidden' as const : 'market_public' as const, playbookId: item.id }
      this.cacheRuntimeResolution(this.runtimeResolutionKey(accountId, item), `${item.revision}:${market.versionId}:${market.visibility}`, resolved)
      return resolved
    }
    const revision = await this.runtimeResolutionRevision(item)
    const key = this.runtimeResolutionKey(accountId, item)
    const cached = revision ? this.runtimeResolutionCache.get(key) : undefined
    if (cached && cached.revision === revision) {
      this.touchRuntimeResolution(key, cached)
      return { ...cached.value, playbookId: item.id }
    }
    const resolved = { ...await this.resolveStored(accountId, item), playbookId: item.id }
    if (revision) this.cacheRuntimeResolution(key, revision, resolved)
    return resolved
  }

  /**
   * Avoid loading every stage and module body on each generated step. The small package identity
   * is checked on every turn; changed packages are fully resolved once and cached by revision.
   */
  async resolveIfChanged(accountId: string, script: ScriptRecord, pinned: ResolvedScriptPlaybook) {
    const playbookId = script.playbookId
    if (!playbookId) {
      const current = await this.resolve(accountId, script)
      return current.fingerprint === pinned.fingerprint ? undefined : current
    }
    const item = await this.repository.find(accountId, playbookId)
    if (!item) {
      const current = await this.resolve(accountId, script)
      return current.fingerprint === pinned.fingerprint ? undefined : current
    }
    if (item.marketRef) {
      const latestRevision = await this.market?.revision?.(accountId, item.marketRef)
      if (!latestRevision) {
        const current = await this.resolve(accountId, script)
        return current.fingerprint === pinned.fingerprint ? undefined : current
      }
      const key = this.runtimeResolutionKey(accountId, item)
      const revision = `${item.revision}:${latestRevision.versionId}:${latestRevision.visibility}`
      const cached = this.runtimeResolutionCache.get(key)
      if (cached && cached.revision === revision) {
        this.touchRuntimeResolution(key, cached)
        return cached.value.fingerprint === pinned.fingerprint ? undefined : cached.value
      }
      const current = await this.resolve(accountId, script)
      return current.fingerprint === pinned.fingerprint ? undefined : current
    }
    const revision = await this.runtimeResolutionRevision(item)
    if (!revision) {
      const current = { ...await this.resolveStored(accountId, item), playbookId }
      return current.fingerprint === pinned.fingerprint ? undefined : current
    }
    const key = this.runtimeResolutionKey(accountId, item)
    const cached = this.runtimeResolutionCache.get(key)
    if (cached && cached.revision === revision) {
      this.touchRuntimeResolution(key, cached)
      return cached.value.fingerprint === pinned.fingerprint ? undefined : cached.value
    }
    const current = { ...await this.resolveStored(accountId, item), playbookId }
    this.cacheRuntimeResolution(key, revision, current)
    return current.fingerprint === pinned.fingerprint ? undefined : current
  }

  async resolved(accountId: string, playbookId: string, _locale?: MinaLocale) {
    const playbook = await this.get(accountId, playbookId)
    return this.resolveStored(accountId, playbook)
  }

  private async resolveStored(accountId: string, playbook: StoredScriptPlaybook) {
    const locale = playbook.locale
    if (playbook.isSystem) return { ...await this.systemMethod(locale), promptSource: 'system' as const }
    if (playbook.marketRef) {
      const market = await this.market?.resolve(accountId, playbook.marketRef)
      // Existing bindings survive a revoked or removed licence through the platform default.
      if (!market) return { ...await this.systemMethod(locale), promptSource: 'system' as const }
      return { ...resolveScriptPlaybook(market.locale, {
        includeBuiltins: false,
        stageOrder: market.stageOrder,
        modules: market.modules,
        stages: market.stages,
      }), promptSource: market.visibility === 'hidden' ? 'market_hidden' as const : 'market_public' as const }
    }
    const saved = await this.repository.listStageOverrides(accountId, playbook.id, locale)
    const order = playbook.stageOrder ?? saved.map(stage => stage.stage)
    const stages = order.map(id => saved.find(stage => stage.stage === id)).filter((stage): stage is PlaybookStage => Boolean(stage))
    return { ...resolveScriptPlaybook(locale, {
      includeBuiltins: false,
      stageOrder: order,
      modules: await this.repository.listModuleOverrides(accountId, playbook.id, locale),
      stages,
    }), promptSource: 'user' as const }
  }

  private async runtimeResolutionRevision(item: StoredScriptPlaybook): Promise<string | undefined> {
    if (item.isSystem && this.platformDefaults && !this.platformDefaults.scriptOverrideRevision) return undefined
    const platformRevision = item.isSystem ? await this.platformDefaults?.scriptOverrideRevision?.() ?? 'compiled' : ''
    return `${item.revision}:${platformRevision}`
  }

  private runtimeResolutionKey(accountId: string, item: StoredScriptPlaybook) {
    return JSON.stringify([accountId, item.id, item.locale])
  }

  private touchRuntimeResolution(key: string, value: { revision: string; value: ResolvedScriptPlaybook; size: number }) {
    this.runtimeResolutionCache.delete(key)
    this.runtimeResolutionCache.set(key, value)
  }

  private cacheRuntimeResolution(key: string, revision: string, value: ResolvedScriptPlaybook) {
    const size = JSON.stringify(value).length * 2
    const maxEntrySize = 1_000_000
    const maxCacheSize = 4_000_000
    const maxEntries = 24
    const previous = this.runtimeResolutionCache.get(key)
    if (previous) {
      this.runtimeResolutionCacheSize -= previous.size
      this.runtimeResolutionCache.delete(key)
    }
    if (size > maxEntrySize) return
    this.runtimeResolutionCache.set(key, { revision, value, size })
    this.runtimeResolutionCacheSize += size
    while (this.runtimeResolutionCache.size > maxEntries || this.runtimeResolutionCacheSize > maxCacheSize) {
      const oldest = this.runtimeResolutionCache.keys().next().value as string | undefined
      if (!oldest) break
      const removed = this.runtimeResolutionCache.get(oldest)
      if (removed) this.runtimeResolutionCacheSize -= removed.size
      this.runtimeResolutionCache.delete(oldest)
    }
  }

  /** A method whose content this account may read: never the platform's, never a hidden market method. */
  async requireVisible(accountId: string, playbookId: string, isAdmin = false): Promise<StoredScriptPlaybook> {
    const item = await this.get(accountId, playbookId)
    if (item.isSystem && !isAdmin) throw this.notFound()
    if (item.marketRef && !isAdmin) await this.requireReadableMarket(accountId, item.marketRef)
    return item
  }

  /** Setting or clearing the default touches no content, so hidden market methods allow it. */
  async requireSelectable(accountId: string, playbookId: string, _isAdmin = false): Promise<StoredScriptPlaybook> {
    return this.get(accountId, playbookId)
  }

  private choice(item: StoredScriptPlaybook, isAdmin = false, market?: MarketShell): ScriptPlaybookChoice {
    const system = Boolean(item.isSystem)
    return {
      id: item.id, name: market?.title ?? item.name, description: item.description, locale: item.locale,
      isDefault: item.isDefault, isSystem: system,
      source: system ? 'system' : item.marketRef ? 'market' : 'own',
      available: !item.marketRef || Boolean(market?.usable),
      readable: system ? isAdmin : !item.marketRef || market?.visibility === 'public',
      privatePrompts: !system && Boolean(item.marketRef && market?.visibility === 'hidden'),
    }
  }

  private async describeMarkets(accountId: string, items: readonly StoredScriptPlaybook[]): Promise<Map<string, MarketShell>> {
    const refs = items.flatMap(item => item.marketRef ? [{ packageId: item.id, ...item.marketRef }] : [])
    return refs.length && this.market ? this.market.describe(accountId, refs) : new Map()
  }

  private async assertAvailable(accountId: string, item: StoredScriptPlaybook): Promise<void> {
    if (item.marketRef && !await this.market?.resolve(accountId, item.marketRef)) throw marketUnavailable()
  }

  private async requireReadableMarket(accountId: string, ref: ScriptPlaybookMarketRef): Promise<void> {
    const market = await this.market?.resolve(accountId, ref)
    if (market?.visibility === 'hidden') throw new HttpError(403, 'MARKET_CONTENT_HIDDEN', { fallbackMessage: 'The seller keeps these prompts private.', messageKey: 'api_error_market_content_hidden' })
  }

  private async requireMutable(accountId: string, playbookId: string) {
    const item = await this.requireOwn(accountId, playbookId)
    if (item.marketRef) throw new HttpError(403, 'MARKET_SHELL_READ_ONLY', { fallbackMessage: 'Purchased methods cannot be edited. Copy it to your own method to change it.', messageKey: 'api_error_market_shell_read_only' })
    return item
  }

  private async requireOwn(accountId: string, playbookId: string) {
    const item = await this.get(accountId, playbookId)
    if (item.isSystem) throw new HttpError(403, 'SYSTEM_PLAYBOOK_READ_ONLY', { fallbackMessage: 'System methods are read only. Create a personal method first.' })
    if (item.marketRef?.trial) throw trialMethodLocked()
    return item
  }

  async deactivate(accountId: string, playbookId: string) {
    await this.requireOwn(accountId, playbookId)
    await this.repository.clearDefault(accountId, playbookId, nowIso())
  }

  async stage(accountId: string, playbookId: string, locale: MinaLocale, stageNumber: number) {
    const resolved = await this.resolved(accountId, playbookId, locale)
    const stage = resolved.stages.find((item) => item.stage === stageNumber)
    if (!stage) throw new HttpError(404, 'SCRIPT_PLAYBOOK_STAGE_NOT_FOUND', { fallbackMessage: 'Script playbook stage not found.' })
    return stage
  }

  async saveStage(accountId: string, playbookId: string, stage: PlaybookStage, expectedRevision?: number): Promise<PlaybookStage> {
    if (!this.transactional) return this.atomic(accountId, (service) => service.saveStage(accountId, playbookId, stage, expectedRevision))
    const playbook = await this.requireMutable(accountId, playbookId)
    if (expectedRevision !== undefined && playbook.revision !== expectedRevision) throw versionConflict()
    const normalized = normalizeScriptStage({ ...stage, locale: playbook.locale })
    const current = await this.resolved(accountId, playbookId)
    if (!current.stages.some(item => item.stage === stage.stage)) throw this.notFound()
    const nextStages = current.stages.map((item) => item.stage === stage.stage ? { ...normalized, source: 'override' as const } : item)
    this.assertValid({ modules: current.modules, stages: nextStages })
    return this.repository.saveStageOverride({
      accountId, id: createId('script_playbook_stage'), playbookId, stage: normalized, timestamp: nowIso(),
    })
  }

  async resetStage(accountId: string, playbookId: string, _locale: MinaLocale, stage: number): Promise<PlaybookStage> {
    if (!this.transactional) return this.atomic(accountId, (service) => service.resetStage(accountId, playbookId, _locale, stage))
    const playbook = await this.requireMutable(accountId, playbookId)
    const current = await this.stage(accountId, playbookId, playbook.locale, stage)
    // A stage resets to the template it came from; a hand-made stage keeps its title and result.
    const template = current.preset ? stagePreset(current.preset, playbook.locale, stage)
      : blankStage(playbook.locale, stage, { title: current.title, ...(current.deliverable[0] ? { docType: current.deliverable[0].docType } : {}) })
    return this.saveStage(accountId, playbookId, { ...template, instruction: '', steps: template.steps.map(step => ({ ...step, instruction: '' })) })
  }

  async saveWorkflow(accountId: string, playbookId: string, input: z.infer<typeof SaveScriptPlaybookWorkflowSchema>): Promise<ScriptPlaybookEditorWorkflow> {
    if (!this.transactional) return this.atomic(accountId, service => service.saveWorkflow(accountId, playbookId, input))
    const playbook = await this.requireMutable(accountId, playbookId)
    if (playbook.revision !== input.expectedRevision) throw versionConflict()
    const current = await this.resolved(accountId, playbookId)
    const stages = input.stages.map(stage => normalizeScriptStage({ ...stage, locale: playbook.locale, source: 'override' as const }))
    this.assertValid({ stages, modules: current.modules })
    for (const stage of stages) {
      await this.repository.saveStageOverride({ accountId, playbookId, stage, id: createId('script_playbook_stage'), timestamp: nowIso() })
    }
    await this.repository.update({ accountId, playbookId, stageOrder: stages.map(stage => stage.stage), timestamp: nowIso() })
    return this.editorWorkflow(accountId, playbookId)
  }

  /** What the method editor loads: the stages and the module library without module instructions. */
  async editorWorkflow(accountId: string, playbookId: string): Promise<ScriptPlaybookEditorWorkflow> {
    const playbook = await this.get(accountId, playbookId)
    const resolved = await this.resolved(accountId, playbookId)
    return { revision: playbook.revision, fingerprint: resolved.fingerprint, locale: resolved.locale,
      stages: resolved.stages, modules: resolved.modules.map(moduleSummary) }
  }

  /** The current method revision, which every editor save answers with. */
  async revision(accountId: string, playbookId: string): Promise<number> {
    return (await this.get(accountId, playbookId)).revision
  }

  /** Built-in reference modules this method does not hold yet; copying one makes it the method's own. */
  async builtinModules(accountId: string, playbookId: string): Promise<ScriptPlaybookModuleSummary[]> {
    const playbook = await this.requireVisible(accountId, playbookId)
    const held = new Set((await this.resolved(accountId, playbookId)).modules.map(module => module.key))
    return freeCreationModules(playbook.locale).filter(module => !held.has(module.key)).map(moduleSummary)
  }

  async importBuiltinModules(accountId: string, playbookId: string, keys: readonly string[]): Promise<{ items: ScriptPlaybookModuleSummary[]; revision: number }> {
    if (!this.transactional) return this.atomic(accountId, service => service.importBuiltinModules(accountId, playbookId, keys))
    const playbook = await this.requireMutable(accountId, playbookId)
    const catalogue = freeCreationModules(playbook.locale)
    const held = new Set((await this.resolved(accountId, playbookId)).modules.map(module => module.key))
    const copies = keys.filter(key => !held.has(key)).map(key => catalogue.find(module => module.key === key))
    if (copies.some(module => !module)) throw new HttpError(404, 'SCRIPT_PLAYBOOK_MODULE_NOT_FOUND', { fallbackMessage: 'Built-in module not found.' })
    for (const module of copies) await this.repository.saveModuleOverride({ accountId, playbookId, id: createId('script_playbook_module'),
      module: { ...module!, isEnabled: true }, timestamp: nowIso() })
    return { items: copies.map(module => moduleSummary(module!)), revision: await this.revision(accountId, playbookId) }
  }

  /**
   * What one step would send to the model, assembled from the saved method
   * without calling it: the system message in full, the material it would
   * read named but not filled, and the on-demand modules a router may add.
   */
  async previewPrompt(accountId: string, playbookId: string, stageNumber: number, stepNumber: number): Promise<ScriptPromptPreview> {
    await this.requireVisible(accountId, playbookId)
    const resolved = await this.resolved(accountId, playbookId)
    const stage = resolved.stages.find(item => item.stage === stageNumber)
    const step = stage?.steps.find(item => item.no === stepNumber)
    if (!stage || !step) throw new HttpError(404, 'SCRIPT_PLAYBOOK_STAGE_NOT_FOUND', { fallbackMessage: 'Script playbook step not found.' })
    const byKey = new Map(resolved.modules.map(module => [module.key, module]))
    const fixed = step.modules.flatMap(key => byKey.get(key) ?? [])
    const onDemand = step.mayActivate.flatMap(key => byKey.get(key) ?? [])
    const packet = assembleScriptStepContext({ modules: fixed, outputs: [], stage, step, upstream: '', outputLocale: resolved.locale })
    const sections = scriptPromptSections(packet, [])
    const context = step.context ?? { includeInitialInput: true }
    const sources = context.sources
    const inputs: ScriptPromptPreview['inputs'] = [
      ...(context.includeInitialInput ? [{ kind: 'initial_input' as const }] : []),
      ...(sources ?? []).map(source => {
        const owner = resolved.stages.find(item => item.stage === source.stage)
        const title = source.kind === 'stage_final' ? owner?.title
          : owner?.steps.find(item => source.stepId ? item.id === source.stepId : item.no === source.step)?.title
        return { kind: 'reference' as const, ...(title ? { title } : {}) }
      }),
      { kind: 'current_text' as const, title: step.title },
      { kind: 'author_request' as const }, { kind: 'prior_requests' as const }, { kind: 'creative_notes' as const },
    ]
    return { stage: stageNumber, step: stepNumber, sections, inputs,
      onDemand: onDemand.map(module => ({ key: module.key, name: module.name, activateWhen: module.activateWhen })),
      systemChars: sections.reduce((sum, section) => sum + section.chars, 0) + Math.max(0, sections.length - 1) * 2,
      modelTier: step.modelTier ?? 'main' }
  }

  /** The stage templates an author can add at a position in a method. */
  stageTemplates(locale: MinaLocale, stage: number) {
    return stageTemplates(locale, stage)
  }

  /** The method's module library as summaries; any step of any stage may use any module. */
  async modules(accountId: string, playbookId: string, locale: MinaLocale) {
    return (await this.resolved(accountId, playbookId, locale)).modules.map(moduleSummary)
  }

  async module(accountId: string, playbookId: string, locale: MinaLocale, moduleKey: string) {
    const resolved = await this.resolved(accountId, playbookId, locale)
    const item = resolved.modules.find((module) => module.key === moduleKey)
    if (!item) throw new HttpError(404, 'SCRIPT_PLAYBOOK_MODULE_NOT_FOUND', { fallbackMessage: 'Script playbook module not found.' })
    const builtin = resolved.promptSource === 'system' ? freeCreationModules(resolved.locale).find((module) => module.key === moduleKey) : undefined
    const overridden = (await this.repository.listModuleOverrides(accountId, playbookId, resolved.locale)).some((module) => module.key === moduleKey)
    return { builtin, item, overridden }
  }

  async saveModule(accountId: string, playbookId: string, module: ScriptPlaybookModule, expectedRevision?: number): Promise<ScriptPlaybookModule> {
    if (!this.transactional) return this.atomic(accountId, (service) => service.saveModule(accountId, playbookId, module, expectedRevision))
    const playbook = await this.requireMutable(accountId, playbookId)
    if (expectedRevision !== undefined && playbook.revision !== expectedRevision) throw versionConflict()
    const normalized = { ...module, locale: playbook.locale }
    const current = await this.resolved(accountId, playbookId)
    const nextModules = current.modules.filter((item) => item.key !== normalized.key).concat({ ...normalized, source: isBuiltinScriptModuleKey(normalized.key) ? 'override' : 'custom' })
    this.assertValid({ modules: nextModules, stages: current.stages })
    return this.repository.saveModuleOverride({
      accountId, id: createId('script_playbook_module'), module: normalized, playbookId, timestamp: nowIso(),
    })
  }

  async deleteModule(accountId: string, playbookId: string, _locale: MinaLocale, moduleKey: string): Promise<void> {
    if (!this.transactional) return this.atomic(accountId, (service) => service.deleteModule(accountId, playbookId, _locale, moduleKey))
    const playbook = await this.requireMutable(accountId, playbookId)
    const { item } = await this.module(accountId, playbookId, playbook.locale, moduleKey)
    const current = await this.resolved(accountId, playbookId)
    const references = current.stages.flatMap((stage) => stage.steps.flatMap((step) =>
      step.modules.includes(moduleKey) || step.mayActivate.includes(moduleKey)
        ? [{ stage: stage.stage, step: step.no }]
        : [],
    ))
    if (references.length) throw new HttpError(409, 'SCRIPT_PLAYBOOK_MODULE_IN_USE', {
      fallbackMessage: 'Remove this module from every step before deleting it.',
      params: { moduleKey, references: references.map((item) => `${item.stage}.${item.step}`).join(',') },
    })
    const nextModules = current.modules.filter((module) => module.key !== moduleKey)
    this.assertValid({ modules: nextModules, stages: current.stages })
    const builtin = freeCreationModules(playbook.locale).find((module) => module.key === moduleKey)
    if (builtin) {
      await this.repository.saveModuleOverride({
        accountId,
        id: createId('script_playbook_module'),
        module: { ...item, isEnabled: false },
        playbookId,
        timestamp: nowIso(),
      })
      return
    }
    if (!await this.repository.removeModuleOverride(accountId, playbookId, playbook.locale, moduleKey)) throw this.notFound()
  }

  async export(accountId: string, playbookId: string, locale: MinaLocale): Promise<ImportInput> {
    if (!this.transactional) return this.atomic(accountId, (service) => service.export(accountId, playbookId, locale))
    const playbook = await this.get(accountId, playbookId)
    // A market method is never exported; buyers of a public one copy it into their own instead.
    if (playbook.marketRef) throw new HttpError(403, 'MARKET_SHELL_READ_ONLY', { fallbackMessage: 'Purchased methods cannot be exported.', messageKey: 'api_error_market_shell_read_only' })
    const resolved = await this.resolved(accountId, playbookId, locale)
    return {
      description: playbook.description,
      format: SCRIPT_PLAYBOOK_TRANSFER_FORMAT,
      locale: playbook.locale,
      modules: [...resolved.modules, ...(await this.repository.listModuleOverrides(accountId, playbookId, playbook.locale)).filter((module) => !module.isEnabled)]
        .map(({ fingerprint: _fingerprint, source: _source, ...module }) => module),
      name: playbook.name,
      stages: resolved.stages.map(({ source: _source, ...stage }) => stage),
    }
  }

  async import(accountId: string, input: ImportInput): Promise<ScriptPlaybook> {
    if (!this.transactional) return this.atomic(accountId, (service) => service.import(accountId, input))
    const prepared = await this.prepareImport(accountId, input)
    const { locale, modules } = prepared
    let stages = prepared.stages
    const playbook = await this.create(accountId, { description: input.description, locale, mode: 'blank', name: input.name })
    // Validate the whole graph first; stage/module ordering must not reject a
    // valid custom module just because its stage is inserted before it.
    for (const module of modules) await this.repository.saveModuleOverride({ accountId, playbookId: playbook.id,
      id: createId('script_playbook_module'), module, timestamp: nowIso() })
    for (const stage of stages) await this.repository.saveStageOverride({ accountId, playbookId: playbook.id,
      id: createId('script_playbook_stage'), stage, timestamp: nowIso() })
    await this.repository.update({ accountId, playbookId: playbook.id, stageOrder: stages.map(stage => stage.stage), timestamp: nowIso() })
    return this.get(accountId, playbook.id)
  }

  /** A public market method copied into the account's own, with its origin recorded. */
  async adopt(accountId: string, input: { name: string; locale: MinaLocale; stageOrder: number[]; stages: PlaybookStage[]; modules: ScriptPlaybookModule[]; origin: { listingId: string; versionId: string } }): Promise<ScriptPlaybook> {
    if (!this.transactional) return this.atomic(accountId, (service) => service.adopt(accountId, input))
    const item = await this.repository.create({ accountId, description: '', id: createId('script_playbook'), locale: input.locale, name: input.name, origin: input.origin, timestamp: nowIso() })
    for (const module of input.modules) await this.repository.saveModuleOverride({ accountId, playbookId: item.id, id: createId('script_playbook_module'), module: { ...module, locale: input.locale }, timestamp: nowIso() })
    for (const stage of input.stages) await this.repository.saveStageOverride({ accountId, playbookId: item.id, id: createId('script_playbook_stage'), stage: { ...stage, locale: input.locale }, timestamp: nowIso() })
    await this.repository.update({ accountId, playbookId: item.id, stageOrder: input.stageOrder, timestamp: nowIso() })
    return this.get(accountId, item.id)
  }

  /** The account's own methods (never the platform's, never market shells), for listing in the market. */
  async ownMethods(accountId: string): Promise<StoredScriptPlaybook[]> {
    return (await this.repository.list(accountId)).filter(item => !item.isSystem && !item.marketRef)
  }

  async previewImport(accountId: string, input: ImportInput): Promise<ImportPreview> {
    if (!this.transactional) return this.atomic(accountId, (service) => service.previewImport(accountId, input))
    const summary = { stages: input.stages.length, modules: input.modules.length }
    try {
      const prepared = await this.prepareImport(accountId, input)
      return { ...summary, stages: prepared.stages.length, valid: true, diagnostics: [] }
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 400) throw error
      return { ...summary, valid: false, diagnostics: [error.message] }
    }
  }

  private async prepareImport(_accountId: string, input: ImportInput) {
    const locale = input.locale ?? input.stages[0]?.locale ?? input.modules[0]?.locale ?? 'zh-Hans'
    if (new Set(input.stages.map((stage) => stage.stage)).size !== input.stages.length
      || new Set(input.modules.map((module) => module.key)).size !== input.modules.length) throw new HttpError(400, 'SCRIPT_PLAYBOOK_INVALID', {
      fallbackMessage: 'The import contains duplicate stages or modules.',
    })
    const stages: PlaybookStage[] = input.stages.map((stage) => ({ ...stage, locale, source: 'override' }))
    const modules: ScriptPlaybookModule[] = input.modules.map((module) => ({
      ...module, locale, source: isBuiltinScriptModuleKey(module.key) ? 'override' : 'custom',
    }))
    const resolved = resolveScriptPlaybook(locale, { includeBuiltins: false, stages, modules, ...(stages.length ? { stageOrder: stages.map(stage => stage.stage) } : {}) })
    this.assertValid(resolved)
    return { locale, modules, stages: resolved.stages }
  }

  private atomic<T>(accountId: string, action: (service: ScriptPlaybooksService) => Promise<T>) {
    return this.repository.transaction(accountId, repository =>
      action(new ScriptPlaybooksService(repository, true, this.platformDefaults, this.market)))
  }

  private assertValid(input: { modules: ScriptPlaybookModule[]; stages: PlaybookStage[] }) {
    const errors = validateResolvedPlaybook(input)
    if (errors.length) throw new HttpError(400, 'SCRIPT_PLAYBOOK_INVALID', {
      fallbackMessage: `Invalid script playbook: ${errors.join(', ')}`,
      params: { reason: errors[0] ?? 'unknown' },
    })
  }

  private ensureDefault(accountId: string, locale: MinaLocale = 'zh-Hans') {
    return this.repository.ensureDefault({
      accountId,
      description: '',
      id: createId('script_playbook'),
      locale,
      name: 'Mina Method',
      timestamp: nowIso(),
    })
  }

  private notFound() { return new HttpError(404, 'SCRIPT_PLAYBOOK_NOT_FOUND', { fallbackMessage: 'Script playbook not found.' }) }
}

const marketUnavailable = () => new HttpError(409, 'MARKET_LISTING_UNAVAILABLE', { fallbackMessage: 'This package is not available right now.', messageKey: 'api_error_market_listing_unavailable' })
const trialMethodLocked = () => new HttpError(409, 'SCRIPT_METHOD_LOCKED', { fallbackMessage: 'Trial method packages cannot be selected for regular scripts.', messageKey: 'api_error_script_method_locked' })
