/**
 * The payment flow as deployed: the operator commands, the API process and the worker process, with
 * only the providers replaced by a fake channel server. `hua/docs/runbooks/payments.md` follows the
 * same steps against the real providers.
 */
import { expect, it } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../src/db/client.ts'
import { clientHeaders, device, signIn } from './auth-contract.ts'
import { credentialsFor, merchants, newKeys, startFakeChannels, type ChannelKeys } from './fake-channels.ts'
import type { Provider } from './payments-fixture.ts'
import { hasPostgres, withDatabase } from './postgres.ts'

const redisUrl = process.env.HUA_CLOUD_TEST_REDIS_URL
const root = new URL('..', import.meta.url).pathname
/** The public address is HTTPS, as deployed. Requests to it are sent to the local API process. */
const publicUrl = 'https://cloud.example.test'

const sale = { currency: 'CNY', method_ids: ['alipay', 'wechat'] }
const products = {
  pro: {
    ...sale, kind: 'membership', tier: 'pro', period_months: 1, price_minor: '9900', features: ['video'],
    quotas: { monthly_credits: '1000', concurrency: 3, space_quota_bytes: '0' },
  },
  /** One fen, as the runbook's real payment uses. */
  trial: { ...sale, kind: 'credit_top_up', price_minor: '1', credits: '1' },
}

interface Order { order_id: string; status: string; grant_status: string; checkout?: { content: string } }

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  const deadline = Date.now() + 20_000
  for (;;) {
    const value = await read()
    if (done(value)) return value
    if (Date.now() > deadline) throw new Error('Timed out at ' + JSON.stringify(value))
    await Bun.sleep(100)
  }
}

/** One deployment: its database, secrets directory and the two long-running processes. */
async function deploy(databaseUrl: string) {
  const channels = startFakeChannels()
  const directory = await mkdtemp(join(tmpdir(), 'hua-payment-flow-'))
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port
  await probe.stop(true)
  const secretKeys: Record<string, string> = { '1': randomBytes(32).toString('base64') }
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !entry[0].startsWith('HUA_CLOUD_'),
    )),
    HUA_CLOUD_ENV: 'development',
    HUA_CLOUD_DATABASE_URL: databaseUrl,
    HUA_CLOUD_REDIS_URL: redisUrl!,
    HUA_CLOUD_JWT_SECRET: randomBytes(32).toString('hex'),
    HUA_CLOUD_PUBLIC_URL: publicUrl,
    HUA_CLOUD_PAYMENT_KEYS: JSON.stringify({ active: '1', keys: secretKeys }),
    HUA_CLOUD_API_HOST: '127.0.0.1',
    HUA_CLOUD_API_PORT: String(port),
    HUA_CLOUD_WORKER_HOST: '127.0.0.1',
    HUA_CLOUD_WORKER_PORT: '0',
    // Sign-in is rate limited by name in Redis, which outlives a test run.
    HUA_CLOUD_TEST_USERNAME: uuidv7() + '@example.com',
    HUA_CLOUD_TEST_PASSWORD: 'correct-password',
    FAKE_CHANNEL_URL: channels.url,
  }
  let processes: Bun.Subprocess[] = []
  let output = ''

  const spawn = (args: string[]) => {
    const child = Bun.spawn([process.execPath, '--preload', './test/fake-channel-preload.ts', ...args], {
      cwd: root, env, stdout: 'pipe', stderr: 'pipe',
    })
    const collected = Promise.all([child.stdout, child.stderr].map(async stream => {
      const text = await new Response(stream).text()
      output += text
      return text
    }))
    return { child, collected }
  }
  async function command(...args: string[]) {
    const { child, collected } = spawn(args)
    const [stdout] = await collected
    return { code: await child.exited, stdout }
  }

  const local = `http://127.0.0.1:${port}`
  const request = (path: string, init: RequestInit = {}) => fetch(local + path, { ...init, redirect: 'manual' })

  async function start() {
    const api = spawn(['src/index.ts']).child
    const worker = spawn(['../worker/src/index.ts']).child
    processes = [api, worker]
    await until(() => request('/health').then(response => response.status, () => 0), status => status === 200)
  }
  async function stop() {
    for (const child of processes) child.kill('SIGTERM')
    await Promise.all(processes.map(child => child.exited))
    processes = []
  }

  /** `db:ops put`, returning the command's exit code. */
  async function put(path: string, body: object) {
    const file = join(directory, 'body.json')
    await writeFile(file, JSON.stringify(body))
    return (await command('src/scripts/ops.ts', 'put', path, file)).code
  }
  async function channel(provider: Provider, keys: ChannelKeys, expected_version: string, enabled = true) {
    const file = join(directory, 'credentials.json')
    await writeFile(file, JSON.stringify(credentialsFor(keys)), { mode: 0o600 })
    env.HUA_CLOUD_PAYMENT_CREDENTIALS_FILE = file
    const code = await put('payment-methods/' + provider, {
      provider, key_ref: provider + '-main', merchant_id: merchants[provider], expected_version, enabled,
    })
    delete env.HUA_CLOUD_PAYMENT_CREDENTIALS_FILE
    await rm(file)
    return code
  }

  return {
    channels, command, start, stop, put, channel,
    /** Keeps the old key so that stored channel versions still open. */
    rotateSecretKey() {
      secretKeys['2'] = randomBytes(32).toString('base64')
      env.HUA_CLOUD_PAYMENT_KEYS = JSON.stringify({ active: '2', keys: secretKeys })
    },
    username: env.HUA_CLOUD_TEST_USERNAME!,
    request,
    output: () => output,
    async dispose() {
      await stop()
      await channels.stop()
      await rm(directory, { recursive: true })
    },
  }
}

