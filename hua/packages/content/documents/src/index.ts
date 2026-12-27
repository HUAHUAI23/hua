/** 文档和版本的 Host 服务定义、备份登记与内存服务。 */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {
  BasisStaleness, CreateDocumentInput, DocumentContent, DocumentId, DocumentKind, Documents,
  DocumentScope, DocumentVersion, DocumentVersionMeta, DocumentView, DocumentWriteOptions,
  ReadDocumentOptions, SaveDocumentOptions,
} from './types.ts'
import { DOCUMENT_MIGRATIONS } from './migrations.ts'
import { createDocumentsService } from './service.ts'

export * from './contract.ts'
export { createFakeDocuments } from './fake.ts'
export { DOCUMENT_MIGRATIONS }
export { createDocumentsService, insertDocument, notifyDocumentUpdated, restoreDocumentVersion } from './service.ts'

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
  new DocumentsController(ctx, createDocumentsService(ctx))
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

/** 编辑器通过 documents 命名空间访问与 Host 调用方相同的文档和版本。 */
export class DocumentsController extends TypertRemoteService implements Documents {
  constructor(ctx: Context, private readonly service: Documents) {
    super(ctx, 'documents')
  }

  @Remote
  create(scope: DocumentScope, input: CreateDocumentInput): DocumentView {
    return this.service.create(scope, input)
  }

  @Remote
  list(scope: DocumentScope, filter?: { readonly kind?: DocumentKind }): readonly DocumentView[] {
    return this.service.list(scope, filter)
  }

  @Remote
  read(id: DocumentId, options?: ReadDocumentOptions): DocumentContent {
    return this.service.read(id, options)
  }

  @Remote
  save(id: DocumentId, content: string, options: SaveDocumentOptions): DocumentVersion {
    return this.service.save(id, content, options)
  }

  @Remote
  history(id: DocumentId): readonly DocumentVersionMeta[] {
    return this.service.history(id)
  }

  @Remote
  restoreVersion(id: DocumentId, version: number, options: DocumentWriteOptions): DocumentVersion {
    return this.service.restoreVersion(id, version, options)
  }

  @Remote
  staleness(id: DocumentId): BasisStaleness {
    return this.service.staleness(id)
  }
}
