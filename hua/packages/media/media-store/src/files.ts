import { ReadableStream } from 'node:stream/web'
import { createHash, randomUUID } from 'node:crypto'
import type { Readable } from 'node:stream'
import { createReadStream, realpathSync } from 'node:fs'
import { link, lstat, mkdir, open, rm } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { extensions, MediaError, type MediaObject } from './types.ts'

export function byteStream(source: Readable): ReadableStream<Uint8Array> {
  const chunks: AsyncIterator<unknown> = source[Symbol.asyncIterator]()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await chunks.next()
        if (chunk.done) controller.close()
        else if (chunk.value instanceof Uint8Array) controller.enqueue(chunk.value)
        else throw new MediaError('HUA_MEDIA_UNAVAILABLE')
      } catch {
        source.destroy()
        controller.error(new MediaError('HUA_MEDIA_UNAVAILABLE'))
      }
    },
    cancel() { source.destroy() },
  })
}

export type Identity = Pick<MediaObject, 'sha256' | 'mime' | 'bytes'>

export function original(home: string, { sha256, mime }: Identity) {
  return join(home, 'media', sha256.slice(0, 2), sha256.slice(2, 4), sha256 + '.' + extensions[mime])
}

/** Only the configured home may resolve through a symlink, never a media shard or file. */
export function checkLocation(home: string, path: string) {
  if (relative(realpathSync.native(home), realpathSync.native(path)) !== relative(home, path)) {
    throw new MediaError('HUA_MEDIA_UNAVAILABLE')
  }
}

export function errno(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code
}

/** Await each write before reading the next chunk, including cancellation of a blocked read. */
export async function stage<T>(home: string, stream: ReadableStream<Uint8Array>, limit: number, signal: AbortSignal,
  consume: (path: string, sha256: string, bytes: number) => Promise<T>): Promise<T> {
  const folder = join(home, 'tmp', 'media-imports')
  const path = join(folder, randomUUID())
  const reader = stream.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  let created = false
  try {
    signal.throwIfAborted()
    await mkdir(folder, { recursive: true })
    const handle = await open(path, 'wx', 0o600)
    created = true
    const hash = createHash('sha256')
    let bytes = 0
    try {
      while (true) {
        signal.throwIfAborted()
        const chunk = await reader.read()
        signal.throwIfAborted()
        if (chunk.done) break
        bytes += chunk.value.byteLength
        if (bytes > limit) throw new MediaError('HUA_MEDIA_TOO_LARGE')
        hash.update(chunk.value)
        await handle.writeFile(chunk.value, { signal })
      }
      await handle.sync()
    } finally {
      await handle.close()
    }
    return await consume(path, hash.digest('hex'), bytes)
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
    if (created) await rm(path, { force: true })
  }
}

export async function verify(path: string, expected: Pick<Identity, 'bytes' | 'sha256'>, signal: AbortSignal) {
  const stat = await lstat(path)
  if (!stat.isFile() || stat.size !== expected.bytes) throw new MediaError('HUA_MEDIA_UNAVAILABLE')
  const hash = createHash('sha256')
  for await (const chunk of byteStream(createReadStream(path, { signal }))) hash.update(chunk)
  if (hash.digest('hex') !== expected.sha256) throw new MediaError('HUA_MEDIA_UNAVAILABLE')
}

/** Both paths live on the same volume. A hard link cannot overwrite another publisher. */
export async function publish(path: string, target: string, identity: Identity, signal: AbortSignal) {
  await mkdir(dirname(target), { recursive: true })
  signal.throwIfAborted()
  try {
    await link(path, target)
  } catch (error) {
    if (!errno(error, 'EEXIST')) throw error
    await verify(target, identity, signal)
  }
}
