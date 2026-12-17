/** 独立的内存文档服务，供 Host 消费方和契约测试使用。 */
import {
  DocumentError, newDocumentId, newDocumentVersionId, type BasisRef, type DocumentAuthor, type DocumentId,
  type Documents, type DocumentVersion, type DocumentView, type ReadDocumentOptions,
} from './contract.ts'

/** Optional callback invoked after each fake document version is committed. */
export interface FakeDocumentsOptions {
  readonly emit?: (version: DocumentVersion) => void
}

interface Entry {
  view: DocumentView
  readonly versions: DocumentVersion[]
}

function versionAt(entry: Entry, version = entry.view.currentVersion): DocumentVersion {
  const result = entry.versions[version - 1]
  if (!result) throw new DocumentError('HUA_DOC_VERSION_NOT_FOUND')
  return result
}

function makeVersion(documentId: DocumentId, version: number, author: DocumentAuthor, content: string, basisRefs: readonly BasisRef[]): DocumentVersion {
  if (basisRefs.some(ref => !Number.isSafeInteger(ref.version) || ref.version < 1)) {
    throw new DocumentError('HUA_DOC_INVALID_BASIS')
  }
  return { id: newDocumentVersionId(), documentId, version, author, content, basisRefs: structuredClone(basisRefs), createdAt: Date.now() }
}

function append(entry: Entry, author: DocumentAuthor, content: string, basisRefs: readonly BasisRef[]): DocumentVersion {
  const { id, currentVersion } = entry.view
  const next = makeVersion(id, currentVersion + 1, author, content, basisRefs)
  entry.versions.push(next)
  entry.view = { ...entry.view, currentVersion: next.version, updatedAt: next.createdAt }
  return structuredClone(next)
}

function notify(options: FakeDocumentsOptions, version: DocumentVersion): void {
  try {
    options.emit?.(structuredClone(version))
  } catch (error) {
    // Match the persistent service when a post-commit listener fails.
    void error
  }
}

function readRange(content: string, range: ReadDocumentOptions['range']): string {
  if (!range) return content
  const { from, to } = range
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || from > to || to > content.length) {
    throw new DocumentError('HUA_DOC_INVALID_RANGE')
  }
  return content.slice(from, to)
}

/** @returns 可用 ctx.provide('documents', ...) 注入的空服务，每次调用独立保存历史。 */
export function createFakeDocuments(options: FakeDocumentsOptions = {}): Documents {
  const entries = new Map<DocumentId, Entry>()

  function lookup(id: DocumentId): Entry {
    const entry = entries.get(id)
    if (!entry) throw new DocumentError('HUA_DOC_NOT_FOUND')
    return entry
  }

  function forWrite(id: DocumentId, expectedVersion: number): Entry {
    const entry = lookup(id)
    if (entry.view.currentVersion !== expectedVersion) {
      throw new DocumentError('HUA_DOC_VERSION_CONFLICT', entry.view.currentVersion)
    }
    return entry
  }

  return {
    create(scope, { kind, title, content, author, basisRefs = [] }) {
      const id = newDocumentId()
      const first = makeVersion(id, 1, author, content, basisRefs)
      const view = {
        id, scope: structuredClone(scope), kind, title, currentVersion: 1, createdAt: first.createdAt, updatedAt: first.createdAt,
      }
      entries.set(id, { view, versions: [first] })
      notify(options, first)
      return structuredClone(view)
    },
    list(scope, filter) {
      const views = Array.from(entries.values(), entry => entry.view)
        .filter(view => view.scope.kind === scope.kind && view.scope.id === scope.id
          && (filter?.kind === undefined || view.kind === filter.kind))
        .sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id))
      return structuredClone(views)
    },
    read(id, { version, range }: ReadDocumentOptions = {}) {
      const entry = lookup(id)
      const source = versionAt(entry, version)
      return structuredClone({ ...source, document: entry.view, content: readRange(source.content, range) })
    },
    save(id, content, writeOptions) {
      const entry = forWrite(id, writeOptions.expectedVersion)
      const { author, basisRefs = versionAt(entry).basisRefs } = writeOptions
      const result = append(entry, author, content, basisRefs)
      notify(options, result)
      return result
    },
    history(id) {
      const versions = lookup(id).versions
      return structuredClone(versions.map(({ content: _content, ...meta }) => meta).reverse())
    },
    restoreVersion(id, version, { expectedVersion, author }) {
      const entry = forWrite(id, expectedVersion)
      const source = versionAt(entry, version)
      const result = append(entry, author, source.content, source.basisRefs)
      notify(options, result)
      return result
    },
    staleness(id) {
      const changes = versionAt(lookup(id)).basisRefs.flatMap(ref => {
        const currentVersion = entries.get(ref.documentId)?.view.currentVersion ?? null
        return currentVersion === ref.version ? [] : [{ ...ref, currentVersion }]
      })
      return { stale: changes.length > 0, changes }
    },
  }
}
