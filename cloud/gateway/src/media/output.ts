/** Bounded provider downloads and content checks before a private output is staged. */
import { createHash } from 'node:crypto'
import fs, { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HttpTransport, ProviderOutput } from '@hua/provider-callers'
import { imageSize, matchesMime } from './content-type.ts'

/** Invalid content or an unavailable result, as distinct from a retryable transport failure. */
export class InvalidOutput extends Error {}

/** Local capacity errors leave the provider result unverified and retryable. */
export function isSpaceError(error: unknown) {
  return error instanceof Error && 'code' in error && (error.code === 'ENOSPC' || error.code === 'EDQUOT')
}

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

/** Read the video track's presentation time. Metadata alone cannot establish deliverability. */
export function videoMilliseconds(file: Buffer) {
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

const demuxers = {
  'image/png': 'png_pipe',
  'image/jpeg': 'jpeg_pipe',
  'image/webp': 'webp_pipe',
  'image/gif': 'gif',
  'video/mp4': 'mov',
}

function imageMime(file: Buffer) {
  for (const mime of ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const) {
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

/** Decode the entire visual stream, including MP4s whose sample table follows the media data. */
async function decode(file: Buffer, demuxer: string, signal: AbortSignal, timeoutMs: number) {
  signal.throwIfAborted()
  const dir = await mkdtemp(join(tmpdir(), 'gateway-output-'))
  try {
    const path = join(dir, 'media')
    await fs.writeFile(path, file, { flag: 'wx', mode: 0o600, signal })
    signal.throwIfAborted()
    const child = Bun.spawn([
      'ffmpeg', '-nostdin', '-loglevel', 'error', '-xerror', '-abort_on', 'empty_output', '-err_detect', 'explode',
      '-max_alloc', '134217728', '-max_pixels', '33554432', '-max_streams', '8',
      '-threads', '1', '-filter_threads', '1', '-protocol_whitelist', 'file', '-f', demuxer, '-i', path,
      '-map', '0:v:0', '-threads', '1', '-f', 'null', '-',
    ], {
      env: { PATH: process.env.PATH }, stdin: 'ignore', stdout: 'ignore', stderr: 'pipe',
      signal, timeout: timeoutMs, killSignal: 'SIGKILL',
    })
    // FFmpeg can report a late packet error but exit zero. Drain without retaining provider data.
    let reportedError = false
    try {
      for await (const chunk of child.stderr) {
        if (chunk.byteLength) reportedError = true
      }
    } finally {
      await child.exited
    }
    signal.throwIfAborted()
    if (child.signalCode) throw new Error('Media decoder interrupted')
    if (reportedError || child.exitCode !== 0) throw new InvalidOutput()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Verify decodability and any integrity fields supplied by the provider before staging. */
export async function inspectOutput(
  file: Buffer, video: boolean, signal: AbortSignal, timeoutMs: number, output?: ProviderOutput,
) {
  const milliseconds = video ? videoMilliseconds(file) : undefined
  const mime = video ? 'video/mp4' : imageMime(file)
  const sha256 = digest(file)
  if ((output?.mimeType !== undefined && output.mimeType !== mime) ||
      (output?.bytes !== undefined && output.bytes !== file.length) ||
      (output?.sha256 !== undefined && output.sha256 !== sha256)) throw new InvalidOutput()
  await decode(file, demuxers[mime], signal, timeoutMs)
  return { mime, sha256, bytes: file.length, milliseconds }
}
