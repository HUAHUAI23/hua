/** SQLite-backed document service with atomic versioned writes. */
import type { Context } from '@deepseek-ai/cordis'
import { notify } from './notify.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { HuaDb, SqliteRow, SqliteSession } from '@hua/db'
import { isUuidV7, type CanvasId, type ProjectId } from '@hua/ids'
import {
  DocumentError, newDocumentId, newDocumentVersionId, type BasisRef, type BasisStaleness,
  type CreateDocumentInput, type DocumentAuthor, type DocumentContent, type DocumentId,
  type DocumentKind, type Documents, type DocumentScope, type DocumentVersion, type DocumentVersionId,
  type DocumentVersionMeta, type DocumentView, type ReadDocumentOptions, type SaveDocumentOptions,
} from './contract.ts'

function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new DocumentError('HUA_DOC_STORAGE_FAILED')
  return value
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new DocumentError('HUA_DOC_STORAGE_FAILED')
  return value
}

function id(value: unknown): string {
  const valueText = text(value)
  if (!isUuidV7(valueText)) throw new DocumentError('HUA_DOC_STORAGE_FAILED')
  return valueText
}

function basis(value: unknown): readonly BasisRef[] {
  if (typeof value !== 'string') throw new DocumentError('HUA_DOC_STORAGE_FAILED')
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch (error) {
    throw new DocumentError('HUA_DOC_STORAGE_FAILED', undefined, { cause: error })
  }
  if (!Array.isArray(parsed)) throw new DocumentError('HUA_DOC_STORAGE_FAILED')
  return parsed.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new DocumentError('HUA_DOC_STORAGE_FAILED')
    const record = item as Record<string, unknown>
    const version = integer(record.version)
    if (version < 1) throw new DocumentError('HUA_DOC_STORAGE_FAILED')
    return { documentId: brandString<DocumentId>(id(record.documentId)), version }
  })
}

function scope(row: SqliteRow): DocumentScope {
  const kind = text(row.scope_kind)
  const value = brandString<ProjectId | CanvasId>(id(row.scope_id))
  if (kind === 'project') return { kind, id: value as ProjectId }
  if (kind === 'canvas') return { kind, id: value as CanvasId }
  throw new DocumentError('HUA_DOC_STORAGE_FAILED')
}

function view(row: SqliteRow): DocumentView {
  const kind = text(row.kind)
  if (kind !== 'script' && kind !== 'storyboard' && kind !== 'text') throw new DocumentError('HUA_DOC_STORAGE_FAILED')
  return {
    id: brandString<DocumentId>(id(row.id)), scope: scope(row), kind, title: text(row.title),
    currentVersion: integer(row.current_version), createdAt: integer(row.created_at), updatedAt: integer(row.updated_at),
  }
}

function author(value: unknown): DocumentAuthor {
  const result = text(value)
  if (result !== 'person' && result !== 'agent' && result !== 'system') throw new DocumentError('HUA_DOC_STORAGE_FAILED')
  return result
}

function versionMeta(row: SqliteRow): DocumentVersionMeta {
  return {
    id: brandString<DocumentVersionId>(id(row.id)), documentId: brandString<DocumentId>(id(row.document_id)), version: integer(row.version),
    author: author(row.author), basisRefs: basis(row.basis_refs_json), createdAt: integer(row.created_at),
  }
}

function version(row: SqliteRow): DocumentVersion {
  return { ...versionMeta(row), content: text(row.content) }
}

function readRange(content: string, range: ReadDocumentOptions['range']): string {
  if (!range) return content
  const { from, to } = range
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || from > to || to > content.length) {
    throw new DocumentError('HUA_DOC_INVALID_RANGE')
  }
  return content.slice(from, to)
}

function validateBasis(refs: readonly BasisRef[]): void {
  if (refs.some(ref => !Number.isSafeInteger(ref.version) || ref.version < 1 || !isUuidV7(ref.documentId))) {
    throw new DocumentError('HUA_DOC_INVALID_BASIS')
  }
}

function rowOrThrow(row: SqliteRow | undefined, error: 'HUA_DOC_NOT_FOUND' | 'HUA_DOC_VERSION_NOT_FOUND'): SqliteRow {
  if (!row) throw new DocumentError(error)
  return row
}

