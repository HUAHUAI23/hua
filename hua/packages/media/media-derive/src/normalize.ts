import { createHash } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import { mkdir, mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises'
import type { Ffmpeg } from '@hua/ffmpeg'
import { z } from 'zod'

/** The version of the normalized-video recipe and its FFmpeg graph. */
export const NORMALIZE_REV = '1'
/** Normalized video frame rate. */
export const NORMALIZE_FPS = 30
/** Normalized video pixel format. */
export const NORMALIZE_PIXEL_FORMAT = 'yuv420p'
/** Normalized audio sample rate. */
export const NORMALIZE_AUDIO_RATE = 48_000
/** Normalized audio channel count. */
export const NORMALIZE_AUDIO_CHANNELS = 2

export interface NormalizeSource {
  sha256: string
  width: number
  height: number
  durationMs: number
  hasAudio: boolean
}

export interface NormalizeRequest {
  crop: { inMs: number; outMs: number }
  audio: 'keep' | 'mute'
  size: { width: number; height: number }
}

export interface NormalizeRecipe {
  sourceSha256: string
  crop: { inMs: number; outMs: number }
  audio: NormalizeRequest['audio']
  size: NormalizeRequest['size']
  paramsHash: string
  generatorVersion: typeof NORMALIZE_REV
  durationMs: number
}

export interface NormalizedVideoOutput {
  path: string
  sha256: string
  width: number
  height: number
  durationMs: number
  frameRate: number
  pixelFormat: typeof NORMALIZE_PIXEL_FORMAT
  audioRate: typeof NORMALIZE_AUDIO_RATE
  audioChannels: typeof NORMALIZE_AUDIO_CHANNELS
}

const positiveInteger = z.number().int().positive()
const requestSchema = z.strictObject({
  crop: z.strictObject({ inMs: z.number().int().nonnegative(), outMs: z.number().int().positive() }),
  audio: z.enum(['keep', 'mute']),
  size: z.strictObject({ width: positiveInteger, height: positiveInteger }),
})

function assertLocalPath(path: string, label: string): void {
  if (!isAbsolute(path) || path.includes('\0') || /^[a-z][a-z\d+.-]*:/i.test(path)) {
    throw new RangeError(`${label} must be an absolute local path`)
  }
}

function evenSize(size: NormalizeRequest['size']): NormalizeRequest['size'] {
  if (size.width % 2 !== 0 || size.height % 2 !== 0) throw new RangeError('Normalized dimensions must be even')
  return size
}

/** Normalize and hash a clip recipe before it reaches the scheduler or cache. */
export function normalizeRecipe(source: NormalizeSource, input: NormalizeRequest): NormalizeRecipe {
  if (!/^[a-f\d]{64}$/i.test(source.sha256)) throw new RangeError('Invalid source SHA-256')
  if (!Number.isSafeInteger(source.durationMs) || source.durationMs <= 0) throw new RangeError('Invalid source duration')
  if (!Number.isSafeInteger(source.width) || source.width <= 0 || !Number.isSafeInteger(source.height) || source.height <= 0) {
    throw new RangeError('Invalid source dimensions')
  }
  const request = requestSchema.parse(input)
  const size = evenSize(request.size)
  if (request.crop.inMs >= request.crop.outMs || request.crop.outMs > source.durationMs) throw new RangeError('Invalid crop range')
  const recipeFields = {
    source: source.sha256.toLowerCase(), crop: request.crop, audio: request.audio, size, version: NORMALIZE_REV,
  }
  const paramsHash = createHash('sha256').update(JSON.stringify(recipeFields)).digest('hex')
  return {
    sourceSha256: recipeFields.source, crop: { ...request.crop }, audio: request.audio, size: { ...size }, paramsHash,
    generatorVersion: NORMALIZE_REV, durationMs: request.crop.outMs - request.crop.inMs,
  }
}

/** Build an argument vector for one local clip. No shell or external protocol is allowed. */
export function normalizeArguments(inputPath: string, source: NormalizeSource, recipe: NormalizeRecipe, outputPath: string): string[] {
  assertLocalPath(inputPath, 'Input path')
  assertLocalPath(outputPath, 'Output path')
  if (recipe.sourceSha256 !== source.sha256.toLowerCase()) throw new RangeError('Recipe source does not match input source')
  const duration = (recipe.durationMs / 1000).toFixed(3)
  const start = (recipe.crop.inMs / 1000).toFixed(3)
  const { width, height } = recipe.size
  const picture = `[0:v:0]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${NORMALIZE_FPS},format=${NORMALIZE_PIXEL_FORMAT}[v]`
  const sound = recipe.audio === 'keep' && source.hasAudio
    ? `[0:a:0]aresample=${NORMALIZE_AUDIO_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${duration}[a]`
    : `anullsrc=r=${NORMALIZE_AUDIO_RATE}:cl=stereo,atrim=duration=${duration}[a]`
  return [
    '-protocol_whitelist', 'file', '-ss', start, '-t', duration, '-i', inputPath,
    '-filter_complex', `${picture};${sound}`,
    '-map', '[v]', '-map', '[a]', '-r', String(NORMALIZE_FPS), '-pix_fmt', NORMALIZE_PIXEL_FORMAT,
    '-c:v', 'h264', '-c:a', 'aac', '-ar', String(NORMALIZE_AUDIO_RATE), '-ac', String(NORMALIZE_AUDIO_CHANNELS),
    '-movflags', '+faststart', outputPath,
  ]
}

const streamSchema = z.object({
  codec_type: z.string(), width: z.number().optional(), height: z.number().optional(),
  avg_frame_rate: z.string().optional(), r_frame_rate: z.string().optional(), pix_fmt: z.string().optional(),
  sample_rate: z.union([z.string(), z.number()]).optional(), channels: z.number().optional(),
}).passthrough()
const probeSchema = z.object({
  streams: z.array(streamSchema), format: z.object({ duration: z.union([z.string(), z.number()]).optional() }).optional(),
}).passthrough()

function frameRate(value: string | undefined): number {
  if (!value) throw new Error('Missing normalized frame rate')
  const parts = value.split('/')
  const numerator = Number(parts[0])
  const denominator = Number(parts[1] ?? 1)
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) throw new Error('Invalid frame rate')
  return numerator / denominator
}

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

