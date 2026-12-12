import assert from 'node:assert/strict'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'

const { values } = parseArgs({ args: Bun.argv.slice(2), options: {
  binary: { type: 'string' }, image: { type: 'string' }, 'host-network': { type: 'boolean', default: false },
  'auth-providers': { type: 'boolean', default: false },
} })
assert(Boolean(values.binary) !== Boolean(values.image), 'Specify exactly one of --binary or --image.')
const directory = await mkdtemp(join(tmpdir(), 'mina-smoke-'))
const container = `mina-smoke-${crypto.randomUUID()}`
const reserve = createServer()
await new Promise<void>(done => reserve.listen(0, '127.0.0.1', done))
const port = (reserve.address() as { port: number }).port
await new Promise<void>(done => reserve.close(() => done()))
const base = `http://127.0.0.1:${port}`
const environment = {
  NODE_ENV: 'production', PORT: String(port), MINA_API_PORT: String(port),
  MINA_DATABASE_URL: 'postgres://mina_smoke:unused@127.0.0.1:1/mina_smoke?connect_timeout=1',
  MINA_SCHEDULER_ENABLED: 'false', MINA_KNOWLEDGE_RUNTIME_ENABLED: 'false',
  MINA_SHUTDOWN_GRACE_SECONDS: '2', MINA_LOG_LEVEL: 'silent',
  MINA_S3_BUCKET: 'mina-smoke', MINA_S3_ENDPOINT: 'http://127.0.0.1:1',
  MINA_S3_ACCESS_KEY_ID: 'smoke', MINA_S3_SECRET_ACCESS_KEY: 'smoke', MINA_S3_FORCE_PATH_STYLE: 'true',
  ...(values['auth-providers'] ? {
    MINA_AUTH_SMS_LOGIN_ENABLED: 'true', MINA_AUTH_SMS_REGISTRATION_ENABLED: 'true',
    MINA_SMS_CODE_SECRET: 'binary-smoke-only-secret-not-a-production-key',
    ALIYUN_SMS_ACCESS_KEY_ID: 'smoke', ALIYUN_SMS_ACCESS_KEY_SECRET: 'smoke',
    ALIYUN_SMS_SIGN_NAME: 'Smoke', ALIYUN_SMS_TEMPLATE_CODE: 'SMS_SMOKE',
    MINA_AUTH_CAPTCHA_PROVIDER: 'aliyun', MINA_SMS_CAPTCHA_ENABLED: 'true',
    ALIYUN_CAPTCHA_ACCESS_KEY_ID: 'smoke', ALIYUN_CAPTCHA_ACCESS_KEY_SECRET: 'smoke',
    ALIYUN_CAPTCHA_SCENE_ID: 'smoke-scene', ALIYUN_CAPTCHA_PREFIX: 'smoke-prefix',
  } : {}),
}
let child: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined
let logs: Promise<string> | undefined
let imageCreated = false
let database: Awaited<ReturnType<typeof import('../../apps/api/src/test/db/binary-smoke-database').createBinarySmokeDatabase>> | undefined

async function run(args: string[]): Promise<string> {
  const proc = Bun.spawn(args, { cwd: directory, stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  assert.equal(code, 0, `${args[0]} ${args[1]} failed: ${stderr}\n${stdout}`)
  return stdout.trim()
}

// node:http leaves compressed bytes untouched so encoding and size assertions
// validate what is actually sent to the browser.
async function http(path: string, headers: Record<string, string> = {}, method = 'GET') {
  return new Promise<{ status: number; headers: import('node:http').IncomingHttpHeaders; body: Buffer }>((done, reject) => {
    const req = request(`${base}${path}`, { headers, method }, response => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(Buffer.from(chunk)))
      response.on('end', () => done({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(chunks) }))
      response.on('error', reject)
    })
    req.on('error', reject)
    req.setTimeout(5000, () => req.destroy(new Error(`Request timed out: ${path}`)))
    req.end()
  })
}

