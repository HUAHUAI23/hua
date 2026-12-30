/** 本地知识库的元数据、引用与每次都参考的资料路径。 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-working-directory'
import { ScriptIdSchema } from '@hua/contracts'
import type { SqliteRow } from '@hua/db'
import { isWritingSession } from '@hua/documents/types'
import { isUuidV7, uuidv7 } from '@hua/ids'
import type { CollectionId, KnowledgeHandoffId, KnowledgeLibrary, KnowledgeOwner, KnowledgeSession, LibraryInput } from './types.ts'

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

  /**
   * 整批追加工作区引用或撤销本次新增项。已有引用与删除后重新建立的引用保持不变。
   * @param owner - 只允许制作工作区。
   * @param handoffId - 客户端为本次交接生成的唯一标识，撤销时沿用。
   * @param libraries - 要带入的库。
   * @param action - 追加或在交接未完成时撤销。
   * @returns 本次实际写入或删除的库标识。任一写入失败时整批回滚。
   */
  @Remote
  handoffReferences(owner: KnowledgeOwner, handoffId: KnowledgeHandoffId, libraries: readonly CollectionId[], action: 'add' | 'undo'): CollectionId[] {
    if (owner.kind !== 'workspace' || !isUuidV7(handoffId) || !['add', 'undo'].includes(action)) invalid()
    const projectId = ownerKey(owner)
    const now = Date.now()
    const changed = this.ctx.huaDb.transaction(db => {
      const result: CollectionId[] = []
      for (const id of new Set(libraries)) {
        if (!isUuidV7(id)) invalid()
        const key = handoffId + ':' + id
        if (action === 'undo') {
          const removed = db.run(`DELETE FROM knowledge_references
            WHERE id=? AND owner_kind='workspace' AND owner_id=? AND library_id=?`, [key, projectId, id])
          if (removed.changes) result.push(id)
          continue
        }
        if (!db.get('SELECT 1 FROM knowledge_libraries WHERE id=? AND deleted_at IS NULL', [id])) {
          throw new RemoteError('knowledge/missing', '知识库不存在或已删除。', {})
        }
        const added = db.run(`INSERT INTO knowledge_references VALUES (?,?,'workspace',?,1,?,?)
          ON CONFLICT(owner_kind,owner_id,library_id) DO NOTHING`, [key, id, projectId, now, now])
        if (added.changes) result.push(id)
      }
      return result
    })
    if (changed.length) this.notify()
    return changed
  }

  /** @param owner - 引用对象。 @returns 直接指定的引用，含对话关掉的默认库。 */
  @Remote
  references(owner: KnowledgeOwner): { libraryId: CollectionId; enabled: boolean }[] {
    return this.ctx.huaDb.read(db => db.all(`SELECT l.*,r.enabled FROM knowledge_references r
      JOIN knowledge_libraries l ON l.id=r.library_id WHERE owner_kind=? AND owner_id=? AND deleted_at IS NULL ORDER BY r.id`,
    [owner.kind, ownerKey(owner)]).map(row => ({ libraryId: library(row).id, enabled: Boolean(row.enabled) })))
  }

  private origin(session: KnowledgeSession): KnowledgeSession | undefined {
    const agents = this.ctx.get('agents')
    let active = agents?.get(session.id)?.session
    let header = active?.header ?? session
    const visited = new Set([header.id])
    while (header.parentSession !== undefined) {
      if (visited.has(header.parentSession)) return
      active = agents?.get(header.parentSession)?.session
      if (!active) return
      header = active.header
      visited.add(header.id)
    }
    if (header.origin === 'subagent') return
    const working = this.ctx.get('workingDirectory')
    if (!active || !working) return header
    return working.environment(active) ? { id: header.id } : { id: header.id, cwd: working.get(active) }
  }

  private defaults(session: KnowledgeSession): KnowledgeOwner | undefined {
    if (isWritingSession(session.id)) return { kind: 'work', id: ScriptIdSchema.parse(session.id.slice('writing-'.length)) }
    const canvas = this.ctx.get('canvas')
    const bound = canvas?.projectForSession?.(session.id)
    const projectId = bound ?? (session.cwd && canvas?.workspaces?.().find(item => item.path === session.cwd)?.projectId)
    return projectId ? { kind: 'workspace', id: projectId } : undefined
  }

  /** @param session - 当前会话。 @returns 发起对话继承引用的工作区或作品。 */
  parentOwner(session: KnowledgeSession): KnowledgeOwner | undefined {
    const root = this.origin(session)
    return root && this.defaults(root)
  }

  /** @param session - Host 当前会话。 @returns 发起对话的有效库，父会话缺失或成环时为空。 */
  effective(session: KnowledgeSession): KnowledgeLibrary[] {
    const root = this.origin(session)
    if (!root) return []
    const owner = this.defaults(root)
    const ids = new Set(owner ? this.references(owner).map(item => item.libraryId) : [])
    for (const { libraryId, enabled } of this.references({ kind: 'conversation', id: root.id })) {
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
    const subtree = "library_id=? AND (path=? OR substr(path,1,length(?)+1)=? || '/')"
    this.ctx.huaDb.transaction(db => {
      // 文件服务已确认目标未被占用，目标及其子目录只可能留有外部删除前的记录。
      db.run(`DELETE FROM knowledge_pins WHERE ${subtree}`, [id, to, to, to])
      db.run(`UPDATE knowledge_pins SET path=? || substr(path,length(?)+1), updated_at=? WHERE ${subtree}`,
        [to, from, Date.now(), id, from, from, from])
    })
  }
}
