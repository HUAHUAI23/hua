/**
 * Walks the local services through sign-in, purchase, payment, credits and a metered chat.
 * `drain` instead holds one slow answer open, so that the gateway can be stopped meanwhile.
 * `restart` covers unpaid orders, active chats and media holds. `smoke.sh` performs the requests
 * printed as `@@ stop|start <service>`.
 */
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomInt } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { VOLCENGINE_SEEDANCE_2_0_KEY, VOLCENGINE_SEEDREAM_5_PRO_KEY } from '@hua/provider-callers'
import { S3Client } from 'bun'
import { sql } from 'drizzle-orm'
import { S3CatalogStorage } from '../../api/src/catalog/storage.ts'
import { createDatabase } from '../../api/src/db/client.ts'
import type { MediaTaskRequest } from '../src/app.ts'
import { S3TemporaryStorage } from '../src/media/storage.ts'
import { playable, png } from '../test/output-fixture.ts'
import { storageSettings } from './storage.ts'

const { LOCAL_API_URL: api, LOCAL_GATEWAY_URL: gateway, LOCAL_WORKER_URL: worker, LOCAL_FAKES_URL: fakes } = process.env
const origin = process.env.HUA_CLOUD_PUBLIC_URL!
const device = {
  device_id: uuidv7(), platform: 'linux', arch: 'x64', client_version: '0.0.0-smoke', name: 'Smoke test',
}
const client: Record<string, string> = {
  'X-Hua-Device-Id': device.device_id, 'X-Client-Platform': device.platform, 'X-Client-Version': device.client_version,
}

async function call(url: string, init: { body?: object; headers?: Record<string, string>; expect?: number } = {}) {
  const response = await fetch(url, {
    headers: { ...client, 'Content-Type': 'application/json', ...init.headers },
    ...(init.body && { method: 'POST', body: JSON.stringify(init.body) }),
  })
  const text = await response.text()
  assert.equal(response.status, init.expect ?? 200, `${url}: ${text}`)
  return text ? JSON.parse(text) : null
}

async function until<T>(what: string, read: () => Promise<T | undefined | false>): Promise<T> {
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; await Bun.sleep(200)) {
    const value = await read()
    if (value) return value
  }
  throw new Error('Timed out waiting for ' + what)
}

function step(name: string, detail = '') {
  console.info(`ok  ${name}${detail && '  ' + detail}`)
}

/** Register with a code sent to the simulated phone, approve the device and exchange the callback code. */
async function signIn() {
  const verifier = randomBytes(32).toString('base64url')
  const { user_code } = await call(api + '/v1/auth/device', {
    body: { pkce_challenge: createHash('sha256').update(verifier).digest('base64url') }, expect: 201,
  })
  const phone = '+86139' + String(randomInt(100_000_000)).padStart(8, '0')
  const headers = { Origin: origin }
  const { challenge_id } = await call(api + '/auth/sms/code', { headers, body: { phone, purpose: 'register', captcha: 'local' } })
  const code = await (await fetch(`${fakes}/sms/${encodeURIComponent(phone)}`)).text()
  const verified = await fetch(api + '/auth/sms/verify', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ challenge_id, code, user_code, confirm_registration: true }),
  })
  assert.equal(verified.status, 200, await verified.text())
  const approved = await fetch(api + '/auth/authorize', {
    method: 'POST', headers: { ...headers, Cookie: verified.headers.get('Set-Cookie')!.split(';')[0]! },
    body: new URLSearchParams({ user_code }), redirect: 'manual',
  })
  const callback = new URL(approved.headers.get('Location')!)
  const { access_token } = await call(api + '/v1/auth/token', {
    body: { code: callback.searchParams.get('code'), pkce_verifier: verifier, device_info: device },
  })
  client.Authorization = 'Bearer ' + access_token
}

async function createOrder(productId: string) {
  const { items } = await call(api + '/v1/membership/plans')
  const { version } = items.find((item: { product_id: string }) => item.product_id === productId)
  const order = await call(api + '/v1/orders', {
    headers: { 'Idempotency-Key': uuidv7() }, body: { product_id: productId, product_version: version, method_id: 'alipay' }, expect: 201,
  })
  return { id: order.order_id as string, content: order.checkout.content as string }
}

