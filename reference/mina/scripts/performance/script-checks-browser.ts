import { ScriptStageChecksResponseSchema } from '../../packages/contracts/src/modules/screenwriting/validation-runtime.schemas'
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
const build = await Bun.build({ entrypoints: ['apps/web/src/test/script-checks-browser.fixture.tsx'], target: 'browser',
  define: { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/'), 'process.env.NODE_ENV': JSON.stringify('production') } })
if (!build.success) throw new Error(build.logs.map(String).join('\n'))
const result = Promise.withResolvers<Record<string, unknown>>()
const held = new Set<ReturnType<typeof Promise.withResolvers<void>>>()
const counts: Record<string, number> = {}, responseBytes: Record<string, number[]> = {}
let mode = 'running'
const timestamp = new Date().toISOString()
const body = '稿件😀'.repeat(20000)
const responseFor = (scriptId: string, complete: boolean) => {
  const stageRun = { id: `${scriptId}-stage`, accountId: 'account', scriptId, stage: 1, step: 1, attempt: 0, stateRevision: complete ? 2 : 1,
    status: complete ? 'awaiting_checkpoint' : 'running', updatedAt: timestamp, generationRoundId: 'round',
    ...(complete ? { pendingStepRunId: 'step', pauseReason: 'human_checkpoint', allowedActions: ['confirm'] } : { allowedActions: [] }) }
  if (!complete) return ScriptStageChecksResponseSchema.parse({ detail: 'progress', stageRun, current: null, config: null, round: null, stale: true })
  return ScriptStageChecksResponseSchema.parse({ detail: 'full', stageRun, stale: false, config: null,
    current: { id: 'validation', accountId: 'account', stageRunId: stageRun.id, stepRunId: 'step', configId: 'config', mode: 'active', inputHash: 'hash',
      inputSnapshot: { documents: [], facts: {}, targets: [], step: 1, when: 'after_write' }, results: [], decision: { action: 'ready', reason: 'clean', findingIds: [] }, createdAt: timestamp },
    round: { id: 'round', accountId: 'account', stageRunId: stageRun.id, step: 1, cursorFrom: 0, cursorTo: 0, requestId: 'request', requestHash: 'hash', inputHash: 'hash', configId: 'config',
      settings: { maxAttempts: 1, maxGenerationTokens: 60000, roundDeadlineMs: 600000 }, attemptsUsed: 1, tokensUsed: 10, deadline: timestamp,
      status: 'paused', lastStepRunId: 'step', lastValidationRunId: 'validation', lastGeneration: null, createdAt: timestamp, updatedAt: timestamp,
      targetCount: 1, targetTasks: [{ id: 'task', documentId: 'document', docType: 'custom_material', sectionId: 'body', inputHash: 'hash', stepRunId: 'step',
        status: 'complete', content: body, createdAt: timestamp, updatedAt: timestamp }] } })
}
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
  const match = /^\/api\/scripts\/([a-z-]+)\/stages\/1\/checks$/.exec(url.pathname)
  if (match) {
    const id = match[1]!
    counts[id] = (counts[id] ?? 0) + 1
    if (url.searchParams.get('view') !== 'poll') throw new Error('Observer did not request the lightweight view')
    if (id === 'denied') return Response.json({ error: { code: 'UNAUTHENTICATED', message: 'Synthetic auth failure' } }, { status: 401 })
    const complete = mode === 'complete'
    if (mode === 'hold') { const waiter = Promise.withResolvers<void>(); held.add(waiter); await waiter.promise; held.delete(waiter) }
    const value = JSON.stringify(responseFor(id, complete))
    ;(responseBytes[id] ??= []).push(Buffer.byteLength(value))
    return new Response(value, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
  }
  return new Response('<!doctype html><div id="root"></div><script type="module" src="/bundle.js"></script>', { headers: { 'Content-Type': 'text/html' } })
} })
const profile = await mkdtemp(join(tmpdir(), 'mina-script-checks-browser-'))
const browserLog = Bun.file(join(profile, 'browser.log'))
const browser = Bun.spawn([chrome, '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
  '--disable-background-networking', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, server.url.toString()],
  { stdout: 'ignore', stderr: browserLog })
const timeout = setTimeout(() => { void browserLog.text().then(log => result.reject(new Error(`Browser timeout: ${log.slice(-4000)}`))) }, 45000)
let output: Record<string, unknown> | undefined
try {
  const report = await result.promise
  if (report.passed !== true || report.error) throw new Error(JSON.stringify(report))
  output = { ...report, httpReads: counts, responseBytes, realAiCalls: 0, externalNetwork: 'blocked by offline launcher',
    limitation: 'Production checks hook, Query cache and API client against local synthetic HTTP. Authorization and PostgreSQL are covered separately; this is not a full application capacity test.' }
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
await Bun.write('docs/performance/evidence/script-checks-browser.json', JSON.stringify({ ...output, cleanupCompleted: true }, null, 2) + '\n')
console.log(JSON.stringify({ ...output, cleanupCompleted: true }))
