/** 文档和版本的 Host 服务定义、备份登记与内存服务。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Documents } from './contract.ts'
import { DOCUMENT_MIGRATIONS } from './migrations.ts'
import { createDocumentsService } from './service.ts'

export * from './contract.ts'
export { createFakeDocuments } from './fake.ts'
export { DOCUMENT_MIGRATIONS }
export { createDocumentsService } from './service.ts'

/** 文档迁移插件名。 */
export const name = 'hua-documents'

/** 迁移与备份注册只依赖本地数据库。 */
export const inject = ['huaDb']

/**
 * 登记文档与版本的迁移及备份实体，随插件卸载解除注册。
 * @param ctx - 提供本地数据库的 Host。
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('documents', DOCUMENT_MIGRATIONS), 'documents migrations')
  ctx.effect(() => ctx.huaDb.registerBackupTable({ table: 'documents', entityType: 'document' }), 'documents')
  ctx.effect(() => ctx.huaDb.registerBackupTable({ table: 'document_versions', entityType: 'document_version' }), 'document_versions')
  ctx.provide('documents', createDocumentsService(ctx))
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 文档及其版本历史。 */
    documents: Documents
  }
  interface Events {
    /** A document version was committed, including the initial version.
     * @mode emit
     * @param version - The committed immutable version.
     */
    'hua/documents/updated'(version: import('./contract.ts').DocumentVersion): void
  }
}
