import type { LibrarySelection } from './library-types.ts'
import { listMedia, type ReadFailure, type MediaFilter, type MediaTasks, type OwnerResolvers } from './library.ts'
import { MediaObjectIdSchema } from '@hua/contracts'
import type { HuaDb, SqliteSession } from '@hua/db'
import { uuidv7, type MediaObjectId, type ProjectId } from '@hua/ids'
import { MediaError, objectSchema, type MediaOwnerDetails, type MediaOwnerRef, type MediaOwnerScope, type MediaObject } from './types.ts'

const projection = 'SELECT id,sha256,mime,bytes,width,height,fps,duration_ms AS durationMs,has_audio AS hasAudio,purpose,source_kind AS sourceKind,status FROM media_objects'

export function lookup(db: SqliteSession, id: MediaObjectId) {
  const row = db.get(projection + ' WHERE id=?', [id])
  return row && objectSchema.parse(row)
}

export function byHash(db: SqliteSession, hash: string) {
  const row = db.get(projection + " WHERE sha256=? AND status!='purged'", [hash])
  return row && objectSchema.parse(row)
}

export function ready(db: SqliteSession, id: MediaObjectId): MediaObject {
  const object = lookup(db, id)
  if (!object) throw new MediaError('HUA_MEDIA_NOT_FOUND')
  if (object.status !== 'ready') throw new MediaError('HUA_MEDIA_REFERENCE_CONFLICT')
  return object
}

export class References {
  protected lastActivity = Date.now()
  readonly #kinds = new Map<string, 'backup' | 'local'>()
  readonly #active = new Set<string>()
  readonly #scopes = new Map<string, OwnerResolvers>()
  constructor(readonly database: HuaDb, private readonly warn?: ReadFailure) {}

