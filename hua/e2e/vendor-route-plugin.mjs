/** 仅供测试：对话仍用回放，生成使用产品的密钥读取和路由，只放行本机模拟厂商。 */
import { createGenerationRouteResolver } from '../packages/generation/generation-route/lib/index.js'

export const inject = ['connections', 'credentials', 'generation']

export function apply(ctx, { origin }) {
  if (process.env.HUA_MODEL_MODE !== 'mock' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) {
    throw new Error('Expected a loopback vendor in mock mode')
  }
  // 桌面端只在模拟模式加载测试补丁。装配完成后，Host 按真实模式测试连接和读取参考图。
  process.env.HUA_CLOUD_ENVIRONMENT = 'none'
  process.env.HUA_MODEL_MODE = 'real'
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'stop vendor requests')
  ctx.provide('generationRouteResolver', createGenerationRouteResolver(ctx.connections, ctx.credentials, {
    async request(input, init) {
      const request = new Request(input, init)
      if (new URL(request.url).origin !== origin) throw new Error('Unexpected vendor URL')
      return fetch(request)
    },
  }, lifetime.signal))
}
