import postgres from '../../../apps/api/node_modules/postgres'
import { drizzle } from '../../../apps/api/node_modules/drizzle-orm/postgres-js'
import { Hono } from '../../../apps/api/node_modules/hono/dist/index.js'
import { upgradeWebSocket } from '../../../apps/api/node_modules/hono/dist/adapter/bun/index.js'
import type { MinaDbClient } from '../../../apps/api/src/db/client'
import { createSchemaTables } from '../../../apps/api/src/test/db/create-schema-tables'
import { ChatService } from '../../../apps/api/src/modules/chat/chat.service'
import { DrizzleChatRepository } from '../../../apps/api/src/modules/chat/chat.drizzle-repository'
import { InMemoryChatEventBus } from '../../../apps/api/src/modules/chat/chat-event-bus'
import { DrizzleModelProviderQueue } from '../../../apps/api/src/lib/ai/drizzle-provider-queue'
import { TasksService } from '../../../apps/api/src/modules/tasks/tasks.service'
import { DrizzleTaskRepository } from '../../../apps/api/src/modules/tasks/tasks.drizzle-repository'
import { DrizzleTaskEventLog } from '../../../apps/api/src/modules/tasks/task-events'
import { TaskOutputFinalizer } from '../../../apps/api/src/modules/tasks/output/task-output-finalizer'
import { OutputPostProcessor } from '../../../apps/api/src/modules/tasks/output/output-post-processor'
import { DeterministicVideoFrameGenerator } from '../../../apps/api/src/modules/tasks/output/video-frame-generator'
import { ModelRegistry } from '../../../apps/api/src/modules/tasks/models/model-registry'
import { registerTaskModels } from '../../../apps/api/src/modules/tasks/models/register-models'
import { PricingService } from '../../../apps/api/src/modules/pricing/pricing.service'
import { MediaObjectService } from '../../../apps/api/src/modules/media/media-object.service'
import { FakeMediaObjectRepository, FakeObjectStorage, FakePricingRepository } from '../../../apps/api/src/test/doubles'
import { ServerLifecycle } from '../../../apps/api/src/app/server-lifecycle'
import { apiEnv } from '../../../apps/api/src/config/env'
import { BackgroundTaskScheduler } from '../../../apps/api/src/app/background-scheduler'
import { distribution, parallel, sleep } from './metrics'

if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use scripts/test-offline.py; no live execution is allowed.')
const url = new URL(process.env.MINA_POSTGRES_TEST_DATABASE_URL ?? '')
if (url.hostname !== '127.0.0.1' || url.port !== '55439') throw new Error('Disposable local database required.')
const schema = `mock_load_${crypto.randomUUID().replaceAll('-', '')}`
const admin = postgres(url.toString(), { max: 1, prepare: false, onnotice() {} })
await admin.unsafe(`CREATE SCHEMA "${schema}"`)
url.searchParams.set('search_path', schema)
let queries = 0
const client = postgres(url.toString(), { max: 10, prepare: false, onnotice() {}, debug() { queries++ } })
await createSchemaTables(client, ['accounts', 'chat_threads', 'chat_messages', 'chat_message_parts', 'chat_message_attachments',
  'chat_assistant_runs', 'chat_run_steps', 'model_provider_leases', 'tasks', 'task_resources', 'task_provider_receipts', 'task_events', 'billing_holds', 'billing_transactions'])
const db = drizzle({ client }) as MinaDbClient
const chats = new DrizzleChatRepository(db), tasks = new DrizzleTaskRepository(db), bus = new InMemoryChatEventBus()
let repositoryTimings: Record<string, number[]> = {}
if (process.env.MINA_LOAD_PROFILE === '1') {
  for (const name of ['createMessageWithAssistantRun', 'claimNextAssistantRun', 'recordRunStep', 'heartbeatAssistantRun',
    'saveGeneratedAssistantResponse', 'completeAssistantMessage', 'completeAssistantRun', 'listAssistantContext']) {
    const repository = chats as unknown as Record<string, (...args: any[]) => Promise<any>>
    const original = repository[name]!.bind(chats)
    repository[name] = async (...args) => {
      const began = performance.now()
      try { return await original(...args) }
      finally { (repositoryTimings[name] ??= []).push(performance.now() - began) }
    }
  }
}
const admission = new DrizzleModelProviderQueue(db)
const media = new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('No remote media in this benchmark') } })
const runtime = new ServerLifecycle({ stopAccepting() { chat.stop(); taskService?.stop() },
  async drain() { await chat.drain(); await taskService?.drain() }, abort() { chat.abort(); taskService?.stop() },
  async closeRooms() {}, async closeDatabase() {}, report() {},
}, { graceMs: 5000, abortMs: 1000, databaseTimeoutSeconds: 2 })
type Config = { id: string; kind: 'chat' | 'task'; count: number; source: 'user' | 'system'; barrier?: boolean; productionScheduler?: boolean;
  chunks?: number; intervalMs?: number; taskDelayMs?: number; taskConcurrency?: number; faults?: boolean }
