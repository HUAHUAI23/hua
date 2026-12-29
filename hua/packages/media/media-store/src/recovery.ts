import { lstatSync, renameSync } from 'node:fs'
import { mkdir, opendir, rm, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { HuaDb } from '@hua/db'
import { setImmediate } from 'node:timers/promises'
import { byHash } from './records.ts'
import { transferFile } from './transfer.ts'
import { checkLocation, errno } from './files.ts'
import type { OriginalChecks } from './checks.ts'

/** Reject indirect directories before accepting imports. */
export async function prepare(home: string) {
  await Promise.all(['media', 'tmp/media-imports'].map(async name => {
    const path = join(home, name)
    await mkdir(path, { recursive: true })
    checkLocation(home, path)
  }))
}

/** Use the cutoff captured before opening the store so cleanup cannot take a live import. */
export async function recover(db: HuaDb, home: string, cutoff: number, checks: OriginalChecks,
  batchSize: number, signal: AbortSignal, orphaned?: (sha256: string) => void) {
  await checks.scan(batchSize)
  signal.throwIfAborted()
  const temp = join(home, 'tmp', 'media-imports')
  const media = join(home, 'media')
  checkLocation(home, temp)
  checkLocation(home, media)
  let visited = 0
  for await (const entry of await opendir(temp)) {
    if (++visited % batchSize === 0) await setImmediate()
    if (signal.aborted) return
    if (!entry.isFile() || (!/^(orphan-)?[a-f0-9-]{36}$/.test(entry.name) && !transferFile.test(entry.name))) continue
    const path = join(temp, entry.name)
    try {
      if ((await lstat(path)).ctimeMs < cutoff) await rm(path, { force: true })
    } catch (error) {
      if (!errno(error, 'ENOENT')) throw error
    }
  }
  for await (const entry of await opendir(media, { recursive: true })) {
    if (++visited % batchSize === 0) await setImmediate()
    if (signal.aborted) return
    if (!entry.isFile() || !/^[0-9a-f]{64}\.[a-z0-9]+$/.test(entry.name)) continue
    const path = join(entry.parentPath, entry.name)
    const hash = entry.name.slice(0, 64)
    if (db.read(session => session.get("SELECT 1 FROM media_objects WHERE sha256=? AND status!='purged'", [hash]))) continue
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
}
