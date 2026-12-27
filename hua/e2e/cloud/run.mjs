/** Run the deployed cloud entry points on loopback for a single Desktop test. */
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { BillingReserves } from '../../../cloud/api/src/billing/reserve.ts'
import { BillingSettlements } from '../../../cloud/api/src/billing/settle.ts'
import { enqueueEvent } from '../../../cloud/api/src/ops/events.ts'
import { CatalogReleases } from '../../../cloud/api/src/catalog/releases.ts'
import { createDatabase } from '../../../cloud/api/src/db/client.ts'
import { startObjectStore } from '../../../cloud/gateway/test/object-store.ts'

const host = '127.0.0.1'
const { PGUSER, PGPORT, PGPASSWORD, PATH } = process.env
if (!PGPASSWORD || !PGPORT || !PGUSER || !process.env.PG_CLUSTER_CONF_ROOT?.includes('pg_virtualenv.')) {
  throw new Error('Use bash hua/e2e/cloud/run.sh to provision a disposable database')
}
const deployment = Bun.YAML.parse(await Bun.file('cloud/deploy/compose.yaml').text())
const children = new Set()
const store = startObjectStore()
const home = await mkdtemp(join(tmpdir(), 'hua-cloud-desktop-'))
const env = {
  ...deployment['x-env'],
  PATH: resolve(process.env.HUA_FFMPEG_ROOT, 'bin') + delimiter + PATH,
  HOME: home, TMPDIR: home,
  HUA_CLOUD_DATABASE_URL: `postgres://${PGUSER}:${PGPASSWORD}@${host}:${PGPORT}/postgres`,
  HUA_CLOUD_ENTITLEMENT_KEYS: JSON.stringify({ active: '1', keys: { 1: randomBytes(32).toString('base64') } }),
  HUA_CLOUD_TEMP_BUCKET: JSON.stringify(store.bucket),
  LOCAL_S3_ENDPOINT: store.bucket.endpoint,
}

let stopping = false
function stop() {
  stopping = true
  for (const child of children) child.kill()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)

function start(args, options = {}) {
  if (stopping) throw new Error('Desktop cloud interrupted')
  const child = Bun.spawn(args, { env, stdin: 'ignore', stdout: 'inherit', stderr: 'inherit', ...options })
  children.add(child)
  void child.exited.then(() => children.delete(child))
  return child
}

async function run(script, args = [], options = {}) {
  const child = start([process.execPath, '--no-env-file', resolve('cloud', script), ...args], options)
  const result = options.stdout === 'pipe' ? await new Response(child.stdout).text() : undefined
  if (await child.exited !== 0) throw new Error(`${script} failed`)
  return result
}

function reserve() {
  return Bun.serve({ hostname: host, port: 0, fetch: () => new Response(null, { status: 503 }) })
}

const ports = new Map()

async function ready(name, child) {
  for (let i = 0; i < 150 && child.exitCode === null; i++) {
    const path = name === 'FAKES' ? '/health' : '/ready'
    const response = await fetch(env['LOCAL_' + name + '_URL'] + path, { signal: AbortSignal.timeout(1000) }).catch(() => null)
    if (response?.ok) return
    await Bun.sleep(100)
  }
  throw new Error(name + ' did not become ready')
}

async function service(name, script) {
  await ports.get(name).stop(true)
  const child = start([process.execPath, '--no-env-file', '--preload', './cloud/gateway/local/fetch.ts', 'cloud/' + script])
  await ready(name, child)
  return child
}