type Deployment = Awaited<ReturnType<typeof deploy>>

/** A signed-in desktop. */
async function buyer(deployment: Deployment, db: CloudDatabase, provider: Provider) {
  const desktop = { ...device, device_id: uuidv7() }
  const { access_token } = await signIn(
    { request: (input, init) => deployment.request(String(input), init) }, desktop, deployment.username,
  )
  const headers = {
    ...clientHeaders, 'X-Hua-Device-Id': desktop.device_id, Authorization: 'Bearer ' + access_token,
    'Content-Type': 'application/json',
  }
  const read = async <T>(path: string) => {
    const response = await deployment.request(path, { headers })
    expect(response.status).toBe(200)
    return await response.json() as T
  }
  const post = (path: string, body?: object) => deployment.request(path, {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': uuidv7() }, ...(body && { body: JSON.stringify(body) }),
  })
  const order = (id: string) => read<Order>('/v1/orders/' + id)
  return {
    order,
    post,
    async buy(product_id: keyof typeof products) {
      const response = await post('/v1/orders', { product_id, product_version: '1', method_id: provider })
      expect(response.status).toBe(201)
      const created = await response.json() as Order
      expect(created.status).toBe('pending')
      const [row] = await db.execute<{ trade_no: string }>(sql`
        SELECT trade_no FROM payments.payments WHERE subject_id = ${created.order_id}`)
      const tradeNo = row!.trade_no
      // The code the desktop shows belongs to this trade.
      expect(created.checkout!.content).toEndWith(tradeNo)
      return { id: created.order_id, tradeNo }
    },
    /** Delivers the provider's callback to the address it was given, and returns the status. */
    async notify(tradeNo: string, signedBy?: ChannelKeys) {
      const { url, body, headers } = deployment.channels.callback(tradeNo, signedBy)
      expect(url).toBe(`${publicUrl}/v1/payments/notify/${provider}`)
      return (await deployment.request(new URL(url).pathname, { method: 'POST', body, headers })).status
    },
    cancel: (id: string) => post(`/v1/orders/${id}/cancel`),
    becomes: (id: string, status: string) => until(() => order(id), current => current.status === status),
    credits: async () => (await read<{ balance: string }>('/v1/billing/overview')).balance,
    tier: async () => (await read<{ membership: { tier: string } }>('/v1/me')).membership.tier,
  }
}

