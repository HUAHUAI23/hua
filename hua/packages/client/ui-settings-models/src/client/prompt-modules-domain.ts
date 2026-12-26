/** Canvas capability labels and the package operations exposed to Settings. */
import type {
  ModuleSaveResult, PackageSaveResult, PromptCatalog, PromptChainKey, PromptLocale, PromptModuleDraft,
  PromptPackage, PromptPackageInfo, PromptPackageView, PromptPreview,
} from '@hua/prompt-packs/types'
import type { EditableModule } from '@hua/ui-kit/client'
import type { ModelsSettingsLocaleKey } from './locales.ts'

/** User-facing capability groups, in navigation order. */
export const abilities = {
  screenplay: ['writing.screenplay', 'writingGroup', 'screenplayTitle', 'screenplayHint'],
  storyboard: ['writing.storyboard', 'writingGroup', 'storyboardTitle', 'storyboardHint'],
  assets_extract: ['assets.extract', 'assetGroup', 'extractTitle', 'extractHint'],
  style: ['style.bind', 'styleGroup', 'styleTitle', 'styleHint'],
  shots_compile: ['production.storyboard_to_video', 'productionGroup', 'compileTitle', 'compileHint'],
  review: ['production.review', 'productionGroup', 'reviewTitle', 'reviewHint'],
  watch: ['production.watch', 'productionGroup', 'watchTitle', 'watchHint'],
} as const satisfies Record<string, readonly [PromptChainKey, ModelsSettingsLocaleKey, ModelsSettingsLocaleKey, ModelsSettingsLocaleKey]>

/** Canvas tool result name accepted by the settings deep link. */
export type PromptAbility = keyof typeof abilities
/** Capability and prompt language requested by the canvas. */
export interface PromptFocus {
  readonly ability: PromptAbility
  readonly locale: PromptLocale
}
export type Translate = (key: ModelsSettingsLocaleKey) => string
export interface ModuleRow extends EditableModule { readonly key?: string | undefined }

/** Host calls used by the package library and its editor. */
export interface PromptModulesSettingsActions {
  catalog(): Promise<PromptCatalog>
  readPackage(id: string, chain: PromptChainKey, locale: PromptLocale): Promise<PromptPackageView>
  preview(id: string, chain: PromptChainKey, locale: PromptLocale): Promise<PromptPreview>
  createPackage(info: PromptPackageInfo): Promise<PromptPackage>
  updatePackage(id: string, info: PromptPackageInfo, rev: number): Promise<PackageSaveResult>
  copyPackage(id: string, name: string, rev: number): Promise<PromptPackage>
  deletePackage(id: string, rev: number): Promise<void>
  activatePackage(id: string, rev: number, activeRev: number): Promise<PromptPackage>
  exportPackage(id: string): Promise<string>
  importPackage(data: string): Promise<PromptPackage>
  replaceModules(id: string, chain: PromptChainKey, locale: PromptLocale, items: readonly PromptModuleDraft[], rev: number): Promise<ModuleSaveResult>
}

/** The copy was saved. Only the selection still needs a decision. */
export type ActivationNotice =
  | { kind: 'inactive'; current: PromptPackage; activeRev: number }
  | { kind: 'changed' }
  | { kind: 'unknown' }

/** A single writer per open capability. Keep the copy and its revision across partial failures. */
export class ModuleWriter {
  private activate: boolean
  private resetKeys = false
  private pendingFork = false
  private readonly keys = new Map<string, string>()
  constructor(
    private readonly actions: PromptModulesSettingsActions,
    public pack: PromptPackage,
    private readonly chain: PromptChainKey,
    private readonly locale: PromptLocale,
    private readonly activeRev: number,
    private readonly copyName: string,
  ) {
    this.activate = pack.builtin
  }

  /**
   * @param rows - Local draft with stable row identities.
   * @param fork - Save a conflict separately, preserving the other device's content.
   * @returns The saved package or a conflict requiring the user's decision.
   */
  async write(rows: readonly ModuleRow[], fork: boolean): Promise<'saved' | 'conflict' | ActivationNotice> {
    if (this.pack.builtin || (fork && !this.pendingFork)) {
      this.pack = await this.actions.copyPackage(this.pack.id, this.copyName, this.pack.rev)
      if (fork) {
        this.keys.clear()
        this.resetKeys = true
        this.pendingFork = true
        this.activate = false
      }
    }
    const items = rows.map(({ id, key, name, content, isEnabled }) => ({
      key: this.keys.get(id) ?? (this.resetKeys ? undefined : key), name, content, isEnabled,
    }))
    const result = await this.actions.replaceModules(this.pack.id, this.chain, this.locale, items, this.pack.rev)
    this.pendingFork = false
    this.pack = result.view.pack
    if (result.status === 'conflict') return 'conflict'
    result.view.modules.forEach((item, index) => { const row = rows[index]; if (row) this.keys.set(row.id, item.key) })
    if (!this.activate) return 'saved'
    this.activate = false
    return this.activateCopy(this.activeRev)
  }

  /**
   * @param activeRev - Selection shown to the user, or undefined to check an uncertain outcome without switching.
   * @returns The confirmed selection or a notice requiring a new decision. Never rewrites modules.
   */
  async activateCopy(activeRev: number | undefined): Promise<'saved' | ActivationNotice> {
    if (activeRev === undefined) return this.checkActivation()
    try {
      this.pack = await this.actions.activatePackage(this.pack.id, this.pack.rev, activeRev)
      return 'saved'
    } catch {
      // A lost response can also mean activation succeeded.
      return this.checkActivation()
    }
  }

  private async checkActivation(): Promise<'saved' | ActivationNotice> {
    let catalog: PromptCatalog
    try {
      catalog = await this.actions.catalog()
    } catch {
      return { kind: 'unknown' }
    }
    const copy = catalog.packages.find(item => item.id === this.pack.id)
    if (copy?.rev !== this.pack.rev) return { kind: 'changed' }
    this.pack = copy
    if (copy.active) return 'saved'
    const current = catalog.packages.find(item => item.active)
    if (!current) return { kind: 'unknown' }
    return { kind: 'inactive', current, activeRev: catalog.activeRev }
  }
}
