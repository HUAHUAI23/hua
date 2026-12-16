import { isLoopbackHost, type WebResourceRoute } from '@deepseek-ai/dsh-host-webserver'
import { MediaObjectIdSchema } from '@hua/contracts'
import type { MediaDerive } from './derive.ts'
import { MediaError, THUMB_REV, type ByteRange, type MediaStore } from './types.ts'

const prefix = '/hua/media'
const missing = () => new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } })

function parseRange(value: string, size: number): ByteRange | undefined {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value)
  if (!match || !size) return
  const [, left, right] = match
  if (!left) {
    const suffix = Number(right)
    if (suffix > 0) return { start: Math.max(0, size - suffix), end: size - 1 }
    return
  }
  const start = Number(left)
  const end = right ? Math.min(Number(right), size - 1) : size - 1
  if (start <= end) return { start, end }
}

function matches(value: string | null, etag: string) {
  return value === '*' || value?.split(',').some(tag => tag.trim().replace(/^W\//, '') === etag)
}

/** The URL selects an immutable ID and a known recipe. No path component reaches the filesystem. */
async function serve(request: Request, store: MediaStore, derivatives: MediaDerive) {
  const url = new URL(request.url)
  if (!url.pathname.startsWith(prefix + '/')) return missing()
  const parsed = MediaObjectIdSchema.safeParse(url.pathname.slice(prefix.length + 1))
  if (!parsed.success) return missing()
  const id = parsed.data
  const query = url.searchParams
  const thumb = query.get('v') === 'thumb'
  const rev = query.get('rev')
  if (query.size && !thumb) return missing()
  if (rev !== null && rev !== THUMB_REV) return missing()
  if (thumb && query.size !== (rev === null ? 1 : 2)) return missing()
  const object = store.get(id)
  if (!object) return missing()
  const image = thumb ? await derivatives.derive(id, { kind: 'thumb' }, request.signal) : undefined
  const size = image?.bytes.length ?? object.bytes
  const etag = '"sha256-' + object.sha256 + (thumb ? '-thumb-v' + THUMB_REV : '') + '"'
  const headers = new Headers({
    'accept-ranges': 'bytes',
    'content-type': image ? 'image/webp' : object.mime,
    'x-content-type-options': 'nosniff',
    'cache-control': thumb && rev === null ? 'private, no-cache' : 'private, max-age=31536000, immutable',
    etag,
  })
  if (matches(request.headers.get('if-none-match'), etag)) return new Response(null, { status: 304, headers })

  const value = request.headers.get('range')
  const validator = request.headers.get('if-range')
  let range: ByteRange | undefined
  if (value !== null && (validator === null || validator === etag)) {
    range = parseRange(value, size)
    if (!range) {
      headers.set('content-range', `bytes */${size}`)
      headers.set('content-length', '0')
      return new Response(null, { status: 416, headers })
    }
    headers.set('content-range', `bytes ${range.start}-${range.end}/${size}`)
  }
  headers.set('content-length', String(range ? range.end - range.start + 1 : size))
  const init = { status: range ? 206 : 200, headers }
  if (request.method === 'HEAD' || !size) return new Response(null, init)
  if (image) {
    const bytes = range ? image.bytes.subarray(range.start, range.end + 1) : image.bytes
    return new Response(new Uint8Array(bytes), init)
  }
  const { stream } = await store.open(id, range, request.signal)
  // Node Fetch accepts node:stream/web streams directly. DOM types differ on BYOB readers.
  return new Response(stream as BodyInit, init)
}

/** Host admission checks trusted sources and credentials before dispatching GET or HEAD. */
export function mediaRoute(host: string, store: MediaStore, derivatives: MediaDerive): WebResourceRoute {
  return {
    kind: 'prefix', path: prefix,
    auth: isLoopbackHost(host) ? 'required' : 'deny',
    async resource(request) {
      try {
        return await serve(request, store, derivatives)
      } catch (error) {
        if (!(error instanceof MediaError)) throw error
        if (error.code === 'HUA_MEDIA_DERIVE_FAILED') return new Response(null, { status: 500 })
        return missing()
      }
    },
  }
}
