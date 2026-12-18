/** SQLite local task service uses the same black-box contract as the fake. */
import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase, type SqliteSession } from '@hua/db'
import { createPersistentLocalTasks, LOCAL_TASK_MIGRATIONS } from '@hua/gen-tasks'
import { newProjectId, uuidv7 } from '@hua/ids'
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
  const service = createPersistentLocalTasks({ database, events: ctx, startJob: spec => ctx.jobs.start(spec) })
  ctx.provide('localTasks', service)
  return { ctx, service, run: service.run.bind(service), recover: service.recover.bind(service) }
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
