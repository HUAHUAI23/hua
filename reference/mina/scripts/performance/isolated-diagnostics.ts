// Requires a disposable, LOCAL PostgreSQL cluster. Never uses MINA_DATABASE_URL.
// MINA_PERF_DATABASE_URL=postgres://ubuntu@127.0.0.1:55439/postgres bun scripts/performance/isolated-diagnostics.ts
import postgres from '../../apps/api/node_modules/postgres'
import { drizzle } from '../../apps/api/node_modules/drizzle-orm/postgres-js'
import { eq } from '../../apps/api/node_modules/drizzle-orm'
import { mkdir } from 'node:fs/promises'
import { createSchemaTables } from '../../apps/api/src/test/db/create-schema-tables'
import { chatThreads, chatMessages, chatMessageParts, tasks } from '../../apps/api/src/db/schema'
import { DrizzleChatRepository } from '../../apps/api/src/modules/chat/chat.drizzle-repository'
import { DrizzleTaskRepository } from '../../apps/api/src/modules/tasks/tasks.drizzle-repository'
import { TaskExecutionLostError } from '../../apps/api/src/modules/tasks/execution-binding'
import { DrizzleModelProviderQueue } from '../../apps/api/src/lib/ai/drizzle-provider-queue'
import type { MinaDbClient } from '../../apps/api/src/db/client'

const url = new URL(process.env.MINA_PERF_DATABASE_URL ?? '')
if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.port === '5432') {
  throw new Error('Use an explicitly configured disposable local cluster on a non-default port.')
}
const schema = 'audit_' + crypto.randomUUID().replaceAll('-', '')
const admin = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
await admin.unsafe(`create schema "${schema}"`)
url.searchParams.set('search_path', schema)
let queries = 0
const client = postgres(url.toString(), { max: 10, prepare: false, onnotice: () => {}, debug: () => { queries++ } })
const db = drizzle({ client }) as MinaDbClient
const out: Record<string, unknown> = { observedAt: new Date().toISOString(), bun: Bun.version,
  scope: 'isolated repository diagnostics and synthetic microbenchmarks; no HTTP/auth/real AI; not production capacity', databasePoolMax: 10 }
