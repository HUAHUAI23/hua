import { cpus, totalmem, platform, release } from 'node:os'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { distribution, parallel, sleep } from './mock-load/metrics'

if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Run with python3 scripts/test-offline.py --script scripts/performance/mock-load.ts')
const mode = process.argv.includes('--diagnostic') ? 'diagnostic' : process.argv.includes('--smoke') ? 'smoke' : 'full'
const child = Bun.spawn([process.execPath, '--no-env-file', 'scripts/performance/mock-load/server.ts'], {
  env: { ...process.env, MINA_LOG_LEVEL: 'error', MINA_LOAD_PROFILE: mode === 'diagnostic' ? '1' : '0' }, stdout: 'pipe', stderr: 'pipe',
})
let childLog = '', base = ''
let cleanupDetails: unknown
const ready = Promise.withResolvers<{ url: string; pid: number; bun: string }>()
async function read(stream: ReadableStream<Uint8Array>, stdout: boolean) {
  const reader = stream.getReader(), decoder = new TextDecoder()
  let pending = ''
  for (;;) {
    const chunk = await reader.read(); if (chunk.done) break
    const text = decoder.decode(chunk.value, { stream: true }); childLog = (childLog + text).slice(-20000)
    if (stdout) {
      pending += text
      for (let index; (index = pending.indexOf('\n')) >= 0;) {
        const line = pending.slice(0, index); pending = pending.slice(index + 1)
        if (line.startsWith('MOCK_LOAD_READY ')) ready.resolve(JSON.parse(line.slice(16)))
        if (line.startsWith('MOCK_LOAD_CLEANUP ')) cleanupDetails = JSON.parse(line.slice(18))
      }
    }
  }
}
const readers = [read(child.stdout, true), read(child.stderr, false)]
void child.exited.then(code => ready.reject(new Error(`Server exited ${code}: ${childLog.slice(-2000)}`)))
const timeout = setTimeout(() => ready.reject(new Error(`Server startup timeout: ${childLog.slice(-2000)}`)), 30000)
async function request(path: string, body?: unknown, index?: number, timeoutMs = 120000) {
  const response = await fetch(base + path, { ...(body !== undefined ? { method: 'POST', body: JSON.stringify(body) } : {}),
    headers: { 'Content-Type': 'application/json', ...(index !== undefined ? { Authorization: `Bearer synthetic-${index}` } : {}) },
    signal: AbortSignal.timeout(timeoutMs) })
  const data = await response.json() as any
  if (!response.ok) throw Object.assign(new Error(data.error?.message ?? `HTTP ${response.status}`), { status: response.status, code: data.error?.code })
  return data
}
const out: Record<string, any> = { observedAt: new Date().toISOString(), mode, realAiCalls: 0,
  scope: 'Single application process, separate load-generator process, real chat/task services and PostgreSQL, real loopback HTTP/WS with production socket budget. Synthetic identity and provider responses.',
  exclusions: ['Production login/JWT/permission middleware and credential decryption', 'External AI and provider network latency',
    'LLM agent tool execution and full prompt assembly', 'Production pricing storage and paid balance reservation',
    'Object storage, image/video bytes, decoding and ffmpeg', 'TLS/reverse proxy/WAN and browser canvas rendering', 'Long-duration endurance'],
  isolation: 'Offline launcher: no external network, .env files masked, environment cleared, disposable PostgreSQL only',
  cases: [] }
