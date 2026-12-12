import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import { waitUntil } from '../../apps/api/src/lib/process/pending-work'

if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use scripts/test-offline.py.')
const cache = '/home/ubuntu/.cache/ms-playwright'
const candidates = (await readdir(cache)).filter(name => /^chromium-\d+$/.test(name)).sort().reverse()
let chrome: string | undefined
for (const name of candidates) {
  for (const suffix of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
    const path = join(cache, name, suffix)
    if (await Bun.file(path).exists()) { chrome = path; break }
  }
  if (chrome) break
}
if (!chrome) throw new Error('Install a local Chromium first; this harness never downloads a browser.')
const build = await Bun.build({ entrypoints: ['apps/web/src/test/realtime-browser.fixture.tsx'], target: 'browser',
  define: { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/'), 'process.env.NODE_ENV': JSON.stringify('production') } })
if (!build.success) throw new Error(build.logs.map(String).join('\n'))
const result = Promise.withResolvers<Record<string, unknown>>()
type Data = { id: string; kind: 'script' | 'chat'; since: number }
const sockets = new Set<Bun.ServerWebSocket<Data>>()
const openings = new Map<string, number>()
const messages = new Map<string, ChatMessage>()
const chatRefreshes: Record<string, number> = {}
const cursors: Array<{ id: string; since: number }> = []
const server = Bun.serve<Data>({ hostname: '127.0.0.1', port: 0,
  async fetch(request, server) {
    const url = new URL(request.url)
    if (url.pathname === '/bundle.js') return new Response(build.outputs[0], { headers: { 'Content-Type': 'application/javascript' } })
    if (url.pathname === '/report') {
      result.resolve(await request.json() as Record<string, unknown>)
      return new Response('ok', { headers: { Connection: 'close' } })
    }
    if (url.pathname === '/stats') return Response.json({ open: sockets.size, cursors, chatRefreshes })
    if (url.pathname === '/disconnect') { for (const socket of sockets) socket.close(1013, 'Synthetic congestion'); return new Response('ok') }
    const history = /^\/api\/chat\/threads\/([^/]+)\/messages$/.exec(url.pathname)
    if (history) {
      const id = history[1]!
      chatRefreshes[id] = (chatRefreshes[id] ?? 0) + 1
      return Response.json({ items: messages.has(id) ? [messages.get(id)] : [] })
    }
    const script = /^\/api\/scripts\/([^/]+)\/events$/.exec(url.pathname)
    const chat = /^\/api\/chat\/threads\/([^/]+)\/events$/.exec(url.pathname)
    if (script || chat) {
      if (server.upgrade(request, { data: { id: (script ?? chat)![1]!, kind: script ? 'script' : 'chat', since: Number(url.searchParams.get('sinceSequence') ?? 0) } })) return
      return new Response('Upgrade required', { status: 400 })
    }
    return new Response('<!doctype html><div id="root"></div><script type="module" src="/bundle.js"></script>', { headers: { 'Content-Type': 'text/html' } })
  },
  websocket: {
    message() {}, close: socket => { sockets.delete(socket) },
    open(socket) {
      sockets.add(socket)
      const { id, kind, since } = socket.data
      const attempt = (openings.get(id) ?? 0) + 1; openings.set(id, attempt)
      const createdAt = new Date().toISOString()
      if (kind === 'script') {
        cursors.push({ id, since })
        const last = id === 'script-a' ? since === 0 ? 250 : 251 : 1
        const event = (sequence: number, scriptId = id) => ({ id: `${scriptId}-${sequence}`, scriptId, sequence, type: 'stage.started', createdAt, payload: { stage: 1 } })
        socket.send(JSON.stringify(event(99999, 'another-script')))
        for (let sequence = since + 1; sequence <= last; sequence++) socket.send(JSON.stringify(event(sequence)))
        socket.send(JSON.stringify(event(last)))
      } else {
        const message: ChatMessage = { id: `${id}-reply`, threadId: id, accountId: 'synthetic-owner', role: 'assistant', status: 'sent', orderIndex: 1,
          parts: [{ type: 'text', text: `result-${attempt}` }], createdAt, updatedAt: createdAt }
        messages.set(id, message)
        socket.send(JSON.stringify({ type: 'chat.connected', protocol: 2, id: `${id}-connected-${attempt}`, threadId: id, createdAt }))
        socket.send(JSON.stringify({ type: 'chat.message.updated', id: `${id}-${attempt}`, threadId: id, createdAt, message }))
      }
    },
  },
})
const profile = await mkdtemp(join(tmpdir(), 'mina-realtime-browser-'))
const browserLog = Bun.file(join(profile, 'browser.log'))
const browser = Bun.spawn([chrome, '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
  '--disable-background-networking', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, server.url.toString()],
  { stdout: 'ignore', stderr: browserLog })
const timeout = setTimeout(() => {
  void browserLog.text().then(log => result.reject(new Error(`Browser did not report: ${log.slice(-8000)}`)))
}, 20_000)
let output: Record<string, unknown> | undefined
try {
  const report = await result.promise
  if (report.error || report.passed !== true) throw new Error(JSON.stringify(report))
  output = { ...report, realAiCalls: 0, externalNetwork: 'blocked by offline launcher',
    limitation: 'Production React hooks against local synthetic event sockets; not full production authentication, rendering performance or capacity.' }
} finally {
  clearTimeout(timeout)
  const cleanupTimeout = setTimeout(() => { console.error('Browser harness cleanup timed out.'); process.exit(1) }, 5000)
  browser.kill('SIGKILL'); await browser.exited
  // Match production teardown: Bun 1.3.11 can leave the first stop promise pending
  // after closed WS callbacks; a final force stop releases the native server.
  const stopped = server.stop(false)
  if (!await waitUntil(stopped, Date.now() + 100)) await server.stop(true)
  await rm(profile, { recursive: true, force: true, maxRetries: 3 })
  clearTimeout(cleanupTimeout)
}
await Bun.write('docs/performance/evidence/realtime-browser-current.json', JSON.stringify({ ...output, cleanupCompleted: true }, null, 2) + '\n')
console.log(JSON.stringify({ ...output, cleanupCompleted: true }))