/** Without `notify` the payment is only found by the worker's query. */
async function pay({ content }: { content: string }, notify: boolean) {
  const paid = await fetch(fakes + '/pay', { method: 'POST', body: JSON.stringify({ content, notify }) })
  assert.equal(paid.status, 200, await paid.text())
}

const orderStatus = async ({ id }: { id: string }) => (await call(`${api}/v1/orders/${id}`)).status as string

const paidOrder = (order: { id: string }) => until('the order to be paid', async () => await orderStatus(order) === 'paid')

async function buy(productId: string, notify: boolean) {
  const order = await createOrder(productId)
  await pay(order, notify)
  await paidOrder(order)
}

const balance = async () => BigInt((await call(api + '/v1/billing/overview')).balance)

const completion = (key: string, prompt: string) => fetch(gateway + '/v1/chat/completions', {
  method: 'POST', headers: { ...client, 'Content-Type': 'application/json', 'Idempotency-Key': key },
  body: JSON.stringify({ model: 'chat', stream: true, max_tokens: 100, messages: [{ role: 'user', content: prompt }] }),
})

async function chat(prompt: string, onOpen = () => {}) {
  const key = uuidv7()
  const response = await completion(key, prompt)
  if (response.status !== 200) throw new Error('Chat failed: ' + await response.text())
  onOpen()
  const events = (await response.text()).trimEnd().split('\n\n').map(event => event.replace(/^data: /, ''))
  assert.equal(events.at(-1), '[DONE]')
  const text = events.slice(0, -1).flatMap(event => JSON.parse(event).choices).map(choice => choice.delta.content ?? '').join('')
  assert.equal(text.trim().split(' ').length, 10)
  return key
}

/** Verify the published model artifact and exercise the storage adapters. */
async function storage() {
  const { endpoint, ...keys } = storageSettings()
  const bucket = (name: string) => new S3Client({ ...keys, endpoint, bucket: name })
  const catalog = new S3CatalogStorage({ staging: bucket('staging'), release: bucket('release'), timeoutMs: 5000 })
  const { items } = await call(api + '/v1/catalog/latest?kinds=models&since=0')
  const [manifest] = items
  assert.equal(manifest.kind, 'models')
  const bytes = await bucket('release').file(new URL(manifest.url).pathname.slice(1)).bytes()
  assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest.sha256)
  assert.deepEqual(JSON.parse(new TextDecoder().decode(bytes)), { models: [{ id: 'chat', name: 'Local chat', kind: 'llm' }] })
  const content = new TextEncoder().encode('{"models":[]}')
  await bucket('staging').write('models/catalog.json', content)
  assert.deepEqual(await catalog.readStaged('models', 'catalog.json', 100), content)
  assert.equal(await catalog.readStaged('models', 'missing.json', 100), undefined)
  await catalog.publish('catalog/models/smoke.json', content)

  const temporary = new S3TemporaryStorage({
    ...keys, endpoint, bucket: 'temporary', publicUrl: endpoint.replace('http:', 'https:') + '/temporary',
    virtualHostedStyle: false, timeoutMs: 5000,
  })
  const upload = async (key: string, body: Uint8Array<ArrayBuffer>, type = 'image/png') => {
    const url = await temporary.signUpload({
      key, mime: 'image/png', bytes: content.length, sha256: createHash('sha256').update(content).digest('hex'), ttlSeconds: 60,
    })
    // Clients use HTTPS. The scheme is not part of the signature.
    return (await fetch(url.replace('https:', 'http:'), { method: 'PUT', body, headers: { 'Content-Type': type } })).status
  }
  const changed = content.slice().fill(0, 0, 1)
  assert.equal(await upload('upload', content), 200)
  assert.deepEqual(await temporary.read('upload', 100), content)
  const refused = { type: await upload('type', content, 'text/html'), size: await upload('size', content.slice(1)), content: await upload('content', changed) }
  step('object storage', 'status of altered uploads: ' + JSON.stringify(refused))
}

