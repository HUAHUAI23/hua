import { SELF_PROMPTED_CHAIN_KEYS, type ChainCatalogEntry, type ChainKey } from '@mina/contracts/modules/agent/chain'

import { HttpError } from '../../../lib/http/http-error'
import {
  chainCatalogEntryFromDefinition,
  type ChainExecutor,
  type ChainModule,
  type ChainRuntimeDeps,
} from './chain-module'

/**
 * Immutable lookup over the chain modules assembled in `chains/index.ts`.
 * Catalog membership and execution truth come from the same module
 * list, so a chain is implemented if and only if it is registered.
 */
export class ChainRegistry {
  private readonly modulesByKey: ReadonlyMap<ChainKey, ChainModule>

  constructor(modules: ChainModule[]) {
    this.modulesByKey = new Map(modules.map((module) => [module.definition.key, module]))
  }

  list(): ChainModule[] {
    return [...this.modulesByKey.values()]
  }

  get(chainKey: ChainKey): ChainModule {
    const module = this.modulesByKey.get(chainKey)
    if (!module) {
      throw new HttpError(404, 'AGENT_CHAIN_UNKNOWN', {
        fallbackMessage: `Agent chain is not known: ${chainKey}.`,
        messageKey: 'api_error_agent_chain_unknown',
        params: { chainKey },
      })
    }
    return module
  }

  /** Chains whose prompts live in prompt packages; free chat's own chains carry theirs in the conversation. */
  packChains(): ChainModule[] {
    return this.list().filter((module) => !(SELF_PROMPTED_CHAIN_KEYS as readonly ChainKey[]).includes(module.definition.key))
  }

  /** Chains a person picks in a workbench; free chat's own chains run only inside free chat. */
  catalog(): ChainCatalogEntry[] {
    return this.packChains().map((module) => chainCatalogEntryFromDefinition(module.definition))
  }

  createExecutors(deps: ChainRuntimeDeps): ReadonlyMap<ChainKey, ChainExecutor> {
    return new Map(this.list().map((module) => [module.definition.key, module.createExecutor(deps)]))
  }
}