async function inspect(ffmpeg: Pick<Ffmpeg, 'probe'>, path: string, recipe: NormalizeRecipe, signal: AbortSignal): Promise<NormalizedVideoOutput> {
  const bytes = await readFile(path, { signal })
  if (!bytes.length) throw new Error('Normalized output is empty')
  const parsed = probeSchema.parse(await ffmpeg.probe(path, signal))
  const video = parsed.streams.find(stream => stream.codec_type === 'video')
  const audio = parsed.streams.find(stream => stream.codec_type === 'audio')
  if (!video || !audio || video.width !== recipe.size.width || video.height !== recipe.size.height
    || video.pix_fmt !== NORMALIZE_PIXEL_FORMAT || Math.abs(frameRate(video.avg_frame_rate ?? video.r_frame_rate) - NORMALIZE_FPS) > 0.01
    || Number(audio.sample_rate) !== NORMALIZE_AUDIO_RATE || audio.channels !== NORMALIZE_AUDIO_CHANNELS) {
    throw new Error('Normalized output metadata does not match the recipe')
  }
  const durationMs = Math.round(Number(parsed.format?.duration ?? 0) * 1000)
  if (!Number.isFinite(durationMs) || Math.abs(durationMs - recipe.durationMs) > 1000 / NORMALIZE_FPS + 1) {
    throw new Error('Normalized output duration does not match the crop')
  }
  return {
    path, sha256: digest(bytes), width: video.width, height: video.height, durationMs,
    frameRate: NORMALIZE_FPS, pixelFormat: NORMALIZE_PIXEL_FORMAT,
    audioRate: NORMALIZE_AUDIO_RATE, audioChannels: NORMALIZE_AUDIO_CHANNELS,
  }
}

/** Cache one normalized clip and publish it only after FFmpeg output passes metadata checks. */
export class NormalizedVideoFiles {
  private readonly destination: string

  constructor(directory: string, private readonly recipe: NormalizeRecipe) {
    assertLocalPath(directory, 'Cache directory')
    this.destination = join(directory, `normalized-${recipe.paramsHash}-v${recipe.generatorVersion}.mp4`)
  }

  /** Return a validated cache hit, or undefined for a missing or stale file. */
  async cached(ffmpeg: Pick<Ffmpeg, 'probe'>, signal: AbortSignal): Promise<NormalizedVideoOutput | undefined> {
    try {
      const info = await stat(this.destination)
      if (!info.isFile()) return
      return await inspect(ffmpeg, this.destination, this.recipe, signal)
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
      return
    }
  }

  /** Generate a normalized clip in a private staging directory and atomically publish it. */
  async generate(ffmpeg: Pick<Ffmpeg, 'run' | 'probe'>, inputPath: string, source: NormalizeSource, signal: AbortSignal): Promise<NormalizedVideoOutput> {
    const directory = join(this.destination, '..')
    await mkdir(directory, { recursive: true })
    const staging = await mkdtemp(join(directory, '.normalize-tmp-'))
    const outputPath = join(staging, 'normalized.mp4')
    try {
      signal.throwIfAborted()
      await ffmpeg.run(normalizeArguments(inputPath, source, this.recipe, outputPath), { signal })
      const result = await inspect(ffmpeg, outputPath, this.recipe, signal)
      signal.throwIfAborted()
      await rm(this.destination, { force: true })
      await rename(outputPath, this.destination)
      return { ...result, path: this.destination }
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  }
}
