import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { processImage } from '@hua/media-derive'
import { checkLocation, errno } from './files.ts'
import type { Store } from './store.ts'
import { MediaError, type MediaObject, THUMB_REV } from './types.ts'

const edge = 512
const quality = 80
const digest = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')
export const paramsHash = digest(JSON.stringify({ edge, quality, fit: 'inside', version: THUMB_REV }))

/** The thumbnail is bounded. Original files always use Store.open for HTTP reads. */
export interface Thumbnail {
  bytes: Buffer
  sha256: string
  width: number
  height: number
}

async function inspect(store: Store, bytes: Buffer, sha256: string, signal: AbortSignal): Promise<Thumbnail> {
  const info = await processImage(store.imageRuntime, bytes, 'metadata', signal)
  const { format, width, height } = info
  if (format !== 'webp' || width < 1 || height < 1 || Math.max(width, height) > edge) {
    throw new MediaError('HUA_MEDIA_DERIVE_FAILED')
  }
  return { bytes, sha256, width, height }
}

function directory(store: Store, object: MediaObject) {
  return join(store.home, 'media-derived', object.sha256)
}

const filename = 'thumb-' + paramsHash + '.webp'

/** Validate the exact bytes returned to the caller, including after a cache replacement. */
export async function cached(store: Store, object: MediaObject, hash: string, signal: AbortSignal) {
  const path = join(directory(store, object), filename)
  try {
    checkLocation(store.home, path)
    const stat = await lstat(path)
    if (!stat.isFile() || stat.size > edge * edge * 4 + 65536) return
    const data = await readFile(path, { signal })
    if (digest(data) === hash) return await inspect(store, data, hash, signal)
  } catch (error) {
    if (!errno(error, 'ENOENT')) throw error
  }
}

export async function generate(store: Store, object: MediaObject, signal: AbortSignal) {
  const path = store.pathFor(object.id)
  let input: string | Uint8Array = path
  if (object.mime.startsWith('video/')) {
    if (!store.ffmpeg?.thumbnail) throw new MediaError('HUA_MEDIA_UNAVAILABLE')
    input = await store.ffmpeg.thumbnail(path, signal)
  } else if (!object.mime.startsWith('image/')) {
    throw new MediaError('HUA_MEDIA_UNSUPPORTED_TYPE')
  }
  signal.throwIfAborted()
  const bytes = await processImage(store.imageRuntime, input, { edge, quality, seconds: Math.ceil(store.config.deriveTimeoutMs / 1000) }, signal)
  const result = await inspect(store, bytes, digest(bytes), signal)
  signal.throwIfAborted()
  const folder = directory(store, object)
  await mkdir(folder, { recursive: true })
  checkLocation(store.home, folder)
  const temp = join(folder, randomUUID() + '.tmp')
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600, signal })
    signal.throwIfAborted()
    await rename(temp, join(folder, filename))
  } finally {
    await rm(temp, { force: true })
  }
  return result
}
