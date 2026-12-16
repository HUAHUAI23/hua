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

/** Synchronous local knowledge operations. */
export interface Knowledge {
  /** Find or create a collection by its trimmed name. */
  createCollection(name: string): Collection
  /** Return live collections ordered by name. */
  listCollections(): readonly Collection[]
  /** Import one source atomically with its backup record. */
  importEntry(request: ImportRequest): ImportResult
}
