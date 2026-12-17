import { unlinkSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { MediaObjectIdSchema } from '@hua/contracts'
import type { MediaObjectId } from '@hua/ids'
import { checkLocation, errno, original } from './files.ts'
import { lookup } from './records.ts'
import type { Store } from './store.ts'

const unowned = `NOT EXISTS (SELECT 1 FROM media_refs WHERE media_id=m.id AND deleted_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM media_runtime_refs WHERE media_id=m.id)`

// The outbox retains each delete revision until the backup consumer acknowledges it.
const eligible = `FROM media_objects m LEFT JOIN media_local_state s ON s.media_id=m.id
  WHERE ((m.status='ready' AND s.unreferenced_since<=?)
    OR (m.status='trashed' AND m.deleted_at<=? AND NOT EXISTS (
      SELECT 1 FROM cloud_outbox WHERE entity_type='media_object' AND entity_id=m.id AND rev=m.rev AND op='delete'))
    OR m.status='purging') AND ${unowned}`

interface Notifications {
  trashed(id: MediaObjectId, deletedAt: number): void
  purged(id: MediaObjectId, sha256: string): void
  failed(id?: MediaObjectId): void
}

/** Candidate reads are hints. Every transition rechecks ownership under the SQLite write lock. */
export class MediaGc {
  #cursor = ''

  constructor(private readonly store: Store, private readonly notify: Notifications) {}

  private cutoffs() {
    const now = Date.now()
    return [now - this.store.config.unreferencedRetentionMs, now - this.store.config.trashRetentionMs]
  }

  private collect(id: MediaObjectId) {
    const { database } = this.store
    const next = database.transaction(db => {
      const row = db.get(`SELECT m.status ${eligible} AND m.id=?`, [...this.cutoffs(), id])
      if (!row) return
      if (row.status === 'ready') {
        // writeSyncable manages deleted_at and rev but ignores other fields on a delete.
        db.run("UPDATE media_objects SET status='trashed' WHERE id=?", [id])
        db.writeSyncable('media_objects', { id, deleted: true })
        return db.get('SELECT deleted_at FROM media_objects WHERE id=?', [id])?.deleted_at
      }
      if (row.status === 'trashed') db.run("UPDATE media_objects SET status='purging' WHERE id=?", [id])
      return 'purging'
    })
    if (typeof next === 'number') this.notify.trashed(id, next)
    if (next === 'purging') this.finish(id)
  }

  private finish(id: MediaObjectId) {
    const { database, home } = this.store
    // A second writer may be recovering the same purge. Serialize unlink with release
    // of the digest so a late recovery cannot delete a newly imported original.
    const hash = database.transaction(db => {
      if (!db.get(`SELECT 1 FROM media_objects m WHERE id=? AND status='purging' AND ${unowned}`, [id])) return
      const object = lookup(db, id)
      if (!object) return
      const path = original(home, object)
      try {
        checkLocation(home, path)
        unlinkSync(path)
      } catch (error) {
        if (!errno(error, 'ENOENT')) throw error
      }
      db.run("UPDATE media_objects SET status='purged' WHERE id=?", [id])
      db.run("UPDATE media_local_state SET availability='missing',updated_at=? WHERE media_id=?", [Date.now(), id])
      return object.sha256
    })
    if (hash) this.notify.purged(id, hash)
  }

  /** Resume committed purges before accepting imports, including a crash just after unlink. */
  async recover() {
    const { database, config } = this.store
    let cursor = ''
    for (;;) {
      const rows = database.read(db => db.all(`SELECT id FROM media_objects
        WHERE status='purging' AND id>? ORDER BY id LIMIT ?`, [cursor, config.gcBatchSize]))
      for (const row of rows) {
        const id = MediaObjectIdSchema.parse(row.id)
        cursor = id
        try {
          this.finish(id)
        } catch {
          this.notify.failed(id)
        }
      }
      if (rows.length < config.gcBatchSize) return
      await setImmediate()
    }
  }

  async batch(interrupted = () => false) {
    const { database, config } = this.store
    // Resume after the last attempt so a persistent filesystem error cannot monopolize a batch.
    const select = (after: string) => database.read(db => db.all(
      `SELECT m.id,m.status ${eligible} AND m.id>? ORDER BY m.id LIMIT ?`, [...this.cutoffs(), after, config.gcBatchSize]))
    let rows = select(this.#cursor)
    if (!rows.length && this.#cursor) rows = select('')
    for (const row of rows) {
      await setImmediate()
      if (interrupted()) return
      const id = MediaObjectIdSchema.parse(row.id)
      this.#cursor = id
      try {
        if (row.status === 'purging') this.finish(id)
        else this.collect(id)
      } catch {
        this.notify.failed(id)
      }
    }
    if (rows.length < config.gcBatchSize) this.#cursor = ''
  }

  /** Yield to foreground media work between objects and cancel pending work on disposal. */
  start() {
    const delay = this.store.config.gcIdleMs
    let stopped = false
    const busy = () => stopped || !this.store.idle()
    const tick = async () => {
      try {
        if (!busy()) await this.batch(busy)
      } catch {
        this.notify.failed()
      } finally {
        if (!stopped) timer = schedule()
      }
    }
    const schedule = () => setTimeout(() => { void tick() }, delay).unref()
    let timer = schedule()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }
}
