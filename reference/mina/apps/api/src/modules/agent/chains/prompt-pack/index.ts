import { PromptPackChainKeySchema, type PromptPackChainKey } from '@mina/contracts/modules/agent/chain'
import { minaLocales, type MinaLocale } from '@mina/i18n'

import type { DefaultPromptModule } from '../../core/chain-module'
import { promptPackDescription, promptPackModulesByLocale, promptPackName } from './generated'

export { promptPackDescription, promptPackName }

export interface PromptPackScope {
  chainKey: PromptPackChainKey
  items: DefaultPromptModule[]
  locale: MinaLocale
}

/**
 * A chain's default pluggable modules, compiled from the markdown pack.
 * Chains wire this into `ChainPrompts.defaultModules` so the authored
 * markdown is the single source of truth for both the code defaults and
 * the seeded prompt package.
 */
export const promptPackModules = (chainKey: PromptPackChainKey) =>
  (locale: MinaLocale): DefaultPromptModule[] => promptPackModulesByLocale[locale][chainKey]

/** Every chain and locale in the pack, for the seed and for tests. */
export const promptPackScopes = (): PromptPackScope[] =>
  minaLocales.flatMap((locale) => PromptPackChainKeySchema.options.map((chainKey) => ({
    chainKey,
    items: promptPackModulesByLocale[locale][chainKey],
    locale,
  })))
