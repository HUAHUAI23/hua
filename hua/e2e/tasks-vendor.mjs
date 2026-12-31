/** 仅供测试：注册模板里的 River 厂商和两个连接，请求只发往本机的模拟服务，由用例决定每个任务何时完成或失败。 */
import { newConnectionId } from '../packages/foundation/ids/lib/index.js'
import { createGenerationRouteResolver } from '../packages/generation/generation-route/lib/index.js'
import { apply as registerRiver } from '../packages/agent/skills/model-plugin/template/index.js'

export const inject = ['connections', 'generation']

export function apply(ctx, { origin }) {
  if (process.env.HUA_MODEL_MODE !== 'mock' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) {
    throw new Error('Expected a loopback vendor in mock mode')
  }
  registerRiver(ctx)
  for (const [kind, model] of [['image', 'still'], ['video', 'motion']]) {
    for (const upstream of ['River', 'River Studio']) {
      ctx.effect(() => ctx.connections.selector.register({
        id: newConnectionId(), source: 'byok', kind, vendor: 'river', pluginVendor: true, upstream, format: 'river-v1', baseUrl: `${origin}/v1`,
        models: [`${kind}/river/${model}`], secretRef: 'HUA_TASKS_FIXTURE', weight: 1, enabled: true, health: 'healthy', healthScore: 1,
      }), `${kind} ${upstream} connection`)
    }
  }
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'stop vendor requests')
  ctx.provide('generationRouteResolver', createGenerationRouteResolver(ctx.connections, {
    resolve: async () => ({ source: 'keychain', value: 'tasks-fixture' }),
  }, {
    async request(input, init) {
      const request = new Request(input, init)
      if (new URL(request.url).origin !== origin) throw new Error('Unexpected vendor URL')
      return fetch(request)
    },
  }, lifetime.signal))
}