let config: Config = { id: 'none', kind: 'chat', count: 0, source: 'user' }
let barrier = Promise.withResolvers<void>(), taskService: TasksService | undefined
let active = 0, peakActive = 0, calls = 0, rejected = 0, releaseAt = 0, q0 = 0, start = 0, baselineRss = 0, peakRss = 0, peakHeap = 0
let cpu = process.cpuUsage(), walStart = '', eventBytes = 0, emitted = 0
let waits: number[] = [], requestMs: number[] = [], lags: number[] = [], taskWaits: number[] = []
let statusCounts: Record<string, number> = {}, errorCodes: Record<string, number> = {}
let validActive = 0, peakValidActive = 0, providerFailures: Record<string, number> = {}, failureSamples: unknown[] = []
const taskSubscribers = new Map<string, Set<(event: unknown) => void>>()
const terminal = new Set<string>(), callIds = new Map<string, number>()
const admittedIds = new Map<string, number>()
const sendTask = (task: { id: string; accountId: string; status: string; error?: { code: string } }) => {
  if (['succeeded', 'failed', 'cancelled'].includes(task.status) && !terminal.has(task.id)) {
    terminal.add(task.id); statusCounts[task.status] = (statusCounts[task.status] ?? 0) + 1
    if (task.error) errorCodes[task.error.code] = (errorCodes[task.error.code] ?? 0) + 1
  }
  for (const fn of taskSubscribers.get(task.accountId) ?? []) fn({ type: 'task', task })
}
// Source markers and credential IDs are synthetic. Real key resolution/decryption is excluded.
const credentialResolver = { async resolveActive({ accountId }: { accountId: string }) {
  return config.source === 'system' ? { source: 'system', billingMode: 'platform_credit', capability: 'llm' }
    : { source: 'user', billingMode: 'byok', capability: 'llm', provider: 'openai_compatible', accountId,
        credentialId: `fake-${accountId}`, credentialVersionId: `fake-version-${accountId}`, apiKey: 'not-a-real-key',
        providerConfig: { provider: 'openai_compatible', allowedModels: [] } }
} } as NonNullable<ConstructorParameters<typeof ChatService>[4]>['credentialResolver']
const chat = new ChatService(chats, media, bus, {
  isEnabled: () => true,
  async streamAssistantMessage(input, onDelta) {
    const id = input.run!.id
    callIds.set(id, (callIds.get(id) ?? 0) + 1)
    let lease: Awaited<ReturnType<typeof admission.acquire>>
    try { lease = await admission.acquire(config.source === 'system' ? 'synthetic-platform' : `synthetic-${input.accountId}`,
      { signal: input.control!.signal, deadlineAt: input.control!.deadlineAt }) }
    catch (error) { rejected++; recordProviderFailure('admission', error, input.control?.signal.aborted); throw error }
    waits.push(lease.waitMs); calls++; admittedIds.set(id, (admittedIds.get(id) ?? 0) + 1); active++; peakActive = Math.max(peakActive, active)
    validActive++; peakValidActive = Math.max(peakValidActive, validActive)
    let valid = true
    const invalidate = () => { if (valid) { valid = false; validActive-- } }
    lease.signal?.addEventListener('abort', invalidate, { once: true })
    if (lease.signal?.aborted) invalidate()
    try {
      if (config.barrier) await barrier.promise
      const delta = `租户:${input.accountId}|` + '模拟回复😀'.repeat(12)
      let text = ''
      input.publishStep?.({ kind: 'llm', status: 'start', stepId: 'mock-stream' })
      for (let i = 0; i < (config.chunks ?? 40); i++) {
        lease.signal?.throwIfAborted(); input.control?.signal.throwIfAborted()
        await sleep(config.intervalMs ?? 50)
        text += delta; await onDelta({ delta, text })
        input.publishStep?.({ kind: 'llm', status: 'delta', stepId: 'mock-stream', preview: text.slice(-500) })
      }
      input.publishStep?.({ kind: 'llm', status: 'complete', stepId: 'mock-stream', preview: text.slice(-500) })
      return { status: 'sent', parts: [{ type: 'text', text }] }
    } catch (error) {
      recordProviderFailure(lease.signal?.aborted ? 'lease_signal' : 'stream', error, input.control?.signal.aborted)
      throw error
    } finally { active--; invalidate(); lease.signal?.removeEventListener('abort', invalidate); lease.release() }
  },
}, { credentialResolver })
let previousSample = performance.now()
const sampler = setInterval(() => {
  const now = performance.now()
  if (start) {
    lags.push(Math.max(0, now - previousSample - 100))
    const memory = process.memoryUsage(); peakRss = Math.max(peakRss, memory.rss); peakHeap = Math.max(peakHeap, memory.heapUsed)
  }
  previousSample = now
}, 100)
let taskTick: ReturnType<typeof setInterval> | undefined
let scheduler: BackgroundTaskScheduler | undefined
function recordProviderFailure(phase: string, error: unknown, runAborted = false) {
  const value = error as { code?: string; name?: string; details?: Record<string, unknown> }
  const key = `${phase}:${value.code ?? value.name ?? 'unknown'}:${value.details?.leaseLost ?? 0}`
  providerFailures[key] = (providerFailures[key] ?? 0) + 1
  if (failureSamples.length < 10) failureSamples.push({ phase, code: value.code ?? value.name,
    details: value.details, runAborted, elapsedMs: performance.now() - start })
}
const taskConfig = { kind: 'image_generation' as const, provider: 'dev', model: 'dev-image', prompt: 'Synthetic load only',
  params: { count: 1, size: '1024x1024' }, media: { inputImages: [], referenceImages: [], referenceAudios: [], referenceVideos: [] } }
