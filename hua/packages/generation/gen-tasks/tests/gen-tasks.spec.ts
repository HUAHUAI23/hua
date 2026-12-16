import { ReadableStream } from 'node:stream/web'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createTestEnvironment } from '@hua/test-support'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import type { JobHooks, JobId } from '@deepseek-ai/dsh-jobs'
import { TaskOriginSchema, ConnectionIdSchema, ModelKeySchema, CanvasIdSchema, NodeIdSchema } from '@hua/contracts'
import { MEDIA_MIGRATIONS, Config as MediaConfig } from '@hua/media-store'
import { HuaDatabase } from '@hua/db'
import { Store } from '../../../media/media-store/src/store.ts'
import { GenTasksService, type GenTaskDependencies } from '../src/index.ts'
import * as generationRoute from '@hua/generation-route'
import { GenerationError } from '@hua/generation'
import type { ModelCaller, ProviderPoll, ProviderStart } from '@hua/provider-callers'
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
  afterEach(async () => { vi.useRealTimers(); await cleanup?.(); cleanup = undefined })

  async function fixture(submit: GenTaskDependencies['submit'] = async () => ({ status: 'succeeded', outputs: [] }), registerTaskOwner = true) {
    const env = await createTestEnvironment()
    cleanup = () => env.cleanup()
    env.database.registerMigrations('media', MEDIA_MIGRATIONS)
    env.database.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
    env.database.registerBackupTable({ table: 'media_refs', entityType: 'media_ref' })
    const unregister = env.database.registerMigrations('gen_tasks', GEN_TASK_MIGRATIONS)
    if (!registerTaskOwner) unregister()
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
      listConnections: kind => [deps.selectConnection({ kind, model, source: 'byok' })],
      resolveRoute: async (connection, taskId, submissionToken, signal) => {
        routeCalls.push(signal)
        return { taskId, submissionToken, connectionId: connection.id, source: connection.source, format: connection.format, transport: { request: async () => new Response('{}') }, signal }
      },
      submit: async (task, route) => {
        expect(route.connectionId).toBe(connectionId)
        expect(route.transport).toBeDefined()
        return submit(task, route)
      },
      resolveCaller: () => ({ format: 'fake', key: model, start: async () => ({ status: 'running' }) }),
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

  async function hostJobs(deps: GenTaskDependencies) {
    const input = agentInput('owner')
    const owner = input.origin.initiator.sessionId
    const ctx = new Context()
    const scope = ctx.plugin(() => {})
    const append = vi.fn<(event: string, payload: object) => void>()
    const agent = { id: owner, ctx: scope.ctx, session: { append } }
    ctx.provide('agents', { get: (id: string) => id === owner ? agent : undefined })
    const registry = ctx.plugin(LocalJobRegistry, {})
    await registry
    ctx.jobs.attachController('generation-test')
    const service = new GenTasksService({ ...deps, startJob: spec => ctx.jobs.start(spec) })
    return { input, owner, ctx, scope, registry, service, append }
  }

  it('enforces Session access and records cancellation through the Host job registry', async () => {
    const { deps } = await fixture()
    const { input, owner, ctx, scope, service, append } = await hostJobs(deps)
    const other = agentInput('other').origin.initiator.sessionId
    try {
      const { id } = service.create(input)
      const job = service.attachJob(id, owner)
      expect(ctx.jobs.get(job, owner)).toMatchObject({ owner, progress: 'queued' })
      expect(() => ctx.jobs.get(job, other)).toThrow()
      expect(() => ctx.jobs.kill(job, other)).toThrow()
      expect(ctx.jobs.kill(job, owner)).toBe('requested')
      await expect(ctx.jobs.wait(job, 1000, owner)).resolves.toMatchObject({ status: 'killed' })
      expect(service.get(id)?.status).toBe('cancelled')
      expect(append.mock.calls.map(([event]) => event)).toEqual(['job/registered', 'job/settled'])
      await scope.dispose()
      expect(ctx.jobs.list(owner)).toEqual([])
    } finally {
      service.dispose()
      await ctx.fiber.dispose()
    }
  })

  it.each(['owner', 'registry'])('releases the Job on %s disposal while an issued submission still awaits its receipt', async target => {
    const receipt = Promise.withResolvers<ProviderStart>()
    const submit = vi.fn(() => receipt.promise)
    const { deps, env, media } = await fixture(submit)
    const { input, owner, ctx, scope, registry, service } = await hostJobs(deps)
    try {
      const { id } = service.create(input)
      service.attachJob(id, owner)
      await vi.waitFor(() => { expect(submit).toHaveBeenCalledOnce() })
      await (target === 'owner' ? scope : registry).dispose()
      if (target === 'owner') expect(ctx.jobs.list(owner)).toEqual([])
      expect(service.get(id)?.status).toBe('submitting')
      receipt.resolve({ status: 'succeeded', outputs: [{ mediaObjectId: media.id }] })
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('succeeded') })
      expect(env.database.read(db => db.all('SELECT session_id,state FROM gen_task_deliveries'))).toEqual([
        { session_id: owner, state: 'pending' },
      ])
    } finally {
      service.dispose()
      await ctx.fiber.dispose()
    }
  })

  async function cancellableHost(cancel: NonNullable<ModelCaller['cancel']>) {
    const { deps } = await fixture(async () => ({ status: 'running', providerTaskId: 'remote' }))
    return hostJobs({
      ...deps, resolveCaller: (format, key) => ({ ...deps.resolveCaller(format, key), cancel }),
    })
  }

  it('keeps a cancellable remote task running when its owner detaches', async () => {
    const cancel = vi.fn<NonNullable<ModelCaller['cancel']>>().mockResolvedValue(undefined)
    const { input, owner, ctx, scope, service } = await cancellableHost(cancel)
    try {
      const { id } = service.create(input)
      service.attachJob(id, owner)
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('running') })
      await scope.dispose()
      expect(ctx.jobs.list(owner)).toEqual([])
      expect(cancel).not.toHaveBeenCalled()
      expect(service.get(id)?.status).toBe('running')
    } finally {
      service.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('releases a stopping Job before the provider acknowledges an explicit kill', async () => {
    const acknowledgement = Promise.withResolvers<undefined>()
    const cancel = vi.fn(() => acknowledgement.promise)
    const { input, owner, ctx, scope, service } = await cancellableHost(cancel)
    try {
      const { id } = service.create(input)
      const job = service.attachJob(id, owner)
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('running') })
      expect(ctx.jobs.kill(job, owner, 'user request')).toBe('requested')
      await vi.waitFor(() => { expect(cancel).toHaveBeenCalledOnce() })
      await scope.dispose()
      expect(ctx.jobs.list(owner)).toEqual([])
      expect(service.get(id)?.status).toBe('running')
      acknowledgement.resolve(undefined)
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('cancelled') })
      expect(cancel).toHaveBeenCalledOnce()
    } finally {
      service.dispose()
      await ctx.fiber.dispose()
    }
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

  async function remote(caller: Partial<ModelCaller>, overrides: Partial<GenTaskDependencies> = {}) {
    const { deps, media, env } = await fixture()
    vi.useFakeTimers({ now: 1000, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let token = 0
    const selectConnection = vi.fn(deps.selectConnection)
    const resolveRoute = vi.fn(deps.resolveRoute)
    const submit = vi.fn(async () => ({ status: 'running' as const, providerTaskId: 'remote' }))
    const { service, jobs, updateProgress } = withJobs({
      ...deps, now: () => Date.now(), config: { pollBackoffMs: [10, 20], defaultDeadlineMs: 100 },
      createToken: () => String(++token), selectConnection, resolveRoute, submit,
      resolveCaller: () => ({ ...deps.resolveCaller('fake', model), ...caller }),
      ...overrides,
    })
    const input = agentInput('one')
    const { id } = service.create(input)
    service.attachJob(id, input.origin.initiator.sessionId)
    await vi.advanceTimersByTimeAsync(0)
    return { service, id, jobs, updateProgress, selectConnection, resolveRoute, submit, media, env, store: deps.mediaStore }
  }

  it('backs off on transient polls, respects longer hints and imports the result on the original route', async () => {
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>()
      .mockRejectedValueOnce(new GenerationError('transient', 'HUA_GEN_PROVIDER_RETRYABLE'))
      .mockResolvedValueOnce({ status: 'running', providerTaskId: 'remote', retryAfterMs: 30 })
      .mockResolvedValueOnce({ status: 'running', providerTaskId: 'remote' })
    const { service, id, jobs, submit, media, selectConnection, resolveRoute } = await remote({ poll })
    poll.mockResolvedValueOnce({ status: 'succeeded', providerTaskId: 'remote', outputs: [{ mediaObjectId: media.id }] })
    expect(service.get(id)).toMatchObject({ status: 'running', nextPollAt: 1010 })
    for (const [advance, nextPollAt] of [[10, 1030], [20, 1060], [30, 1080]] as const) {
      await vi.advanceTimersByTimeAsync(advance)
      expect(service.get(id)).toMatchObject({ nextPollAt, statusVersion: 3 })
    }
    await vi.advanceTimersByTimeAsync(20)
    expect(service.get(id)).toMatchObject({ status: 'succeeded', resources: [{ mediaId: media.id }] })
    expect(service.get(id)?.nextPollAt).toBeUndefined()
    await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'completed' })
    expect(selectConnection).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledOnce()
    expect(resolveRoute).toHaveBeenCalledTimes(5)
    for (const [connection, taskId, token] of resolveRoute.mock.calls) {
      expect([connection.id, taskId, token]).toEqual([connectionId, id, '1'])
    }
    for (const [, context] of poll.mock.calls) {
      expect(context).toMatchObject({ providerTaskId: 'remote', source: 'byok', connectionId, submissionToken: '1' })
    }
    expect(vi.getTimerCount()).toBe(0)
  })

  it('expires a blocked poll, ignores late success and resets the deadline on explicit retry', async () => {
    const pending = Promise.withResolvers<ProviderPoll>()
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>().mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new GenerationError('permanent', 'HUA_GEN_PROVIDER_FAILED'))
    const { service, id, submit, media } = await remote({ poll })
    await vi.advanceTimersByTimeAsync(100)
    expect(service.get(id)).toMatchObject({ status: 'failed', providerTaskId: 'remote', errorCode: 'HUA_TASK_DEADLINE_EXCEEDED' })
    expect(poll.mock.calls[0]?.[1].signal?.aborted).toBe(true)
    expect(service.retry(id).deadlineAt).toBe(1200)
    pending.resolve({ status: 'succeeded', providerTaskId: 'remote', outputs: [{ mediaObjectId: media.id }] })
    await vi.advanceTimersByTimeAsync(10)
    expect(service.get(id)).toMatchObject({ status: 'failed', attempt: 2, errorCode: 'HUA_GEN_PROVIDER_FAILED', resources: [] })
    expect(submit).toHaveBeenCalledTimes(2)
  })

  it('waits for remote cancellation confirmation and ignores the in-flight poll after acknowledgement', async () => {
    const confirmation = Promise.withResolvers<undefined>()
    const pending = Promise.withResolvers<ProviderPoll>()
    const cancel = vi.fn<NonNullable<ModelCaller['cancel']>>().mockReturnValue(confirmation.promise)
    const { service, id, jobs, selectConnection, env } = await remote({ cancel, poll: () => pending.promise })
    await vi.advanceTimersByTimeAsync(10)
    jobs[0]!.cancel()
    jobs[0]!.cancel()
    await vi.advanceTimersByTimeAsync(0)
    expect(cancel).toHaveBeenCalledOnce()
    expect(cancel.mock.calls[0]?.[1]).toMatchObject({ connectionId, providerTaskId: 'remote', submissionToken: '1' })
    expect(selectConnection).toHaveBeenCalledOnce()
    expect(service.get(id)?.status).toBe('running')
    confirmation.resolve(undefined)
    await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'killed' })
    pending.resolve({ status: 'failed', providerTaskId: 'remote' })
    await vi.advanceTimersByTimeAsync(100)
    expect(service.get(id)).toMatchObject({ status: 'cancelled', providerTaskId: 'remote' })
    expect(env.database.read(db => db.all('SELECT * FROM gen_task_deliveries'))).toHaveLength(1)
  })

  it('keeps the completed result when a cancellation has not yet been acknowledged', async () => {
    const pending = Promise.withResolvers<undefined>()
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>()
    const { service, id, media, jobs } = await remote({ cancel: () => pending.promise, poll })
    poll.mockResolvedValueOnce({ status: 'succeeded', providerTaskId: 'remote', outputs: [{ mediaObjectId: media.id }] })
    const cancellation = expect(service.cancel(id)).rejects.toThrow('HUA_TASK_STATE_CONFLICT')
    await vi.advanceTimersByTimeAsync(10)
    await cancellation
    pending.resolve(undefined)
    await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'completed' })
    expect(service.get(id)?.status).toBe('succeeded')
  })

  it.each([
    { source: 'cloud' as const, baseUrl: 'https://fake.invalid' },
    { source: 'byok' as const, baseUrl: 'https://other.invalid' },
  ])('rejects poll route drift to $source at $baseUrl before contacting the provider', async ({ source, baseUrl }) => {
    const poll = vi.fn()
    const { service, id, resolveRoute, selectConnection } = await remote({ poll })
    resolveRoute.mockImplementationOnce(async (connection, taskId, submissionToken, signal) => ({
      connectionId: connection.id, source, baseUrl, format: connection.format, taskId, submissionToken, signal,
      transport: { request: vi.fn() },
    }))
    await vi.advanceTimersByTimeAsync(10)
    expect(service.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_ROUTE_UNAVAILABLE' })
    expect(poll).not.toHaveBeenCalled()
    expect(selectConnection).toHaveBeenCalledOnce()
  })

  it('reports unknown without replay when SQLite rejects an accepted submission', async () => {
    const { env, deps } = await fixture()
    env.database.transaction(db => {
      db.exec("CREATE TRIGGER reject_receipt BEFORE UPDATE ON gen_tasks WHEN NEW.status='running' BEGIN SELECT RAISE(ABORT,'reject'); END")
    })
    const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    try {
      const submit = vi.fn(async () => ({ status: 'running' as const, providerTaskId: 'accepted' }))
      const { service, jobs } = withJobs({ ...deps, submit })
      const input = agentInput('one')
      const { id } = service.create(input)
      service.attachJob(id, input.origin.initiator.sessionId)
      await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'failed', detail: 'HUA_TASK_SUBMISSION_UNKNOWN' })
      expect(service.get(id)?.status).toBe('unknown')
      expect(submit).toHaveBeenCalledOnce()
      expect(warning).toHaveBeenCalledOnce()
      service.dispose()
    } finally {
      warning.mockRestore()
    }
  })

  it('continues polling when cancellation fails or is unsupported', async () => {
    const caller: Partial<ModelCaller> = {
      cancel: () => Promise.reject(new Error('unconfirmed')),
      poll: async () => ({ status: 'failed', providerTaskId: 'remote', errorCode: 'HUA_GEN_UNSUPPORTED' }),
    }
    const { service, id, jobs, updateProgress } = await remote(caller)
    jobs[0]!.cancel()
    await vi.advanceTimersByTimeAsync(0)
    expect(updateProgress).toHaveBeenCalledWith('Cancellation unconfirmed')
    Reflect.deleteProperty(caller, 'cancel')
    await expect(service.cancel(id)).rejects.toThrow('HUA_TASK_CANCEL_UNCONFIRMED')
    expect(service.get(id)?.status).toBe('running')
    await vi.advanceTimersByTimeAsync(10)
    expect(service.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_GEN_UNSUPPORTED' })
  })

  it('cancels while resolving the route before sending', async () => {
    const gate = Promise.withResolvers<ConnectionRoute>()
    const { service, id, submit } = await remote({}, { resolveRoute: () => gate.promise })
    await service.cancel(id)
    gate.reject(new Error('late'))
    await vi.advanceTimersByTimeAsync(100)
    expect(service.get(id)?.status).toBe('cancelled')
    expect(submit).not.toHaveBeenCalled()
  })

  it('requires confirmation to retry a timed-out submission', async () => {
    const { service, id } = await remote({}, { submit: () => new Promise<never>(() => {}) })
    await expect(service.cancel(id)).rejects.toThrow('HUA_TASK_STATE_CONFLICT')
    await vi.advanceTimersByTimeAsync(100)
    expect(service.get(id)?.status).toBe('unknown')
    expect(() => service.retry(id)).toThrow('HUA_TASK_STATE_CONFLICT')
    service.retry(id, { confirmUnknown: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.get(id)?.attempt).toBe(2)
    service.dispose()
  })

  it('stops scheduled polls on disposal without recording a remote cancellation', async () => {
    const poll = vi.fn()
    const { service, id, jobs } = await remote({ poll })
    service.dispose()
    await vi.advanceTimersByTimeAsync(100)
    expect(poll).not.toHaveBeenCalled()
    expect(service.get(id)?.status).toBe('running')
    await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'failed' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels during result import and discards a late import after the remote task finished', async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<GenTaskDependencies['mediaStore']['importUrl']>>>()
    const { service, id, jobs, media, store } = await remote({
      poll: async () => ({ status: 'succeeded', providerTaskId: 'remote', outputs: [{ url: 'https://fake.invalid/image' }] }),
    })
    const download = vi.spyOn(store, 'importUrl').mockReturnValue(pending.promise)
    await vi.advanceTimersByTimeAsync(10)
    expect(service.get(id)?.status).toBe('downloading')
    jobs[0]!.cancel()
    await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'killed' })
    expect(download.mock.calls[0]?.[1].signal?.aborted).toBe(true)
    pending.resolve(media)
    await vi.advanceTimersByTimeAsync(100)
    expect(service.get(id)).toMatchObject({ status: 'cancelled', resources: [] })
  })

  it('backs off download errors and only retries the persisted URL after exhaustion', async () => {
    const { service, id, submit, media, store } = await remote({
      poll: async () => ({ status: 'succeeded', providerTaskId: 'remote', outputs: [{ url: 'https://fake.invalid/image' }] }),
    })
    const download = vi.spyOn(store, 'importUrl').mockRejectedValue(new Error('interrupted'))
    await vi.advanceTimersByTimeAsync(60)
    expect(download).toHaveBeenCalledTimes(4)
    expect(service.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED' })
    download.mockResolvedValue(media)
    service.retry(id)
    await vi.advanceTimersByTimeAsync(0)
    expect(service.get(id)).toMatchObject({ status: 'succeeded', attempt: 1 })
    expect(submit).toHaveBeenCalledOnce()
  })

  it('stops download retries when the signed URL expires', async () => {
    const { service, id, store } = await remote({
      poll: async () => ({ status: 'succeeded', providerTaskId: 'remote', outputs: [{ url: 'https://fake.invalid/image', expiresAt: 1015 }] }),
    })
    const download = vi.spyOn(store, 'importUrl').mockRejectedValue(new Error('interrupted'))
    await vi.advanceTimersByTimeAsync(15)
    expect(download).toHaveBeenCalledOnce()
    expect(service.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_RESULT_EXPIRED' })
  })

  it('stages inline image results through MED before persisting the download record', async () => {
    const bytes = await sharp({ create: { width: 3, height: 3, channels: 3, background: 'blue' } }).png().toBuffer()
    const { service, env } = await fixture(async () => ({ status: 'succeeded', outputs: [{ url: '  data:image/png;base64,' + bytes.toString('base64') }] }))
    env.database.transaction(db => {
      db.exec("CREATE TRIGGER no_inline BEFORE UPDATE ON gen_tasks WHEN NEW.provider_result_json LIKE '%base64%' BEGIN SELECT RAISE(ABORT,'inline'); END")
    })
    const { id } = service.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'inline' })
    await vi.waitFor(() => { expect(service.get(id)?.status).toBe('succeeded') })
    expect(service.get(id)?.resources).toHaveLength(1)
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
    const binding = { ...deps.selectConnection({ kind: 'image', model, source: 'byok' }), secretRef: 'TEST_KEY' }
    const resolve = vi.fn(async () => ({ source: 'keychain', value: 'fixture' }))
    const submit = vi.fn(deps.submit)
    context.provide('generation', { validate: deps.validate, estimate: deps.estimate, submit })
    context.provide('connections', { select: () => binding, list: () => [binding] })
    context.provide('credentials', { resolve })
    context.provide('mediaStore', store)
    context.provide('jobs', { start: deps.startJob })
    try {
      await context.plugin(generationRoute)
      await context.plugin(genTasksPlugin)
      const { id } = context.genTasks.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'host' })
      await vi.waitFor(() => { expect(submit).toHaveBeenCalledOnce() })
      expect(resolve).toHaveBeenCalledOnce()
      expect(submit.mock.calls[0]?.[1].submissionToken).toBeTypeOf('string')
      expect(submit.mock.calls[0]?.[1]).toMatchObject({
        connectionId, taskId: id, baseUrl: binding.baseUrl, source: 'byok',
      })
      expect(env.database.read(db => db.get("SELECT version FROM hua_migrations WHERE module='gen_tasks'")?.version)).toBe(1)
      await context.fiber.dispose()
      expect(env.database.read(db => db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='gen_tasks'")?.name)).toBe('gen_tasks')
      env.database.registerMigrations('gen_tasks', GEN_TASK_MIGRATIONS)()
      store.registerOwnerKind('task', 'local')()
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
