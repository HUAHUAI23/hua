import { ReadableStream } from 'node:stream/web'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createTestEnvironment } from '@hua/test-support'
import type { JobHooks, JobId } from '@deepseek-ai/dsh-jobs'
import { TaskOriginSchema, ConnectionIdSchema, ModelKeySchema, CanvasIdSchema, NodeIdSchema } from '@hua/contracts'
import { MEDIA_MIGRATIONS, Config as MediaConfig } from '@hua/media-store'
import { HuaDatabase } from '@hua/db'
import { Store } from '../../../media/media-store/src/store.ts'
import { GenTasksService, type GenTaskDependencies } from '../src/index.ts'
import type { ConnectionRoute, ValidatedGeneration } from '@hua/generation'
import { GEN_TASK_MIGRATIONS } from '../src/schema.ts'
import * as genTasksPlugin from '../src/index.ts'

const model = ModelKeySchema.parse('image/test/demo')
const connectionId = ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b002')
const origin = {
  kind: 'canvas_node' as const,
  canvasId: CanvasIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b003'),
  nodeId: NodeIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b004'),
  initiator: { author: 'person' as const },
}

describe('@hua/gen-tasks', () => {
  let cleanup: (() => Promise<void>) | undefined
  afterEach(async () => { await cleanup?.(); cleanup = undefined })

  async function fixture(submit: GenTaskDependencies['submit'] = async () => ({ status: 'succeeded', outputs: [] }), registerTaskOwner = true) {
    const env = await createTestEnvironment()
    cleanup = () => env.cleanup()
    env.database.registerMigrations('media', MEDIA_MIGRATIONS)
    env.database.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
    env.database.registerBackupTable({ table: 'media_refs', entityType: 'media_ref' })
    if (registerTaskOwner) env.database.registerMigrations('gen_tasks', GEN_TASK_MIGRATIONS)
    const store = new Store(env.database, env.home, MediaConfig({}))
    if (registerTaskOwner) store.registerOwnerKind('task', 'local')
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer()
    const media = await store.importStream(new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } }), { purpose: 'generation_output' })
    const routeCalls: AbortSignal[] = []
    const deps: GenTaskDependencies = {
      database: env.database,
      validate: draft => ({ model: draft.model, kind: 'image', params: {}, media: [], config: {}, parsedConfig: {}, mode: 'sync', pricingInput: {} }),
      estimate: () => ({ currency: 'USD', amount: 1, metrics: {} }),
      selectConnection: () => ({ id: connectionId, kind: 'image', source: 'byok', upstream: 'fake', format: 'fake', baseUrl: 'https://fake.invalid', models: [String(model)], weight: 1, enabled: true, health: 'healthy', healthScore: 1 }),
      resolveRoute: (connection, _task, _token, signal) => {
        routeCalls.push(signal)
        return { connectionId: connection.id, source: connection.source, format: connection.format, transport: { request: async () => new Response('{}') }, signal }
      },
      submit: async (task, route) => {
        expect(route.connectionId).toBe(connectionId)
        expect(route.transport).toBeDefined()
        return submit(task, route)
      },
      startJob: () => 'job' as never,
      mediaStore: store,
      now: () => 1_000,
      createToken: () => 'submission-token',
    }
    const service = new GenTasksService(deps)
    return { env, store, media, service, deps, routeCalls }
  }

  function agentInput(sessionId: string) {
    const initiator = TaskOriginSchema.parse({ ...origin, initiator: { author: 'agent', sessionId, callId: 'call' } }).initiator
    if (initiator.author !== 'agent') throw new Error('Expected an agent')
    return { draft: { model }, origin: { ...origin, initiator }, source: 'byok' as const, idempotencyKey: 'agent' }
  }

  function withJobs(deps: GenTaskDependencies) {
    const jobs: JobHooks[] = []
    const updateProgress = vi.fn()
    const service = new GenTasksService({
      ...deps,
      startJob: spec => {
        const id = `job-${jobs.length}` as JobId
        jobs.push(spec.run({ id, append: vi.fn(), updateProgress }))
        return id
      },
    })
    return { jobs, service, updateProgress }
  }

  it('isolates job and idempotency lookups by initiator and retires the old job on retry', async () => {
    const { deps, env } = await fixture()
    const { jobs, service } = withJobs(deps)
    const input = agentInput('one')
    const owner = input.origin.initiator.sessionId
    const other = agentInput('two')
    const { id } = service.create(input)
    const job = service.attachJob(id, owner)
    expect(service.attachJob(id, owner)).toBe(job)
    expect(() => service.attachJob(id, other.origin.initiator.sessionId)).toThrow('HUA_TASK_OWNER_MISMATCH')
    expect(() => service.create(other)).toThrow('HUA_TASK_OWNER_MISMATCH')
    await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'failed' })
    service.retry(id)
    expect(service.attachJob(id, owner)).not.toBe(job)
    jobs[0]!.cancel()
    await expect(jobs[1]!.done).resolves.toMatchObject({ status: 'failed' })
    expect(env.database.read(db => db.all('SELECT session_id,state FROM gen_task_deliveries'))).toEqual([
      { session_id: 'one', state: 'pending' }, { session_id: 'one', state: 'pending' },
    ])
    service.dispose()
  })

  it('rejects attaching to personal tasks and settles cancelled and disposed job monitors', async () => {
    const { deps } = await fixture()
    const { jobs, service } = withJobs(deps)
    const input = agentInput('one')
    const owner = input.origin.initiator.sessionId
    const person = service.create({ ...input, origin, idempotencyKey: 'person' })
    expect(() => service.attachJob(person.id, owner)).toThrow('HUA_TASK_OWNER_MISMATCH')
    await service.cancel(person.id)
    const { id } = service.create(input)
    service.attachJob(id, owner)
    await service.cancel(id)
    await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'killed' })
    const next = service.create({ ...input, idempotencyKey: 'next' })
    service.attachJob(next.id, owner)
    service.dispose()
    await expect(jobs[1]!.done).resolves.toMatchObject({ status: 'failed' })
    expect(service.get(next.id)?.status).toBe('queued')
  })

  it('applies migrations, reopens the database, and imports synchronous output with an atomic resource reference', async () => {
    const { env, media, service } = await fixture(async () => ({ status: 'succeeded', outputs: [{ mediaObjectId: media.id }] }))
    const task = service.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'sync' })
    await vi.waitFor(() => { expect(service.get(task.id)?.status).toBe('succeeded') })
    expect(env.database.read(db => db.all('SELECT * FROM gen_task_attempts'))).toHaveLength(1)
    expect(env.database.read(db => db.all('SELECT * FROM gen_task_resources'))).toHaveLength(1)
    expect(env.database.read(db => db.all("SELECT * FROM media_runtime_refs WHERE owner_kind='task'"))).toHaveLength(1)
    expect(service.get(task.id)?.resources[0]?.mediaId).toBe(media.id)
    env.database.close()
    const reopened = HuaDatabase.open({ path: env.databasePath, backupDirectory: join(env.home, 'backups'), backupRetention: 7, busyTimeoutMs: 5_000, backupCheckIntervalMs: 60_000 })
    try {
      reopened.registerMigrations('media', MEDIA_MIGRATIONS)
      reopened.registerMigrations('gen_tasks', GEN_TASK_MIGRATIONS)
      expect(reopened.read(db => db.get('SELECT status FROM gen_tasks WHERE id=?', [task.id])?.status)).toBe('succeeded')
    } finally { reopened.close() }
  })

  it('installs and disposes the Host plugin while preserving applied migrations', async () => {
    const { env, store, deps } = await fixture(undefined, false)
    const context = new Context()
    context.provide('huaDb', env.database)
    context.provide('generation', { validate: deps.validate, estimate: deps.estimate, submit: deps.submit })
    context.provide('connections', { select: deps.selectConnection })
    context.provide('mediaStore', store)
    context.provide('jobs', { start: deps.startJob })
    try {
      await context.plugin(genTasksPlugin)
      expect(context.genTasks).toBeDefined()
      expect(env.database.read(db => db.get("SELECT version FROM hua_migrations WHERE module='gen_tasks'")?.version)).toBe(1)
      await context.fiber.dispose()
      expect(env.database.read(db => db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='gen_tasks'")?.name)).toBe('gen_tasks')
    } finally { await context.fiber.dispose() }
  })

  it('deduplicates concurrent same-key creates and submits once', async () => {
    let release!: () => void
    const submission = new Promise<void>(resolve => { release = resolve })
    const submit = vi.fn(async () => { await submission; return { status: 'succeeded' as const, outputs: [] } })
    const { service } = await fixture(submit)
    const input = { draft: { model }, origin, source: 'byok' as const, idempotencyKey: 'same' }
    const first = service.create(input)
    const second = service.create(input)
    expect(second.id).toBe(first.id)
    await vi.waitFor(() => { expect(submit).toHaveBeenCalledOnce() })
    release()
    await vi.waitFor(() => { expect(service.get(first.id)?.status).toBe('failed') })
    expect(submit).toHaveBeenCalledOnce()
  })

  it('records send failures as unknown and aborts an in-flight submission on dispose', async () => {
    let started!: () => void
    const entered = new Promise<void>(resolve => { started = resolve })
    const submit = vi.fn((_task: ValidatedGeneration, route: ConnectionRoute) => new Promise<never>((_resolve, reject) => {
      started()
      route.signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
    }))
    const { service, routeCalls } = await fixture(submit)
    const task = service.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'abort' })
    await entered
    service.dispose()
    await vi.waitFor(() => { expect(service.get(task.id)?.status).toBe('unknown') })
    expect(routeCalls[0]?.aborted).toBe(true)
    expect(service.get(task.id)?.errorCode).toBe('HUA_TASK_SUBMISSION_UNKNOWN')
  })

  it('marks route resolution failures failed before any provider request', async () => {
    const { service, deps } = await fixture()
    const submit = vi.fn(deps.submit)
    const beforeSend = new GenTasksService({ ...deps, submit, resolveRoute: () => { throw new Error('resolver unavailable') } })
    const task = beforeSend.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'before-send' })
    await vi.waitFor(() => { expect(beforeSend.get(task.id)?.status).toBe('failed') })
    expect(beforeSend.get(task.id)?.errorCode).toBe('HUA_TASK_ROUTE_UNAVAILABLE')
    expect(submit).not.toHaveBeenCalled()
    beforeSend.dispose()
    service.dispose()
  })

  it('keeps the database transaction atomic when adding result references fails', async () => {
    const { env, media, service } = await fixture(async () => ({ status: 'succeeded', outputs: [{ mediaObjectId: media.id }] }))
    const task = service.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'rollback' })
    env.database.transaction(db => { db.exec("CREATE TRIGGER fail_task_resource BEFORE INSERT ON gen_task_resources BEGIN SELECT RAISE(ABORT,'fixture failure'); END") })
    await vi.waitFor(() => { expect(service.get(task.id)?.status).toBe('failed') })
    expect(service.get(task.id)?.errorCode).toBe('HUA_TASK_DOWNLOAD_FAILED')
    expect(env.database.read(db => db.all('SELECT * FROM gen_task_resources'))).toHaveLength(0)
    expect(env.database.read(db => db.all("SELECT * FROM media_runtime_refs WHERE owner_kind='task'"))).toHaveLength(0)
    expect(env.database.read(db => db.get('SELECT status FROM gen_tasks WHERE id=?', [task.id])?.status)).toBe('failed')
  })
})