const setup = async (value: Config) => {
  if (chat.getExecutionState().pending || active) throw new Error('Previous phase not drained')
  if (value.count < 1 || value.count > 1000 || !/^[a-z0-9-]+$/.test(value.id)) throw new Error('Invalid bounded scenario')
  clearInterval(taskTick); await scheduler?.drain(5000); scheduler = undefined; await taskService?.drain()
  start = 0; config = value; barrier = Promise.withResolvers<void>()
  calls = active = peakActive = rejected = releaseAt = emitted = eventBytes = 0
  waits = []; requestMs = []; lags = []; taskWaits = []; statusCounts = {}; errorCodes = {}; terminal.clear(); callIds.clear(); admittedIds.clear()
  validActive = peakValidActive = 0; providerFailures = {}; failureSamples = []; repositoryTimings = {}
  await parallel(Array.from({ length: config.count }, (_, i) => i), 20, async i => {
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix, credit_balance)
      VALUES (${`tenant-${i}`}, ${`user-${i}`}, 'Synthetic load tenant', ${`synthetic-${i}`}, 100000) ON CONFLICT DO NOTHING`
    if (config.kind === 'chat') await chats.createThread({ id: `${config.id}-${i}`, accountId: `tenant-${i}`, title: 'Synthetic thread', timestamp: new Date().toISOString() })
  })
  if (config.kind === 'task') {
    taskService = new TasksService(tasks, new PricingService(new FakePricingRepository()), {
      async start(task, control) {
        calls++; active++; peakActive = Math.max(peakActive, active); callIds.set(task.id, (callIds.get(task.id) ?? 0) + 1)
        taskWaits.push(Date.now() - Date.parse(task.createdAt))
        try {
          await sleep(config.taskDelayMs ?? 100); control?.signal?.throwIfAborted()
          if (config.faults && Number(task.accountId.split('-')[1]) % 10 === 1) return { status: 'failed', code: 'MOCK_PROVIDER_FAILURE', message: 'Synthetic failure' }
          return { status: 'succeeded', output: { resources: [], variables: { imageUrls: [`mina://synthetic/${task.id}`] } } }
        } finally { active-- }
      }, async poll() { throw new Error('This scenario measures synchronous tasks') },
    }, registerTaskModels(new ModelRegistry()), new TaskOutputFinalizer(media),
    new OutputPostProcessor(new DeterministicVideoFrameGenerator(media)), new DrizzleTaskEventLog(db), undefined, undefined, undefined,
    { async publishTaskStatusUpdates(updated) { for (const task of updated) sendTask(task) } },
    config.taskConcurrency ? { startConcurrency: config.taskConcurrency } : {})
    // Accelerated benchmark dispatch; production scheduler timing is reported separately.
    if (config.productionScheduler) {
      scheduler = new BackgroundTaskScheduler({ tasksService: taskService, chatService: chat, cronPattern: apiEnv.schedulerCron,
        workflowsService: { async reconcileRunningRuns() {} } as ConstructorParameters<typeof BackgroundTaskScheduler>[0]['workflowsService'] })
      scheduler.start()
    } else taskTick = setInterval(() => { void taskService!.startQueuedTasks().catch(() => { errorCodes.dispatch = (errorCodes.dispatch ?? 0) + 1 }) }, 100)
  }
  const [wal] = await admin`SELECT pg_current_wal_insert_lsn()::text AS lsn`
  walStart = wal!.lsn; q0 = queries; cpu = process.cpuUsage(); start = performance.now(); previousSample = start
  peakRss = baselineRss = process.memoryUsage().rss; peakHeap = process.memoryUsage().heapUsed
  return { config, poolMax: 10, startConcurrency: config.taskConcurrency ?? apiEnv.taskStartConcurrency,
    pollConcurrency: apiEnv.taskPollConcurrency, taskBatchSize: apiEnv.taskPollBatchSize,
    scheduler: config.productionScheduler ? { kind: 'production-cron', pattern: apiEnv.schedulerCron } : { kind: 'accelerated', intervalMs: 100 } }
}
const snapshot = async (final = false) => {
  const elapsedMs = performance.now() - start, used = process.cpuUsage(cpu)
  let database: unknown
  if (final) {
    await chat.drain(); await taskService?.drain()
    const [wal] = await admin`SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(), ${walStart}::pg_lsn)::text AS bytes`
    const rows = config.kind === 'chat'
      ? await client`SELECT status, count(*)::int AS count FROM chat_assistant_runs WHERE thread_id LIKE ${`${config.id}-%`} GROUP BY status`
      : await client`SELECT status, count(*)::int AS count FROM tasks WHERE idempotency_key LIKE ${`${config.id}-%`} GROUP BY status`
    const [locks] = await admin`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE wait_event_type = 'Lock'`
    database = { statusCounts: Object.fromEntries(rows.map(row => [row.status, row.count])), walBytes: Number(wal!.bytes), finalLockWaiters: locks!.waiting }
  }
  return { config, elapsedMs, poolMax: 10, sqlStatements: queries - q0, calls, peakActive, active, rejected,
    peakValidActive, providerFailures, failureSamples,
    repositoryMs: Object.fromEntries(Object.entries(repositoryTimings).map(([key, values]) => [key, distribution(values)])),
    duplicateAdmittedChatRuns: [...admittedIds.values()].filter(n => n > 1).length,
    repeatedTaskStarts: config.kind === 'task' ? [...callIds.values()].filter(n => n > 1).length : 0,
    attemptInvocations: [...callIds.values()].reduce((n, value) => n + value, 0), terminalTasks: terminal.size, statusCounts, errorCodes,
    pendingChatWork: chat.getExecutionState().pending, admissionWaitMs: distribution(waits), taskQueueWaitMs: distribution(taskWaits),
    serverHttpMs: distribution(requestMs), eventLoopTimerLagMs: distribution(lags),
    cpuUserMs: used.user / 1000, cpuSystemMs: used.system / 1000, cpuOneCorePercent: (used.user + used.system) / (elapsedMs * 10),
    baselineRss, peakRss, peakHeap, currentMemory: process.memoryUsage(), releaseAt, eventsEmitted: emitted, eventBytes,
    realtime: runtime.realtime.snapshot(), ...(final ? { database } : {}) }
}
const identity = (token: string | undefined) => /^Bearer synthetic-(\d+)$/.exec(token ?? '')?.[1]
const app = new Hono()
app.onError((error, c) => c.json({ error: { code: (error as { code?: string }).code ?? 'BENCH_ERROR', message: error.message } },
  ((error as { status?: number }).status ?? 500) as 500))
