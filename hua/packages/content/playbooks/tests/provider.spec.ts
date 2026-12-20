/** 使用本机 SQLite 运行与内存服务相同的工作台契约。 */
import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase } from '@hua/db'
import { createPlaybookRunner, PLAYBOOK_MIGRATIONS } from '@hua/playbooks'
import { describe, onTestFinished } from 'vitest'
import { playbooksContract } from './contract.ts'

describe('ctx.playbooks 持久服务', () => {
  playbooksContract(({ onRun, ...options }) => {
    const { database, cleanup } = openTestDatabase()
    onTestFinished(cleanup)
    database.registerMigrations('playbooks', PLAYBOOK_MIGRATIONS)
    for (const entityType of ['script_method', 'script', 'script_checkpoint']) {
      database.registerBackupTable({ table: `${entityType}s`, entityType })
    }
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    if (onRun) ctx.on('hua/playbooks/run', onRun)
    return createPlaybookRunner({ ...options, ctx, database })
  })
})
