/** CHN 内置提示词，只读取构建时生成的模块。 */
import { promptPackIndex } from './generated.ts'
import type { Context } from '@deepseek-ai/cordis'
import '@hua/db'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { PROMPT_PACK_MIGRATIONS } from './migrations.ts'
import { createPromptPacksService } from './service.ts'
import type { PromptPacks } from './contract.ts'
import type {
  PromptChainKey,
  PromptLocale,
  PromptModule,
  PromptModuleInput,
  PromptModuleState,
  PromptPack,
  PromptProtocols,
} from './types.ts'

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
export * from './contract.ts'
export { createPromptPacksService } from './service.ts'
export { PROMPT_PACK_MIGRATIONS } from './migrations.ts'

/** Migration and service plugin name. */
export const name = 'hua-prompt-packs'
/** This plugin requires the local database. */
export const inject = ['huaDb']

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Prompt module overrides and layered assembly. */
    promptPacks: PromptPacks
  }
}

/** Register the prompt override migration, backup table and Host service. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('prompt_packs', PROMPT_PACK_MIGRATIONS), 'prompt pack migrations')
  ctx.effect(() => ctx.huaDb.registerBackupTable({ table: 'prompt_modules', entityType: 'prompt_module' }), 'prompt modules')
  new PromptPacksController(ctx, createPromptPacksService(ctx.huaDb))
}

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

/** Remote facade exposing the Host prompt service to a client. */
export class PromptPacksController extends TypertRemoteService implements PromptPacks {
  constructor(ctx: Context, private readonly service: PromptPacks) {
    super(ctx, 'promptPacks')
  }

  @Remote
  list(chain: PromptChainKey, locale: PromptLocale): readonly PromptModuleState[] {
    return this.service.list(chain, locale)
  }

  @Remote
  save(chain: PromptChainKey, locale: PromptLocale, moduleKey: string, input: PromptModuleInput, expectedRev: number | null): PromptModuleState {
    return this.service.save(chain, locale, moduleKey, input, expectedRev)
  }

  @Remote
  reset(chain: PromptChainKey, locale: PromptLocale, moduleKey: string, expectedRev: number | null): PromptModuleState {
    return this.service.reset(chain, locale, moduleKey, expectedRev)
  }

  /** Assemble with code-owned protocol ends on the Host. */
  assemble(chain: PromptChainKey, locale: PromptLocale, protocols: PromptProtocols): string {
    return this.service.assemble(chain, locale, protocols)
  }
}