try {
  for (const name of ['API', 'GATEWAY', 'WORKER', 'REDIS', 'FAKES']) {
    const server = reserve()
    ports.set(name, server)
    env['HUA_CLOUD_' + name + '_HOST'] = host
    env['HUA_CLOUD_' + name + '_PORT'] = String(server.port)
    env['LOCAL_' + name + '_URL'] = server.url.origin
  }
  env.HUA_CLOUD_PUBLIC_URL = env.LOCAL_API_URL
  env.HUA_CLOUD_GATEWAY_URL = env.LOCAL_GATEWAY_URL
  env.HUA_CLOUD_REDIS_URL = env.LOCAL_REDIS_URL.replace('http:', 'redis:')
  await ports.get('REDIS').stop(true)
  start(['redis-server', '--bind', host, '--port', env.HUA_CLOUD_REDIS_PORT, '--dir', home, '--save', '', '--appendonly', 'no'])
  await ports.get('FAKES').stop(true)
  await ready('FAKES', start([process.execPath, '--no-env-file', 'hua/e2e/cloud/fakes.mjs']))
  await run('api/src/db/migrate.ts')
  await run('gateway/src/db/migrate.ts')
  // The local image runs ops.js next to the seed command.
  await symlink(resolve('cloud/api/src/scripts/ops.ts'), join(home, 'ops.js'))
  await run('gateway/local/seed.ts', [], { cwd: home, stdout: 'pipe' })
  const keys = 'api/src/scripts/entitlement-keys.ts'
  const [{ publicKey: { kid, x } }] = JSON.parse(await run(keys, ['stage'], { stdout: 'pipe' }))
  await run(keys, ['activate', kid], { stdout: 'pipe' })
  let api = await service('API', 'gateway/local/api.ts')
  const gateway = await service('GATEWAY', 'gateway/src/index.ts')
  await service('WORKER', 'worker/src/index.ts')
  // The S3 fixture verifies the original signed host. Route its public URL to its private listener.
  const mediaTypes = new Map()
  const edge = Bun.serve({
    hostname: host, port: 0,
    async fetch(request) {
      const { pathname, search } = new URL(request.url)
      if (!pathname.startsWith('/v1/')) return new Response(null, { status: 404 })
      const response = await fetch(env.LOCAL_GATEWAY_URL + pathname + search, {
        method: request.method, headers: request.headers, body: request.body, redirect: 'error',
      })
      if (!pathname.startsWith('/v1/media/') || !response.ok) return response
      const body = await response.json()
      for (const output of body.outputs ?? []) {
        if (!output.download_url?.startsWith(store.bucket.public_url + '/')) continue
        const url = new URL(output.download_url)
        mediaTypes.set(url.pathname, output.mime)
        output.download_url = control.url.origin + url.pathname + url.search
      }
      return Response.json(body, { status: response.status })
    },
  })
  const token = randomBytes(32).toString('hex')
  const database = createDatabase(env.HUA_CLOUD_DATABASE_URL)
  let holdId
  const control = Bun.serve({
    hostname: host, port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (request.method === 'GET' && mediaTypes.has(path)) {
        const response = await store.get(request.url)
        if (!response.ok) return response
        return new Response(response.body, { headers: { 'Content-Type': mediaTypes.get(path) } })
      }
      if (path.startsWith('/catalog/')) {
        const bytes = store.objects.get('/release' + path)
        return bytes ? new Response(bytes) : new Response(null, { status: 404 })
      }
      if (request.method !== 'POST' || request.headers.get('Authorization') !== 'Bearer ' + token) {
        return new Response(null, { status: 403 })
      }
      if (path === '/pay') {
        const query = start(['psql', '-Atc', 'SELECT trade_no FROM payments.payments'], { env: process.env, stdout: 'pipe' })
        const trade = (await new Response(query.stdout).text()).trim()
        if (await query.exited !== 0 || !trade || trade.includes('\n')) throw new Error('Expected one payment')
        return fetch(env.LOCAL_FAKES_URL + '/pay', {
          method: 'POST', body: JSON.stringify({ content: 'https://qr.invalid/' + trade, notify: true }),
        })
      }
      if (path === '/hold') {
        // Freeze the remaining grant as a concurrent call. Do not overwrite the balance or ledger.
        const [{ account_id, balance }] = await database.db.execute('SELECT account_id, balance FROM billing.credit_balances')
        const reserves = new BillingReserves({
          entitlement: async () => ({ tier: 'studio', version: 1n }), enqueueEvent, holdTtlMs: 180_000,
        })
        const hold = await database.db.transaction(tx => reserves.reserve(tx, account_id,
          { kind: 'llm', id: Bun.randomUUIDv7() }, 1n, { model: 'chat', taskKind: 'llm', provider: 'local' },
          { input_tokens: BigInt(balance) - 2n, output_tokens: 1n }))
        holdId = hold.holdId
      } else if (path === '/release') {
        const settlements = new BillingSettlements({ db: database.db, enqueueEvent, maxHoldMs: 600_000 })
        await database.db.transaction(tx => settlements.release(tx, holdId, 'cancelled_unbilled'))
      } else if (path === '/gateway-offline') {
        gateway.kill()
        await gateway.exited
        await edge.stop(true)
      } else if (path === '/offline') {
        api.kill()
        await api.exited
      } else if (path === '/online') api = await service('API', 'gateway/local/api.ts')
      else return new Response(null, { status: 404 })
      return new Response('ok')
    },
  })
  try {
    const { publicKey, privateKey } = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
    const { llm, media } = JSON.parse(env.HUA_CLOUD_GATEWAY_CONFIG)
    const models = Object.keys({ ...llm, ...media }).map(id => ({
      id, name: id === 'chat' ? 'Local chat' : id, kind: id === 'chat' ? 'llm' : id.split('/')[0],
    }))
    // Product conversations send tool definitions. The compose smoke only asks for plain text.
    await database.db.execute(`UPDATE gateway.ai_model_capabilities
      SET capabilities = capabilities || '{"tools":true}'::jsonb WHERE model_key = 'chat'`)
    const releases = new CatalogReleases({
      db: database.db, publicBaseUrl: control.url.origin,
      signingKey: async () => ({ kid: 'desktop', privateKey }),
      storage: {
        readStaged: async () => Buffer.from(JSON.stringify({ models })),
        publish: async (key, bytes) => { store.objects.set('/release/' + key, bytes) },
      },
    })
    const publish = await releases.publish.prepare({ kind: 'models', artifact_ref: 'models.json' })
    await database.db.transaction(publish)
    const origin = env.LOCAL_API_URL
    const desktop = start(['pnpm', '--filter', '@hua/e2e', 'exec', 'playwright', 'test', '-c', 'playwright.cloud.config.ts'], {
      env: {
        ...process.env, TMPDIR: home, PGPASSWORD: '', DEEPSEEK_API_KEY: '',
        HUA_CLOUD_ENVIRONMENT: 'development', HUA_ACCOUNT_API_BASE_URL: origin, HUA_AI_GATEWAY_BASE_URL: edge.url.origin,
        HUA_MEDIA_ORIGINS: JSON.stringify([control.url.origin]),
        HUA_ENTITLEMENT_PUBLIC_KEYS: JSON.stringify({ [origin]: [{ kid, x }] }),
        HUA_CATALOG_PUBLIC_KEYS: JSON.stringify({ [origin]: [{ kid: 'desktop', x: (await crypto.subtle.exportKey('jwk', publicKey)).x }] }),
        HUA_CATALOG_ARTIFACT_ORIGINS: JSON.stringify([control.url.origin]),
        HUA_E2E_FAKES: env.LOCAL_FAKES_URL, HUA_E2E_CONTROL: control.url.origin, HUA_E2E_TOKEN: token,
      },
    })
    process.exitCode = await desktop.exited
    if (process.exitCode !== 0) {
      const tasks = await database.db.execute(`SELECT kind, status, error_code, lease_version::text,
        cardinality(output_object_keys) AS expected_outputs,
        (SELECT count(*)::int FROM gateway.gateway_temp_objects o WHERE o.task_id = t.id
          AND o.purpose = 'output' AND o.verified_at IS NOT NULL AND o.deleted_at IS NULL) AS verified_outputs
        FROM gateway.gateway_tasks t ORDER BY created_at`)
      console.error('Gateway media tasks:', JSON.stringify(tasks))
    }
  } finally {
    await database.close()
    await control.stop(true)
    await edge.stop(true)
  }
} finally {
  stop()
  await Promise.all([...children].map(child => child.exited))
  await store.stop()
  for (const server of ports.values()) await server.stop(true)
  await rm(home, { recursive: true, force: true })
}
