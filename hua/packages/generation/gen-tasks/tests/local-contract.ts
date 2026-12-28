/** fake 和持久化 provider 共用的本地任务黑盒用例。 */
import type { Context } from '@deepseek-ai/cordis'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import { SessionId } from '@deepseek-ai/dsh-session'
import { TaskInitiatorSchema } from '@hua/contracts'
import {
  type LocalTaskExecution, type LocalTaskId, type LocalTaskOutcome, type LocalTaskRequest,
  type LocalTask, type LocalTaskScope, type LocalTaskSettled, type LocalTaskUpdated,
} from '@hua/gen-tasks'
import { isUuidV7, newMediaObjectId, newProjectId, uuidv7 } from '@hua/ids'
import { expect, it, vi } from 'vitest'

interface Fixture {
  readonly ctx: Context
  readonly run: (projectId: LocalTaskScope, taskId: LocalTaskId) => Promise<LocalTask>
  readonly recover: (projectId: LocalTaskScope, taskId: LocalTaskId) => void
}

const progress = { stage: 'transcode', completed: 1, total: 2 } as const
const success = { status: 'succeeded', outputMediaId: newMediaObjectId() } as const
const conflict = { code: 'HUA_TASK_STATE_CONFLICT' }

async function installJobs(ctx: Context) {
  const owner = SessionId('owner')
  const scope = ctx.plugin(() => {})
  const append = vi.fn<(event: string, data: object) => void>()
  const agent = { id: owner, ctx: scope.ctx, session: { append } }
  ctx.provide('agents', { get: (id: string) => id === owner ? agent : undefined })
  await ctx.plugin(LocalJobRegistry, {})
  ctx.jobs.attachController('local-task-test')
  const initiator = TaskInitiatorSchema.parse({ author: 'agent', sessionId: owner, callId: 'call' })
  const input = { ...request(), initiator, idempotencyKey: 'owner:call' }
  return { input, append, owner, scope }
}

function request(): LocalTaskRequest {
  return { projectId: newProjectId(), kind: 'compose', initiator: { author: 'person' }, idempotencyKey: uuidv7(), inputDigest: 'edl-1' }
}

/**
 * @param setup - 每项用例独立的 ctx.localTasks、ctx.huaDb 和手动调度入口。
 */
