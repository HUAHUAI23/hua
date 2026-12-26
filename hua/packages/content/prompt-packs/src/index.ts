/** CHN 内置提示词，只读取构建时生成的模块。 */
import { promptPackIndex } from './generated.ts'
import type { Context } from '@deepseek-ai/cordis'
import '@hua/db'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { PROMPT_PACK_MIGRATIONS } from './migrations.ts'
import { createPromptPacksService, type ProtocolReader } from './service.ts'
import { PromptPackError, type PromptPacks } from './contract.ts'
import { promptChainKeys, promptLocales } from './types.ts'
import type {
  ModuleSaveResult, PackageSaveResult, PromptCatalog, PromptModuleDraft, PromptPackage,
  PromptPackageInfo, PromptPackageView, PromptPreview,
  PromptChainKey,
  PromptLocale,
  PromptModule,
  PromptModuleInput,
  PromptModuleVersion,
  SelectedPromptModule,
  PromptPack,
  PromptProtocols,
} from './types.ts'

export { assemblePrompt } from './assembly.ts'
export * from './types.ts'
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
    promptProtocols: ProtocolReader
  }
}

/** Register the prompt override migration, backup table and Host service. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('prompt_packs', PROMPT_PACK_MIGRATIONS), 'prompt pack migrations')
  ctx.effect(() => ctx.huaDb.registerBackupTable({ table: 'prompt_modules', entityType: 'prompt_module' }), 'prompt modules')
  ctx.effect(() => ctx.huaDb.registerBackupTable({ table: 'prompt_packages', entityType: 'prompt_package' }), 'prompt packages')
  new PromptPacksController(ctx, createPromptPacksService(ctx.huaDb,
    (chain, locale) => ctx.get('promptProtocols')?.(chain, locale)))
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
  private readonly lifetime = new AbortController()
  private readonly changes = new Set<(chain: PromptChainKey, locale: PromptLocale) => void>()

  constructor(ctx: Context, private readonly service: PromptPacks) {
    super(ctx, 'promptPacks')
    ctx.effect(() => () => { this.lifetime.abort() }, 'prompt pack watchers')
  }

  private requireOwner(): void {
    const peer = this.ctx.invocation?.peer
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- other packages merge non-owner kinds into PrincipalMap.
    if (peer && (peer.principal.kind !== 'owner' || peer.signal.aborted)) {
      throw new PromptPackError('HUA_PROMPT_PACK_FORBIDDEN')
    }
  }

  @Remote
  catalog(): PromptCatalog {
    this.requireOwner()
    return this.service.catalog()
  }

  capture(chain: PromptChainKey, locale: PromptLocale): PromptPackageView {
    this.requireOwner()
    return this.service.capture(chain, locale)
  }

  @Remote
  readPackage(id: string, chain: PromptChainKey, locale: PromptLocale): PromptPackageView {
    this.requireOwner()
    return this.service.readPackage(id, chain, locale)
  }

  @Remote
  preview(id: string, chain: PromptChainKey, locale: PromptLocale): PromptPreview {
    this.requireOwner()
    return this.service.preview(id, chain, locale)
  }

  @Remote
  createPackage(info: PromptPackageInfo): PromptPackage {
    this.requireOwner()
    return this.service.createPackage(info)
  }

  @Remote
  copyPackage(id: string, name: string, expectedRev: number): PromptPackage {
    this.requireOwner()
    return this.service.copyPackage(id, name, expectedRev)
  }

  @Remote
  updatePackage(id: string, info: PromptPackageInfo, expectedRev: number): PackageSaveResult {
    this.requireOwner()
    return this.service.updatePackage(id, info, expectedRev)
  }

  @Remote
  deletePackage(id: string, expectedRev: number): void {
    this.requireOwner()
    this.service.deletePackage(id, expectedRev)
  }

  @Remote
  activatePackage(id: string, expectedRev: number, activeRev: number): PromptPackage {
    this.requireOwner()
    const pack = this.service.activatePackage(id, expectedRev, activeRev)
    this.notifySelection()
    return pack
  }

  private notifySelection(): void {
    for (const changed of this.changes) {
      for (const chain of promptChainKeys) for (const locale of promptLocales) changed(chain, locale)
    }
  }

  @Remote
  exportPackage(id: string): string {
    this.requireOwner()
    return this.service.exportPackage(id)
  }

  @Remote
  importPackage(data: string): PromptPackage {
    this.requireOwner()
    return this.service.importPackage(data)
  }

  @Remote
  replaceModules(id: string, chain: PromptChainKey, locale: PromptLocale, items: readonly PromptModuleDraft[], expectedRev: number): ModuleSaveResult {
    this.requireOwner()
    const result = this.service.replaceModules(id, chain, locale, items, expectedRev)
    if (result.status === 'saved' && result.view.pack.active) {
      for (const changed of this.changes) changed(chain, locale)
    }
    return result
  }

  @Remote
  list(chain: PromptChainKey, locale: PromptLocale): readonly SelectedPromptModule[] {
    this.requireOwner()
    return this.service.list(chain, locale)
  }

  @Remote
  save(chain: PromptChainKey, locale: PromptLocale, moduleKey: string, input: PromptModuleInput, expected: PromptModuleVersion): SelectedPromptModule {
    this.requireOwner()
    const state = this.service.save(chain, locale, moduleKey, input, expected)
    if (state.activeRev !== expected.activeRev) {
      this.notifySelection()
    } else if (state.rev !== expected.rev) {
      for (const changed of this.changes) changed(chain, locale)
    }
    return state
  }

  @Remote
  reset(chain: PromptChainKey, locale: PromptLocale, moduleKey: string, expected: PromptModuleVersion): SelectedPromptModule {
    this.requireOwner()
    const state = this.service.reset(chain, locale, moduleKey, expected)
    if (state.rev !== expected.rev) {
      for (const changed of this.changes) changed(chain, locale)
    }
    return state
  }

  /** 首次订阅与重连返回当前清单，后续合并同一语言、同一链的连续修改。 */
  @Remote({ mode: 'stream' })
  async *watch(chain: PromptChainKey, locale: PromptLocale, signal: AbortSignal): AsyncIterable<readonly SelectedPromptModule[]> {
    this.requireOwner()
    const stop = AbortSignal.any([signal, this.lifetime.signal])
    let next = Promise.withResolvers<void>()
    const changed = (key: PromptChainKey, language: PromptLocale): void => {
      if (key === chain && language === locale) next.resolve()
    }
    const wake = (): void => { next.resolve() }
    this.changes.add(changed)
    stop.addEventListener('abort', wake, { once: true })
    try {
      while (!stop.aborted) {
        yield this.list(chain, locale)
        await next.promise
        next = Promise.withResolvers<void>()
      }
    } finally {
      stop.removeEventListener('abort', wake)
      this.changes.delete(changed)
    }
  }

  /** Assemble with code-owned protocol ends on the Host. */
  assemble(chain: PromptChainKey, locale: PromptLocale, protocols: PromptProtocols): string {
    return this.service.assemble(chain, locale, protocols)
  }
}
