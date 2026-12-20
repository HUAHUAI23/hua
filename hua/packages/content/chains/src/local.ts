/** Host 的七链装配入口。缺少实现或协议时在加载阶段失败。 */
import { assetsExtractChain } from './chains/assets-extract/chain.ts'
import { shotsCompileChain } from './chains/shots-compile/chain.ts'
import { styleChain } from './chains/style/chain.ts'
import { reviewChain } from './production/review/chain.ts'
import { watchChain } from './production/watch/chain.ts'
import { ChainRegistry } from './registry.ts'
import { screenplayChain } from './writing/screenplay/chain.ts'
import { storyboardChain } from './writing/storyboard/chain.ts'

/** 目录、报价和本地 job 共用同一组模块。 */
export const localChains = new ChainRegistry([
  screenplayChain, styleChain, assetsExtractChain, storyboardChain, shotsCompileChain, reviewChain, watchChain,
])
