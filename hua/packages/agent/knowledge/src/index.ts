/** Host 负责列出资料、为知识库页面读写文件和导出旧集合。助手读写正文沿用底座文件工具。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-workspace-controller'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@hua/db'
import { listFiles, type Catalog } from './catalog.ts'
import { KnowledgeFilesController } from './files.ts'
import { exportLegacy } from './legacy.ts'
import { migrations } from './migrations.ts'

export type { Catalog } from './catalog.ts'
export { KnowledgeFilesController } from './files.ts'
export type * from './types.ts'

export const name = 'hua-knowledge'
export const inject = ['huaDb']
export const Config = Schema.object({
  maxFiles: Schema.natural().min(1).max(512).default(100),
  maxScanEntries: Schema.natural().min(1).default(10_000),
  /** 页面可打开、保存和按正文搜索的单个文件字节上限。 */
  maxFileBytes: Schema.natural().min(1).default(4 * 1024 * 1024),
  maxSearchResults: Schema.natural().min(1).default(200),
})
export type Config = ReturnType<typeof Config>

declare module '@deepseek-ai/cordis' {
  interface Context {
    knowledge: {
      /** 仅列出当前本地工作区的资料。 */
      catalog(workspace: string, signal: AbortSignal): Promise<Catalog>
    }
    knowledgeFiles: KnowledgeFilesController
  }
}

/**
 * @param ctx - 本地数据库与工作区所在的 Host。
 * @param config - 目录扫描与清单上限。
 */
export function apply(ctx: Context, config: Config): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('knowledge', migrations), 'knowledge migrations')
  ctx.provide('knowledge', {
    async catalog(workspace, signal) {
      try {
        return await listFiles(workspace, config.maxFiles, config.maxScanEntries, signal)
      } catch (error) {
        signal.throwIfAborted()
        ctx.logger(name).warn('知识库清单读取失败，请检查工作区目录权限。', { error })
        return { files: [], truncated: true }
      }
    },
  })
  ctx.plugin(KnowledgeFilesController, config)
  if (!ctx.huaDb.read(db => db.get('SELECT 1 FROM knowledge_collections LIMIT 1'))) return
  ctx.inject(['workspaceController'], async scope => {
    const controller = new AbortController()
    scope.effect(() => () => { controller.abort() }, 'knowledge migration')
    try {
      const target = await scope.workspaceController.initializeDefault(controller.signal)
      controller.signal.throwIfAborted()
      if (!target) {
        scope.logger(name).warn('没有可用的默认工作区，旧知识库仍保留在本机。')
        return
      }
      exportLegacy(scope.huaDb, target.workspace.path)
    } catch (error) {
      if (!controller.signal.aborted) scope.logger(name).warn('旧知识库导出未完成，原资料已保留。请检查默认工作区写入权限后重启。', { error })
    }
  })
}
