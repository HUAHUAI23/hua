/** Bounded provider downloads and content checks before a private output is staged. */
import { createHash } from 'node:crypto'
import type { HttpTransport, ProviderOutput } from '@hua/provider-callers'
import { imageSize, matchesMime } from './content-type.ts'

/** Invalid content or an unavailable result, as distinct from a retryable transport failure. */
export class InvalidOutput extends Error {}

export interface OutputSource {
  readonly transport: HttpTransport
  /** Exact HTTPS origins of the configured provider's output hosts. */
  readonly origins: ReadonlySet<string>
  readonly maxBytes: number
  readonly timeoutMs: number
}

export function digest(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Read one result at a time. Never forward channel credentials or follow a redirect. */
export async function downloadOutput(source: OutputSource, output: ProviderOutput, signal: AbortSignal) {
  const { url } = output
  const { maxBytes, origins, transport, timeoutMs } = source
  if (!url || (output.bytes !== undefined && output.bytes > maxBytes)) throw new InvalidOutput()
  if (url.startsWith('data:')) {
    const prefix = /^data:(image\/(?:png|jpeg|gif|webp));base64,/.exec(url)
    if (!prefix || url.length - prefix[0].length > Math.ceil(maxBytes / 3) * 4) throw new InvalidOutput()
    const data = url.slice(prefix[0].length)
    const file = Buffer.from(data, 'base64')
    if (file.length > maxBytes || file.toString('base64') !== data || !matchesMime(file, prefix[1]!)) {
      throw new InvalidOutput()
    }
    return file
  }

  const target = URL.parse(url)
  if (!target || target.protocol !== 'https:' || target.username || target.password || !origins.has(target.origin)) {
    throw new InvalidOutput()
  }
  const response = await transport.request(target, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]), redirect: 'manual', credentials: 'omit',
  })
  const length = Number(response.headers.get('content-length'))
  if (response.status !== 200 || !response.body || length > maxBytes) {
    await response.body?.cancel()
    if (response.status >= 500 || response.status === 408 || response.status === 429) {
      throw new Error('Temporary output download failure')
    }
    throw new InvalidOutput()
  }
  let total = 0
  const chunks: Uint8Array[] = []
  for await (const chunk of response.body) {
    total += chunk.byteLength
    if (total > maxBytes) throw new InvalidOutput()
    chunks.push(chunk)
  }
  if (length && !response.headers.has('content-encoding') && length !== total) {
    throw new Error('Incomplete output download')
  }
  return Buffer.concat(chunks, total)
}

// ISO BMFF boxes, limited to the levels needed for the video track's presentation duration.
function box(parent: Buffer, name: string, predicate?: (data: Buffer) => boolean): Buffer {
  for (let offset = 0; offset + 8 <= parent.length;) {
    const size = parent.readUInt32BE(offset)
    const header = size === 1 ? 16 : 8
    if (offset + header > parent.length) break
    const length = size === 1 ? Number(parent.readBigUInt64BE(offset + 8)) : size || parent.length - offset
    if (length < header || length > parent.length - offset) break
    if (parent.toString('latin1', offset + 4, offset + 8) === name) {
      const data = parent.subarray(offset + header, offset + length)
      if (!predicate || predicate(data)) return data
    }
    offset += length
  }
  throw new InvalidOutput()
}

function videoMilliseconds(file: Buffer) {
  if (!matchesMime(file, 'video/mp4') || !box(file, 'mdat').length) throw new InvalidOutput()
  const movie = box(file, 'moov')
  const header = box(movie, 'mvhd')
  const video = box(movie, 'trak', track =>
    box(box(track, 'mdia'), 'hdlr').toString('latin1', 8, 12) === 'vide')
  const track = box(video, 'tkhd')
  const scaleAt = header[0] === 1 ? 20 : 12
  if (header.length < scaleAt + 4 || header[0]! > 1 || track.length < (track[0] === 1 ? 36 : 24) || track[0]! > 1) {
    throw new InvalidOutput()
  }
  // tkhd uses the movie timescale and accounts for edits. Audio may outlast the video.
  const scale = header.readUInt32BE(scaleAt)
  const ticks = track[0] === 1 ? Number(track.readBigUInt64BE(28)) : track.readUInt32BE(20)
  const ms = Math.round(ticks * 1000 / scale)
  if (!Number.isSafeInteger(ms) || ms <= 0 || ticks === 0xffff_ffff) throw new InvalidOutput()
  return ms
}

function imageMime(file: Buffer) {
  for (const mime of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) {
    const size = imageSize(file, mime)
    if (!size?.width || !size.height) continue
    switch (mime) {
      case 'image/png':
        if (file.toString('latin1', 12, 16) === 'IHDR' && file.includes('IDAT') &&
            file.subarray(-12).toString('hex') === '0000000049454e44ae426082') return mime
        break
      case 'image/jpeg':
        if (file.includes(Buffer.from([0xff, 0xda])) && file.readUInt16BE(file.length - 2) === 0xffd9) return mime
        break
      case 'image/webp':
        if (file.readUInt32LE(4) === file.length - 8) return mime
        break
      case 'image/gif':
        if (file.includes(0x2c) && file.at(-1) === 0x3b) return mime
    }
  }
  throw new InvalidOutput()
}

/** Verify actual content, including any integrity fields supplied by the provider. */
export function inspectOutput(file: Buffer, video: boolean, output?: ProviderOutput) {
  const milliseconds = video ? videoMilliseconds(file) : undefined
  const mime = video ? 'video/mp4' : imageMime(file)
  const sha256 = digest(file)
  if ((output?.mimeType !== undefined && output.mimeType !== mime) ||
      (output?.bytes !== undefined && output.bytes !== file.length) ||
      (output?.sha256 !== undefined && output.sha256 !== sha256)) throw new InvalidOutput()
  return { mime, sha256, bytes: file.length, milliseconds }
}
