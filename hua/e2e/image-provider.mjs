/** Test profile only. Route the built OpenAI Images caller to the loopback recording. */
import { newConnectionId } from '../packages/foundation/ids/lib/index.js'
import { createGenerationRouteResolver } from '../packages/generation/generation-route/lib/index.js'
import { createCaller } from '../packages/generation/generation-openai-images/lib/types/caller.js'
import { openAIImageSpec, format } from '../packages/generation/generation-openai-images/lib/types/model.js'

export const inject = ['connections', 'generation']

export function apply(ctx) {
  const { HUA_MOCK_IMAGE_URL: endpoint, HUA_MOCK_API_KEY: value } = process.env
  if (process.env.HUA_MODEL_MODE !== 'mock' || !value || !/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)) {
    throw new Error('Expected local image replay server')
  }
  const baseUrl = 'https://images.example.test/v1'
  const url = new URL(baseUrl + '/images/generations')
  const caller = createCaller(({ transport }) => ({ url, transport }))
  ctx.effect(() => ctx.generation.models.register(openAIImageSpec), 'replay image spec')
  ctx.effect(() => ctx.generation.registerCaller(format, caller.key, caller), 'replay image caller')
  ctx.effect(() => ctx.connections.selector.register({
    id: newConnectionId(), source: 'byok', kind: 'image', upstream: 'openai', format, baseUrl,
    models: [caller.key], secretRef: 'HUA_IMAGE_FIXTURE', weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  }), 'replay BYOK connection')
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'stop image replay')
  ctx.provide('generationRouteResolver', createGenerationRouteResolver(ctx.connections, {
    resolve: async () => ({ source: 'keychain', value }),
  }, {
    async request(request, init) {
      if (request.url !== url.href) throw new Error('Unexpected image URL')
      return fetch(endpoint + url.pathname, {
        method: request.method, headers: request.headers, body: await request.text(), redirect: 'error', signal: init.signal,
      })
    },
  }, lifetime.signal))
}