/**
 * 与调用方的业务记录共同写入，提交后由事务持有者发布版本事件。
 * @param db - 调用方持有的写事务。
 * @param scopeValue - 已授权的文档作用域。
 * @param input - 文档与初始版本。
 * @returns 新文档和待通知的版本。
 */
export function insertDocument(db: SqliteSession, scopeValue: DocumentScope, input: CreateDocumentInput): { view: DocumentView; version: DocumentVersion } {
  const basisRefs = input.basisRefs ?? []
  validateBasis(basisRefs)
  const documentId = newDocumentId()
  const versionId = newDocumentVersionId()
  db.writeSyncable('documents', {
    id: documentId, scope_kind: scopeValue.kind, scope_id: scopeValue.id, kind: input.kind,
    title: input.title, current_version: 1,
  })
  db.writeSyncable('document_versions', {
    id: versionId, document_id: documentId, version: 1, content: input.content,
    author: input.author, basis_refs_json: JSON.stringify(basisRefs),
  })
  return {
    view: view(rowOrThrow(db.get('SELECT * FROM documents WHERE id=?', [documentId]), 'HUA_DOC_NOT_FOUND')),
    version: version(rowOrThrow(db.get('SELECT * FROM document_versions WHERE id=?', [versionId]), 'HUA_DOC_VERSION_NOT_FOUND')),
  }
}

/**
 * @param ctx - 已提交事务的 Host。
 * @param version - 已持久化的版本。
 */
export function notifyDocumentUpdated(ctx: Context, version: DocumentVersion): void {
  notify(version, item => { ctx.emit('hua/documents/updated', item) }, ctx.logger('hua-documents'))
}

function appendInTransaction(db: SqliteSession, current: DocumentVersionMeta, author: DocumentAuthor, content: string, refs: readonly BasisRef[]): DocumentVersion {
  validateBasis(refs)
  const versionNumber = current.version + 1
  const versionId = newDocumentVersionId()
  db.writeSyncable('documents', { id: current.documentId, current_version: versionNumber })
  db.writeSyncable('document_versions', {
    id: versionId, document_id: current.documentId, version: versionNumber, content,
    author, basis_refs_json: JSON.stringify(refs),
  })
  return version(rowOrThrow(db.get('SELECT * FROM document_versions WHERE id=?', [versionId]), 'HUA_DOC_VERSION_NOT_FOUND'))
}

function currentVersion(db: SqliteSession, documentId: DocumentId, expectedVersion?: number): DocumentVersionMeta {
  const row = rowOrThrow(db.get(
    `SELECT v.id, v.document_id, v.version, v.author, v.basis_refs_json, v.created_at
     FROM documents d JOIN document_versions v ON v.document_id=d.id AND v.version=d.current_version
     WHERE d.id=? AND d.deleted_at IS NULL AND v.deleted_at IS NULL`, [documentId],
  ), 'HUA_DOC_NOT_FOUND')
  const current = versionMeta(row)
  if (expectedVersion !== undefined && current.version !== expectedVersion) {
    throw new DocumentError('HUA_DOC_VERSION_CONFLICT', current.version)
  }
  return current
}

/**
 * @param db - 调用方持有的写事务，提交后由调用方发布版本事件。
 * @param documentId - 已授权的文档。
 * @param sourceVersion - 要复制的历史版本，保留原依据。
 * @param options - 预览时的当前版本和操作人。
 * @returns 追加的版本。
 */
export function restoreDocumentVersion(db: SqliteSession, documentId: DocumentId, sourceVersion: number,
  options: { readonly expectedVersion: number; readonly author: DocumentAuthor }): DocumentVersion {
  const current = currentVersion(db, documentId, options.expectedVersion)
  const source = version(rowOrThrow(db.get(
    'SELECT * FROM document_versions WHERE document_id=? AND version=? AND deleted_at IS NULL', [documentId, sourceVersion],
  ), 'HUA_DOC_VERSION_NOT_FOUND'))
  return appendInTransaction(db, current, options.author, source.content, source.basisRefs)
}

/** Host service backed by the registered documents SQLite tables. */
class DocumentsService implements Documents {
  readonly #database: HuaDb
  readonly #notify: (version: DocumentVersion) => void

