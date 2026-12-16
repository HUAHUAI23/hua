import { lstatSync, renameSync } from 'node:fs'
import { mkdir, readdir, rm, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { HuaDb } from '@hua/db'
import { MediaObjectIdSchema } from '@hua/contracts'
import { lookup, byHash } from './records.ts'
import { transferFile } from './transfer.ts'
import { checkLocation, errno, original, verify } from './files.ts'
import type { MediaObjectId } from '@hua/ids'

export type Availability = 'missing' | 'available' | 'corrupt'

/** Reconcile before accepting new imports. Never infer an owner from a file name. */
export async function recover(db: HuaDb, home: string, retention: number, changed: (id: MediaObjectId, state: Availability) => void,
  orphaned?: (sha256: string) => void) {
  const temp = join(home, 'tmp', 'media-imports')
  const media = join(home, 'media')
  const cutoff = Date.now() - retention
  await mkdir(temp, { recursive: true })
  await mkdir(media, { recursive: true })
  checkLocation(home, temp)
  checkLocation(home, media)
  for (const entry of await readdir(temp, { withFileTypes: true })) {
    if (!entry.isFile() || (!/^(orphan-)?[a-f0-9-]{36}$/.test(entry.name) && !transferFile.test(entry.name))) continue
    const path = join(temp, entry.name)
    try {
      if ((await lstat(path)).ctimeMs < cutoff) await rm(path, { force: true })
    } catch (error) {
      if (!errno(error, 'ENOENT')) throw error
    }
  }
  for (const entry of await readdir(media, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/^[0-9a-f]{64}\.[a-z0-9]+$/.test(entry.name)) continue
    const path = join(entry.parentPath, entry.name)
    const hash = entry.name.slice(0, 64)
    if (db.read(session => byHash(session, hash))) continue
    try {
      // Recheck after acquiring the writer lock in case another Host just imported the file.
      const isolated = db.transaction(session => {
        if (byHash(session, hash)) return false
        const stat = lstatSync(path)
        if (!stat.isFile() || stat.ctimeMs >= cutoff) return false
        checkLocation(home, path)
        checkLocation(home, temp)
        renameSync(path, join(temp, 'orphan-' + randomUUID()))
        return true
      })
      if (isolated) orphaned?.(hash)
    } catch (error) {
      if (!errno(error, 'ENOENT')) throw error
    }
  }
  const rows = db.read(session => session.all(`SELECT id,availability FROM media_objects LEFT JOIN media_local_state
    ON id=media_id WHERE status='ready'`))
  for (const row of rows) {
    const id = MediaObjectIdSchema.parse(row.id)
    const object = db.read(session => lookup(session, id))
    if (!object) continue
    let state: Availability = 'available'
    try {
      await verify(original(home, object), object, new AbortController().signal)
    } catch (error) {
      state = errno(error, 'ENOENT') ? 'missing' : 'corrupt'
    }
    const now = Date.now()
    db.transaction(session => session.run(`INSERT INTO media_local_state(media_id,availability,last_verified_at,created_at,updated_at)
      VALUES(?,?,?,?,?) ON CONFLICT(media_id) DO UPDATE SET availability=excluded.availability,
      last_verified_at=excluded.last_verified_at,updated_at=excluded.updated_at`, [id,state,now,now,now]))
    if (state !== row.availability) changed(id, state)
  }
}