async function ready(url: string) {
  return (await fetch(url + '/ready', { signal: AbortSignal.timeout(2000) }).catch(() => null))?.ok === true
}

/** Ask `smoke.sh` to stop or start one service, and wait until that shows. */
async function control(action: 'stop' | 'start', name: 'api' | 'gateway' | 'worker') {
  console.info(`@@ ${action} ${name}`)
  const url = { api, gateway, worker }[name]!
  await until(`${name} to ${action}`, async () => await ready(url) === (action === 'start'))
}

/** Restart one service while an order is unpaid and a slow answer holds credits. Each must complete exactly once. */
async function restart(name: 'api' | 'gateway' | 'worker') {
  const before = await balance()
  const order = await createOrder('credits')
  const opened = Promise.withResolvers<void>()
  const answer = chat('slow answer', opened.resolve)
  await Promise.race([opened.promise, answer])
  assert.ok(BigInt((await call(api + '/v1/billing/overview')).held) > 0n, 'The open answer holds no credits')

  await control('stop', name)
  await pay(order, false)
  if (name === 'worker') assert.equal(await orderStatus(order), 'pending')
  await control('start', name)

  const key = await answer
  await paidOrder(order)
  // A repeated notification and a repeated request must change nothing.
  await pay(order, true)
  const repeated = await completion(key, 'slow answer')
  assert.match(await repeated.text(), /HUA_GW_STREAM_NOT_REPLAYABLE/)
  const { status, billing } = await call(`${gateway}/v1/chat/calls/${key}`)
  assert.deepEqual([status, billing.state, billing.charged_amount], ['succeeded', 'settled', '40'])
  const overview = await call(api + '/v1/billing/overview')
  assert.deepEqual([overview.balance, overview.held], [String(before + 5000n - 40n), '0'])
  step(`${name} restarted`, 'order granted once, hold charged once')
}

