import type { MarketShell } from '@mina/contracts/modules/market'
import type { PlaybookStage, ScriptPlaybookModule } from '@mina/contracts/modules/screenwriting'
import type { MinaLocale } from '@mina/i18n'

import type { ScriptPlaybookMarketRef } from '../playbooks.repository'

/** A market method's stages and modules, as of the listing's current approved version. */
export interface ResolvedScriptMethod {
  versionId: string
  stageOrder: number[]
  stages: PlaybookStage[]
  modules: ScriptPlaybookModule[]
  locale: MinaLocale
  visibility: 'public' | 'hidden'
}

/**
 * The creative market as the screenwriting runtime sees it. Screenwriting never imports the
 * market: the composition root adapts the market's services to these ports.
 */
export interface ScriptMarketMethods {
  revision?(accountId: string, ref: ScriptPlaybookMarketRef): Promise<{ versionId: string; visibility: 'public' | 'hidden' } | undefined>
  resolve(accountId: string, ref: ScriptPlaybookMarketRef): Promise<ResolvedScriptMethod | undefined>
  describe(accountId: string, refs: ReadonlyArray<ScriptPlaybookMarketRef & { packageId: string }>): Promise<Map<string, MarketShell>>
}

/** Trial scripts: each step run spends a turn and must stay inside the trial stages. */
export interface ScriptMarketTrials {
  takeTurn(accountId: string, listingId: string, target: { stage: number }): Promise<void>
  assertStage(listingId: string, stage: number): Promise<void>
}