  constructor(database: HuaDb, notifyUpdate: (version: DocumentVersion) => void) {
    this.#database = database
    this.#notify = notifyUpdate
  }

  create(scopeValue: DocumentScope, input: CreateDocumentInput): DocumentView {
    const result = this.#write(db => insertDocument(db, scopeValue, input))
    this.#notify(result.version)
    return result.view
  }

  list(scopeValue: DocumentScope, filter?: { readonly kind?: DocumentKind }): readonly DocumentView[] {
    return this.#read(db => db.all(
      `SELECT * FROM documents WHERE deleted_at IS NULL AND scope_kind=? AND scope_id=? ${filter?.kind ? 'AND kind=?' : ''}
       ORDER BY updated_at DESC, id DESC`, filter?.kind ? [scopeValue.kind, scopeValue.id, filter.kind] : [scopeValue.kind, scopeValue.id],
    ).map(view))
  }

  read(documentId: DocumentId, options: ReadDocumentOptions = {}): DocumentContent {
    return this.#read(db => {
      const document = view(rowOrThrow(db.get('SELECT * FROM documents WHERE id=? AND deleted_at IS NULL', [documentId]), 'HUA_DOC_NOT_FOUND'))
      const selected = options.version ?? document.currentVersion
      const item = version(rowOrThrow(db.get(
        'SELECT * FROM document_versions WHERE document_id=? AND version=? AND deleted_at IS NULL', [documentId, selected],
      ), 'HUA_DOC_VERSION_NOT_FOUND'))
      return { ...item, content: readRange(item.content, options.range), document }
    })
  }

  save(documentId: DocumentId, content: string, options: SaveDocumentOptions): DocumentVersion {
    return this.#append(documentId, options.expectedVersion, options.author, content, options.basisRefs)
  }

  history(documentId: DocumentId): readonly DocumentVersionMeta[] {
    return this.#read(db => {
      rowOrThrow(db.get('SELECT id FROM documents WHERE id=? AND deleted_at IS NULL', [documentId]), 'HUA_DOC_NOT_FOUND')
      return db.all(
        'SELECT id, document_id, version, author, basis_refs_json, created_at FROM document_versions WHERE document_id=? AND deleted_at IS NULL ORDER BY version DESC',
        [documentId],
      ).map(versionMeta)
    })
  }

  restoreVersion(documentId: DocumentId, sourceVersion: number, options: { readonly expectedVersion: number; readonly author: DocumentAuthor }): DocumentVersion {
    const result = this.#write(db => restoreDocumentVersion(db, documentId, sourceVersion, options))
    this.#notify(result)
    return result
  }

  staleness(documentId: DocumentId): BasisStaleness {
    return this.#read(db => {
      const current = currentVersion(db, documentId).basisRefs
      const changes = current.flatMap(ref => {
        const row = db.get('SELECT current_version FROM documents WHERE id=? AND deleted_at IS NULL', [ref.documentId])
        const currentVersion = row ? integer(row.current_version) : null
        return currentVersion === ref.version ? [] : [{ ...ref, currentVersion }]
      })
      return { stale: changes.length > 0, changes }
    })
  }

  #append(documentId: DocumentId, expectedVersion: number, author: DocumentAuthor, content: string, refs?: readonly BasisRef[]): DocumentVersion {
    const result = this.#write(db => {
      const current = currentVersion(db, documentId, expectedVersion)
      return appendInTransaction(db, current, author, content, refs ?? current.basisRefs)
    })
    this.#notify(result)
    return result
  }

  #read<T>(callback: (db: SqliteSession) => T): T {
    try {
      return this.#database.read(callback)
    } catch (error) {
      if (error instanceof DocumentError) throw error
      throw new DocumentError('HUA_DOC_STORAGE_FAILED', undefined, { cause: error })
    }
  }

  #write<T>(callback: (db: SqliteSession) => T): T {
    try {
      return this.#database.transaction(callback)
    } catch (error) {
      if (error instanceof DocumentError) throw error
      throw new DocumentError('HUA_DOC_STORAGE_FAILED', undefined, { cause: error })
    }
  }
}

/** Build the persistent service and event sink used by the Cordis plugin. */
export function createDocumentsService(ctx: Context): Documents {
  return new DocumentsService(ctx.huaDb, version => { notifyDocumentUpdated(ctx, version) })
}
