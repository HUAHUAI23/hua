/** 本机中转使用与官方不同的根路径，经过实际的鉴权传输层。 */
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Context } from '@deepseek-ai/cordis'
import * as connections from '@hua/connections'
import { openTestDatabase } from '@hua/db'
import { type ConnectionRecord } from '@hua/connections'
import * as generation from '@hua/generation'
import * as openai from '@hua/generation-openai-images'
import { createGenerationRouteResolver } from '@hua/generation-route'
import { newConnectionId, newGenTaskId, newMediaObjectId } from '@hua/ids'
import { volcengineSeedance20Spec, volcengineSeedreamProSpec } from '@hua/generation-volcengine-ark'
import { createVolcengineArkSeedreamProCaller, VolcengineArkSeedanceCaller } from '@hua/provider-callers'
import { expect, it, onTestFinished, vi } from 'vitest'
import { binding } from './fixture.ts'

it('routes Seedream, Seedance and OpenAI generation and editing through a loopback relay', async () => {
  const calls: string[] = []
  const png = 'iVBORw0KGgo='
  let cancelled = false
  const relay = createServer((req, res) => {
    req.resume()
    calls.push(`${req.method} ${req.url}`)
    if (req.headers.authorization !== 'Bearer fixture') return res.writeHead(401).end()
    res.setHeader('content-type', 'application/json')
    if (req.method === 'DELETE') cancelled = true
    if (req.url === '/draw/seed') return res.end(JSON.stringify({ data: [{ url: 'https://media.test/image.png', size: '2048x2048', output_format: 'png' }] }))
    if (req.url?.startsWith('/open/')) return res.end(JSON.stringify({ data: [{ b64_json: png }] }))
    if (req.url === '/submit/motion') return res.end(JSON.stringify({ id: 'job-1' }))
    if (req.url === '/jobs/job-1') return res.end(JSON.stringify({ id: 'job-1', status: cancelled ? 'cancelled' : 'queued' }))
    return res.writeHead(404).end()
  })
  const ctx = new Context()
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await ctx.fiber.dispose()
    relay.close()
    await once(relay, 'close')
  })
  relay.listen(0, '127.0.0.1')
  await once(relay, 'listening')
  const address = relay.address()
  expect.assert(address && typeof address !== 'string')
  const baseUrl = `http://127.0.0.1:${address.port}/unused/prefix`
  await ctx.plugin(generation)
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  ctx.provide('huaDb', database)
  await ctx.plugin(connections)
  await ctx.plugin(openai)
  const service = ctx.generation
  const image = volcengineSeedreamProSpec.key
  const video = volcengineSeedance20Spec.key
  const gpt = openai.openAIImageSpec.key
  service.models.register(volcengineSeedreamProSpec)
  service.models.register(volcengineSeedance20Spec)
  const caller = new VolcengineArkSeedanceCaller(video)
  service.registerCaller(caller.format, image, createVolcengineArkSeedreamProCaller())
  service.registerCaller(caller.format, video, caller)
  const ark = { ...binding, baseUrl, format: caller.format, secretRef: 'FIXTURE' }
  const records: ConnectionRecord[] = [
    { ...ark, models: [image], modelAliases: { [image]: 'seed' }, endpoints: { imageGeneration: '/draw/{model}' } },
    { ...ark, id: newConnectionId(), kind: 'video', models: [video], modelAliases: { [video]: 'motion' },
      endpoints: { videoCreate: '/submit/{model}', videoQuery: '/jobs/{id}' } },
    { ...ark, id: newConnectionId(), format: 'openai-images', models: [gpt],
      endpoints: { imageGeneration: '/open/generate', imageEdit: '/open/edit' } },
  ]
  const signal = new AbortController().signal
  const resolver = createGenerationRouteResolver({ list: () => records }, {
    resolve: async () => ({ source: 'keychain', value: 'fixture' }),
  }, { request: fetch }, signal)
  const route = (index: number) => resolver.resolve(records[index]!, newGenTaskId(), 'attempt', signal)
  const params = { prompt: '海浪' }
  const imageRoute = await route(0)
  expect(await service.submit(service.validate({ model: image, params }), imageRoute)).toMatchObject({ status: 'succeeded' })
  await expect(imageRoute.transport.request(baseUrl + '/../../draw/other')).rejects.toThrow()
  const task = service.validate({ model: video, params: { ...params, durationSeconds: 5 } })
  const videoRoute = await route(1)
  expect(await service.submit(task, videoRoute)).toMatchObject({ providerTaskId: 'job-1' })
  const context = { ...videoRoute, providerTaskId: 'job-1' }
  const parsed = { ...task, config: task.parsedConfig }
  expect(await caller.poll(parsed, context)).toMatchObject({ status: 'queued' })
  await caller.cancel(parsed, context)
  const openRoute = { ...await route(2), resolveMedia: () => `data:image/png;base64,${png}` }
  for (const media of [[], [{ mediaObjectId: newMediaObjectId(), kind: 'image', role: 'reference' } as const]]) {
    expect(await service.submit(service.validate({ model: gpt, params, media }), openRoute)).toMatchObject({ status: 'succeeded' })
  }
  expect(calls).toEqual([
    'POST /draw/seed', 'POST /submit/motion', 'GET /jobs/job-1', 'GET /jobs/job-1', 'DELETE /jobs/job-1',
    'GET /jobs/job-1', 'POST /open/generate', 'POST /open/edit',
  ])
})