app.get('/events/:index', upgradeWebSocket(c => {
  const index = c.req.param('index')
  if (c.req.query('token') !== `synthetic-${index}` || Number(index) >= config.count) throw new Error('Synthetic identity mismatch')
  let off: (() => void) | undefined
  return { onOpen: (_event, ws) => {
    const send = (event: unknown) => { const body = JSON.stringify({ event, emittedAt: Date.now() }); emitted++; eventBytes += Buffer.byteLength(body); ws.send(body) }
    if (config.kind === 'chat') off = bus.subscribe(`${config.id}-${index}`, send)
    else { const key = `tenant-${index}`, set = taskSubscribers.get(key) ?? new Set(); set.add(send); taskSubscribers.set(key, set)
      off = () => { set.delete(send); if (!set.size) taskSubscribers.delete(key) } }
  }, onClose: () => off?.() }
}))
app.post('/submit/:index', async c => {
  const index = c.req.param('index')
  if (identity(c.req.header('authorization')) !== index || Number(index) >= config.count) return c.json({ error: 'tenant mismatch' }, 403)
  const began = performance.now()
  try {
    if (config.kind === 'chat') {
      const message = await chat.createMessage(`tenant-${index}`, `user-${index}`, `${config.id}-${index}`,
        { clientMessageId: `${config.id}-${index}`, parts: [{ type: 'text', text: `Synthetic tenant ${index}` }], assistantResponse: true })
      return c.json({ id: message.id }, 202)
    }
    const task = await taskService!.createTask({ accountId: `tenant-${index}`, config: taskConfig, idempotencyKey: `${config.id}-${index}` })
    if (config.faults && Number(index) % 10 === 0) await taskService!.cancelTask(`tenant-${index}`, task.id)
    return c.json({ id: task.id }, 202)
  } finally { requestMs.push(performance.now() - began) }
})
app.get('/state/:index', async c => {
  const index = c.req.param('index')
  if (identity(c.req.header('authorization')) !== index) return c.json({ error: 'tenant mismatch' }, 403)
  return c.json(await chat.listMessages(`tenant-${index}`, `${config.id}-${index}`, { limit: 50 }))
})
app.post('/control/begin', async c => c.json(await setup(await c.req.json())))
app.post('/control/release', c => { releaseAt = Date.now(); barrier.resolve(); return c.json({ releaseAt }) })
app.get('/control/stats', async c => c.json(await snapshot(c.req.query('final') === '1')))
app.post('/control/stop', c => { setTimeout(() => { void cleanup() }, 25); return c.json({ stopping: true }) })
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, websocket: runtime.websocket,
  fetch: (request, server) => runtime.handle(request, () => app.fetch(request, server)) })
runtime.attachServer(server)
let closing = false
async function cleanup() {
  if (closing) return
  closing = true; barrier.resolve(); clearInterval(taskTick); scheduler?.stop(); clearInterval(sampler)
  try {
    const schedulerDrained = await scheduler?.drain(5000) ?? true
    const shutdown = await runtime.shutdown()
    await server.stop(true); await client.end({ timeout: 2 })
    await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin.end({ timeout: 2 })
    console.log('MOCK_LOAD_CLEANUP ' + JSON.stringify({ schedulerDrained, shutdown, schemaDropped: true }))
    process.exit(schedulerDrained && shutdown.graceful && shutdown.drained && !shutdown.errors.length ? 0 : 1)
  } catch (error) {
    console.error('MOCK_LOAD_CLEANUP_FAILED', String(error))
    process.exit(1)
  }
}
process.on('SIGTERM', () => { void cleanup() })
console.log('MOCK_LOAD_READY ' + JSON.stringify({ url: server.url.toString(), pid: process.pid, bun: Bun.version }))