export function localTaskContract(setup: () => Fixture | Promise<Fixture>) {
  it('only resolves the original project for the agent session that submitted the task', async () => {
    const { ctx: { localTasks } } = await setup()
    const owner = SessionId('owner')
    const initiator = TaskInitiatorSchema.parse({ author: 'agent', sessionId: owner, callId: 'call' })
    const task = localTasks.enqueue({ ...request(), initiator, idempotencyKey: 'owner:call' }, () => {})
    const personal = localTasks.enqueue(request(), () => {})
    expect(localTasks.projectForSession(task.taskId, owner)).toBe(task.projectId)
    expect(localTasks.projectForSession(task.taskId, SessionId('other'))).toBeUndefined()
    expect(localTasks.projectForSession(personal.taskId, owner)).toBeUndefined()
  })

  it('回调写入后抛错，回滚清单且不占键、不发事件，可用原键重试', async () => {
    const { ctx } = await setup()
    const { huaDb, localTasks } = ctx
    const input = request()
    huaDb.transaction(db => { db.exec('CREATE TABLE inputs(id TEXT PRIMARY KEY)') })
    const visible: unknown[] = []
    ctx.on('hua/task/local-updated', event => {
      visible.push(huaDb.read(db => db.get('SELECT id FROM inputs')), localTasks.get(input.projectId, event.taskId))
    })
    expect(() => localTasks.enqueue(input, (db, id) => {
      db.run('INSERT INTO inputs VALUES (?)', [id])
      throw new Error('reference failed')
    })).toThrow('reference failed')
    expect(huaDb.read(db => db.all('SELECT * FROM inputs'))).toEqual([])
    expect(localTasks.findByKey(input)).toBeUndefined()
    expect(localTasks.list(input.projectId, 20)).toEqual([])
    expect(visible).toEqual([])
    const task = localTasks.enqueue(input, (db, id) => { db.run('INSERT INTO inputs VALUES (?)', [id]) })
    expect(isUuidV7(task.taskId)).toBe(true)
    expect(visible).toEqual([{ id: task.taskId }, task])
  })

  it('同项目同键只写一次，换摘要或发起者拒绝，跨项目不可访问', async () => {
    const { ctx: { localTasks } } = await setup()
    const input = request()
    const write = vi.fn()
    const enqueue = () => Promise.resolve().then(() => localTasks.enqueue(input, write))
    const [first, replay] = await Promise.all([enqueue(), enqueue()])
    expect(replay).toEqual(first)
    expect(write).toHaveBeenCalledOnce()
    const different = { code: 'HUA_TASK_KEY_CONFLICT' }
    expect(() => localTasks.findByKey({ ...input, inputDigest: 'edl-2' })).toThrow(expect.objectContaining(different))
    const initiator = { author: 'agent', sessionId: 'session', callId: 'call' }
    expect(() => localTasks.enqueue({ ...input, initiator: TaskInitiatorSchema.parse(initiator) }, write)).toThrow(expect.objectContaining(different))
    expect(write).toHaveBeenCalledOnce()
    const projectId = newProjectId()
    const other = localTasks.enqueue({ ...input, projectId }, write)
    expect(other.taskId).not.toBe(first.taskId)
    expect(() => localTasks.get(projectId, first.taskId)).toThrow('HUA_TASK_NOT_FOUND')
    await expect(localTasks.cancel(projectId, first.taskId)).rejects.toMatchObject({ code: 'HUA_TASK_NOT_FOUND' })
    expect(localTasks.list(projectId, 20)).toEqual([other])
  })

  it('UI 无 Session，事件只含已提交摘要，重连补读和同键重放保留成功终态', async () => {
    const { ctx, run } = await setup()
    const { localTasks } = ctx
    const input = request()
    const { projectId, initiator } = input
    const events: (LocalTaskUpdated | LocalTaskSettled)[] = []
    ctx.on('hua/task/local-updated', event => { events.push(event) })
    ctx.on('hua/task/local-settled', event => { events.push(event) })
    ctx.effect(() => localTasks.registerExecutor('compose', {
      async run(execution) {
        execution.reportProgress({ ...progress })
        return success
      },
    }))
    const queued = localTasks.enqueue(input, () => {})
    const { taskId } = queued
    expect(queued.initiator).toEqual({ author: 'person' })
    expect(() => localTasks.attachJob(projectId, taskId, SessionId('other'))).toThrow('HUA_TASK_OWNER_MISMATCH')
    const final = await run(projectId, taskId)
    const fields = { kind: 'compose', projectId, taskId }
    expect(events).toEqual([
      { ...fields, status: 'queued', statusVersion: 1, progress: queued.progress },
      { ...fields, status: 'running', statusVersion: 2, progress: queued.progress },
      { ...fields, status: 'running', statusVersion: 3, progress },
      { ...fields, ...success, statusVersion: 4, initiator, progress: { stage: 'import', completed: 1, total: 1 } },
    ])
    expect(queued.status).toBe('queued')
    expect(await localTasks.cancel(projectId, taskId)).toEqual(final)
    expect(localTasks.enqueue(input, () => { throw new Error('duplicate') })).toEqual(final)
    expect(localTasks.get(projectId, taskId)).toEqual(final)
    expect(localTasks.list(projectId, 1)).toEqual([final])
    expect(events).toHaveLength(4)
  })

  it('重新认领后拒绝旧代次进度与结果，只有新代次进入终态事务', async () => {
    const { ctx, run, recover } = await setup()
    const { localTasks } = ctx
    const input = request()
    const { projectId } = input
    const first = Promise.withResolvers<LocalTaskOutcome>()
    const second = Promise.withResolvers<LocalTaskOutcome>()
    const attempts: LocalTaskExecution[] = []
    const onSettled = vi.fn()
    const recovered = vi.fn()
    const updated = vi.fn()
    const settled = vi.fn()
    ctx.on('hua/task/local-recovered', recovered)
    ctx.on('hua/task/local-updated', updated)
    ctx.on('hua/task/local-settled', settled)
    ctx.effect(() => localTasks.registerExecutor('compose', {
      run(execution) {
        attempts.push(execution)
        return attempts.length === 1 ? first.promise : second.promise
      },
      onSettled,
    }))
    const { taskId } = localTasks.enqueue(input, () => {})
    const stale = run(projectId, taskId)
    const old = attempts[0]!
    old.reportProgress(progress)
    recover(projectId, taskId)
    expect(old.signal.aborted).toBe(true)
    expect(recovered).toHaveBeenCalledWith({ kind: 'compose', projectId, taskId, status: 'queued', generation: old.generation, statusVersion: 4 })
    const current = run(projectId, taskId)
    const active = attempts[1]!
    expect(active.generation).toBeGreaterThan(old.generation)
    expect(active.signal.aborted).toBe(false)
    const snapshot = localTasks.get(projectId, taskId)
    expect(() => { old.reportProgress(progress) }).toThrow(expect.objectContaining(conflict))
    first.resolve(success)
    await expect(stale).rejects.toMatchObject(conflict)
    expect(localTasks.get(projectId, taskId)).toEqual(snapshot)
    expect(updated).toHaveBeenCalledTimes(4)
    expect(onSettled).not.toHaveBeenCalled()
    expect(settled).not.toHaveBeenCalled()
    active.reportProgress(progress)
    const failure = { status: 'failed', error: { code: 'HUA_COMPOSE_TIMEOUT', stage: 'transcode', itemIndex: 1 } } as const
    second.resolve(failure)
    await expect(current).resolves.toMatchObject(failure)
    expect(onSettled).toHaveBeenCalledOnce()
    expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(failure))
    expect(() => { active.reportProgress(progress) }).toThrow(expect.objectContaining(conflict))
  })

  it('执行器已释放资源时，即使终态事务回滚也不能再用进度回调写入', async () => {
    const { ctx, run, recover } = await setup()
    const { localTasks } = ctx
    const input = request()
    const { projectId } = input
    const execute = vi.fn(async (_execution: LocalTaskExecution) => success)
    const onSettled = vi.fn().mockImplementationOnce(() => { throw new Error('ref failed') })
    const settled = vi.fn()
    ctx.on('hua/task/local-settled', settled)
    ctx.effect(() => localTasks.registerExecutor('compose', { run: execute, onSettled }))
    const { taskId } = localTasks.enqueue(input, () => {})
    await expect(run(projectId, taskId)).rejects.toThrow('ref failed')
    const snapshot = localTasks.get(projectId, taskId)
    const execution = execute.mock.calls[0]![0]
    expect(() => { execution.reportProgress(progress) }).toThrow(expect.objectContaining(conflict))
    expect(localTasks.get(projectId, taskId)).toEqual(snapshot)
    expect(settled).not.toHaveBeenCalled()
    recover(projectId, taskId)
    await expect(run(projectId, taskId)).resolves.toMatchObject(success)
    expect(settled).toHaveBeenCalledOnce()
  })

  it('终态回调返回后提交失败，不发结算事件，排队取消可以重试且只生效一次', async () => {
    const { ctx, run } = await setup()
    const { localTasks, huaDb } = ctx
    const input = request()
    const { projectId } = input
    huaDb.transaction(db => {
      db.exec(`
        CREATE TABLE refs(id TEXT PRIMARY KEY);
        CREATE TABLE released(id TEXT REFERENCES refs(id) DEFERRABLE INITIALLY DEFERRED);
      `)
    })
    const visible: unknown[] = []
    ctx.on('hua/task/local-settled', event => {
      visible.push(event.status, huaDb.read(db => db.all('SELECT id FROM released')))
    })
    const execute = vi.fn(async () => success)
    ctx.effect(() => localTasks.registerExecutor('compose', {
      run: execute,
      onSettled(db, task) { db.run('INSERT INTO released VALUES (?)', [task.taskId]) },
    }))
    const queued = localTasks.enqueue(input, () => {})
    const { taskId } = queued
    await expect(localTasks.cancel(projectId, taskId)).rejects.toThrow()
    expect(visible).toEqual([])
    expect(huaDb.read(db => db.all('SELECT id FROM released'))).toEqual([])
    expect(localTasks.get(projectId, taskId)).toEqual(queued)
    huaDb.transaction(db => db.run('INSERT INTO refs VALUES (?)', [taskId]))
    const cancelled = await localTasks.cancel(projectId, taskId)
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelRequested: true })
    expect(await localTasks.cancel(projectId, taskId)).toEqual(cancelled)
    await expect(run(projectId, taskId)).rejects.toMatchObject(conflict)
    expect(execute).not.toHaveBeenCalled()
    expect(visible).toEqual(['cancelled', [{ id: taskId }]])
  })

  it('任务与失败事件只保留公开字段，不转发业务对象的字幕、路径和底层错误', async () => {
    const { ctx, run } = await setup()
    const { localTasks } = ctx
    const initiator = { author: 'person', caption: 'private' } as const
    const input = { ...request(), initiator, draft: { model: 'private' } }
    const error = { code: 'HUA_COMPOSE_INVALID_OUTPUT', stage: 'mux', message: 'private' } as const
    const outcome = { status: 'failed', error, path: 'private' } as const
    const events: LocalTaskSettled[] = []
    ctx.on('hua/task/local-settled', event => { events.push(event) })
    ctx.effect(() => localTasks.registerExecutor('compose', { run: async () => outcome }))
    const queued = localTasks.enqueue(input, () => {})
    expect(queued).not.toHaveProperty('draft')
    expect(localTasks.findByKey(input)).toEqual(queued)
    const final = await run(input.projectId, queued.taskId)
    expect(final).toMatchObject({ status: 'failed', error: { code: error.code, stage: 'mux' } })
    expect(events).toHaveLength(1)
    expect(JSON.stringify([final, events])).not.toContain('private')
  })

  it('仅原 Session 复用 Job，显式 kill 中止执行并在资源释放后丢弃迟到的成片', async () => {
    const { ctx, run } = await setup()
    const { input, owner, append } = await installJobs(ctx)
    const { projectId } = input
    const { localTasks, jobs } = ctx
    const release = Promise.withResolvers<LocalTaskOutcome>()
    const execute = vi.fn((_execution: LocalTaskExecution) => release.promise)
    const settled = vi.fn()
    ctx.on('hua/task/local-settled', settled)
    ctx.effect(() => localTasks.registerExecutor('compose', { run: execute }))
    const { taskId } = localTasks.enqueue(input, () => {})
    const job = localTasks.attachJob(projectId, taskId, owner)
    expect(localTasks.attachJob(projectId, taskId, owner)).toBe(job)
    expect(() => localTasks.attachJob(projectId, taskId, SessionId('other'))).toThrow('HUA_TASK_OWNER_MISMATCH')
    expect(jobs.get(job, owner)).toMatchObject({ kind: 'hua-compose', owner })
    expect(append).toHaveBeenCalledExactlyOnceWith('job/registered', expect.objectContaining({
      jobId: job, owner, toolCall: { callId: 'call', rootCallId: 'call' },
    }))
    const running = run(projectId, taskId)
    const execution = execute.mock.calls[0]![0]
    execution.reportProgress(progress)
    expect(append).toHaveBeenCalledOnce()
    expect(jobs.kill(job, owner)).toBe('requested')
    expect(execution.signal.aborted).toBe(true)
    const pending = localTasks.get(projectId, taskId)
    expect(pending).toMatchObject({ status: 'running', cancelRequested: true })
    expect(await localTasks.cancel(projectId, taskId)).toEqual(pending)
    expect(() => { execution.reportProgress(progress) }).toThrow(expect.objectContaining(conflict))
    expect(settled).not.toHaveBeenCalled()
    release.resolve(success)
    const final = await running
    expect(final.status).toBe('cancelled')
    expect(final).not.toHaveProperty('outputMediaId')
    expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 'cancelled', initiator: input.initiator }))
    await expect(jobs.wait(job, 1000, owner)).resolves.toMatchObject({ status: 'killed' })
    expect(append.mock.calls.map(([event]) => event)).toEqual(['job/registered', 'job/settled'])
  })

  it('Session 卸载只释放监视 Job，排队任务仍可执行', async () => {
    const { ctx, run } = await setup()
    const { input, owner, scope } = await installJobs(ctx)
    const { projectId } = input
    const { localTasks } = ctx
    ctx.effect(() => localTasks.registerExecutor('compose', { run: async () => success }))
    const queued = localTasks.enqueue(input, () => {})
    localTasks.attachJob(projectId, queued.taskId, owner)
    await scope.dispose()
    expect(ctx.jobs.list(owner)).toEqual([])
    expect(localTasks.get(projectId, queued.taskId)).toEqual(queued)
    await expect(run(projectId, queued.taskId)).resolves.toMatchObject(success)
  })
}