const makeDue = (db: CloudDatabase, orderId: string) => db.execute(sql`
  UPDATE payments.payments SET next_check_at = clock_timestamp() WHERE subject_id = ${orderId}`)

async function flow(provider: Provider, deployment: Deployment, db: CloudDatabase) {
  const { channels } = deployment
  const firstKeys = channels.keys

  // Set up, in the order of the runbook.
  expect((await deployment.command('src/db/migrate.ts')).code).toBe(0)
  expect((await deployment.command('src/scripts/seed-test-user.ts')).code).toBe(0)
  expect(await deployment.channel(provider, firstKeys, '0')).toBe(0)
  for (const [id, product] of Object.entries(products)) {
    expect(await deployment.put('products/' + id, { expected_version: '0', enabled: true, product })).toBe(0)
  }
  await deployment.start()
  const desktop = await buyer(deployment, db, provider)

  // Order, scan, callback, grant. A repeated callback is acknowledged and grants nothing more.
  const membership = await desktop.buy('pro')
  expect(channels.pay(membership.tradeNo)).toBe(true)
  expect(await desktop.notify(membership.tradeNo)).toBe(200)
  expect(await desktop.order(membership.id)).toMatchObject({ status: 'paid', grant_status: 'granted' })
  expect(await desktop.notify(membership.tradeNo)).toBe(200)
  expect(await desktop.tier()).toBe('pro')
  expect(await desktop.credits()).toBe('1000')

  // Keep one trade open through ten newer payments and the channel shutdown.
  const toClose = await desktop.buy('trial')

  // The callback is lost, so the worker's query grants. The callback arriving afterwards adds nothing.
  const lost = await desktop.buy('trial')
  channels.pay(lost.tradeNo)
  await makeDue(db, lost.id)
  expect(await desktop.becomes(lost.id, 'paid')).toMatchObject({ grant_status: 'granted' })
  expect(await desktop.notify(lost.tradeNo)).toBe(200)
  expect(await desktop.credits()).toBe('1001')

  // Cancel. The worker withdraws the trade, after which it cannot be paid.
  const cancelled = await desktop.buy('trial')
  expect((await desktop.cancel(cancelled.id)).status).toBe(200)
  await desktop.becomes(cancelled.id, 'cancelled')
  expect(channels.pay(cancelled.tradeNo)).toBe(false)

  // Expiry.
  const expired = await desktop.buy('trial')
  await db.execute(sql`
    UPDATE payments.payments SET expires_at = clock_timestamp() - interval '31 seconds', next_check_at = clock_timestamp()
    WHERE subject_id = ${expired.id}`)
  await desktop.becomes(expired.id, 'closed')

  // A payment reported after the closure was confirmed is refused and left for the operator.
  const late = await desktop.buy('trial')
  await desktop.cancel(late.id)
  await desktop.becomes(late.id, 'cancelled')
  channels.forcePay(late.tradeNo)
  expect(await desktop.notify(late.tradeNo)).toBe(500)
  expect(await desktop.order(late.id)).toMatchObject({ status: 'cancelled', grant_status: 'pending' })
  expect(await desktop.credits()).toBe('1001')
  const report = (await deployment.command('src/scripts/ops.ts', 'status')).stdout
  expect(report).toContain('HUA_PAYMENT_MISMATCH')
  // The columns the runbook reads after a real payment.
  expect(report).toMatch(new RegExp(membership.tradeNo + '.*succeeded.*true.*notify.*paid.*granted'))
  expect(report).toMatch(new RegExp(lost.tradeNo + '.*succeeded.*true.*scheduler.*paid.*granted'))
  // The operator can ask the provider again about one payment.
  const [row] = await db.execute<{ id: string }>(sql`SELECT id FROM payments.payments WHERE trade_no = ${lost.tradeNo}`)
  expect((await deployment.command('src/scripts/ops.ts', 'sync', row!.id)).stdout).toContain('"status":"paid"')

  // Four more unfinished orders, then both processes stop. One is paid while nothing is listening.
  const paidWhileDown = await desktop.buy('trial')
  const unpaid = await desktop.buy('trial')
  const notified = await desktop.buy('trial')
  const missingCallback = await desktop.buy('trial')
  await deployment.stop()
  channels.pay(paidWhileDown.tradeNo)

  // Every key changes: the one that seals stored channels, and both sides' keys at the provider.
  deployment.rotateSecretKey()
  const nextKeys = newKeys(2)
  channels.rotate(nextKeys)
  expect(await deployment.channel(provider, nextKeys, '1')).toBe(0)
  await deployment.start()

  // Old orders: a callback signed with the new keys, a query and a close that need the new merchant key.
  channels.pay(notified.tradeNo)
  expect(await desktop.notify(notified.tradeNo)).toBe(200)
  await makeDue(db, paidWhileDown.id)
  await desktop.becomes(paidWhileDown.id, 'paid')
  await desktop.cancel(unpaid.id)
  await desktop.becomes(unpaid.id, 'cancelled')
  // A new order: a callback still signed with the old keys.
  const fresh = await desktop.buy('trial')
  channels.pay(fresh.tradeNo)
  expect(await desktop.notify(fresh.tradeNo, firstKeys)).toBe(200)
  expect(await desktop.order(fresh.id)).toMatchObject({ status: 'paid' })
  // Repeats under either generation grant nothing more.
  for (const tradeNo of [paidWhileDown.tradeNo, notified.tradeNo, fresh.tradeNo]) {
    expect(await desktop.notify(tradeNo, firstKeys)).toBe(200)
    expect(await desktop.notify(tradeNo, nextKeys)).toBe(200)
  }
  expect(await desktop.credits()).toBe('1004')

  // Turning the channel off stops new orders and leaves open ones payable.
  const open = await desktop.buy('trial')
  expect(await deployment.channel(provider, nextKeys, '2', false)).toBe(0)
  const refused = await desktop.post('/v1/orders', { product_id: 'trial', product_version: '1', method_id: provider })
  expect([refused.status, await refused.json()]).toMatchObject([503, { code: 'HUA_PAYMENT_UNAVAILABLE' }])
  channels.pay(open.tradeNo)
  expect(await desktop.notify(open.tradeNo)).toBe(200)
  expect(await desktop.credits()).toBe('1005')

  // Only the disabled second version can query and withdraw these first-version trades.
  expect(channels.pay(missingCallback.tradeNo)).toBe(true)
  await makeDue(db, missingCallback.id)
  expect(await desktop.becomes(missingCallback.id, 'paid')).toMatchObject({ grant_status: 'granted' })
  expect(await desktop.credits()).toBe('1006')
  expect(await desktop.notify(missingCallback.tradeNo)).toBe(200)
  expect(await desktop.credits()).toBe('1006')
  const unresolved = async () => {
    const { stdout = '' } = await deployment.command('src/scripts/ops.ts', 'status')
    expect(stdout).not.toContain(toClose.tradeNo)
    expect(stdout).toContain('last_activity_date')
    expect(stdout).toContain('Daily reconciliation')
    const summary = stdout.split('Unresolved payments by provider')[1]?.split('Products')[0]
    return summary?.match(new RegExp(provider + '\\s*│\\s*(\\d+)\\s*│'))?.[1]
  }
  expect(await unresolved()).toBe('1')
  expect((await desktop.cancel(toClose.id)).status).toBe(200)
  await desktop.becomes(toClose.id, 'cancelled')
  expect(channels.pay(toClose.tradeNo)).toBe(false)
  expect(await unresolved()).toBe('0')
}

for (const provider of ['alipay', 'wechat'] as const) {
  it.skipIf(!hasPostgres || !redisUrl)(`runs the whole ${provider} flow through restarts and key changes`, () =>
    withDatabase(async (db, url) => {
      const deployment = await deploy(url)
      try {
        await flow(provider, deployment, db)
      } catch (error) {
        console.error(deployment.output())
        throw error
      } finally {
        await deployment.dispose()
      }
    }), 120_000)
}
