/** 仅用于回放历史会话中的集合与条目标识。 */
import type { Branded } from '@deepseek-ai/dsh-brand'

/** UUIDv7 of a local collection. */
export type CollectionId = Branded<'HuaKnowledgeCollectionId'>
/** UUIDv7 retained when the same source is updated. */
export type EntryId = Branded<'HuaKnowledgeEntryId'>
