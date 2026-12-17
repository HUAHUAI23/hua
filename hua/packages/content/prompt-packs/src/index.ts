/** CHN 内置提示词，只读取构建时生成的模块。 */
import { promptPackIndex } from './generated.ts'
import type { PromptChainKey, PromptLocale, PromptModule, PromptPack } from './types.ts'

export { assemblePrompt } from './assembly.ts'
export {
  promptChainKeys,
  promptLocales,
  type PromptAssemblyInput,
  type PromptChainKey,
  type PromptLocale,
  type PromptModule,
  type PromptModuleInput,
  type PromptModuleState,
  type PromptPack,
  type PromptProtocols,
} from './types.ts'

/**
 * @param chain mina 入口键。
 * @param locale 提示词语言。
 * @returns 包含默认停用模块的有序索引。
 */
export function getPromptPack(chain: PromptChainKey, locale: PromptLocale): PromptPack {
  return promptPackIndex[locale][chain]
}

/**
 * @param chain mina 入口键。
 * @param locale 提示词语言。
 * @param key 模块稳定键。
 * @returns 内置模块。未知键会报错。
 */
export function getPromptModule(chain: PromptChainKey, locale: PromptLocale, key: string): PromptModule {
  const { byKey } = getPromptPack(chain, locale)
  const item = byKey[key]
  if (!item || !Object.hasOwn(byKey, key)) throw new Error(`${locale}/${chain}: missing module ${key}`)
  return item
}
