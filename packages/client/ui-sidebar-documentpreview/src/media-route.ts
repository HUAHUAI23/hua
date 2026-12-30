/** Seekable sidebar media reads through the same Session and filesystem as document previews. */
import type { WorkspaceFiles } from '@deepseek-ai/dsh-api-workspace-files'
import type { WebResourceRoute } from '@deepseek-ai/dsh-host-webserver'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { mediaPath, mediaType } from './media.ts'

function windowOf(range: string | null, size: number) {
  if (range === null) return { start: 0, end: size - 1 }
  const match = /^bytes=(\d*)-(\d*)$/iu.exec(range)
  if (!match || !size) return
  const [, first, last] = match
  if (!first) {
    if (Number(last) > 0) return { start: Math.max(0, size - Number(last)), end: size - 1 }
    return
  }
  const start = Number(first)
  const end = last ? Math.min(size - 1, Number(last)) : size - 1
  if (start <= end) return { start, end }
}

type Reader = Pick<WorkspaceFiles, 'scopeOf' | 'stat' | 'readBytes'>

/**
 * @param files - Host file reader with the configured byte-window limit.
 * @returns A private GET/HEAD route. A replacement during playback terminates the stream.
 */
export function mediaRoute(files: Reader): WebResourceRoute {
  return {
    kind: 'exact', path: mediaPath, auth: 'required',
    async resource(request, peer) {
      if (peer?.principal.kind !== 'owner') return new Response(null, { status: 403 })
      const { searchParams } = new URL(request.url)
      const id = searchParams.get('sessionId')
      const path = searchParams.get('path')
      const type = path && mediaType(path)
      const missing = () => new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } })
      if (!id || !path || !type) return missing()
      const signal = AbortSignal.any([request.signal, peer.signal])
      try {
        const scope = await files.scopeOf(id as SessionId, signal)
        if (!scope) return missing()
        const file = await files.stat(scope, path, signal)
        if (searchParams.get('version') !== file.version) return missing()
        const size = file.bytes
        if (size === undefined || !Number.isSafeInteger(size) || size < 0) return missing()
        const headers = new Headers({
          'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'private, no-store',
          'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin',
        })
        const range = request.headers.has('if-range') ? null : request.headers.get('range')
        const window = windowOf(range, size)
        if (!window) {
          headers.set('content-range', `bytes */${size}`)
          return new Response(null, { status: 416, headers })
        }
        const { start, end } = window
        if (range !== null) headers.set('content-range', `bytes ${start}-${end}/${size}`)
        headers.set('content-length', String(end - start + 1))
        const init = { headers, status: range === null ? 200 : 206 }
        if (request.method === 'HEAD' || !size) return new Response(null, init)
        const controller = new AbortController()
        const reading = AbortSignal.any([signal, controller.signal])
        let offset = start
        return new Response(new ReadableStream({
          async pull(stream) {
            reading.throwIfAborted()
            const part = await files.readBytes(scope, path, { range: { offset } }, reading)
            reading.throwIfAborted()
            if (part.version !== file.version || part.absolutePath !== file.absolutePath || !part.data.length) {
              throw new Error('Workspace media changed during playback')
            }
            const bytes = part.data.subarray(0, end - offset + 1)
            stream.enqueue(bytes)
            offset += bytes.length
            if (offset > end) stream.close()
          },
          cancel() { controller.abort() },
        }), init)
      } catch (_error) {
        signal.throwIfAborted()
        return missing()
      }
    },
  }
}
