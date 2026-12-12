import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { waitUntil } from '../../apps/api/src/lib/process/pending-work'

if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use scripts/test-offline.py.')
const cache = '/home/ubuntu/.cache/ms-playwright'
let chrome: string | undefined
for (const name of (await readdir(cache)).filter(name => /^chromium-\d+$/.test(name)).sort().reverse()) {
  for (const suffix of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
    const path = join(cache, name, suffix)
    if (await Bun.file(path).exists()) { chrome = path; break }
  }
  if (chrome) break
}
if (!chrome) throw new Error('A local Chromium is required; this harness never downloads one.')
const build = await Bun.build({ entrypoints: ['apps/web/src/test/script-attachment-browser.fixture.tsx'], target: 'browser',
  define: { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/'), 'process.env.NODE_ENV': JSON.stringify('production') } })
if (!build.success) throw new Error(build.logs.map(String).join('\n'))
const result = Promise.withResolvers<Record<string, unknown>>()
const held = new Set<ReturnType<typeof Promise.withResolvers<void>>>()
let mode = 'ok', reads = 0
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
  const url = new URL(request.url)
  if (url.pathname === '/bundle.js') return new Response(build.outputs[0], { headers: { 'Content-Type': 'application/javascript' } })
  if (url.pathname === '/report') { result.resolve(await request.json() as Record<string, unknown>); return new Response('ok') }
  if (url.pathname === '/control') {
    const action = await request.text()
    if (action === 'release') { for (const waiter of held) waiter.resolve(); held.clear() }
    else mode = action
    return new Response('ok')
  }
  const attachment = /^\/api\/scripts\/script\/messages\/message\/attachments\/(0|1)\/text$/.exec(url.pathname)
  if (attachment) {
    reads++
    const text = attachment[1] === '0' ? '正文😀'.repeat(20000) : 'new body'
    if (mode === 'fail') return Response.json({ error: { code: 'ATTACHMENT_TEXT_NOT_FOUND', message: 'Synthetic failure' } }, { status: 404 })
    if (mode === 'hold') { const waiter = Promise.withResolvers<void>(); held.add(waiter); await waiter.promise; held.delete(waiter) }
    return Response.json({ text })
  }
  return new Response('<!doctype html><div id="root"></div><script type="module" src="/bundle.js"></script>', { headers: { 'Content-Type': 'text/html' } })
} })
const profile = await mkdtemp(join(tmpdir(), 'mina-script-attachment-browser-'))
const browserLog = Bun.file(join(profile, 'browser.log'))
const browser = Bun.spawn([chrome, '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
  '--disable-background-networking', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, server.url.toString()],
  { stdout: 'ignore', stderr: browserLog })
const timeout = setTimeout(() => { void browserLog.text().then(log => result.reject(new Error(`Browser timeout: ${log.slice(-4000)}`))) }, 30000)
let output: Record<string, unknown> | undefined
try {
  const report = await result.promise
  if (report.passed !== true || report.error) throw new Error(JSON.stringify(report))
  output = { ...report, httpBodyReads: reads, realAiCalls: 0, externalNetwork: 'blocked by offline launcher',
    limitation: 'Production script attachment component, draft hook and API client against local synthetic HTTP. Authorization and PostgreSQL are covered separately; this is not a full application capacity test.' }
} finally {
  clearTimeout(timeout)
  for (const waiter of held) waiter.resolve()
  const cleanupTimeout = setTimeout(() => { console.error('Browser cleanup timed out'); process.exit(1) }, 5000)
  browser.kill('SIGKILL'); await browser.exited
  const stopped = server.stop(false)
  if (!await waitUntil(stopped, Date.now() + 100)) await server.stop(true)
  await rm(profile, { recursive: true, force: true, maxRetries: 3 })
  clearTimeout(cleanupTimeout)
}
await Bun.write('docs/performance/evidence/script-attachment-browser.json', JSON.stringify({ ...output, cleanupCompleted: true }, null, 2) + '\n')
console.log(JSON.stringify({ ...output, cleanupCompleted: true }))
