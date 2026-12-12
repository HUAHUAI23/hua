import type { MarketShell } from '@mina/contracts/modules/market'
import type { MinaLocale } from '@mina/i18n'

import type { PromptPackageMarketRef } from '../repositories/prompt-modules.repository'

/** A market package's prompts for the studio chains, as of its current approved version. */
export interface ResolvedStudioPackage {
  chains: Record<string, Array<{ name: string; content: string; isEnabled: boolean }>>
  locale: MinaLocale
  visibility: 'public' | 'hidden'
  /** On a trial: the chains the seller opened. */
  trialChains?: string[]
}

/**
 * The creative market as the agent sees it. The agent never imports the market: the composition
 * root adapts the market's purchase service to this port.
 */
export interface AgentMarketPackages {
  resolve(accountId: string, ref: PromptPackageMarketRef): Promise<ResolvedStudioPackage | undefined>
  describe(accountId: string, refs: ReadonlyArray<PromptPackageMarketRef & { packageId: string }>): Promise<Map<string, MarketShell>>
}
