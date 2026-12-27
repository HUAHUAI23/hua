/** 注册模块迁移和 Host 服务。 */
import type { Context } from '@deepseek-ai/cordis'
import { PLAYBOOK_MIGRATIONS } from './migrations.ts'
import { mountPlaybooksHost } from './host.ts'

/** 工作台 Host 插件名。 */
export const name = 'hua-playbooks'
/** 迁移与备份登记依赖本机数据库。 */
export const inject = ['huaDb']

/** @param ctx - 提供 huaDb 的 Host 上下文。 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('playbooks', PLAYBOOK_MIGRATIONS), 'playbook migrations')
  for (const entityType of ['script_method', 'script', 'script_checkpoint']) {
    const table = `${entityType}s`
    ctx.effect(() => ctx.huaDb.registerBackupTable({ table, entityType }), table)
  }
  mountPlaybooksHost(ctx)
}
