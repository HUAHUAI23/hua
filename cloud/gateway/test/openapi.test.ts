import { expect, it } from 'bun:test'
import { z } from 'zod'
import { errors, gatewaySchemas } from '../src/contracts/http.ts'
import { generateOpenApi, output } from '../src/contracts/openapi.ts'

const published = await Bun.file(output).text()
const document = JSON.parse(published)

it('publishes a reproducible standalone gateway contract with desktop authentication', async () => {
  expect(published).toBe(await generateOpenApi())
  for (const [, pointer] of published.matchAll(/"\$ref": "#\/([^"]+)"/g)) {
    expect(document).toHaveProperty(pointer!.replaceAll('/', '.'))
  }
  expect(document.security).toEqual([{ bearerAuth: [] }])
  expect(document.components.securitySchemes.bearerAuth.scheme).toBe('bearer')
  expect(Object.keys(document.paths)).toHaveLength(7)
  for (const route of Object.values(document.paths)) {
    for (const operation of Object.values(route as object)) {
      expect(operation.parameters.slice(0, 3)).toEqual(['ClientPlatform', 'ClientVersion', 'ClientDeviceId']
        .map(name => ({ $ref: '#/components/parameters/' + name })))
      expect(operation.responses[401]).toBeDefined()
    }
  }
  for (const code of Object.keys(errors)) expect(JSON.stringify(document.paths)).toContain(code)
})

it('limits idempotency headers to charged POSTs and returns the same task for both GETs', () => {
  const paths = document.paths
  const key = expect.objectContaining({ name: 'Idempotency-Key', in: 'header', required: true })
  for (const path of ['/v1/chat/completions', '/v1/media/tasks']) {
    expect(paths[path].post.parameters).toContainEqual(key)
  }
  expect(paths['/v1/media/inputs'].post.parameters).not.toContainEqual(key)
  for (const suffix of ['by-key/{client_task_id}', '{id}']) {
    const route = paths['/v1/media/tasks/' + suffix]
    expect(Object.keys(route)).toEqual(['get'])
    expect(route.get.parameters).not.toContainEqual(key)
    expect(route.get.requestBody).toBeUndefined()
    expect(route.get.responses[200]).toEqual(paths['/v1/media/tasks'].post.responses[202])
    expect(route.get.responses[404].description).toBe('HUA_GW_NOT_FOUND')
  }
})

it('rejects unknown request fields, external input references, invalid keys and non-streaming chat', () => {
  const client_task_id = Bun.randomUUIDv7()
  const media = { client_task_id, kind: 'video', model: 'movie', params: {}, inputs: [] }
  const chat = { model: 'chat', messages: [{ role: 'user', content: 'sample' }], max_tokens: 16, stream: true }
  for (const schemas of [gatewaySchemas, {
    MediaTaskRequest: z.fromJSONSchema(document.components.schemas.MediaTaskRequest),
    ChatRequest: z.fromJSONSchema(document.components.schemas.ChatRequest),
  }]) {
    expect(schemas.MediaTaskRequest.parse(media)).toEqual(media)
    expect(schemas.ChatRequest.parse(chat)).toEqual(chat)
    for (const change of [{ inputs: ['https://example.invalid'] }, { client_task_id: crypto.randomUUID() }, { account_id: 'other' }]) {
      expect(schemas.MediaTaskRequest.safeParse({ ...media, ...change }).success).toBe(false)
    }
    expect(schemas.ChatRequest.safeParse({ ...chat, stream: false }).success).toBe(false)
  }
})
