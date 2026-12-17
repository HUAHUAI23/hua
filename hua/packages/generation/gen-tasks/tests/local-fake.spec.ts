/** 本地任务 fake 使用独立的 Host 和真实 SQLite 写事务。 */
import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase } from '@hua/db'
import { createFakeLocalTasks } from '@hua/gen-tasks'
import { describe, onTestFinished } from 'vitest'
import { localTaskContract } from './local-contract.ts'

function setup() {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { cleanup() }
  })
  ctx.provide('huaDb', database)
  const service = createFakeLocalTasks({ database, events: ctx, startJob: spec => ctx.jobs.start(spec) })
  ctx.provide('localTasks', service)
  return { ctx, run: service.run.bind(service), recover: service.recover.bind(service) }
}

describe('ctx.localTasks 内存服务契约', () => {
  localTaskContract(setup)
})