let sockets: WebSocket[] = []
async function runCase(config: Record<string, any>) {
  const settings = await request('control/begin', config)
  const byIndex = Array.from({ length: config.count }, () => ({ submitted: 0, first: 0, final: 0, status: '', text: '', offset: 0, sequence: 0 }))
  const latency: number[] = [], ack: number[] = [], delivery: number[] = []
  let bytes = 0, messages = 0, unexpectedCloses = 0, mismatches = 0, sequenceErrors = 0
  const httpErrors: Record<string, number> = {}, statuses: Record<string, number> = {}, errors: Record<string, number> = {}
  let closing = false, releaseAt = 0
  const connectStart = performance.now()
  const connectionErrors: string[] = []
  await parallel(byIndex.map((_, i) => i), 100, async i => {
    await new Promise<void>(resolve => {
      const socket = new WebSocket(base.replace('http:', 'ws:') + `events/${i}?token=synthetic-${i}`)
      sockets.push(socket)
      const timer = setTimeout(() => { connectionErrors.push(`timeout-${i}`); socket.close(); resolve() }, 15000)
      socket.onopen = () => { clearTimeout(timer); resolve() }
      socket.onerror = () => { clearTimeout(timer); connectionErrors.push(`error-${i}`); resolve() }
      socket.onclose = () => { if (!closing) unexpectedCloses++ }
      socket.onmessage = event => {
        const raw = String(event.data); messages++; bytes += Buffer.byteLength(raw)
        const packet = JSON.parse(raw), item = packet.event, current = byIndex[i]!
        delivery.push(Math.max(0, Date.now() - packet.emittedAt))
        if (item.threadId && item.threadId !== `${config.id}-${i}`) mismatches++
        if (item.type === 'chat.message.delta') {
          if (!current.first) current.first = Date.now()
          // Admission retries emit no deltas. An unexpected repeated generation
          // must fail sequence/body checks in these bounded scenarios.
          if (item.offset !== current.offset || item.sequence !== current.sequence + 1) sequenceErrors++
          current.offset += item.delta.length; current.sequence = item.sequence; current.text += item.delta
        }
        const message = item.message
        if (message?.role === 'assistant' && ['sent', 'failed', 'cancelled'].includes(message.status) && !current.final) {
          current.final = Date.now(); current.status = message.status
          statuses[message.status] = (statuses[message.status] ?? 0) + 1
          if (message.status === 'sent') {
            const full = message.parts.filter((part: any) => part.type === 'text').map((part: any) => part.text).join('')
            if (!full.includes(`租户:tenant-${i}|`) || full !== current.text) mismatches++
          }
          for (const part of message.parts) if (part.type === 'error') errors[part.code] = (errors[part.code] ?? 0) + 1
        }
        if (item.type === 'task' && ['succeeded', 'failed', 'cancelled'].includes(item.task.status) && !current.final) {
          if (item.task.accountId !== `tenant-${i}`) mismatches++
          current.final = Date.now(); current.status = item.task.status
          statuses[item.task.status] = (statuses[item.task.status] ?? 0) + 1
          if (item.task.error) errors[item.task.error.code] = (errors[item.task.error.code] ?? 0) + 1
        }
      }
    })
  })
  const connectMs = performance.now() - connectStart
  const loadStart = Date.now()
  await Promise.all(byIndex.map(async (item, i) => {
    item.submitted = Date.now()
    try { await request(`submit/${i}`, {}, i); ack.push(Date.now() - item.submitted) }
    catch (error) { const code = String((error as any).code ?? (error as any).status ?? error); httpErrors[code] = (httpErrors[code] ?? 0) + 1 }
  }))
  let barrierReached = !config.barrier
  if (config.barrier) {
    const until = Date.now() + 45000
    while (Date.now() < until) {
      const state = await request('control/stats')
      if (state.calls >= ack.length) { barrierReached = true; break }
      if (!state.pendingChatWork) break
      await sleep(100)
    }
    releaseAt = (await request('control/release', {})).releaseAt
  }
  const deadline = loadStart + (mode === 'smoke' ? 45000 : 180000)
  while (byIndex.filter(item => item.final).length < ack.length && Date.now() < deadline) await sleep(100)
  const finish = Date.now()
  // Reads validate actual final durable content, independently of received events.
  let historyMs: unknown, historyErrors = 0
  if (config.kind === 'chat') {
    await parallel(byIndex.map((_, i) => i), 20, async i => {
      const began = performance.now()
      try {
        const result = await request(`state/${i}`, undefined, i)
        const assistant = result.items.find((item: any) => item.role === 'assistant')
        if (assistant?.status !== byIndex[i]!.status) historyErrors++
        if (assistant?.accountId !== `tenant-${i}`) historyErrors++
        if (byIndex[i]!.status === 'sent') {
          const full = assistant?.parts.filter((part: any) => part.type === 'text').map((part: any) => part.text).join('')
          if (full !== byIndex[i]!.text) historyErrors++
        }
      } catch { historyErrors++ }
      latency.push(performance.now() - began)
    })
    historyMs = distribution(latency)
  }
  const state = await request('control/stats?final=1', undefined, undefined, 45000)
  const expectedDatabaseStatuses = Object.fromEntries(Object.entries(statuses).map(([status, count]) => [status === 'sent' ? 'succeeded' : status, count]))
  const persistedStatusesMatch = [...new Set([...Object.keys(expectedDatabaseStatuses), ...Object.keys(state.database.statusCounts)])]
    .every(status => expectedDatabaseStatuses[status] === state.database.statusCounts[status])
  const successful = (statuses.sent ?? 0) + (statuses.succeeded ?? 0)
  const result = { settings, requested: config.count, acceptedHttp: ack.length, httpErrors, connectMs, connectionErrors,
    client: { submissionAckMs: distribution(ack), statuses, errors, receivedEvents: messages, receivedBytes: bytes,
      finalFromSubmitMs: distribution(byIndex.filter(item => item.final).map(item => item.final - item.submitted)),
      firstDeltaFromSubmitMs: distribution(byIndex.filter(item => item.first).map(item => item.first - item.submitted)),
      ...(releaseAt ? { firstDeltaAfterBarrierReleaseMs: distribution(byIndex.filter(item => item.first).map(item => item.first - releaseAt)) } : {}),
      deliveryMs: distribution(delivery), historyMs, historyErrors, persistedStatusesMatch, unexpectedCloses, tenantOrTextMismatches: mismatches, sequenceErrors,
      unresolved: byIndex.filter(item => item.submitted && !item.final).length - Object.values(httpErrors).reduce((a, b) => a + b, 0),
      elapsedLoadMs: finish - loadStart, successfulCompletionsPerSecond: successful * 1000 / (finish - loadStart), barrierReached }, server: state }
  closing = true; for (const socket of sockets) socket.close(); sockets = []
  for (let i = 0; i < 50; i++) { if ((await request('control/stats')).realtime.connections === 0) break; await sleep(20) }
  result.server.afterCloseRealtime = (await request('control/stats')).realtime
  out.cases.push(result)
  console.log('MOCK_LOAD_CASE ' + JSON.stringify({ id: config.id, requested: config.count, statuses, httpErrors, peakActive: state.peakActive,
    ackP95Ms: result.client.submissionAckMs.p95, completionP95Ms: result.client.finalFromSubmitMs.p95, eventP95Ms: result.client.deliveryMs.p95,
    peakRssMiB: Math.round(state.peakRss / 1048576), unresolved: result.client.unresolved, errors, sequenceErrors, mismatches }))
  if (result.client.unresolved || connectionErrors.length || mismatches || sequenceErrors || historyErrors || unexpectedCloses
    || !persistedStatusesMatch || state.duplicateAdmittedChatRuns || state.repeatedTaskStarts || state.pendingChatWork || state.active
    || result.server.afterCloseRealtime.connections) throw new Error(`Scenario correctness failed: ${config.id}`)
}
try {
  const server = await ready.promise; clearTimeout(timeout); base = server.url; out.server = server
  out.sourceSha256 = Object.fromEntries(await Promise.all(['scripts/performance/mock-load.ts', 'scripts/performance/mock-load/server.ts',
    'scripts/performance/mock-load/metrics.ts', 'scripts/test-offline.py'].map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])))
  const readLimit = async (path: string) => readFile(path, 'utf8').then(value => value.trim()).catch(() => 'unavailable')
  out.host = { platform: platform(), release: release(), cpuModel: cpus()[0]?.model, logicalCpus: cpus().length, totalMemoryBytes: totalmem(),
    cpuQuota: await readLimit('/sys/fs/cgroup/cpu.max'), memoryLimit: await readLimit('/sys/fs/cgroup/memory.max'),
    note: 'Server, database and generator share this host; CPU metrics are application process only, not database CPU.' }
  const cases = mode === 'diagnostic' ? [
    { id: 'chat-barrier-recheck-1000', kind: 'chat', count: 1000, source: 'user', barrier: true, chunks: 40, intervalMs: 50 },
    { id: 'chat-natural-1000', kind: 'chat', count: 1000, source: 'user', chunks: 40, intervalMs: 50 },
    { id: 'tasks-production-cron-20', kind: 'task', count: 20, source: 'system', taskDelayMs: 100, productionScheduler: true },
  ] : mode === 'smoke' ? [
    { id: 'smoke-chat', kind: 'chat', count: 10, source: 'user', barrier: true, chunks: 10, intervalMs: 50 },
    { id: 'smoke-shared', kind: 'chat', count: 10, source: 'system', chunks: 10, intervalMs: 50 },
    { id: 'smoke-task', kind: 'task', count: 20, source: 'system', taskDelayMs: 100, faults: true },
  ] : [
    ...[50, 100, 250, 500, 1000].map(count => ({ id: `chat-byok-${count}`, kind: 'chat', count, source: 'user', barrier: true, chunks: 40, intervalMs: 50 })),
    ...[50, 250, 1000].map(count => ({ id: `chat-platform-${count}`, kind: 'chat', count, source: 'system', chunks: 20, intervalMs: 50 })),
    ...[100, 500, 1000].map(count => ({ id: `tasks-default-${count}`, kind: 'task', count, source: 'system', taskDelayMs: 100 })),
    { id: 'tasks-tuned-1000', kind: 'task', count: 1000, source: 'system', taskDelayMs: 100, taskConcurrency: 32 },
    { id: 'tasks-faults-100', kind: 'task', count: 100, source: 'system', taskDelayMs: 100, faults: true },
  ]
  for (const config of cases) { console.log('MOCK_LOAD_START ' + JSON.stringify(config)); await runCase(config) }
  out.completed = true
} catch (error) { out.completed = false; out.error = String(error); out.serverLogTail = childLog.slice(-4000) }
finally {
  clearTimeout(timeout); for (const socket of sockets) socket.close()
  if (base) await request('control/stop', {}).catch(() => {})
  const killer = setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL') }, 15000)
  if (!base && child.exitCode === null) child.kill('SIGTERM')
  out.serverExitCode = await child.exited; clearTimeout(killer); await Promise.all(readers)
  out.cleanupDetails = cleanupDetails
  out.cleanupCompleted = out.serverExitCode === 0 && cleanupDetails !== undefined
  await Bun.write(`docs/performance/evidence/mock-load-${mode}.json`, JSON.stringify(out, null, 2) + '\n')
}
console.log('MOCK_LOAD_DONE ' + JSON.stringify({ completed: out.completed, cases: out.cases.length, cleanupCompleted: out.cleanupCompleted, error: out.error }))
if (!out.completed || !out.cleanupCompleted) process.exitCode = 1
