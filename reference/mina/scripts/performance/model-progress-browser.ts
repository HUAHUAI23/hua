import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
if (!chrome) throw new Error('A local Chromium is required; this test never downloads one.')
const build = await Bun.build({ entrypoints: ['apps/web/src/test/model-progress-browser.fixture.tsx'], target: 'browser',
  define: { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/'), 'process.env.NODE_ENV': JSON.stringify('production') } })
if (!build.success) throw new Error(build.logs.map(String).join('\n'))
const result = Promise.withResolvers<Record<string, unknown>>()
let chatCancels = 0, scriptCancels = 0, cancelled = false
const timestamp = new Date().toISOString()
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
  const path = new URL(request.url).pathname
  if (path === '/bundle.js') return new Response(build.outputs[0], { headers: { 'Content-Type': 'application/javascript' } })
  if (path === '/report') { result.resolve(await request.json() as Record<string, unknown>); return new Response('ok') }
  if (path === '/api/chat/threads/thread/messages/message/cancel') {
    chatCancels++
    return Response.json({ item: { id: 'message', threadId: 'thread', accountId: 'account', createdAt: timestamp, updatedAt: new Date().toISOString(),
      role: 'assistant', status: 'failed', orderIndex: 1, parts: [{ type: 'error', code: 'CHAT_RUN_CANCELLED', message: 'Cancelled', retryable: false }] } })
  }
  const run = () => ({ id: 'step', accountId: 'account', stageRunId: 'stage', generationRoundId: 'round', stage: 1, step: 1,
    cursorFrom: 0, cursorTo: 0, attempt: 0, status: cancelled ? 'failed' : 'running', moduleKeys: [], moduleFingerprints: {}, violations: [],
    startedAt: timestamp, ...(cancelled ? { finishedAt: timestamp, errorCode: 'SCRIPT_STEP_CANCELLED' } : {}) })
  if (path === '/api/scripts/script/steps') return Response.json({ items: [run()] })
  if (path === '/api/scripts/script/steps/step/cancel') { scriptCancels++; cancelled = true; return Response.json({ item: run(), outputs: [] }) }
  return new Response('<!doctype html><div id="root"></div><script type="module" src="/bundle.js"></script>', { headers: { 'Content-Type': 'text/html' } })
} })
const profile = await mkdtemp(join(tmpdir(), 'mina-progress-browser-'))
const log = Bun.file(join(profile, 'browser.log'))
const browser = Bun.spawn([chrome, '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--disable-background-networking',
  '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, server.url.toString()], { stdout: 'ignore', stderr: log })
const timeout = setTimeout(() => { void log.text().then(text => result.reject(new Error(`Browser timeout: ${text.slice(-2000)}`))) }, 30_000)
let output: Record<string, unknown> | undefined
try {
  const report = await result.promise
  if (report.passed !== true || report.error || chatCancels !== 1 || scriptCancels !== 1) throw new Error(JSON.stringify({ ...report, chatCancels, scriptCancels }))
  output = { ...report, chatCancels, scriptCancels, realAiCalls: 0, externalNetwork: 'blocked by offline launcher' }
} finally {
  clearTimeout(timeout); browser.kill('SIGKILL'); await browser.exited; await server.stop(true)
  await rm(profile, { recursive: true, force: true, maxRetries: 3 })
}
await Bun.write('docs/performance/evidence/model-progress-browser.json', JSON.stringify(output, null, 2) + '\n')
console.log(JSON.stringify(output))
