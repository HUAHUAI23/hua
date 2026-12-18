/** SQLite local task service uses the same black-box contract as the fake. */
import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase } from '@hua/db'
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

describe('ctx.localTasks SQLite service', () => {
  localTaskContract(setup)

  it('跨服务同键并发由 SQLite 唯一约束收敛，认领只允许一个代次', async () => {
    const first = await setup()
    const secondContext = new Context()
    const second = createPersistentLocalTasks({
      database: first.ctx.huaDb,
      events: secondContext,
      startJob: spec => secondContext.jobs.start(spec),
    })
    onTestFinished(async () => { second.dispose(); await secondContext.fiber.dispose() })
    first.ctx.effect(() => first.service.registerExecutor('compose', { run: async () => ({ status: 'cancelled' }) }))
    secondContext.effect(() => second.registerExecutor('compose', { run: async () => ({ status: 'cancelled' }) }))
    const input = {
      kind: 'compose' as const,
      projectId: newProjectId(),
      initiator: { author: 'person' as const },
      idempotencyKey: uuidv7(),
      inputDigest: 'edl-concurrent',
    }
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
