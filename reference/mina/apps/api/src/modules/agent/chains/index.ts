import { ChainRegistry } from '../core/chain-registry'
import { assetCurationChain } from './assets/curation/chain'
import { assetExtractChain } from './assets/extract/chain'
import { generalConversationChain } from './conversation/general/chain'
import { freeConversationChain } from './conversation/free/chain'
import { compactConversationChain } from './conversation/compact/chain'
import { agentTurnChain } from './agent/turn/chain'
import { singleShotProductionChain } from './production/single-shot/chain'
import { nodeFormReviseChain } from './production/node-form-revise/chain'
import { styleBindChain } from './style/bind/chain'
import { storyboardToVideoChain } from './production/storyboard-to-video/chain'
import { episodePlanChain } from './writing/episode-plan/chain'
import { episodeBreakdownChain } from './writing/episode-breakdown/chain'
import { referenceAnalyzeChain } from './reference/analyze/chain'
import { productionReviewChain } from './production/review/chain'
import { productionWatchChain } from './production/watch/chain'
import { novelWritingChain } from './writing/novel/chain'
import { screenplayWritingChain } from './writing/screenplay/chain'
import { storyboardWritingChain } from './writing/storyboard/chain'

/**
 * The chain composition root. Adding a chain means adding its package
 * directory and one entry here; catalog membership and execution truth
 * are the same list.
 */
export const chainRegistry = new ChainRegistry([
  generalConversationChain,
  novelWritingChain,
  screenplayWritingChain,
  storyboardWritingChain,
  episodeBreakdownChain,
  episodePlanChain,
  assetCurationChain,
  assetExtractChain,
  styleBindChain,
  singleShotProductionChain,
  nodeFormReviseChain,
  storyboardToVideoChain,
  freeConversationChain,
  compactConversationChain,
  agentTurnChain,
  referenceAnalyzeChain,
  productionReviewChain,
  productionWatchChain,
])
