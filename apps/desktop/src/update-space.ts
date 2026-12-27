/** Free space for the pending installer, directory replacement and local database backup. */
import { dirname, join } from 'node:path'
import type { promises as fs } from 'node:fs'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { AppUpdater } from 'electron-updater'

const reserve = 512 * 1024 * 1024

/** Additional bytes required on the volume being checked. */
export class UpdateSpaceError extends HarnessError {
  constructor(readonly missingBytes: number) {
    super('Insufficient space for update', 'HUA_UPDATE_SPACE')
  }
}

type Files = Pick<typeof fs, 'lstat' | 'readdir' | 'statfs' | 'mkdir' | 'stat'>

async function requireSpace(files: Files, directory: string, bytes: number): Promise<void> {
  const { bavail, bsize } = await files.statfs(directory)
  const missing = bytes + reserve - bavail * bsize
  if (missing > 0) throw new UpdateSpaceError(missing)
}

async function directoryBytes(files: Files, directory: string): Promise<number> {
  let bytes = 0
  for (const entry of await files.readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) bytes += await directoryBytes(files, path)
    else if (entry.isFile()) bytes += (await files.lstat(path)).size
  }
  return bytes
}

/**
 * @param files - Native filesystem so app.asar counts as one file.
 * @param installation - Directory containing the running executable.
 * @param home - Local data directory, possibly on another volume.
 * @returns After checking both allocations, combined when they share a volume.
 */
export async function checkInstallSpace(files: Files, installation: string, home: string): Promise<void> {
  const installed = await directoryBytes(files, installation)
  const database = await files.stat(join(home, 'hua.db')).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  })
  if (database && database.dev !== (await files.stat(installation)).dev) {
    await requireSpace(files, home, database.size)
    await requireSpace(files, installation, installed)
  } else {
    await requireSpace(files, installation, installed + (database?.size ?? 0))
  }
}

/**
 * @param updater - Pinned NSIS updater owning the cache location.
 * @param home - Resolved Hua data directory.
 * @returns Preflight for a signed download length or the confirmed installation.
 */
export function updateSpaceCheck(updater: AppUpdater, home: string) {
  return async (operation: 'install' | number): Promise<void> => {
    const { promises: files } = (await import('original-fs')).default
    if (operation === 'install') return checkInstallSpace(files, dirname(process.execPath), home)
    // The pinned library resolves its configured cache directory only through this private helper.
    const owner = updater as object as { getOrCreateDownloadHelper(): Promise<{ cacheDirForPendingUpdate: string }> }
    const { cacheDirForPendingUpdate } = await owner.getOrCreateDownloadHelper()
    await files.mkdir(cacheDirForPendingUpdate, { recursive: true })
    await requireSpace(files, cacheDirForPendingUpdate, operation)
  }
}
