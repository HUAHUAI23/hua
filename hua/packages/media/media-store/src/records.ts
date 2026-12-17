import type { HuaDb, SqliteSession } from '@hua/db'
import { uuidv7, type MediaObjectId } from '@hua/ids'
import { MediaError, objectSchema, type MediaOwnerRef, type MediaObject } from './types.ts'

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
  constructor(readonly database: HuaDb) {}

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
    ready(session, id)
    const key = [id, owner.kind, owner.id, owner.role]
    const where = 'media_id=? AND owner_kind=? AND owner_id=? AND role=?'
    const now = Date.now()
    if (this.#kinds.get(owner.kind) === 'backup') {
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
}
