import { expect, it } from 'bun:test'
import { account, device } from './cloud-api-contract.ts'
import { readJson, recoveryContract, video } from './http-contract.ts'
import { fixture } from './http-fixture.ts'

recoveryContract('Gateway HTTP fake', fixture)

it('binds the replay to normalized parameters before rechecking membership, with reads after expiry', async () => {
  const { owner, key, api, counts, deliver } = fixture()
  const request = video(key)
  const path = '/v1/media/tasks'
  for (const wrong of [undefined, Bun.randomUUIDv7()]) {
    await readJson(await owner(path, request, wrong), 400, 'GatewayError')
  }
  const params = { ...request.params, duration: 5 }
  const [first, retry] = await Promise.all([
    owner(path, { ...request, params }, key),
    owner(path, { ...request, params: { duration: 5, ...request.params } }, key),
  ])
  const task = await readJson(first, 202, 'MediaTask')
  expect(await readJson(retry, 202, 'MediaTask')).toEqual(task)
  api.access.delete(account)
  await readJson(await owner(path, request, key), 409, 'GatewayError')
  await deliver(task.id)
  const delivered = await readJson(await owner(path + '/by-key/' + key), 200, 'MediaTask')
  expect(await readJson(await owner(path, { ...request, params }, key), 202, 'MediaTask')).toEqual(delivered)
  expect(await readJson(await owner(path + '/' + task.id + '/cancel', {}), 200, 'MediaTask')).toEqual(delivered)
  expect(JSON.stringify(delivered)).not.toContain(request.params.prompt)
  api.now.setTime(Date.parse(delivered.outputs[0]!.expires_at))
  const expired = await readJson(await owner(path + '/' + task.id), 200, 'MediaTask')
  expect(expired.outputs[0]?.download_url).toBeUndefined()
  expect(expired.billing).toEqual(delivered.billing)
  expect(api.overview(account).balance).toBe(95n)
  expect(counts()).toEqual({ reservations: 1, submissions: 1 })
})

it('accepts only verified inputs bound to this account, key and model and releases a confirmed cancellation', async () => {
  const { owner, other, key, gateway, api, counts } = fixture()
  const input = { client_task_id: key, kind: 'image', model: 'sample', slot: 'first',
    mime: 'image/png', bytes: '42', sha256: 'a'.repeat(64) }
  const prepare = '/v1/media/inputs'
  const upload = await readJson(await owner(prepare, input), 200, 'MediaInput')
  expect((await readJson(await owner(prepare, input), 200, 'MediaInput')).input_id).toBe(upload.input_id)
  await readJson(await owner(prepare, { ...input, bytes: '43' }), 409, 'GatewayError')
  const submit = '/v1/media/tasks'
  const request = { ...video(key), kind: input.kind, model: input.model, inputs: [upload.input_id] }
  await readJson(await owner(submit, request, key), 400, 'GatewayError')
  gateway.verifyInput(upload.input_id)
  await readJson(await other(submit, request, key), 400, 'GatewayError')
  expect(counts()).toEqual({ reservations: 0, submissions: 0 })
  const task = await readJson(await owner(submit, request, key), 202, 'MediaTask')
  const cancel = submit + '/' + task.id + '/cancel'
  for (let i = 0; i < 2; i++) expect(await readJson(await owner(cancel, {}), 202, 'MediaTask')).toEqual(task)
  await gateway.finish(task.id, 'cancelled')
  const final = await readJson(await owner(cancel, {}), 200, 'MediaTask')
  expect(final).toMatchObject({ status: 'cancelled', billing: { state: 'released', charged_amount: '0' } })
  expect(api.overview(account).available).toBe(100n)
  expect(counts()).toEqual({ reservations: 1, submissions: 1 })
})

it('requires a live session bound to the device even on free reads', async () => {
  const { api, owner, key, counts } = fixture()
  api.sessions.forEach(session => { if (session.deviceId === device) session.deviceId = Bun.randomUUIDv7() })
  await readJson(await owner('/v1/media/tasks/by-key/' + key), 401, 'GatewayError')
  expect(counts()).toEqual({ reservations: 0, submissions: 0 })
})

it('checks the key timestamp only on first admission, never on recovery or replay', async () => {
  const { key, api, counts, owner } = fixture()
  const tasks = '/v1/media/tasks'
  const chat = { model: 'chat', stream: true, max_tokens: 2, messages: [{ role: 'user', content: 'sample' }] }
  for (const offset of [-60_000, 1]) {
    const invalid = Bun.randomUUIDv7('hex', api.now.getTime() + offset)
    await readJson(await owner(tasks, video(invalid), invalid), 400, 'GatewayError')
    await readJson(await owner('/v1/chat/completions', chat, invalid), 400, 'GatewayError')
  }
  expect(counts()).toEqual({ reservations: 0, submissions: 0 })
  const original = await readJson(await owner(tasks, video(key), key), 202, 'MediaTask')
  api.now.setTime(api.now.getTime() + 60_001)
  expect(await readJson(await owner(tasks + '/by-key/' + key), 200, 'MediaTask')).toEqual(original)
  expect(await readJson(await owner(tasks, video(key), key), 202, 'MediaTask')).toEqual(original)
  expect(counts()).toEqual({ reservations: 1, submissions: 1 })
})

it('isolates two accepted tasks even when different accounts use the same key', async () => {
  const { key, counts, owner, other, deliver } = fixture()
  const path = '/v1/media/tasks'
  const first = await readJson(await owner(path, video(key), key), 202, 'MediaTask')
  const second = await readJson(await other(path, video(key), key), 202, 'MediaTask')
  expect(second.id).not.toBe(first.id)
  await deliver(second.id)
  const byKey = path + '/by-key/' + key
  expect(await readJson(await owner(byKey), 200, 'MediaTask')).toEqual(first)
  expect(await readJson(await other(byKey), 200, 'MediaTask')).toMatchObject({ id: second.id, status: 'succeeded' })
  expect(counts()).toEqual({ reservations: 2, submissions: 2 })
})

it('prices the submitted specification and refuses one without a price before any submission', async () => {
  const { owner, key, gateway, api, counts } = fixture()
  const path = '/v1/media/tasks'
  gateway.spec = { resolution: ['720p', '1080p'] }
  const rule = api.pricing.rules.get('milliseconds')!
  api.pricing.setRule('high', { ...rule, model: video(key).model, spec: { resolution: '1080p' }, unit_price: '4' })
  const request = (resolution?: string) => ({ ...video(key), params: { ...video(key).params, resolution } })
  await readJson(await owner(path, request(), key), 400, 'GatewayError')
  await readJson(await owner(path, request('720p'), key), 503, 'GatewayError')
  expect(counts().submissions).toBe(0)
  expect(api.overview(account).available).toBe(100n)
  const task = await readJson(await owner(path, request('1080p'), key), 202, 'MediaTask')
  expect(task.billing.held_amount).toBe('20')
})
