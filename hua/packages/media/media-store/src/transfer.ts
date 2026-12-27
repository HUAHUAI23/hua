import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, link, lstat, mkdir, open, readFile, readdir, rename, rm, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { download, httpDate, strongTag, type DownloadConfig } from './download.ts'
import { byteStream, checkLocation, errno, verify } from './files.ts'
import { MediaError } from './types.ts'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const checkpoint = z.object({
  target: digest, validator: z.string().refine(value => strongTag(value) || httpDate(value)),
  mime: z.string().optional(), offset: z.int().positive(), sha256: digest, total: z.int().positive().optional(),
})
type Checkpoint = z.output<typeof checkpoint>
export const transferFile = /^[a-f0-9]{64}-[a-f0-9-]{36}\.(part|json|new)$/

async function discard(base: string) {
  await rm(base + '.json', { force: true })
  await rm(base + '.part', { force: true })
}

async function readCheckpoint(base: string, limit: number, retention: number) {
  const info = await lstat(base + '.json')
  if (!info.isFile() || info.size > 32768 || info.mtimeMs < Date.now() - retention) return
  const result = checkpoint.safeParse(JSON.parse(await readFile(base + '.json', 'utf8')))
  if (!result.success) return
  const saved = result.data
  const stat = await lstat(base + '.part')
  if (!stat.isFile() || saved.offset > stat.size || stat.size > limit
    || (saved.total !== undefined && (saved.total > limit || saved.offset >= saved.total))) return
  return saved
}

/** Each writer owns a fresh file. A restart can copy only the bytes covered by the last durable digest. */
async function restore(folder: string, key: string, path: string, limit: number, retention: number, signal: AbortSignal) {
  for (const name of await readdir(folder)) {
    if (!name.startsWith(key) || !name.endsWith('.json') || !transferFile.test(name)) continue
    const base = join(folder, name.slice(0, -5))
    try {
      const saved = await readCheckpoint(base, limit, retention)
      if (saved) {
        await copyFile(base + '.part', path, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
        await truncate(path, saved.offset)
        const hash = createHash('sha256')
        for await (const chunk of byteStream(createReadStream(path, { signal }))) hash.update(chunk)
        signal.throwIfAborted()
        if (hash.copy().digest('hex') === saved.sha256) return { base, saved, hash }
        await rm(path)
      }
    } catch (error) {
      if (!errno(error, 'ENOENT') && !(error instanceof SyntaxError)) throw error
    }
    await discard(base)
  }
}

async function persist(base: string, state: Checkpoint) {
  const temp = base + '.new'
  try {
    await writeFile(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600, flush: true })
    await rename(temp, base + '.json')
  } finally {
    await rm(temp, { force: true })
  }
}

/** A failed read keeps the verified prefix. Storage failures and rejected responses never publish bytes. */
export async function transfer<T>(home: string, url: string, headers: Readonly<Record<string, string>> | undefined,
  config: DownloadConfig, signal: AbortSignal, consume: (path: string, sha256: string, bytes: number, hint?: string) => Promise<T>) {
  const folder = join(home, 'tmp', 'media-imports')
  await mkdir(folder, { recursive: true })
  checkLocation(home, folder)
  const key = createHash('sha256').update(JSON.stringify([url, headers ?? {}])).digest('hex')
  const limit = Math.min(config.maxImportBytes, config.remoteFetchMaxBytes)
  const base = join(folder, key + '-' + randomUUID())
  const path = join(folder, randomUUID())
  const progress = { saved: 0, interrupted: false }
  try {
    const prior = await restore(folder, key, path, limit, config.tempFileRetentionMs, signal)
    const { response, partial, target, total, validator } = await download(url, headers, config, signal, prior?.saved)
    const reader = byteStream(response).getReader()
    const cancel = () => { response.destroy() }
    signal.addEventListener('abort', cancel, { once: true })
    let offset = partial && prior ? prior.saved.offset : 0
    const hash = partial && prior ? prior.hash : createHash('sha256')
    const mime = response.headers['content-type']?.split(';')[0]?.trim().toLowerCase() ?? (partial ? prior?.saved.mime : undefined)
    try {
      if (prior && !partial) await rm(path)
      const file = await open(path, partial ? 'a' : 'wx', 0o600)
      const save = async () => {
        if (!validator || !offset || offset === total || progress.saved === offset) return
        await file.sync()
        // The checkpoint link may be removed by another importer without unlinking our open staging path.
        if (!progress.saved) await link(path, base + '.part')
        await persist(base, { target, validator, total, offset, mime, sha256: hash.copy().digest('hex') })
        // Keep the old prefix through network errors, then retire it once the replacement is durable.
        if (!progress.saved && partial && prior) await discard(prior.base)
        progress.saved = offset
      }
      try {
        if (prior && !partial) await discard(prior.base)
        for (;;) {
          let chunk
          try {
            signal.throwIfAborted()
            chunk = await reader.read()
            signal.throwIfAborted()
            if (chunk.done && total !== undefined && offset !== total) throw new MediaError('HUA_MEDIA_REMOTE_FETCH_FAILED')
          } catch {
            await save()
            progress.interrupted = true
            throw new MediaError('HUA_MEDIA_REMOTE_FETCH_FAILED')
          }
          if (chunk.done) break
          const next = offset + chunk.value.byteLength
          if (next > limit) throw new MediaError('HUA_MEDIA_TOO_LARGE')
          if (total !== undefined && next > total) throw new MediaError('HUA_MEDIA_REMOTE_FETCH_FAILED')
          await file.writeFile(chunk.value)
          hash.update(chunk.value)
          offset = next
          if (!progress.saved || offset - progress.saved >= config.remoteCheckpointBytes) await save()
        }
        await file.sync()
        if (!progress.saved && partial && prior) await discard(prior.base)
      } finally {
        await file.close()
      }
    } finally {
      signal.removeEventListener('abort', cancel)
      cancel()
      reader.releaseLock()
    }
    const sha256 = hash.digest('hex')
    await verify(path, { bytes: offset, sha256 }, signal)
    return await consume(path, sha256, offset, mime)
  } finally {
    await rm(path, { force: true })
    if (!progress.interrupted || !progress.saved) await discard(base)
  }
}
