import { open } from 'node:fs/promises'
import type { Ffmpeg } from '@hua/ffmpeg'
import sharp from 'sharp'
import { z } from 'zod'
import { MediaError, type MediaObject } from './types.ts'

/** B1 owns binary selection, protocol restrictions and subprocess termination. */
export interface FfmpegProbe extends Pick<Ffmpeg, 'probe'> {
  /** One decoded still from the packaged video service. */
  thumbnail?(path: string, signal: AbortSignal): Promise<Uint8Array>
}

type Metadata = Pick<MediaObject, 'mime' | 'width' | 'height' | 'durationMs' | 'hasAudio'>
const details = z.object({
  format: z.object({ duration: z.coerce.number().nonnegative(), format_name: z.string() }),
  streams: z.array(z.object({
    codec_type: z.string(), width: z.int().positive().optional(), height: z.int().positive().optional(),
    disposition: z.object({ attached_pic: z.number() }).optional(),
  })),
})

async function inspect(path: string, ffmpeg: FfmpegProbe | undefined, signal: AbortSignal): Promise<Metadata> {
  const file = await open(path, 'r')
  const header = Buffer.alloc(16)
  try {
    await file.read(header)
  } finally {
    await file.close()
  }
  const tag = header.toString('latin1')
  if (tag.startsWith('\x89PNG') || tag.startsWith('\xff\xd8\xff') || tag.startsWith('GIF8') || tag.slice(8, 12) === 'WEBP') {
    const image = await sharp(path).metadata()
    const format = image.format
    if (format === 'png' || format === 'jpeg' || format === 'webp' || format === 'gif') {
      return { mime: `image/${format}`, width: image.width, height: image.pageHeight ?? image.height,
        durationMs: image.delay?.reduce((sum, n) => sum + n, 0) ?? null, hasAudio: false }
    }
  }
  const mp4 = tag.slice(4, 8) === 'ftyp'
  const webm = tag.startsWith('\x1a\x45\xdf\xa3')
  const wav = tag.startsWith('RIFF') && tag.slice(8, 12) === 'WAVE'
  const mp3 = tag.startsWith('ID3') || (header[0] === 255 && ((header[1] ?? 0) & 224) === 224)
  const ogg = tag.startsWith('OggS')
  if (!(mp4 || webm || wav || mp3 || ogg)) throw new MediaError('HUA_MEDIA_UNSUPPORTED_TYPE')
  if (!ffmpeg) throw new MediaError('HUA_MEDIA_UNAVAILABLE')
  const result = details.parse(await ffmpeg.probe(path, signal))
  const video = result.streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const hasAudio = result.streams.some(s => s.codec_type === 'audio')
  const formats = result.format.format_name.split(',')
  const kind = mp4 ? 'mp4' : webm ? 'webm' : wav ? 'wav' : mp3 ? 'mp3' : 'ogg'
  if (!formats.includes(kind) || (!video && !hasAudio) || (video && (!video.width || !video.height))) {
    throw new MediaError('HUA_MEDIA_UNSUPPORTED_TYPE')
  }
  const mime = mp4 ? (video ? 'video/mp4' : 'audio/mp4') : webm && video ? 'video/webm'
    : video || webm ? null : wav ? 'audio/wav' : mp3 ? 'audio/mpeg' : 'audio/ogg'
  if (!mime) throw new MediaError('HUA_MEDIA_UNSUPPORTED_TYPE')
  return { mime, width: video?.width ?? null, height: video?.height ?? null,
    durationMs: Math.round(result.format.duration * 1000), hasAudio }
}

/** Probe only the staged file, comparing any declared type with its actual content. */
export async function probe(path: string, hint: string | undefined, ffmpeg: FfmpegProbe | undefined, signal: AbortSignal): Promise<Metadata> {
  signal.throwIfAborted()
  const meta = await inspect(path, ffmpeg, signal).catch((error: unknown) => {
    if (error instanceof MediaError) throw error
    throw new MediaError('HUA_MEDIA_DERIVE_FAILED')
  })
  if (hint !== undefined && hint.split(';')[0]?.trim().toLowerCase() !== meta.mime) {
    throw new MediaError('HUA_MEDIA_UNSUPPORTED_TYPE')
  }
  signal.throwIfAborted()
  return meta
}
