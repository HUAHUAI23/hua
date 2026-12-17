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

/** 一种语言下一条链的有序默认模块，摘要包含顺序、键、名称、启用状态及正文。 */
export interface PromptPack {
  readonly order: readonly string[]
  readonly byKey: Readonly<Record<string, PromptModule>>
  readonly digest: string
}

export type PromptPackIndex = Readonly<Record<PromptLocale, Readonly<Record<PromptChainKey, PromptPack>>>>
