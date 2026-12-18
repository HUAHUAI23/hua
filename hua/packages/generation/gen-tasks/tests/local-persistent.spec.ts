/** SQLite local task service uses the same black-box contract as the fake. */
import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase, type SqliteSession } from '@hua/db'
import { createPersistentLocalTasks, LOCAL_TASK_MIGRATIONS, type LocalTaskExecution, type LocalTaskOutcome } from '@hua/gen-tasks'
import { newMediaObjectId, newProjectId, uuidv7 } from '@hua/ids'
import { describe, expect, it, onTestFinished } from 'vitest'
import { localTaskContract } from './local-contract.ts'

function setup() {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { cleanup() }
  })
  database.registerMigrations('local_tasks', LOCAL_TASK_MIGRATIONS)
  ctx.provide('huaDb', database)
  function open() {
    const tasks = createPersistentLocalTasks({ database, events: ctx, startJob: spec => ctx.jobs.start(spec) })
    onTestFinished(() => { tasks.dispose() })
    return tasks
  }
  const service = open()
  ctx.provide('localTasks', service)
  return { ctx, service, open, run: service.run.bind(service), recover: service.recover.bind(service) }
}

function request() {
  return {
    kind: 'compose' as const,
    projectId: newProjectId(),
    initiator: { author: 'person' as const },
    idempotencyKey: uuidv7(),
    inputDigest: 'edl-concurrent',
  }
}

