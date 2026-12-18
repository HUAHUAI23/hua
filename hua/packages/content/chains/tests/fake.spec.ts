/** 将内存链服务绑定到 Host，工作台入口只交给契约测试。 */
import { Context } from '@deepseek-ai/cordis'
import { createFakeChains } from '@hua/chains'
import { createFakeDocuments } from '@hua/documents'
import { createFakeStoryAssets } from '@hua/story-assets'
import { createFakeStyleProfiles } from '@hua/style-profiles'
import { describe, onTestFinished } from 'vitest'
import { chainsContract } from './contract.ts'

describe('ctx.chains 内存服务', () => {
  chainsContract(({ insertPlan, onDocumentCommit, ...options }) => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const targets = {
      documents: createFakeDocuments({ emit: onDocumentCommit }), storyAssets: createFakeStoryAssets(),
      styleProfiles: createFakeStyleProfiles(), insertPlan,
      generation: { spec: (key: import('@hua/contracts').ModelKey) => ({
        key, kind: 'video' as const, displayName: '视频', apiFormats: [], capabilities: { outputKind: 'video' as const },
        pricing: { currency: 'CNY' },
      }) },
      resolveBinding: () => undefined,
    }
    const { chains, playbooks } = createFakeChains({ ...options, targets })
    ctx.provide('chains', chains)
    return { chains: ctx.chains, playbooks, ...targets }
  })
})
