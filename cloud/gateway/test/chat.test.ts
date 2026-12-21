import { expect, it } from 'bun:test'
import { z } from 'zod'
import { gatewaySchemas, uuid } from '../src/contracts/http.ts'
import { output } from '../src/contracts/openapi.ts'
import { account, device } from './cloud-api-contract.ts'
import { readJson } from './http-contract.ts'
import { fixture } from './http-fixture.ts'

const document = JSON.parse(await Bun.file(output).text())
const path = '/v1/chat/completions'
const response = document.paths[path].post.responses[200]
const chatEvent = z.fromJSONSchema(document.components.schemas.ChatEvent)
const request = {
  model: 'chat', stream: true, max_tokens: 8, stream_options: { include_usage: true },
  messages: [{ role: 'user', content: 'private message' }],
}

for (const outcome of ['succeeded', 'interrupted', 'reconciling', 'upstreamError'] as const) {
  const status = outcome === 'upstreamError' ? 'reconciling' : outcome
  const scenario = outcome === 'upstreamError' ? 'a terminal error frame' : 'status ' + status
  it('streams and recovers a call with ' + scenario + ' without replaying text', async () => {
    const { gateway, owner, other, key, counts } = fixture()
    gateway.chatOutcome = outcome
    const stream = await owner(path, request, key)
    expect(stream.status).toBe(200)
    expect(stream.headers.get('Content-Type')).toBe('text/event-stream')
    expect(response.content['text/event-stream']['x-event-schema'].$ref).toBe('#/components/schemas/ChatEvent')
    const id = uuid.parse(stream.headers.get('X-Hua-Call-Id'))
    const raw = await stream.text()
    expect(raw.endsWith('\n\n')).toBe(true)
    expect(raw.endsWith('data: [DONE]\n\n')).toBe(outcome === 'succeeded')
    for (const event of raw.trimEnd().split('\n\n')) {
      expect(event.startsWith('data: ')).toBe(true)
      if (event === 'data: [DONE]') continue
      const frame = JSON.parse(event.slice(6))
      expect(chatEvent.parse(frame)).toEqual(frame)
      const parsed = gatewaySchemas.ChatEvent.parse(frame)
      expect('call_id' in parsed ? parsed.call_id : parsed.id).toBe(id)
    }

    const lookup = '/v1/chat/calls/' + key
    const call = await readJson(await owner(lookup), 200, 'ChatCall')
    expect(call).toMatchObject({ id, status })
    if (status === 'reconciling') {
      expect(call.billing).toMatchObject({ state: 'held', charged_amount: null, usage: null })
      expect(call.error_code).toBe('HUA_GW_OUTCOME_UNKNOWN')
    } else {
      expect(call.billing).toMatchObject({ state: 'settled', charged_amount: '6' })
    }
    const replay = await readJson(await owner(path, request, key), 409, 'GatewayError')
    expect(replay).toMatchObject({ code: 'HUA_GW_STREAM_NOT_REPLAYABLE', details: { id, status } })
    const changed = await readJson(await owner(path, { ...request, max_tokens: 9 }, key), 409, 'GatewayError')
    expect(changed.code).toBe('HUA_GW_KEY_CONFLICT')
    const missing = await readJson(await other(lookup), 404, 'GatewayError')
    expect(counts()).toEqual({ reservations: 1, submissions: 1 })
    const snapshot = { stream: raw.replaceAll(id, '<call>').split('\n\n'), call: { ...call, id: '<call>' }, missing }
    for (const privateValue of ['private message', account, device, id, key, 'Bearer ', 'Signature=']) {
      expect(JSON.stringify(snapshot)).not.toContain(privateValue)
    }
    expect(snapshot).toMatchSnapshot()
  })
}

it('sends final usage before [DONE] without requiring stream_options', async () => {
  const { owner, key } = fixture()
  const { model, messages, max_tokens, stream } = request
  const result = await owner(path, { model, messages, max_tokens, stream }, key)
  expect(result.status).toBe(200)
  const events = (await result.text()).trimEnd().split('\n\n')
  expect(events.at(-1)).toBe('data: [DONE]')
  const finalChunk = chatEvent.parse(JSON.parse(events.at(-2)!.slice(6)))
  expect(finalChunk).toMatchObject({
    choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
  })
})

it('rejects private error details in SSE frames', () => {
  const frame = { code: 'HUA_GW_OUTCOME_UNKNOWN', retryable: false, call_id: Bun.randomUUIDv7(), message: 'private message' }
  for (const schema of [gatewaySchemas.ChatEvent, chatEvent]) {
    expect(schema.safeParse(frame).success).toBe(false)
  }
})

it('rejects invalid chat keys, missing entitlement and insufficient balance before opening the stream', async () => {
  const { owner, key, gateway, api } = fixture()
  await readJson(await owner(path, request), 400, 'GatewayError')
  await readJson(await owner(path, { ...request, model: 'unknown' }, key), 403, 'GatewayError')
  api.credits.set(account, 0n)
  await readJson(await owner(path, request, key), 402, 'GatewayError')
  await readJson(await owner('/v1/chat/calls/' + key), 404, 'GatewayError')
  expect(gateway.submissions).toEqual([])
})
