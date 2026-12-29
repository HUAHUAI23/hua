import { createHash } from 'node:crypto'
import { closeSync, openSync, readSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { MediaObjectIdSchema } from '@hua/contracts'
import type { HuaDb } from '@hua/db'
import type { MediaObjectId } from '@hua/ids'
import { checkLocation, errno, original, verify } from './files.ts'
import { lookup } from './records.ts'
import type { MediaObject } from './types.ts'

export type Availability = 'missing' | 'available' | 'corrupt'

/** A synchronous metadata or path lookup may run inside the caller's SQLite transaction. */
function digest(path: string) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(64 * 1024)
  const fd = openSync(path, 'r')
  try {
    for (;;) {
      const size = readSync(fd, buffer)
      if (!size) return hash.digest('hex')
      hash.update(buffer.subarray(0, size))
    }
  } finally {
    closeSync(fd)
  }
}

/** The cursor covers completed pages. Keep only results requested ahead of the scan. */
export class OriginalChecks {
  private cursor: string | undefined = ''
  private readonly ahead = new Map<MediaObjectId, Availability | 'recorded'>()
  private readonly running = new Map<MediaObjectId, Promise<void>>()
  private readonly stop = new AbortController()

  constructor(private readonly db: HuaDb, private readonly home: string,
    private readonly changed: (id: MediaObjectId, state: Availability) => void) {}

  /** Import already verified the published bytes. Discard any older observation still in flight. */
  published(id: MediaObjectId) {
    if (this.cursor !== undefined && id > this.cursor) this.ahead.set(id, 'recorded')
  }

  private pending(id: MediaObjectId) {
    return this.cursor !== undefined && id > this.cursor && this.ahead.get(id) !== 'recorded'
  }

  /** Store.get already checked the file type, location and size. Persist on the sweep, outside any caller transaction. */
  inspect(object: MediaObject): Availability | undefined {
    const { id } = object
    if (!this.pending(id)) return
    const known = this.ahead.get(id)
    if (known && known !== 'recorded') return known
    const state = digest(original(this.home, object)) === object.sha256 ? 'available' : 'corrupt'
    this.ahead.set(id, state)
    return state
  }

  /** Foreground streams and derivatives join only the check for their own immutable original. */
  check(id: MediaObjectId) {
    if (!this.pending(id)) return
    let work = this.running.get(id)
    if (!work) {
      work = this.verifyOne(id).finally(() => { this.running.delete(id) })
      this.running.set(id, work)
    }
    return work
  }

  private async verifyOne(id: MediaObjectId) {
    const object = this.db.read(tx => lookup(tx, id))
    if (object?.status !== 'ready') return
    const signal = this.stop.signal
    let state = this.ahead.get(id)
    if (!state) {
      const path = original(this.home, object)
      try {
        checkLocation(this.home, path)
        await verify(path, object, signal)
        state = 'available'
      } catch (error) {
        state = errno(error, 'ENOENT') ? 'missing' : 'corrupt'
      }
    }
    if (signal.aborted || !this.pending(id) || state === 'recorded') return
    const now = Date.now()
    const changed = this.db.transaction(tx => {
      const row = tx.get(`SELECT availability FROM media_objects LEFT JOIN media_local_state ON id=media_id
        WHERE id=? AND status='ready'`, [id])
      if (!row || row.availability === 'quarantined') return false
      tx.run(`INSERT INTO media_local_state(media_id,availability,last_verified_at,created_at,updated_at)
        VALUES(?,?,?,?,?) ON CONFLICT(media_id) DO UPDATE SET availability=excluded.availability,
        last_verified_at=excluded.last_verified_at,updated_at=excluded.updated_at`, [id,state,now,now,now])
      return state !== row.availability
    })
    this.published(id)
    if (changed) this.changed(id, state)
  }

  async scan(batchSize: number) {
    while (this.cursor !== undefined) {
      this.stop.signal.throwIfAborted()
      const after = this.cursor
      const rows = this.db.read(tx => tx.all(`SELECT id FROM media_objects
        WHERE status='ready' AND id>? ORDER BY id LIMIT ?`, [after, batchSize]))
      for (const row of rows) {
        if (this.stop.signal.aborted) return
        const id = MediaObjectIdSchema.parse(row.id)
        await this.check(id)
        this.cursor = id
        this.ahead.delete(id)
      }
      if (rows.length < batchSize) {
        this.cursor = undefined
        this.ahead.clear()
        return
      }
      await setImmediate()
    }
  }

  async dispose() {
    this.stop.abort()
    await Promise.allSettled(this.running.values())
  }
}
