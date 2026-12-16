/** Local knowledge collections shared by Host callers and the Typert Gateway. */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import Schema from '@deepseek-ai/schemastery'
import type { SqliteSession } from '@hua/db'
import { isUuidV7, uuidv7 } from '@hua/ids'
import { migrations } from './migrations.ts'
import { keywords, rank } from './search.ts'
import type { Collection, CollectionId, EntryId, ImportRequest, ImportResult, Knowledge, SearchHit, SearchRequest } from './types.ts'

export type * from './types.ts'

/** Host limit on the number of live sources searched in one request. */
export interface Config { readonly maxEntriesPerCollection: number }
export const Config = Schema.object({ maxEntriesPerCollection: Schema.natural().min(1).max(512).default(128) })
export const name = 'hua-knowledge'
export const inject = ['huaDb']

declare module '@deepseek-ai/cordis' {
  interface Context { knowledge: Knowledge }
}

/** Register the schema before publishing the service. */
export function apply(ctx: Context, config: Config): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('knowledge', migrations), 'knowledge migrations')
  for (const [table, entityType] of [['knowledge_collections', 'knowledge_collection'], ['knowledge_entries', 'knowledge_entry']] as const) {
    ctx.effect(() => ctx.huaDb.registerBackupTable({ table, entityType }), table)
  }
  new KnowledgeController(ctx, config)
}

type ErrorCode = 'HUA_KNOWLEDGE_INVALID' | 'HUA_KNOWLEDGE_NOT_FOUND' | 'HUA_KNOWLEDGE_CONFLICT' | 'HUA_KNOWLEDGE_LIMIT'

/** Rejected requests leave the collection unchanged. */
export class KnowledgeError extends HarnessError {
  constructor(code: ErrorCode, message: string) {
    super(message, code)
    this.name = 'KnowledgeError'
  }
}

function checkedName(input: string): string {
  const value = input.trim()
  if (!value || value.length > 255 || !value.isWellFormed() || /[\0\r\n]/u.test(value)) {
    throw new KnowledgeError('HUA_KNOWLEDGE_INVALID', '请提供 1 到 255 个字符的单行名称。')
  }
  return value
}

function requireCollection(db: SqliteSession, id: CollectionId): void {
  if (!isUuidV7(id) || !db.get('SELECT 1 FROM knowledge_collections WHERE id = ? AND deleted_at IS NULL', [id])) {
    throw new KnowledgeError('HUA_KNOWLEDGE_NOT_FOUND', '知识库集合不存在，请重新选择。')
  }
}

/** Knowledge operations exposed under the knowledge namespace. */
export class KnowledgeController extends TypertRemoteService implements Knowledge {
  constructor(ctx: Context, private readonly limits: Config) {
    super(ctx, 'knowledge')
  }

  @Remote
  createCollection(input: string): Collection {
    const name = checkedName(input)
    return this.ctx.huaDb.transaction(db => {
      const current = db.get('SELECT id FROM knowledge_collections WHERE name = ? AND deleted_at IS NULL', [name])
      if (current) return { id: brandString<CollectionId>(String(current.id)), name }
      const id = brandString<CollectionId>(uuidv7())
      db.writeSyncable('knowledge_collections', { id, name })
      return { id, name }
    })
  }

  @Remote
  listCollections(): readonly Collection[] {
    return this.ctx.huaDb.read(db => db.all('SELECT id, name FROM knowledge_collections WHERE deleted_at IS NULL ORDER BY name')
      .map(row => ({ id: brandString<CollectionId>(String(row.id)), name: String(row.name) })))
  }

  @Remote
  importEntry(request: ImportRequest): ImportResult {
    const { collectionId, kind } = request
    const name = checkedName(request.name)
    if (kind === 'file' && !/^[^/\\:]+\.(?:txt|md|markdown)$/iu.test(name)) {
      throw new KnowledgeError('HUA_KNOWLEDGE_INVALID', '请提供不含路径的 .txt、.md 或 .markdown 文件名。')
    }
    const body = request.text.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n')
    if (!body.trim() || body.includes('\0') || !body.isWellFormed()) {
      throw new KnowledgeError('HUA_KNOWLEDGE_INVALID', '请提供非空的纯文本或 Markdown 正文。')
    }
    if (Buffer.byteLength(body) > 65_536) throw new KnowledgeError('HUA_KNOWLEDGE_LIMIT', '请将正文拆分为不超过 64 KiB 的片段。')
    const sha256 = createHash('sha256').update(body).digest('hex')
    return this.ctx.huaDb.transaction(db => {
      requireCollection(db, collectionId)
      const source = db.get(`SELECT id FROM knowledge_entries WHERE deleted_at IS NULL
        AND collection_id = ? AND kind = ? AND name = ?`, [collectionId, kind, name])
      const duplicate = db.get(`SELECT id FROM knowledge_entries WHERE deleted_at IS NULL
        AND collection_id = ? AND sha256 = ?`, [collectionId, sha256])
      if (duplicate) {
        if (source && source.id !== duplicate.id) {
          throw new KnowledgeError('HUA_KNOWLEDGE_CONFLICT', '正文与另一条目相同，原条目已保留。')
        }
        return { entryId: brandString<EntryId>(String(duplicate.id)), status: 'unchanged' }
      }
      if (!source) {
        const count = db.get('SELECT count(*) AS total FROM knowledge_entries WHERE collection_id = ? AND deleted_at IS NULL', [collectionId])
        if (Number(count?.total) >= this.limits.maxEntriesPerCollection) {
          throw new KnowledgeError('HUA_KNOWLEDGE_LIMIT', '集合已满，请选择其他集合。')
        }
      }
      const entryId = brandString<EntryId>(source ? String(source.id) : uuidv7())
      db.writeSyncable('knowledge_entries', { id: entryId, collection_id: collectionId, kind, name, body, sha256 })
      return { entryId, status: source ? 'updated' : 'created' }
    })
  }

  /** Search the complete collection unless it exceeds the configured capacity. */
  @Remote
  search(request: SearchRequest): readonly SearchHit[] {
    const { collectionId, query, topK, maxTokens } = request
    if (query.length > 512 || !query.isWellFormed() || !Number.isSafeInteger(topK) || topK < 1 || topK > 32 ||
        !Number.isSafeInteger(maxTokens) || maxTokens < 0 || maxTokens > 16_384) {
      throw new KnowledgeError('HUA_KNOWLEDGE_INVALID', '请限定查询长度、返回片段数和 token 预算。')
    }
    const words = keywords(query)
    if (words.length > 16 || words.some(word => word.length > 128)) {
      throw new KnowledgeError('HUA_KNOWLEDGE_INVALID', '最多可查询 16 个关键词，每个关键词不超过 128 个字符。')
    }
    const { maxEntriesPerCollection } = this.limits
    return this.ctx.huaDb.read(db => {
      requireCollection(db, collectionId)
      if (!words.length || !maxTokens) return []
      const rows = db.all(`SELECT id, name, body FROM knowledge_entries WHERE collection_id = ?
        AND deleted_at IS NULL LIMIT ?`, [collectionId, maxEntriesPerCollection + 1])
      if (rows.length > maxEntriesPerCollection) {
        throw new KnowledgeError('HUA_KNOWLEDGE_LIMIT', '集合超过检索容量，请提高 maxEntriesPerCollection。')
      }
      return rank(rows.map(row => ({
        entryId: brandString<EntryId>(String(row.id)), name: String(row.name), body: String(row.body),
      })), words, topK, maxTokens)
    })
  }
}
