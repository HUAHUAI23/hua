import { isLoopbackHost, type WebResourceRoute } from '@deepseek-ai/dsh-host-webserver'
import { MediaObjectIdSchema } from '@hua/contracts'
import { VIDEO_REV } from '@hua/media-derive'
import type { Derivatives, MediaDerive } from './derive.ts'
import { MediaError, THUMB_REV, type ByteRange, type MediaVariant } from './types.ts'

import type { Store } from './store.ts'

type RouteDerivatives = MediaDerive & Partial<Pick<Derivatives, 'audioPeaks'>>
type RouteStore = Pick<Store, 'checks' | 'get' | 'open'>
const prefix = '/hua/media'
/** Derivatives addressable through `v`, with the recipe revision that `rev` may pin. */
const variants = new Map<string | null, { kind: Exclude<MediaVariant, 'original'>; rev: string; mime: string }>([
  ['thumb', { kind: 'thumb', rev: THUMB_REV, mime: 'image/webp' }],
  ['poster', { kind: 'poster', rev: VIDEO_REV, mime: 'image/png' }],
  ['tail_frame', { kind: 'tail_frame', rev: VIDEO_REV, mime: 'image/png' }],
])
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
async function serve(request: Request, store: RouteStore, derivatives: RouteDerivatives) {
  const url = new URL(request.url)
  if (!url.pathname.startsWith(prefix + '/')) return missing()
  const parsed = MediaObjectIdSchema.safeParse(url.pathname.slice(prefix.length + 1))
  if (!parsed.success) return missing()
  const id = parsed.data
  const query = url.searchParams
  const variant = variants.get(query.get('v'))
  const rev = query.get('rev')
  const peaks = query.size === 1 && query.get('v') === 'waveform'
  if (query.size && !variant && !peaks) return missing()
  if (variant && ((rev !== null && rev !== variant.rev) || query.size !== (rev === null ? 1 : 2))) return missing()
  await store.checks?.check(id)
  const object = store.get(id)
  if (!object) return missing()
  if (peaks) {
    if (!derivatives.audioPeaks || !object.mime.startsWith('audio/')) return missing()
    const headers = { 'cache-control': 'private, max-age=31536000, immutable', 'content-type': 'application/json' }
    return request.method === 'HEAD' ? new Response(null, { headers })
      : Response.json(await derivatives.audioPeaks(object), { headers })
  }
  const etag = '"sha256-' + object.sha256 + (variant ? `-${variant.kind}-v${variant.rev}` : '') + '"'
  const headers = new Headers({
    'accept-ranges': 'bytes',
    'content-type': variant?.mime ?? object.mime,
    'x-content-type-options': 'nosniff',
    'cache-control': variant && rev === null ? 'private, no-cache' : 'private, max-age=31536000, immutable',
    etag,
  })
  // A matching tag names bytes the client already holds, so revalidation reads neither the original nor a derivative.
  if (matches(request.headers.get('if-none-match'), etag)) return new Response(null, { status: 304, headers })
  const image = variant && await derivatives.derive(id, { kind: variant.kind }, request.signal)
  const size = image?.bytes.length ?? object.bytes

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
export function mediaRoute(host: string, store: RouteStore, derivatives: RouteDerivatives): WebResourceRoute {
  return {
    kind: 'prefix', path: prefix,
    auth: isLoopbackHost(host) ? 'required' : 'deny',
    async resource(request) {
      try {
        return await serve(request, store, derivatives)
      } catch (error) {
        if (!(error instanceof MediaError)) throw error
        // Missing FFmpeg affects every video, while a failed derivation concerns this one. The original stays readable in both cases.
        const status = error.reason === 'FFMPEG_UNAVAILABLE' ? 503 : error.code === 'HUA_MEDIA_DERIVE_FAILED' ? 500 : undefined
        if (status === undefined) return missing()
        return Response.json({ code: error.code }, { status, headers: { 'cache-control': 'no-store' } })
      }
    },
  }
}