/** Hold both jobs over a gateway restart, after image verification and before the first video poll. */
async function restartMedia() {
  assert.equal(process.env.HUA_CLOUD_ENV, 'development')
  const before = await balance()
  const counts = await call(fakes + '/media/submitted')
  const tasks = gateway + '/v1/media/tasks'
  const submit = (body: MediaTaskRequest) => call(tasks, {
    body, headers: { 'Idempotency-Key': body.client_task_id }, expect: 202,
  })
  const image = { client_task_id: uuidv7(), kind: 'image' as const, model: VOLCENGINE_SEEDREAM_5_PRO_KEY }
  const ticket = await call(gateway + '/v1/media/inputs', {
    body: { ...image, slot: 'reference', mime: 'image/png', bytes: String(png.length), sha256: createHash('sha256').update(png).digest('hex') },
  })
  const put = await fetch(ticket.put_url.replace('https:', 'http:'), {
    method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: png,
  })
  assert.equal(put.status, 200, await put.text())
  const jobs: MediaTaskRequest[] = [
    { ...image, inputs: [ticket.input_id], params: {
      prompt: 'clouds', count: 1, layerDecomposition: false, background: 'opaque',
      optimizePromptMode: 'standard', size: '2K', watermark: false,
    } },
    { client_task_id: uuidv7(), kind: 'video', model: VOLCENGINE_SEEDANCE_2_0_KEY, inputs: [], params: {
      prompt: 'sea', durationSeconds: 6, resolution: '1080p', ratio: 'adaptive', generateAudio: true, returnLastFrame: false,
    } },
  ]
  await control('stop', 'worker')
  const { db, close } = createDatabase(process.env.HUA_CLOUD_DATABASE_URL!)
  try {
    // Seedream is synchronous. Fail just this UUID's settlement transaction in the disposable smoke database.
    const constraint = sql.identifier('smoke_' + image.client_task_id)
    await db.execute(sql`ALTER TABLE gateway.gateway_tasks ADD CONSTRAINT ${constraint}
      CHECK (client_task_id <> ${image.client_task_id} OR status <> 'succeeded') NOT VALID`.inlineParams())
    try {
      for (const job of jobs) {
        const task = await submit(job)
        assert.equal(task.status, job.kind === 'image' ? 'transferring' : 'running')
        assert.equal(task.billing.state, 'held')
      }
    } finally {
      await db.execute(sql`ALTER TABLE gateway.gateway_tasks DROP CONSTRAINT ${constraint}`)
    }
    assert.equal((await call(api + '/v1/billing/overview')).held, '13')
    await control('stop', 'gateway')
    await control('start', 'gateway')
    await control('start', 'worker')

    for (const job of jobs) {
      const result = await until(job.kind + ' settlement', async () => {
        const task = await call(tasks + '/by-key/' + job.client_task_id)
        return task.billing.state !== 'held' && task
      })
      const isImage = job.kind === 'image'
      assert.deepEqual([result.status, result.billing.state, result.billing.charged_amount],
        ['succeeded', 'settled', isImage ? '7' : '5'])
      assert.deepEqual(result.billing.usage, isImage ? { images: '1' } : { milliseconds: '4123' })
      assert.equal((await submit(job)).id, result.id)
      const { outputs } = await call(tasks + '/' + result.id)
      assert.equal(outputs.length, 1)
      const download = await fetch(outputs[0].download_url.replace('https:', 'http:'))
      assert.equal(download.status, 200)
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), isImage ? png : playable)
      const holds = await db.execute(sql`SELECT h.status FROM billing.billing_holds h
        JOIN gateway.gateway_tasks t ON t.id = h.call_id WHERE t.client_task_id = ${job.client_task_id}`)
      assert.deepEqual(holds.map(row => row.status), ['settled'])
    }
    assert.deepEqual(await call(fakes + '/media/submitted'), { image: counts.image + 1, video: counts.video + 1 })
    const overview = await call(api + '/v1/billing/overview')
    assert.deepEqual([overview.balance, overview.held], [String(before - 12n), '0'])
    step('gateway restarted with image and video', 'one hold and submission each, charged 7 + 5')
  } finally {
    await close()
  }
}

if (process.argv[2] === 'restart') {
  await signIn()
  await buy('studio', true)
  for (const name of ['api', 'gateway', 'worker'] as const) await restart(name)
  await restartMedia()
  // One membership grant, three top-ups, three charged answers and two media tasks.
  const { items } = await call(api + '/v1/billing/transactions?limit=100')
  assert.equal(items.length, 9, JSON.stringify(items))
  assert.equal(await balance(), 114_868n)
  step('ledger after the restarts', '9 entries, balance 114868')
} else if (process.argv[2] === 'drain') {
  await signIn()
  await buy('studio', true)
  const before = await balance()
  const started = performance.now()
  await chat('slow answer', () => console.info('streaming'))
  step('the answer completed', `${Math.round(performance.now() - started)} ms`)
  // The gateway may already be gone. The API reads the same ledger.
  assert.equal(before - await balance(), 40n)
  step('the call was charged before the gateway stopped')
} else {
  for (const service of [api!, gateway!, worker!]) await until(service + ' to be ready', () => ready(service))
  step('api, gateway and worker are ready')
  await signIn()
  step('SMS registration and device sign-in')
  await assert.rejects(chat('hello'), /HUA_GW_NOT_ENTITLED/)
  step('chat refused before purchase')
  await buy('studio', true)
  assert.equal((await call(api + '/v1/membership')).tier, 'studio')
  assert.equal(await balance(), 100_000n)
  step('membership paid by notification', 'balance 100000')
  await buy('credits', false)
  assert.equal(await balance(), 105_000n)
  step('top-up found by the worker', 'balance 105000')
  const key = await chat('hello')
  const { status, billing } = await call(`${gateway}/v1/chat/calls/${key}`)
  assert.deepEqual([status, billing.state, billing.charged_amount], ['succeeded', 'settled', '40'])
  assert.equal(await balance(), 104_960n)
  step('chat streamed and settled', 'charged 40, balance 104960')
  await storage()
}