  registerOwnerScope(kind: string, resolve: MediaOwnerScope, details?: MediaOwnerDetails) {
    if (!kind.trim() || this.#scopes.has(kind)) throw new MediaError('HUA_MEDIA_REFERENCE_CONFLICT')
    const entry = { resolve, details }
    this.#scopes.set(kind, entry)
    return () => {
      if (this.#scopes.get(kind) === entry) this.#scopes.delete(kind)
    }
  }

  list(filter: MediaFilter, tasks?: MediaTasks) {
    return this.database.read(db => listMedia(db, filter, this.#scopes, tasks, this.warn))
  }

  removeFromLibrary(items: readonly LibrarySelection[]): void {
    this.database.transaction(db => {
      for (const { id, revision } of items) {
        ready(db, id)
        const row = db.get(`SELECT library_rev FROM media_local_state
          WHERE media_id=? AND availability='available' AND library_hidden=0`, [id])
        if (row?.library_rev !== revision) throw new MediaError('HUA_MEDIA_REFERENCE_CONFLICT')
        const uploads = db.all(`SELECT owner_id,role FROM media_refs
          WHERE media_id=? AND owner_kind='library_upload' AND deleted_at IS NULL`, [id])
        for (const upload of uploads) {
          this.unref(id, { kind: 'library_upload', id: String(upload.owner_id), role: String(upload.role) }, db)
        }
        db.run('UPDATE media_local_state SET library_hidden=1, updated_at=? WHERE media_id=?', [Date.now(), id])
      }
    })
  }

  tailFrameSources(frameId: MediaObjectId): readonly MediaObjectId[] {
    // Imports deduplicate by content, so several videos can share a frame with an earlier upload.
    return this.database.read(db => db.all(`SELECT DISTINCT d.media_id FROM media_derivations d
      JOIN media_objects frame ON frame.sha256=d.output_sha256
      JOIN media_objects video ON video.id=d.media_id
      WHERE frame.id=? AND frame.status='ready' AND frame.mime='image/png'
        AND d.kind='tail_frame' AND d.status='ready' AND video.status='ready' AND video.mime LIKE 'video/%'`,
    [frameId]).map(row => MediaObjectIdSchema.parse(row.media_id)))
  }

  projectAccess(projectId: ProjectId, mediaId: MediaObjectId): boolean {
    const owners = this.database.read(db => db.all(`SELECT owner_kind, owner_id, role FROM media_refs
      WHERE media_id=? AND deleted_at IS NULL UNION SELECT owner_kind, owner_id, role FROM media_runtime_refs WHERE media_id=?`,
    [mediaId, mediaId]))
    // Check every kind before resolving so a missing resolver fails regardless of row order.
    const scoped = owners.map(row => {
      // STRICT TEXT columns.
      const resolve = this.#scopes.get(String(row.owner_kind))?.resolve
      if (!resolve) throw new MediaError('HUA_MEDIA_OWNER_SCOPE_MISSING')
      return { resolve, id: String(row.owner_id), role: String(row.role) }
    })
    return scoped.some(({ resolve, id, role }) => resolve(id, role) === projectId)
  }

  registerOwnerKind(kind: string, persistence: 'backup' | 'local') {
    const previous = this.#kinds.get(kind)
    if (!kind.trim() || this.#active.has(kind) || (previous && previous !== persistence)) {
      throw new MediaError('HUA_MEDIA_REFERENCE_CONFLICT')
    }
    this.#active.add(kind)
    this.#kinds.set(kind, persistence)
    let disposed = false
    return () => {
      if (!disposed) this.#active.delete(kind)
      disposed = true
    }
  }

  ref(id: MediaObjectId, owner: MediaOwnerRef, session?: SqliteSession): void {
    this.write(id, owner, true, session)
  }

  unref(id: MediaObjectId, owner: MediaOwnerRef, session?: SqliteSession): void {
    this.write(id, owner, false, session)
  }

  private write(id: MediaObjectId, owner: MediaOwnerRef, add: boolean, session?: SqliteSession): void {
    if (!session) {
      this.database.transaction(db => { this.write(id, owner, add, db) })
      return
    }
    this.lastActivity = Date.now()
    if (!this.#active.has(owner.kind) || !owner.id.trim() || !owner.role.trim()) throw new MediaError('HUA_MEDIA_REFERENCE_CONFLICT')
    writeReference(session, id, owner, add, this.#kinds.get(owner.kind) === 'backup')
  }
}

/** 迁移和运行时写入共用同一个引用与回收状态更新。 */
function writeReference(session: SqliteSession, id: MediaObjectId, owner: MediaOwnerRef, add: boolean, backup: boolean): void {
  ready(session, id)
  const key = [id, owner.kind, owner.id, owner.role]
  const where = 'media_id=? AND owner_kind=? AND owner_id=? AND role=?'
  const now = Date.now()
  if (backup) {
    const prior = session.get('SELECT id,deleted_at FROM media_refs WHERE ' + where, key)
    if (add === (prior?.deleted_at === null)) return
    const refId = typeof prior?.id === 'string' ? prior.id : uuidv7()
    session.writeSyncable('media_refs', add
      ? { id: refId, media_id: id, owner_kind: owner.kind, owner_id: owner.id, role: owner.role }
      : { id: refId, deleted: true })
  } else if (add) {
    session.run('INSERT INTO media_runtime_refs(id,media_id,owner_kind,owner_id,role,created_at,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING', [uuidv7(), ...key, now, now])
  } else {
    session.run('DELETE FROM media_runtime_refs WHERE ' + where, key)
  }
  session.run(`UPDATE media_local_state SET updated_at=?,unreferenced_since=CASE WHEN
    EXISTS(SELECT 1 FROM media_refs WHERE media_id=? AND deleted_at IS NULL)
    OR EXISTS(SELECT 1 FROM media_runtime_refs WHERE media_id=?) THEN NULL
    ELSE coalesce(unreferenced_since,?) END WHERE media_id=?`, [now,id,id,now,id])
}

/**
 * 在插件启动前接管旧引用。调用方须已登记 media_refs 备份表。
 * @param session - 当前迁移事务。
 * @param id - 已就绪的媒体对象。
 * @param owner - 需要持久化的所有者。
 */
export function migrateMediaReference(session: SqliteSession, id: MediaObjectId, owner: MediaOwnerRef): void {
  writeReference(session, id, owner, true, true)
}
