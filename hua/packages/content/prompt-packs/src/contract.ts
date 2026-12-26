/** Host contract for scoped user overrides of the built-in prompt modules. */
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'
import { assemblePrompt } from './assembly.ts'
import type {
  ModuleSaveResult, PackageSaveResult, PromptCatalog, PromptModuleDraft, PromptPackage,
  PromptPackageInfo, PromptPackageView, PromptPreview,
  PromptAssemblyInput,
  PromptChainKey,
  PromptLocale,
  PromptModuleInput,
  PromptModuleState,
  PromptProtocols,
} from './types.ts'

/** Input accepted by a prompt module save. */
export const PromptModuleInputSchema = z.strictObject({
  content: z.string().trim().min(1).max(50_000),
  isEnabled: z.boolean(),
})

/** Parse caller or durable JSON input into normalized prompt module fields. */
export function parsePromptModuleInput(value: unknown): PromptModuleInput {
  const parsed = PromptModuleInputSchema.parse(value)
  return { content: parsed.content, isEnabled: parsed.isEnabled }
}

/** Stable failures raised by prompt module reads and writes. */
export const HUA_PROMPT_PACK_ERROR_CODES = [
  'HUA_PROMPT_PACK_INVALID_INPUT',
  'HUA_PROMPT_PACK_NOT_FOUND',
  'HUA_PROMPT_PACK_ACTIVE',
  'HUA_PROMPT_PACK_PROTOCOL_UNAVAILABLE',
  'HUA_PROMPT_PACK_FORBIDDEN',
  'HUA_PROMPT_PACK_MODULE_NOT_FOUND',
  'HUA_PROMPT_PACK_REV_CONFLICT',
  'HUA_PROMPT_PACK_STORAGE_FAILED',
] as const

/** Prompt module failure discriminator. */
export type PromptPackErrorCode = typeof HUA_PROMPT_PACK_ERROR_CODES[number]

/** Error raised by prompt module validation, lookup and optimistic writes. */
export class PromptPackError extends HarnessError {
  override readonly code: PromptPackErrorCode

  constructor(code: PromptPackErrorCode, readonly currentRev?: number | null, options?: ErrorOptions) {
    super(code, code, options)
    this.name = 'PromptPackError'
    this.code = code
  }
}

/** Host service for built-in modules and local user overrides. */
export interface PromptPacks {
  catalog(): PromptCatalog
  readPackage(id: string, chain: PromptChainKey, locale: PromptLocale): PromptPackageView
  capture(chain: PromptChainKey, locale: PromptLocale): PromptPackageView
  createPackage(info: PromptPackageInfo): PromptPackage
  copyPackage(id: string, name: string, expectedRev: number): PromptPackage
  updatePackage(id: string, info: PromptPackageInfo, expectedRev: number): PackageSaveResult
  deletePackage(id: string, expectedRev: number): void
  activatePackage(id: string, expectedRev: number, activeRev: number): PromptPackage
  exportPackage(id: string): string
  importPackage(data: string): PromptPackage
  replaceModules(id: string, chain: PromptChainKey, locale: PromptLocale, items: readonly PromptModuleDraft[], expectedRev: number): ModuleSaveResult
  preview(id: string, chain: PromptChainKey, locale: PromptLocale): PromptPreview
  /**
   * @param chain - The CHN chain key.
   * @param locale - The prompt language.
   * @returns Built-in modules merged with the locale-specific override rows.
   */
  list(chain: PromptChainKey, locale: PromptLocale): readonly PromptModuleState[]
  /**
   * @param chain - The CHN chain key.
   * @param locale - The prompt language.
   * @param moduleKey - Stable built-in module key.
   * @param input - New user-editable content and enabled state.
   * @param expectedRev - `null` for a new row, otherwise its current revision.
   * @returns The saved module state.
   */
  save(
    chain: PromptChainKey,
    locale: PromptLocale,
    moduleKey: string,
    input: PromptModuleInput,
    expectedRev: number | null,
  ): PromptModuleState
  /**
   * @param chain - The CHN chain key.
   * @param locale - The prompt language.
   * @param moduleKey - Stable built-in module key.
   * @param expectedRev - Current override revision, or `null` when no row exists.
   * @returns The built-in state after removing the override.
   */
  reset(chain: PromptChainKey, locale: PromptLocale, moduleKey: string, expectedRev: number | null): PromptModuleState
  /**
   * @param chain - The CHN chain key.
   * @param locale - The prompt language.
   * @param protocols - Code-owned protocol ends.
   * @returns The deterministic three-layer prompt for the current module snapshot.
   */
  assemble(chain: PromptChainKey, locale: PromptLocale, protocols: PromptProtocols): string
}

/** Assemble a supplied snapshot without reading or writing the database. */
export function assemblePromptSnapshot(
  locale: PromptLocale,
  modules: readonly PromptModuleState[],
  protocols: PromptProtocols,
): string {
  const input: PromptAssemblyInput = { locale, modules, protocols }
  return assemblePrompt(input)
}
