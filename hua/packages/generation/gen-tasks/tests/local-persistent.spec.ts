/** SQLite local task service uses the same black-box contract as the fake. */
import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase } from '@hua/db'
import { createPersistentLocalTasks, LOCAL_TASK_MIGRATIONS } from '@hua/gen-tasks'
import { describe, onTestFinished } from 'vitest'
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
  return { ctx, run: service.run.bind(service), recover: service.recover.bind(service) }
}

describe('ctx.localTasks SQLite service', () => {
  localTaskContract(setup)
})
