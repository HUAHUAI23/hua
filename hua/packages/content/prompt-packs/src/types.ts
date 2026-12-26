/** CHN §1 的 mina 入口键决定构建范围和输出顺序。 */
export const promptChainKeys = [
  'writing.screenplay',
  'style.bind',
  'assets.extract',
  'writing.storyboard',
  'production.storyboard_to_video',
  'production.review',
  'production.watch',
] as const

export const promptLocales = ['zh-Hans', 'en'] as const
export type PromptLocale = typeof promptLocales[number]
export type PromptChainKey = typeof promptChainKeys[number]

/** 内置模块的正文、默认启用状态和正文摘要。 */
export interface PromptModule {
  readonly key: string
  readonly name: string
  readonly content: string
  readonly isEnabled: boolean
  readonly digest: string
}

/** User-editable fields for one prompt module override. */
export interface PromptModuleInput {
  readonly content: string
  readonly isEnabled: boolean
}

/** Built-in module combined with its optional persisted override revision. */
export interface PromptModuleState extends PromptModule, PromptModuleInput {
  readonly source: 'default' | 'override'
  readonly rev: number | null
}

/** 设置页读取模块时的生效包、选择版本和模块修订号。 */
export interface PromptModuleVersion {
  readonly packageId: string
  readonly activeRev: number
  readonly rev: number | null
}

/** 仅供编辑生效包使用，选择版本不参与链快照或内容摘要。 */
export interface SelectedPromptModule extends PromptModuleState, PromptModuleVersion {}

/** Code-owned protocol ends surrounding the user-editable module layer. */
export interface PromptProtocols {
  readonly system: string
  readonly output: string
}

/** Input to the deterministic three-layer prompt assembly. */
export interface PromptAssemblyInput {
  readonly locale: PromptLocale
  readonly modules: readonly PromptModuleState[]
  readonly protocols: PromptProtocols
}

/** 一种语言下一条链的有序默认模块，摘要包含顺序、键、名称、启用状态及正文。 */
export interface PromptPack {
  readonly order: readonly string[]
  readonly byKey: Readonly<Record<string, PromptModule>>
  readonly digest: string
}

export type PromptPackIndex = Readonly<Record<PromptLocale, Readonly<Record<PromptChainKey, PromptPack>>>>

/** 可移植的模块，省略 key 表示新增。 */
export interface PromptModuleDraft extends PromptModuleInput {
  readonly key?: string | undefined
  readonly name: string
}

export interface PromptPackageInfo {
  readonly name: string
  readonly description: string
}

export interface PromptPackage extends PromptPackageInfo {
  readonly id: string
  readonly rev: number
  readonly builtin: boolean
  readonly active: boolean
  readonly moduleCount: number
}

/** 切包与修改正文各自比较版本。 */
export interface PromptCatalog {
  readonly activeRev: number
  readonly packages: readonly PromptPackage[]
}

export interface PromptPackageView {
  readonly pack: PromptPackage
  readonly modules: readonly PromptModuleState[]
}

export interface PromptPreview {
  readonly system: string
  readonly modules: string
  readonly output: string
  readonly prompt: string
}

/** 冲突时不写库，保留提交的草稿和当前内容。 */
export type ModuleSaveResult =
  | { readonly status: 'saved'; readonly view: PromptPackageView }
  | { readonly status: 'conflict'; readonly view: PromptPackageView; readonly draft: readonly PromptModuleDraft[] }

export type PackageSaveResult =
  | { readonly status: 'saved'; readonly pack: PromptPackage }
  | { readonly status: 'conflict'; readonly pack: PromptPackage; readonly draft: PromptPackageInfo }