try {
  if (process.env.MINA_POSTGRES_TEST_DATABASE_URL) {
    const { createBinarySmokeDatabase } = await import('../../apps/api/src/test/db/binary-smoke-database')
    database = await createBinarySmokeDatabase(process.env.MINA_POSTGRES_TEST_DATABASE_URL)
    environment.MINA_DATABASE_URL = database.databaseUrl
    assert(!values.image || values['host-network'], 'Database image smoke tests require --host-network to reach the isolated host test database.')
  }
  if (values.binary) {
    const binary = join(directory, 'mina-server')
    await cp(resolve(values.binary), binary)
    // Autoloading this file would disable both login methods and fail startup.
    await Bun.write(join(directory, '.env'), 'MINA_AUTH_PASSWORD_LOGIN_ENABLED=false\nMINA_AUTH_SMS_LOGIN_ENABLED=false\n')
    await Bun.write(join(directory, 'bunfig.toml'), 'preload = ["./poison.ts"]\n')
    await Bun.write(join(directory, 'poison.ts'), 'throw new Error("Runtime configuration was unexpectedly loaded")\n')
    await run([binary, '--check-assets'])
    await run([binary, 'migrate', '--help'])
    if (database) {
      const migrate = Bun.spawn([binary, 'migrate', 'db:sync:knowledge'], { cwd: directory,
        env: { PATH: '/usr/bin:/bin', ...environment }, stdout: 'inherit', stderr: 'inherit' })
      assert.equal(await migrate.exited, 0, 'Compiled migration must read its embedded SQL and apply it to the test schema.')
    }
    child = Bun.spawn([binary], { cwd: directory, env: { PATH: '/usr/bin:/bin', ...environment }, stdout: 'pipe', stderr: 'pipe' })
    logs = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]).then(parts => parts.join('\n'))
  } else {
    const image = values.image!
    assert.equal(await run(['docker', 'image', 'inspect', '--format', '{{.Config.User}}', image]), '10001:10001')
    await run(['docker', 'run', '--rm', '--network', 'none', image, '--check-assets'])
    await run(['docker', 'run', '--rm', '--network', 'none', image, 'migrate', '--help'])
    if (database) await run(['docker', 'run', '--rm', '--network', 'host', '-e', `MINA_DATABASE_URL=${database.databaseUrl}`,
      image, 'migrate', 'db:sync:knowledge'])
    await run(['docker', 'run', '--rm', '--network', 'none', '--entrypoint', 'ffmpeg', image, '-version'])
    await run(['docker', 'run', '--rm', '--network', 'none', '--entrypoint', 'sh', image, '-ec',
      'test -z "$(command -v bun || command -v node || command -v npm || command -v bunx)"; test "$(find /app -type f | wc -l)" -eq 1; test -x /app/bin/mina-server'])
    await run(['docker', 'run', '-d', '--name', container, '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=256m',
      '--cap-drop=ALL', '--security-opt=no-new-privileges',
      ...(values['host-network'] ? ['--network', 'host'] : ['-p', `127.0.0.1:${port}:${port}`]),
      ...Object.entries(environment).flatMap(([key, value]) => ['-e', `${key}=${value}`]), image])
    imageCreated = true
    const archive = join(directory, 'rootfs.tar')
    await run(['docker', 'export', '--output', archive, container])
    const files = (await run(['tar', '-tf', archive])).split('\n')
    const forbidden = files.filter(file => /(?:^|\/)(?:node_modules|\.env[^/]*)(?:\/|$)|\.(?:tsx?|map)$/.test(file))
    assert.deepEqual(forbidden, [], 'Runtime filesystem must not contain source, maps, environment files or node_modules.')
  }

  const started = performance.now()
  while (true) {
    try { if ((await http('/api/health/live')).status === 200) break } catch { /* still starting */ }
    assert(performance.now() - started < 30_000, 'Server did not become live within 30 seconds.')
    if (child) assert.equal(child.exitCode, null, 'Binary exited during startup.')
    await Bun.sleep(100)
  }
  const liveMs = Math.round(performance.now() - started)
  if (values['auth-providers']) {
    const config = await http('/api/auth/config')
    assert.equal(config.status, 200)
    const auth = JSON.parse(config.body.toString())
    assert.equal(auth.smsLoginEnabled, true)
    assert.equal(auth.smsRegistrationEnabled, true)
    assert.equal(auth.smsCaptcha?.provider, 'aliyun')
  }
  for (const path of ['/api/health', '/api/health/live', '/api/health/ready', '/docs', '/openapi.json']) {
    assert.equal((await http(path)).status, 200, path)
  }
  const index = await http('/')
  assert.equal(index.status, 200)
  assert.match(String(index.headers['content-type']), /text\/html/)
  assert((await http('/login')).body.equals(index.body), 'SPA fallback must return index.html.')
  const chunk = index.body.toString().match(/src="(\/assets\/[^" ]+\.js)"/)?.[1]
  assert(chunk, 'index.html must reference its built JavaScript entrypoint.')
  const plain = await http(chunk)
  assert.equal(plain.status, 200)
  assert.match(String(plain.headers['cache-control']), /immutable/)
  for (const encoding of ['br', 'gzip']) {
    const compressed = await http(chunk, { 'Accept-Encoding': encoding })
    assert.equal(compressed.headers['content-encoding'], encoding)
    assert.equal(Number(compressed.headers['content-length']), compressed.body.length)
    assert(compressed.body.length < plain.body.length)
    assert((encoding === 'br' ? brotliDecompressSync(compressed.body) : gunzipSync(compressed.body)).equals(plain.body))
    const head = await http(chunk, { 'Accept-Encoding': encoding }, 'HEAD')
    assert.equal(head.body.length, 0)
    assert.equal(head.headers['content-length'], compressed.headers['content-length'])
  }
  assert.equal((await http(chunk, { 'Accept-Encoding': 'br;q=0,gzip;q=0' })).headers['content-encoding'], undefined)
  const scalar = await http('/docs/standalone.js')
  assert.equal(scalar.status, 200)
  assert(scalar.body.length > 100_000, 'Scalar must be served from embedded assets.')
  for (const path of ['/missing.js', '/.env', '/src/index.ts', `${chunk}.map`, '/%2e%2e%2f.env', '/%ZZ']) {
    assert.equal((await http(path)).status, 404, path)
  }
  // The protected WebSocket endpoint must reach authentication, never SPA fallback.
  const upgrade = await http('/api/workflows/smoke/events', {
    Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
  })
  assert.equal(upgrade.status, 401, 'Unauthenticated WebSocket handshake must be rejected by the API.')

  if (database) {
    const token = database.token
    await new Promise<void>((done, reject) => {
      const socket = new WebSocket(`${base.replace('http:', 'ws:')}/api/workflows/binary-workflow/events`, [`mina-token.${token}`])
      const timer = setTimeout(() => { socket.close(); reject(new Error('Authenticated WebSocket handshake timed out.')) }, 5000)
      socket.onopen = () => { socket.close(1000, 'Smoke complete') }
      socket.onerror = () => { clearTimeout(timer); reject(new Error('Authenticated WebSocket handshake failed.')) }
      socket.onclose = event => {
        clearTimeout(timer)
        if (event.code === 1000) done()
        else reject(new Error(`Unexpected WebSocket close code: ${event.code}`))
      }
    })
  }

  if (child) {
    child.kill('SIGTERM')
    const result = await Promise.race([child.exited, Bun.sleep(12_000).then(() => 'timeout')])
    assert.equal(result, 0, 'Binary must drain and exit successfully on SIGTERM.')
  } else {
    await run(['docker', 'exec', container, '/app/bin/mina-server', '--healthcheck'])
    await run(['docker', 'stop', '--time', '12', container])
    assert.equal(await run(['docker', 'inspect', '--format', '{{.State.ExitCode}}', container]), '0')
  }
  console.log(JSON.stringify({ result: 'passed', mode: values.binary ? 'binary' : 'image', liveMs,
    checks: ['embedded assets', 'static chunks', 'br/gzip/HEAD', 'SPA', 'Scalar', 'health/live/ready', 'WebSocket auth rejection',
      ...(database ? ['authenticated WebSocket', 'embedded SQL migration'] : []),
      ...(values['auth-providers'] ? ['SMS and Aliyun CAPTCHA startup'] : []), 'SIGTERM'] }, null, 2))
} catch (error) {
  if (child && child.exitCode === null) { child.kill('SIGKILL'); await child.exited }
  if (logs) console.error((await logs).slice(-10_000))
  if (imageCreated) console.error(await run(['docker', 'logs', container]))
  throw error
} finally {
  if (child && child.exitCode === null) { child.kill('SIGKILL'); await child.exited }
  if (imageCreated) await run(['docker', 'rm', '-f', container])
  await database?.close()
  await rm(directory, { recursive: true, force: true })
}
