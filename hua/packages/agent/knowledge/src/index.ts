/** 独立知识库及其本地文件。 */
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@hua/db'
import { KnowledgeFilesController } from './files.ts'
import { KnowledgeController } from './libraries.ts'
import { migrations } from './migrations.ts'

export { KnowledgeController, KnowledgeFilesController }
export type { Catalog } from './catalog.ts'
export type * from './types.ts'

export const name = 'hua-knowledge'
export const inject = ['huaDb', 'fs']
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
    knowledge: KnowledgeController
    knowledgeFiles: KnowledgeFilesController
  }
}

/**
 * @param ctx - 提供数据库与本地文件服务的 Host。
 * @param config - 目录扫描、资料和搜索上限。
 */
export function apply(ctx: Context, config: Config): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('knowledge', migrations), 'knowledge migrations')
  new KnowledgeController(ctx)
  new KnowledgeFilesController(ctx, config)
}
