/** Knowledge service values shared by Host and Typert clients. */
import type { Branded } from '@deepseek-ai/dsh-brand'

/** UUIDv7 of a local collection. */
export type CollectionId = Branded<'HuaKnowledgeCollectionId'>
/** UUIDv7 retained when the same source is updated. */
export type EntryId = Branded<'HuaKnowledgeEntryId'>

/** A named group of independently searchable sources. */
export interface Collection {
  readonly id: CollectionId
  readonly name: string
}

/** The client supplies decoded text and a display name, never a Host path. */
export interface ImportRequest {
  readonly collectionId: CollectionId
  readonly kind: 'file' | 'text'
  readonly name: string
  readonly text: string
}

/** Duplicate imports return the existing entry without another write. */
export interface ImportResult {
  readonly entryId: EntryId
  readonly status: 'created' | 'updated' | 'unchanged'
}

/** Restricts retrieval to one collection and one shared text budget. */
export interface SearchRequest {
  readonly collectionId: CollectionId
  readonly query: string
  readonly topK: number
  readonly maxTokens: number
}

/** One ranked excerpt. A token is budgeted for each UTF-8 byte of text. */
export interface SearchHit {
  readonly entryId: EntryId
  readonly name: string
  readonly text: string
  readonly tokenCount: number
  readonly score: number
}

/** Synchronous local knowledge operations. */
export interface Knowledge {
  /**
   * Find or create a collection by its trimmed name.
   * @param input - requested collection name.
   * @returns the collection and its persistent id.
   */
  createCollection(input: string): Collection
  /** @returns live collections ordered by name. */
  listCollections(): readonly Collection[]
  /**
   * Import one source atomically with its backup record.
   * @param request - destination, source name and decoded text.
   * @returns the entry id and whether the import wrote a revision.
   */
  importEntry(request: ImportRequest): ImportResult
  /**
   * Search the active entries in one collection.
   * @param request - collection, query and result limits.
   * @returns up to topK ranked excerpts within the shared text budget.
   */
  search(request: SearchRequest): readonly SearchHit[]
}
