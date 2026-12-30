/** Test profile only. Route the built OpenAI Images caller to the loopback recording. */
import { writeFileSync } from 'node:fs'
import { newConnectionId } from '../packages/foundation/ids/lib/index.js'
import { createGenerationRouteResolver } from '../packages/generation/generation-route/lib/index.js'
import { createCaller } from '../packages/generation/generation-openai-images/lib/types/caller.js'
import { imageVendor } from '../packages/generation/generation-openai-images/lib/index.js'
import { format } from '../packages/generation/generation-openai-images/lib/types/model.js'

export const inject = ['connections', 'generation']

export function apply(ctx) {
  const { HUA_MOCK_IMAGE_URL: endpoint, HUA_MOCK_API_KEY: value } = process.env
  if (process.env.HUA_MODEL_MODE !== 'mock' || !value || !/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)) {
    throw new Error('Expected local image replay server')
  }
  if (process.env.HUA_TEST_HOST_PID_FILE) writeFileSync(process.env.HUA_TEST_HOST_PID_FILE, String(process.pid))
  const baseUrl = 'https://images.example.test/v1'
  const url = new URL(baseUrl + '/images/generations')
  const receiptPrefix = url.href + '/receipt/'
  const pollPrefix = url.href + '/poll/'
  const baseCaller = createCaller(({ transport, submissionToken }) => ({
    url,
    transport: {
      request(requestUrl, init) {
        const headers = new Headers(init.headers)
        if (submissionToken) headers.set('x-hua-submission-token', submissionToken)
        return transport.request(requestUrl, { ...init, headers })
      },
    },
  }))
  async function readReplayResult(response) {
    if (response.status === 404) return undefined
    if (!response.ok) throw new Error('Unexpected replay status: ' + String(response.status))
    const json = await response.json()
    const image = json?.data?.[0]?.b64_json
    if (typeof image !== 'string') throw new Error('Invalid replay payload')
    return {
      status: 'succeeded',
      outputs: [{ url: `data:image/png;base64,${image}`, mimeType: 'image/png' }],
      ...(json.usage === undefined ? {} : { usage: json.usage }),
    }
  }
  const caller = {
    ...baseCaller,
    async start(task, context) {
      const result = await baseCaller.start(task, context)
      if (process.env.HUA_MOCK_IMAGE_ASYNC === '1') {
        return { status: 'running', providerTaskId: context.submissionToken, retryAfterMs: 100 }
      }
      return result
    },
    async poll(_task, context) {
      const response = await context.transport.request(new URL(pollPrefix + encodeURIComponent(context.providerTaskId)), {
        method: 'GET',
        signal: context.signal,
      })
      const result = await readReplayResult(response)
      if (!result) throw new Error('Missing replay poll result')
      return { ...result, providerTaskId: context.providerTaskId }
    },
    async queryByToken(_task, context) {
      const response = await context.transport.request(new URL(receiptPrefix + encodeURIComponent(context.submissionToken)), {
        method: 'GET',
        signal: context.signal,
      })
      return readReplayResult(response)
    },
  }
  ctx.effect(() => ctx.connections.registerGenerationVendor(imageVendor(caller)), 'replay image vendor')
  if (process.env.HUA_MOCK_IMAGE_CONNECTION !== '0') ctx.effect(() => ctx.connections.selector.register({
    id: process.env.HUA_MOCK_CONNECTION_ID || newConnectionId(), source: 'byok', kind: 'image', vendor: 'openai', upstream: 'openai', format, baseUrl,
    models: [caller.key], secretRef: 'HUA_IMAGE_FIXTURE', weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  }), 'replay BYOK connection')
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'stop image replay')
  const credentials = process.env.HUA_MOCK_IMAGE_DESKTOP_CREDENTIALS === '1' ? ctx.get('credentials') : {
    resolve: async () => ({ source: 'keychain', value }),
  }
  if (!credentials) throw new Error('Expected Host credentials for the image replay')
  ctx.provide('generationRouteResolver', createGenerationRouteResolver(ctx.connections, credentials, {
    async request(request, init) {
      if (request.url !== url.href && !request.url.startsWith(receiptPrefix) && !request.url.startsWith(pollPrefix)) {
        throw new Error('Unexpected image URL')
      }
      const target = new URL(request.url)
      return fetch(endpoint + target.pathname, {
        method: request.method,
        headers: request.headers,
        ...(request.method === 'GET' ? {} : { body: await request.text() }),
        redirect: 'error',
        signal: init.signal,
      })
    },
  }, lifetime.signal))
}