describe('ctx.localTasks SQLite service', () => {
  localTaskContract(setup)

  it('重放排队和运行中任务、重复请求取消均不重发更新', async () => {
    const { ctx, service } = setup()
    const input = request()
    const { projectId } = input
    const versions: number[] = []
    ctx.on('hua/task/local-updated', event => { versions.push(event.statusVersion) })
    const queued = service.enqueue(input, () => {})
    const { taskId } = queued
    expect(service.enqueue(input, () => {})).toEqual(queued)
    expect(() => service.claim(newProjectId(), taskId)).toThrow('HUA_TASK_NOT_FOUND')
    ctx.effect(() => service.registerExecutor('compose', { run: async () => ({ status: 'cancelled' }) }))
    const running = service.claim(projectId, taskId)
    expect(service.enqueue(input, () => {})).toEqual(running)
    const pending = await service.cancel(projectId, taskId)
    expect(await service.cancel(projectId, taskId)).toEqual(pending)
    expect(versions).toEqual([1, 2, 3])
  })

  it('异步入队和终态回调回滚任务与业务写入，不发布未提交的事件', async () => {
    const { ctx, service } = setup()
    const input = request()
    const { projectId } = input
    const events: string[] = []
    ctx.on('hua/task/local-updated', event => { events.push(event.status) })
    ctx.on('hua/task/local-settled', event => { events.push(event.status) })
    ctx.huaDb.transaction(db => { db.exec('CREATE TABLE writes(id INTEGER PRIMARY KEY)') })
    const write = (db: SqliteSession): unknown => {
      db.run('INSERT INTO writes DEFAULT VALUES')
      return Promise.reject(new Error('late failure'))
    }
    const error = { code: 'HUA_DB_ASYNC_CALLBACK' }
    expect(() => service.enqueue(input, write)).toThrow(expect.objectContaining(error))
    expect(service.findByKey(input)).toBeUndefined()
    expect(events).toEqual([])
    ctx.effect(() => service.registerExecutor('compose', {
      run: async () => ({ status: 'cancelled' }),
      onSettled: write,
    }))
    const queued = service.enqueue(input, () => {})
    const { taskId } = queued
    await expect(service.cancel(projectId, taskId)).rejects.toMatchObject(error)
    expect(service.get(projectId, taskId)).toEqual(queued)
    await expect(service.run(projectId, taskId)).rejects.toMatchObject(error)
    expect(service.get(projectId, taskId)).toMatchObject({ status: 'running', statusVersion: 2 })
    expect(ctx.huaDb.read(db => db.all('SELECT * FROM writes'))).toEqual([])
    expect(events).toEqual(['queued', 'running'])
  })

  it('手动恢复补结已请求的取消，提交后依次发布终态和恢复事件', async () => {
    const { ctx, service } = setup()
    const input = request()
    const { projectId } = input
    const events: string[] = []
    ctx.huaDb.transaction(db => { db.exec('CREATE TABLE released(id TEXT PRIMARY KEY)') })
    ctx.effect(() => service.registerExecutor('compose', {
      run: async () => ({ status: 'cancelled' }),
      onSettled(db, task) { db.run('INSERT INTO released VALUES (?)', [task.taskId]) },
    }))
    const { taskId } = service.enqueue(input, () => {})
    service.claim(projectId, taskId)
    const pending = await service.cancel(projectId, taskId)
    ctx.on('hua/task/local-settled', event => {
      const id = ctx.huaDb.read(db => db.get('SELECT id FROM released')?.id)
      events.push(`settled ${event.status} ${id}`)
    })
    ctx.on('hua/task/local-recovered', event => { events.push(`recovered ${event.status}`) })
    service.recover(projectId, taskId)
    expect(service.get(projectId, taskId)).toEqual({ ...pending, status: 'cancelled', statusVersion: 4 })
    expect(events).toEqual([`settled cancelled ${taskId}`, 'recovered cancelled'])
    expect(() => service.claim(projectId, taskId)).toThrow('HUA_TASK_STATE_CONFLICT')
    service.recover(projectId, taskId)
    expect(events).toHaveLength(3)
  })

  it('重启保留取消意图，执行器注册失败后可重试，二次重启不重复结算', async () => {
    const { ctx, service, open } = setup()
    const input = request()
    const { projectId } = input
    const run = () => Promise.resolve({ status: 'cancelled' as const })
    ctx.effect(() => service.registerExecutor('compose', { run }))
    const { taskId } = service.enqueue(input, () => {})
    service.claim(projectId, taskId)
    const pending = await service.cancel(projectId, taskId)
    const other = service.enqueue({ ...input, idempotencyKey: uuidv7() }, () => {})
    service.claim(projectId, other.taskId)
    service.dispose()

    const events: string[] = []
    ctx.on('hua/task/local-settled', event => { events.push(`settled ${event.taskId}`) })
    ctx.on('hua/task/local-recovered', event => { events.push(`recovered ${event.taskId} ${event.status}`) })
    const restarted = open()
    expect(restarted.get(projectId, taskId)).toEqual(pending)
    expect(restarted.get(projectId, other.taskId)).toMatchObject({ status: 'running', generation: 1, statusVersion: 2 })
    const asyncHook = (): unknown => ({ then() {} })
    expect(() => restarted.registerExecutor('compose', { run, onSettled: asyncHook }))
      .toThrow(expect.objectContaining({ code: 'HUA_DB_ASYNC_CALLBACK' }))
    expect(restarted.get(projectId, taskId)).toEqual(pending)
    expect(events).toEqual([])

    const releases: string[] = []
    ctx.effect(() => restarted.registerExecutor('compose', {
      run,
      onSettled(_db, task) { releases.push(task.taskId) },
    }))
    const final = restarted.get(projectId, taskId)
    expect(final).toEqual({ ...pending, status: 'cancelled', statusVersion: 4 })
    const failed = restarted.get(projectId, other.taskId)
    expect(failed).toMatchObject({ status: 'failed', generation: 1, statusVersion: 3, error: { code: 'HUA_COMPOSE_INTERRUPTED', stage: 'check' } })
    expect(releases).toEqual([taskId, other.taskId])
    expect(events).toEqual([
      `settled ${taskId}`, `recovered ${taskId} cancelled`,
      `settled ${other.taskId}`, `recovered ${other.taskId} failed`,
    ])
    restarted.dispose()
    events.length = 0
    const next = open()
    ctx.effect(() => next.registerExecutor('compose', { run }))
    expect(next.get(projectId, taskId)).toEqual(final)
    expect(next.get(projectId, other.taskId)).toEqual(failed)
    expect(events).toEqual([])
  })

  it.each([true, false])('重启后拒绝旧执行器的进度与结果，取消意图为 %s', async cancelled => {
    const { service, ctx, open } = setup()
    const input = request()
    const { projectId } = input
    const late = Promise.withResolvers<LocalTaskOutcome>()
    const executions: LocalTaskExecution[] = []
    ctx.effect(() => service.registerExecutor('compose', {
      run(execution) {
        executions.push(execution)
        return late.promise
      },
      onSettled() { throw new Error('stale execution') },
    }))
    const { taskId } = service.enqueue(input, () => {})
    const running = service.run(projectId, taskId)
    const progress = { stage: 'mix', completed: 0, total: 1 } as const
    const old = executions[0]!
    old.reportProgress(progress)
    const restarted = open()
    if (cancelled) {
      old.signal.addEventListener('abort', () => {
        expect(restarted.get(projectId, taskId).cancelRequested).toBe(true)
      })
      const results = await Promise.all(Array.from({ length: 8 }, () => service.cancel(projectId, taskId)))
      expect(results.every(task => task.statusVersion === 4 && task.cancelRequested)).toBe(true)
      expect(old.signal.aborted).toBe(true)
    }
    ctx.effect(() => restarted.registerExecutor('compose', { run: () => late.promise }))
    const final = restarted.get(projectId, taskId)
    expect(final).toMatchObject(cancelled
      ? { status: 'cancelled', statusVersion: 5 }
      : { status: 'failed', statusVersion: 4, error: { code: 'HUA_COMPOSE_INTERRUPTED', stage: 'mix' } })
    expect(() => { old.reportProgress(progress) }).toThrow('HUA_TASK_STATE_CONFLICT')
    late.resolve({ status: 'succeeded', outputMediaId: newMediaObjectId() })
    await expect(running).rejects.toMatchObject({ code: 'HUA_TASK_STATE_CONFLICT' })
    expect(restarted.get(projectId, taskId)).toEqual(final)
  })

  it('跨服务同键并发由 SQLite 唯一约束收敛，认领只允许一个代次', async () => {
    const first = setup()
    const secondContext = new Context()
    const second = createPersistentLocalTasks({
      database: first.ctx.huaDb,
      events: secondContext,
      startJob: spec => secondContext.jobs.start(spec),
    })
    onTestFinished(async () => { second.dispose(); await secondContext.fiber.dispose() })
    first.ctx.effect(() => first.service.registerExecutor('compose', { run: async () => ({ status: 'cancelled' }) }))
    secondContext.effect(() => second.registerExecutor('compose', { run: async () => ({ status: 'cancelled' }) }))
    const input = request()
    let writes = 0
    const write = () => { writes++ }
    const [one, two] = await Promise.all([
      Promise.resolve(first.ctx.localTasks.enqueue(input, write)),
      Promise.resolve(second.enqueue(input, write)),
    ])
    expect(one).toEqual(two)
    expect(writes).toBe(1)
    expect(() => second.findByKey({ ...input, inputDigest: 'different' })).toThrow('HUA_TASK_KEY_CONFLICT')
    expect(() => first.ctx.localTasks.enqueue({ ...input, projectId: newProjectId() }, write)).not.toThrow()
    expect(() => first.service.claim(input.projectId, one.taskId)).not.toThrow()
    expect(() => second.claim(input.projectId, one.taskId)).toThrow('HUA_TASK_STATE_CONFLICT')
    expect(first.ctx.huaDb.read(db => db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='local_tasks'")?.name)).toBe('local_tasks')
  })
})