const percentile = (xs: number[], p: number) => [...xs].sort((a,b) => a-b)[Math.min(xs.length-1,Math.floor(xs.length*p))] ?? 0
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
try {
  await createSchemaTables(client, ['chat_threads','chat_messages','chat_message_parts','chat_run_steps','chat_assistant_runs',
    'tasks','model_provider_leases'])
  await db.insert(chatThreads).values({ id: 'thread', accountId: 'tenant-a' })
  await db.insert(chatMessages).values(Array.from({ length: 100 }, (_, i) => ({
    id: 'm' + (i+1), accountId: 'tenant-a', threadId: 'thread', role: 'user' as const, orderIndex: i+1,
  })))
  await db.insert(chatMessageParts).values(Array.from({ length: 100 }, (_, i) => ({
    id: 'p' + (i+1), messageId: 'm' + (i+1), orderIndex: 0, type: 'text', content: { type: 'text' as const, text: 'fixture' },
  })))
  const chat = new DrizzleChatRepository(db)
  const first = await chat.listMessages({ threadId: 'thread', limit: 50 })
  const second = await chat.listMessages({ threadId: 'thread', limit: 50, cursor: first.nextCursor })
  out.pagination = { firstCount: first.items.length, firstCursor: first.nextCursor,
    secondCount: second.items.length, overlap: second.items.filter(m => first.items.some(n => n.id === m.id)).length,
    newlyLoaded: second.items.filter(m => !first.items.some(n => n.id === m.id)).length,
    firstRange: [first.items[0]?.orderIndex, first.items.at(-1)?.orderIndex],
    secondRange: [second.items[0]?.orderIndex, second.items.at(-1)?.orderIndex] }

  const config = { kind: 'image_generation' as const, provider: 'dev', model: 'dev-image', params: {}, prompt: 'Synthetic fixture',
    media: { inputImages: [], referenceAudios: [], referenceImages: [], referenceVideos: [] } }
  await db.insert(tasks).values(['task-1','task-2'].map((id,i) => ({ id, accountId: 'tenant-a', kind: 'image_generation' as const,
    mode: 'sync' as const, provider: 'dev', model: 'dev-image', status: 'queued' as const, config,
    estimatedCost: '0', estimatedUsageAmount: '1', usageMetric: 'image', createdAt: new Date(Date.now()+i) })))
  const workerA = new DrizzleTaskRepository(db), workerB = new DrizzleTaskRepository(db)
  const claimsA = await workerA.claimQueuedTasksForStart(2, 1)
  await workerA.update({ ...claimsA[0]!, status: 'running', nextRetryAt: undefined })
  // Simulate the first provider operation taking longer than a batch's lease.
  await delay(1100)
  const claimsB = await workerB.claimQueuedTasksForStart(2, 1)
  await workerB.cancel(claimsB[0]!.id, claimsB[0]!.accountId)
  let staleUpdateRejected = false
  try { await workerA.update({ ...claimsA[1]!, status: 'running' }) }
  catch (error) {
    if (!(error instanceof TaskExecutionLostError)) throw error
    staleUpdateRejected = true
  }
  const [after] = await db.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, 'task-2'))
  out.taskLease = { shortenedLeaseSeconds: 1, aClaims: claimsA.map(t => t.id), bClaims: claimsB.map(t => t.id),
    overlappingClaimIds: claimsB.filter(t => claimsA.some(x => x.id === t.id)).map(t => t.id),
    statusAfterCancellationThenStaleWorkerUpdate: after?.status, staleUpdateRejected }
  if (!staleUpdateRejected || after?.status !== 'cancelled') throw new Error('Task cancellation fencing regressed.')
  if (first.items.length !== 50 || second.items.length !== 50 || second.items.some(m => first.items.some(n => n.id === m.id))) {
    throw new Error('Chat history pagination regressed.')
  }

  const admission = new DrizzleModelProviderQueue(db)
  const held = await Promise.all(Array.from({ length: 4 }, () => admission.acquire('shared-platform-key')))
  let q0 = queries, started = performance.now()
  const saturated = await Promise.all(Array.from({ length: 996 }, async () => {
    try { const lease = await admission.acquire('shared-platform-key', { maximumWaitMs: 5000 }); lease.release(); return 'admitted' }
    catch (error) { return (error as { code?: string }).code ?? 'unknown' }
  }))
  out.sharedProviderBurst = { attempts: 1000, heldActive: 4, elapsedMs: performance.now()-started, sqlStatements: queries-q0,
    resultsForRemaining996: Object.fromEntries([...new Set(saturated)].map(code => [code, saturated.filter(x=>x===code).length])) }
  held.forEach(lease => lease.release())
  await delay(1500)
  q0 = queries; started = performance.now()
  const leases: Awaited<ReturnType<typeof admission.acquire>>[] = [], waits: number[] = [], failures: string[] = []
  await Promise.all(Array.from({ length: 1000 }, async (_, i) => {
    const begin = performance.now()
    try { leases.push(await admission.acquire('byok-' + i, { maximumWaitMs: 10_000 })); waits.push(performance.now()-begin) }
    catch(error) { failures.push((error as { code?: string }).code ?? 'unknown') }
  }))
  const acquiredAt = performance.now(), acquisitionQueries = queries-q0
  await delay(11_000)
  out.distinctProviderBurst = { attempts: 1000, admitted: leases.length, failures, acquireElapsedMs: acquiredAt-started,
    acquireP50Ms: percentile(waits,.5), acquireP95Ms: percentile(waits,.95), acquireP99Ms: percentile(waits,.99),
    acquisitionSqlStatements: acquisitionQueries, holdMs: 11_000, holdSqlStatements: queries-q0-acquisitionQueries,
    lostLeases: leases.filter(l=>l.signal?.aborted).length, processMemory: process.memoryUsage() }
  leases.forEach(lease => lease.release())
  await delay(1500)

  await client`create table json_payload_bench(id int primary key,record jsonb not null,progress integer not null default 0)`
  let seed = 20260926
  const content = Array.from({length: 200_000}, () => { seed=(Math.imul(seed,1664525)+1013904223)>>>0; return String.fromCharCode(0x4e00+seed%20000) }).join('')
  await client`insert into json_payload_bench(id,record) values(1,${JSON.stringify({ content, progress: 0 })}::jsonb)`
  const measurements = []
  for (const method of ['metadata-column','jsonb-set']) {
    const [before] = await client`select pg_current_wal_insert_lsn()::text as lsn`
    const times: number[] = []
    for(let i=1; i<=100; i++) {
      const begin = performance.now()
      if(method==='metadata-column') await client`update json_payload_bench set progress=${i} where id=1`
      else await client`update json_payload_bench set record=jsonb_set(record,'{progress}',to_jsonb(${i}::integer)) where id=1`
      times.push(performance.now()-begin)
    }
    const [wal] = await client`select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),${before!.lsn}::pg_lsn)::text as bytes`
    measurements.push({method,updates:100,totalMs:times.reduce((a,b)=>a+b,0),p50Ms:percentile(times,.5),p95Ms:percentile(times,.95),clusterWalBytes:Number(wal!.bytes)})
  }
  out.jsonb = { sourceUtf8Bytes: Buffer.byteLength(content), source: 'deterministic synthetic Chinese characters, not a real document', measurements }
  await mkdir('docs/performance/evidence', {recursive:true})
  // Keep the original pre-fix evidence immutable.
  await Bun.write('docs/performance/evidence/isolated-diagnostics-current.json',JSON.stringify(out,null,2)+'\n')
  console.log(JSON.stringify(out,null,2))
} finally {
  await client.end({ timeout: 5 })
  await admin.unsafe(`drop schema "${schema}" cascade`)
  await admin.end({ timeout: 2 })
}
