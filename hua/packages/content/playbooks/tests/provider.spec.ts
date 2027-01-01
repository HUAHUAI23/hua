/** 使用本机 SQLite 运行与内存服务相同的工作台契约。 */
import { Context } from '@deepseek-ai/cordis'
import { Config, HuaDatabase, openTestDatabase } from '@hua/db'
import { createPlaybookRunner, PLAYBOOK_MIGRATIONS } from '@hua/playbooks'
import { describe, onTestFinished } from 'vitest'
import { playbooksContract } from './contract.ts'

describe('ctx.playbooks 持久服务', () => {
  playbooksContract(({ onRun, ...options }) => {
    const { database, cleanup, path } = openTestDatabase()
    onTestFinished(cleanup)
    let connection = database
    let ctx = new Context()
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      connection.close()
    })
    function open() {
      connection.registerMigrations('playbooks', PLAYBOOK_MIGRATIONS)
      for (const entityType of ['script_method', 'script', 'script_checkpoint']) {
        connection.registerBackupTable({ table: `${entityType}s`, entityType })
      }
      if (onRun) ctx.on('hua/playbooks/run', onRun)
      return createPlaybookRunner({ ...options, ctx, database: connection, recoverOnStart: connection !== database })
    }
    async function restart() {
      await ctx.fiber.dispose()
      connection.close()
      connection = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
      ctx = new Context()
      return open()
    }
    return { service: open(), restart }
  })
})
