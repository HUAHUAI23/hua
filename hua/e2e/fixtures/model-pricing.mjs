/** 仅用于产品界面验收。模拟可信连接和免费报价，不注册收费调用。 */
import { openAIImageSpec } from '../../packages/generation/generation-openai-images/lib/types/model.js'

export const inject = ['connections', 'generation']

export function apply(ctx) {
  if (process.env.HUA_MODEL_MODE !== 'mock') throw new Error('Only available in mock mode')
  for (const [kind, model] of [['llm', 'mock-model'], ['image', openAIImageSpec.key]]) {
    ctx.effect(() => ctx.connections.registerCloudConnection({
      kind, gatewayBaseUrl: 'https://gateway.example.test', models: [model],
    }), 'model pricing test connection')
  }
  ctx.effect(() => ctx.generation.registerCloudQuoter(async ({ model, spec, metrics }) => {
    if (model !== openAIImageSpec.key || !spec?.size || !spec.quality || 'prompt' in spec) {
      throw new Error('Unexpected cloud pricing parameters')
    }
    return {
      currency: 'HUA_CREDIT', amount: 24, metrics, spec,
      cloud: { accountId: 'test', environment: 'test', priceVersion: '1', expiresAt: Date.now() + 60_000 },
    }
  }), 'model pricing test estimate')
}
