/** 本地知识库的元数据、引用与每次都参考的资料路径。 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { SqliteRow } from '@hua/db'
import { isUuidV7, uuidv7, type ProjectId } from '@hua/ids'
import type { CollectionId, KnowledgeLibrary, KnowledgeOwner, KnowledgeSession, LibraryInput } from './types.ts'

function library(row: SqliteRow): KnowledgeLibrary {
  const id = String(row.id)
  if (!isUuidV7(id)) throw new RemoteError('knowledge/invalid-path', '知识库标识无效。', {})
  return {
    id: brandString<CollectionId>(id), source: 'local', name: String(row.name),
    cover: String(row.cover), description: String(row.description),
    deletedAt: row.deleted_at === null ? null : Number(row.deleted_at),
  }
}

function invalid(): never {
  throw new RemoteError('knowledge/invalid-name', '请检查知识库名称、封面、说明或引用对象。', {})
}

function ownerKey(owner: KnowledgeOwner): string {
  if (owner.kind === 'conversation' ? !owner.id.trim() : !isUuidV7(owner.id)) invalid()
  return owner.id
}

/** 只有 Host 能将会话映射到工作区或作品。 */
export class KnowledgeController extends TypertRemoteService {
  readonly root: string = resolve(process.env.HUA_HOME ?? join(homedir(), '.hua'), 'knowledge')
  private changed = new AbortController()

  constructor(ctx: Context) {
    super(ctx, 'knowledge')
  }

  /** @returns 下次引用变化时中止的信号。 */
  get referencesChanged(): AbortSignal {
    return this.changed.signal
  }

  private notify(): void {
    const previous = this.changed
    this.changed = new AbortController()
    previous.abort()
  }

  /** @param deleted - 仅列出已删除的库。 @returns 按创建顺序排列的知识库。 */
  @Remote
  libraries(deleted?: boolean): KnowledgeLibrary[] {
    return this.ctx.huaDb.read(db => db.all(
      'SELECT * FROM knowledge_libraries WHERE (deleted_at IS NOT NULL)=? ORDER BY id', [Number(deleted ?? false)],
    ).map(library))
  }

  /** @param id - 知识库标识。 @returns 存在且未删除的库。 */
  active(id: CollectionId): KnowledgeLibrary {
    const row = this.ctx.huaDb.read(db => db.get('SELECT * FROM knowledge_libraries WHERE id=? AND deleted_at IS NULL', [id]))
    if (!row) throw new RemoteError('knowledge/missing', '知识库不存在或已删除。', {})
    return library(row)
  }

  private save(id: CollectionId, input: LibraryInput): KnowledgeLibrary {
    const name = input.name.trim().normalize('NFC')
    const key = name.toLowerCase()
    const { cover = '', description = '' } = input
    if (!name || name.length > 128 || /\p{Cc}/u.test(name) || cover.includes('\0') || description.includes('\0')
      || Buffer.byteLength(cover) > 4096 || Buffer.byteLength(description) > 65536) invalid()
    const now = Date.now()
    this.ctx.huaDb.transaction(db => {
      if (db.get('SELECT 1 FROM knowledge_libraries WHERE name_key=? AND deleted_at IS NULL AND id<>?', [key, id])) {
        throw new RemoteError('knowledge/exists', '已有同名知识库。', {})
      }
      db.run(`INSERT INTO knowledge_libraries (id,name,name_key,cover,description,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,name_key=excluded.name_key,
        cover=excluded.cover,description=excluded.description,updated_at=excluded.updated_at,deleted_at=NULL`,
      [id, name, key, cover, description, now, now])
    })
    return this.active(id)
  }

  /** @param input - 新库信息。 @returns 暂未被引用的知识库。 */
  @Remote
  createLibrary(input: LibraryInput): KnowledgeLibrary {
    return this.save(brandString<CollectionId>(uuidv7()), input)
  }

  /** @param id - 库标识。 @param patch - 要改动的信息，空字符串清除封面或说明。 @returns 更新后的库。 */
  @Remote
  updateLibrary(id: CollectionId, patch: { name?: string; cover?: string; description?: string }): KnowledgeLibrary {
    return this.save(id, { ...this.active(id), ...patch })
  }

  /** @param id - 库标识。保留资料与引用，直到恢复前不参与检索。 */
  @Remote
  deleteLibrary(id: CollectionId): void {
    this.active(id)
    const now = Date.now()
    this.ctx.huaDb.transaction(db => db.run('UPDATE knowledge_libraries SET deleted_at=?,updated_at=? WHERE id=?', [now, now, id]))
    this.notify()
  }

