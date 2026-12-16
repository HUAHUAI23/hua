/** 剧本、分镜与文本共用的 Host 文档服务。 */
import type {} from '@deepseek-ai/cordis'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { uuidv7, type CanvasId, type ProjectId } from '@hua/ids'

/** 文档的 UUIDv7，所有版本共享。 */
export type DocumentId = Branded<'HuaDocumentId'>
/** 版本行的 UUIDv7，独立于文档内的版本号。 */
export type DocumentVersionId = Branded<'HuaDocumentVersionId'>

/** @returns 新文档的主键。 */
export function newDocumentId(): DocumentId {
  return brandString<DocumentId>(uuidv7())
}

/** @returns 供单个版本独立备份的主键。 */
export function newDocumentVersionId(): DocumentVersionId {
  return brandString<DocumentVersionId>(uuidv7())
}

/** 文档服务向调用方报告的稳定错误码。 */
export const HUA_DOC_ERROR_CODES = [
  'HUA_DOC_NOT_FOUND',
  'HUA_DOC_VERSION_NOT_FOUND',
  'HUA_DOC_VERSION_CONFLICT',
  'HUA_DOC_INVALID_RANGE',
  'HUA_DOC_INVALID_BASIS',
  'HUA_DOC_STORAGE_FAILED',
] as const

/** 调用方依据错误码选择恢复操作。 */
export type DocumentErrorCode = typeof HUA_DOC_ERROR_CODES[number]

/** 并发冲突时携带写入检查读到的当前版本号。 */
export class DocumentError extends HarnessError {
  override readonly code: DocumentErrorCode

  constructor(code: DocumentErrorCode, readonly currentVersion?: number, options?: ErrorOptions) {
    super(code, code, options)
    this.code = code
  }
}

/** 由调用方解析的项目或独立画布。 */
export type DocumentScope =
  | { readonly kind: 'project'; readonly id: ProjectId }
  | { readonly kind: 'canvas'; readonly id: CanvasId }

/** 文档正文的用途。 */
export type DocumentKind = 'script' | 'storyboard' | 'text'
/** 写入该版本的主体。 */
export type DocumentAuthor = 'person' | 'agent' | 'system'

/** 创作时实际使用的上游文档版本。 */
export interface BasisRef {
  readonly documentId: DocumentId
  readonly version: number
}

/** 变化的直接依据。上游当前不可用时 currentVersion 为 null。 */
export interface BasisStaleness {
  readonly stale: boolean
  readonly changes: readonly (BasisRef & { readonly currentVersion: number | null })[]
}

/** 只含当前版本指针的文档摘要，时间单位为 Unix 毫秒。 */
export interface DocumentView {
  readonly id: DocumentId
  readonly scope: DocumentScope
  readonly kind: DocumentKind
  readonly title: string
  readonly currentVersion: number
  readonly createdAt: number
  readonly updatedAt: number
}

/** 历史列表中的版本信息，版本号从 1 开始。 */
export interface DocumentVersionMeta {
  readonly id: DocumentVersionId
  readonly documentId: DocumentId
  readonly version: number
  readonly author: DocumentAuthor
  readonly basisRefs: readonly BasisRef[]
  readonly createdAt: number
}

/** 保存或恢复后追加的完整版本。 */
export interface DocumentVersion extends DocumentVersionMeta {
  readonly content: string
}

/** 读取结果包含当前文档摘要，正文可取自指定历史版本的局部区间。 */
export interface DocumentContent extends DocumentVersion {
  readonly document: DocumentView
}

/** 创建文档时同时写入第 1 版。 */
export interface CreateDocumentInput {
  readonly kind: DocumentKind
  readonly title: string
  readonly content: string
  readonly author: DocumentAuthor
  readonly basisRefs?: readonly BasisRef[]
}

/** 省略版本读取当前版，省略区间读取全文。区间按 UTF-16 计数，含起点、不含终点。 */
export interface ReadDocumentOptions {
  readonly version?: number
  readonly range?: { readonly from: number; readonly to: number }
}

/** 保存与恢复共用的写入条件。 */
export interface DocumentWriteOptions {
  readonly expectedVersion: number
  readonly author: DocumentAuthor
}

/** 省略依据沿用当前版本的依据，空数组明确清除。 */
export interface SaveDocumentOptions extends DocumentWriteOptions {
  readonly basisRefs?: readonly BasisRef[]
}

/** 编辑器与 Agent 共用的同步服务，返回值均为独立快照。 */
export interface Documents {
  /**
   * @param scope - 文档所属项目或独立画布。
   * @param input - 文档属性和首版内容。
   * @returns 新文档的摘要。
   */
  create(scope: DocumentScope, input: CreateDocumentInput): DocumentView
  /**
   * @param scope - 只列出该作用域的有效文档。
   * @param filter - 可选的文档类型条件。
   * @returns 按更新时间和 ID 降序排列的摘要。
   */
  list(scope: DocumentScope, filter?: { readonly kind?: DocumentKind }): readonly DocumentView[]
  /**
   * @param id - 文档主键。
   * @param options - 版本号和正文区间。
   * @returns 文档摘要、所读版本元数据与正文。
   */
  read(id: DocumentId, options?: ReadDocumentOptions): DocumentContent
  /**
   * @param id - 文档主键。
   * @param content - 新版全文。
   * @param options - 预期当前版本号、作者与依据。
   * @returns 追加的版本。冲突时保留现有版本，抛出 HUA_DOC_VERSION_CONFLICT。
   */
  save(id: DocumentId, content: string, options: SaveDocumentOptions): DocumentVersion
  /**
   * @param id - 文档主键。
   * @returns 包含当前版的全部版本元数据，按版本号降序排列。
   */
  history(id: DocumentId): readonly DocumentVersionMeta[]
  /**
   * @param id - 文档主键。
   * @param version - 提供正文与依据的源版本号。
   * @param options - 预期当前版本号与执行恢复的作者。
   * @returns 追加的新版本，保留此前全部历史。
   */
  restoreVersion(id: DocumentId, version: number, options: DocumentWriteOptions): DocumentVersion
  /**
   * @param id - 下游文档主键。
   * @returns 当前版本的直接依据与上游最新版本的差异。
   */
  staleness(id: DocumentId): BasisStaleness
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 文档及其版本历史。 */
    documents: Documents
  }
}
