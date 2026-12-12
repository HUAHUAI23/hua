import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LiveChatStream } from '../../apps/api/src/modules/chat/live-chat-stream'
import { ChatStepEventBuffer, type ChatEvent, type ChatMessage, type ChatRunStepEvent } from '../../packages/contracts/src/modules/chat/chat.schemas'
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
const build = await Bun.build({ entrypoints: ['apps/web/src/test/chat-step-browser.fixture.tsx'], target: 'browser',
  define: { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/'), 'process.env.NODE_ENV': JSON.stringify('production') } })
if (!build.success) throw new Error(build.logs.map(String).join('\n'))
const result = Promise.withResolvers<Record<string, unknown>>()
const sockets = new Set<Bun.ServerWebSocket<{ id: string }>>()
let attempt = 1, text = '', complete = false, suppress = false, holdNext = false
let held: ReturnType<typeof Promise.withResolvers<void>> | undefined
let stepPackets = 0
let heldReads = 0, historyReads = 0, repairs = 0, packets = 0, deltaBytes = 0, prefixBytes = 0
const createdAt = new Date().toISOString()
const finalText = '完整文档'.repeat(15000)
const send = (event: ChatEvent) => {
  if (event.type === 'chat.run.step') stepPackets++
  if (event.type === 'chat.message.delta') {
    packets++; deltaBytes += Buffer.byteLength(JSON.stringify(event))
    const { protocol, runId, attempt, offset, ...common } = event
    prefixBytes += Buffer.byteLength(JSON.stringify({ ...common, status: 'streaming', text: text.slice(0, 20000) }))
  }
  if (suppress) { suppress = false; return }
  for (const socket of sockets) if (socket.data.id === 'thread-a') socket.send(JSON.stringify(event))
}
const stepSender = new ChatStepEventBuffer(events => { for (const event of events) send(event) }, { immediateLifecycle: true })
const step = (sequence: number, status: ChatRunStepEvent['status'], patch: Partial<ChatRunStepEvent> = {}): ChatRunStepEvent => ({
  id: crypto.randomUUID(), threadId: 'thread-a', messageId: 'message', runId: 'run', attempt,
  createdAt: new Date().toISOString(), type: 'chat.run.step', stepId: 'generate', kind: 'llm', sequence, status,
  preview: `step-${sequence}`, ...patch,
})
const makeStream = () => new LiveChatStream({ accountId: 'account', threadId: 'thread-a', messageId: 'message', runId: 'run', attempt }, send)
let stream = makeStream()
const current = (id: string): ChatMessage => id !== 'thread-a'
  ? { id: 'second', threadId: id, accountId: 'account', createdAt, updatedAt: createdAt, role: 'assistant', status: 'sent', orderIndex: 1, parts: [{ type: 'text', text: 'second thread' }] }
  : { id: 'message', threadId: id, accountId: 'account', createdAt, updatedAt: complete ? createdAt : stream.updatedAt,
    role: 'assistant', status: complete ? 'sent' : 'streaming', orderIndex: 1, generation: { runId: 'run', attempt },
    ...(complete ? {} : { stream: stream.cursor }),
    parts: complete ? [{ type: 'document', protocol: 'markdown', text: finalText }] : [{ type: 'text', text: stream.text }] }
const append = (delta: string) => { text += delta; stream.append(delta, text); stream.flush() }
const server = Bun.serve<{ id: string }>({ hostname: '127.0.0.1', port: 0,
  async fetch(request, server) {
    const url = new URL(request.url)
    if (url.pathname === '/bundle.js') return new Response(build.outputs[0], { headers: { 'Content-Type': 'application/javascript' } })
    if (url.pathname === '/report') { result.resolve(await request.json() as Record<string, unknown>); return new Response('ok', { headers: { Connection: 'close' } }) }
    if (url.pathname === '/stats') return Response.json({ open: sockets.size, stepPackets, historyReads, heldReads, repairs, packets, deltaBytes, prefixBytes })
    if (url.pathname === '/action') {
      const action = (await request.json() as { action: string }).action
      if (action === 'steps') {
        stepSender.push(step(1, 'start'))
        for (let sequence = 2; sequence <= 10001; sequence++) stepSender.push(step(sequence, 'delta'))
        stepSender.push(step(10002, 'complete'))
      }
      if (action === 'burst') for (let i = 0; i < 1200; i++) append('段😀'.repeat(16) + '汉字')
      if (action === 'gap') { suppress = true; append('缺'.repeat(100)); append('补'.repeat(100)) }
      if (action === 'retry') {
        stream.close(); attempt++; text = ''; stream = makeStream(); stream.start(); append('new reply')
        stepSender.push(step(1000001, 'start', { stepId: 'new-step' }))
        stepSender.push(step(1000002, 'delta', { stepId: 'new-step' })); stepSender.flush()
        send(step(999, 'delta', { attempt: 1, stepId: 'late-old-step' }))
        send({ id: crypto.randomUUID(), type: 'chat.message.updated', threadId: 'thread-a', createdAt,
          message: { ...current('thread-a'), generation: { runId: 'run', attempt: 1 }, stream: undefined, status: 'failed', updatedAt: '2099-01-01T00:00:00.000Z', parts: [{ type: 'text', text: 'stale failure' }] } })
      }
      if (action === 'hold-refresh') { holdNext = true; for (const socket of sockets) socket.close(1013, 'Synthetic reconnect') }
      if (action === 'finish') {
        stepSender.push(step(1000003, 'complete', { stepId: 'new-step' }))
        complete = true; stream.close()
        send({ id: crypto.randomUUID(), type: 'chat.message.updated', threadId: 'thread-a', createdAt, message: current('thread-a') })
        send(step(1000004, 'delta', { stepId: 'late-after-final' }))
      }
      if (action === 'release') held?.resolve()
      return new Response('ok')
    }
    const repair = /^\/api\/chat\/threads\/([^/]+)\/messages\/([^/]+)$/.exec(url.pathname)
    if (repair) { repairs++; return Response.json({ item: current(repair[1]!) }) }
    const history = /^\/api\/chat\/threads\/([^/]+)\/messages$/.exec(url.pathname)
    if (history) {
      historyReads++
      const response = { items: [current(history[1]!)] }
      if (holdNext) { holdNext = false; heldReads++; held = Promise.withResolvers<void>(); await held.promise }
      return Response.json(response)
    }
    const chat = /^\/api\/chat\/threads\/([^/]+)\/events$/.exec(url.pathname)
    if (chat) {
      if (server.upgrade(request, { data: { id: chat[1]! } })) return
      return new Response('Upgrade required', { status: 400 })
    }
    return new Response('<!doctype html><div id="root"></div><script type="module" src="/bundle.js"></script>', { headers: { 'Content-Type': 'text/html' } })
  },
  websocket: {
    message() {}, close: socket => { sockets.delete(socket) },
    open(socket) {
      sockets.add(socket)
      socket.send(JSON.stringify({ type: 'chat.connected', protocol: 2, id: crypto.randomUUID(), threadId: socket.data.id, createdAt }))
      if (socket.data.id === 'thread-a' && !complete) socket.send(JSON.stringify(stream.snapshot()))
    },
  },
})
const profile = await mkdtemp(join(tmpdir(), 'mina-chat-stream-browser-'))
const browserLog = Bun.file(join(profile, 'browser.log'))
const browser = Bun.spawn([chrome, '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
  '--disable-background-networking', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, server.url.toString()],
  { stdout: 'ignore', stderr: browserLog })
const timeout = setTimeout(() => {
  void browserLog.text().then(log => result.reject(new Error(`Browser did not report: ${log.slice(-8000)}`)))
}, 30_000)
let output: Record<string, unknown> | undefined
try {
  const report = await result.promise
  if (report.error || report.passed !== true) throw new Error(JSON.stringify(report))
  output = { ...report, realAiCalls: 0, externalNetwork: 'blocked by offline launcher',
    limitation: 'Production chat hook and React Query observer against local production stream writer and synthetic HTTP; not full production authentication, full canvas rendering or 1000-user capacity.' }
} finally {
  clearTimeout(timeout)
  stream.close()
  stepSender.close()
  held?.resolve()
  const cleanupTimeout = setTimeout(() => { console.error('Browser harness cleanup timed out.'); process.exit(1) }, 5000)
  browser.kill('SIGKILL'); await browser.exited
  // Match production teardown: Bun 1.3.11 can leave the first stop promise pending
  // after closed WS callbacks; a final force stop releases the native server.
  const stopped = server.stop(false)
  if (!await waitUntil(stopped, Date.now() + 100)) await server.stop(true)
  await rm(profile, { recursive: true, force: true, maxRetries: 3 })
  clearTimeout(cleanupTimeout)
}
await Bun.write('docs/performance/evidence/chat-step-browser.json', JSON.stringify({ ...output, cleanupCompleted: true }, null, 2) + '\n')
console.log(JSON.stringify({ ...output, cleanupCompleted: true }))