  /** @param id - 已删除的库。 @param name - 重名时可指定新名称。 @returns 恢复后的库。 */
  @Remote
  restoreLibrary(id: CollectionId, name?: string): KnowledgeLibrary {
    const old = this.libraries(true).find(item => item.id === id)
    if (!old) throw new RemoteError('knowledge/missing', '未找到已删除的知识库。', {})
    const restored = this.save(id, { ...old, name: name ?? old.name })
    this.notify()
    return restored
  }

  /** @param owner - 引用对象。 @param id - 库标识。 @param enabled - 对话传 null 恢复继承，false 排除默认库。 */
  @Remote
  reference(owner: KnowledgeOwner, id: CollectionId, enabled: boolean | null): void {
    this.active(id)
    const key = ownerKey(owner)
    const now = Date.now()
    this.ctx.huaDb.transaction(db => {
      if (enabled === null || (!enabled && owner.kind !== 'conversation')) {
        db.run('DELETE FROM knowledge_references WHERE owner_kind=? AND owner_id=? AND library_id=?', [owner.kind, key, id])
      } else {
        db.run(`INSERT INTO knowledge_references VALUES (?,?,?,?,?,?,?)
          ON CONFLICT(owner_kind,owner_id,library_id) DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at`,
        [uuidv7(), id, owner.kind, key, Number(enabled), now, now])
      }
    })
    this.notify()
  }

  /** @param owner - 引用对象。 @returns 直接指定的引用，含对话关掉的默认库。 */
  @Remote
  references(owner: KnowledgeOwner): { libraryId: CollectionId; enabled: boolean }[] {
    return this.ctx.huaDb.read(db => db.all(`SELECT l.*,r.enabled FROM knowledge_references r
      JOIN knowledge_libraries l ON l.id=r.library_id WHERE owner_kind=? AND owner_id=? AND deleted_at IS NULL ORDER BY r.id`,
    [owner.kind, ownerKey(owner)]).map(row => ({ libraryId: library(row).id, enabled: Boolean(row.enabled) })))
  }

  /** @param session - 当前会话。 @returns 该会话继承引用的对象。 */
  parentOwner(session: KnowledgeSession): KnowledgeOwner | undefined {
    const work = session.id.match(/^writing-(.+)$/u)?.[1]
    if (work && isUuidV7(work)) return { kind: 'work', id: brandString<ProjectId>(work) }
    const canvas = this.ctx.get('canvas')
    const bound = canvas?.projectForSession?.(session.id)
    const projectId = bound ?? canvas?.workspaces?.().find(item => item.path === session.cwd)?.projectId
    return projectId ? { kind: 'workspace', id: projectId } : undefined
  }

  /** @param session - Host 当前会话。 @returns 合并默认值与对话增减后的有效知识库。 */
  effective(session: KnowledgeSession): KnowledgeLibrary[] {
    const owner = this.parentOwner(session)
    const ids = new Set(owner ? this.references(owner).map(item => item.libraryId) : [])
    for (const { libraryId, enabled } of this.references({ kind: 'conversation', id: session.id })) {
      if (enabled) ids.add(libraryId)
      else ids.delete(libraryId)
    }
    return [...ids].map(id => this.active(id))
  }

  /** @param id - 库标识。 @returns 每次都参考的资料路径。 */
  @Remote
  pinned(id: CollectionId): string[] {
    this.active(id)
    return this.ctx.huaDb.read(db => db.all('SELECT path FROM knowledge_pins WHERE library_id=? ORDER BY id', [id]).map(row => String(row.path)))
  }

  /** @param id - 库标识。 @param path - 经文件服务验证的路径。 @param enabled - 是否每次都参考。 */
  pin(id: CollectionId, path: string, enabled: boolean): void {
    this.active(id)
    const now = Date.now()
    this.ctx.huaDb.transaction(db => {
      if (enabled) db.run('INSERT INTO knowledge_pins VALUES (?,?,?,?,?) ON CONFLICT(library_id,path) DO NOTHING', [uuidv7(), id, path, now, now])
      else db.run('DELETE FROM knowledge_pins WHERE library_id=? AND path=?', [id, path])
    })
  }

  /** @param id - 库标识。 @param from - 原路径。 @param to - 移动或恢复的目标路径。 */
  movePins(id: CollectionId, from: string, to: string): void {
    this.ctx.huaDb.transaction(db => db.run(`UPDATE knowledge_pins SET path=? || substr(path,length(?)+1), updated_at=?
      WHERE library_id=? AND (path=? OR substr(path,1,length(?)+1)=? || '/')`, [to, from, Date.now(), id, from, from, from]))
  }
}
