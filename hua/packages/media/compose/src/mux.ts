/** CMP-3d MP4 封装（H.264 + AAC）及导入前流、尺寸与时长探测核验。 */
import { stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { Ffmpeg } from '@hua/ffmpeg'
import type { LocalTaskExecution } from '@hua/gen-tasks'
import { z } from 'zod'
import { ComposeError } from './contract.ts'
import { outputDimensions, timelineDurationMs, type EditList } from './edl.ts'
import { COMPOSE_AUDIO_RATE } from './mix.ts'

const OutputProbeSchema = z.object({
  format: z.object({
    duration: z.coerce.number().positive(),
    format_name: z.string().optional(),
  }),
  streams: z.array(z.object({
    codec_type: z.string(),
    codec_name: z.string().optional(),
    width: z.coerce.number().int().positive().optional(),
    height: z.coerce.number().int().positive().optional(),
    pix_fmt: z.string().optional(),
    sample_rate: z.coerce.number().int().positive().optional(),
    channels: z.coerce.number().int().positive().optional(),
    disposition: z.object({ attached_pic: z.number().optional() }).optional(),
  })),
})

/** 封装后经 ffprobe 核验的成片流、尺寸、时长和字节数。 */
export interface ComposeOutputProbe {
  readonly width: number
  readonly height: number
  readonly durationMs: number
  readonly bytes: number
  readonly videoCodec: 'h264'
  readonly audioCodec: 'aac'
  readonly sampleRate: number | undefined
  readonly channels: number | undefined
}

/** 封装与输出探测阶段所需的 Host 文件与 TSK 进度通道。 */
export interface MuxOutputOptions {
  readonly ffmpeg: Ffmpeg
  readonly execution: LocalTaskExecution
  readonly edl: EditList
  readonly video: string
  readonly audio: string
  readonly directory: string
}

/** 封装并核验通过后的成片文件与探测摘要。 */
export interface MuxOutputResult {
  readonly path: string
  readonly probe: ComposeOutputProbe
}

function isAbortOrSpaceError(cause: unknown): boolean {
  if (cause instanceof DOMException && (cause.name === 'AbortError' || cause.name === 'TimeoutError')) return true
  return cause instanceof Error && 'code' in cause && cause.code === 'ENOSPC'
}

/**
 * 核对 ffprobe 输出是否满足 H.264 视频、AAC 音频、目标尺寸与单帧时长偏差阈值。
 * @param edl - 已通过 EDL schema 的清单。
 * @param rawProbe - `ffmpeg.probe` 返回的原始 JSON。
 * @param bytes - 封装产物的实际文件字节数。
 * @returns 核验通过的输出元数据。
 */
export function verifyComposeOutput(edl: EditList, rawProbe: unknown, bytes: number): ComposeOutputProbe {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'mux' })
  }
  const parsed = OutputProbeSchema.safeParse(rawProbe)
  if (!parsed.success) {
    throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'mux', cause: parsed.error })
  }
  const formatName = parsed.data.format.format_name
  if (formatName !== undefined && !formatName.split(',').includes('mp4')) {
    throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'mux' })
  }

  const video = parsed.data.streams.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic)
  const expectedSize = outputDimensions(edl.output.size)
  if (!video || video.codec_name !== 'h264'
    || video.width !== expectedSize.width || video.height !== expectedSize.height
    || (video.pix_fmt !== undefined && video.pix_fmt !== 'yuv420p')) {
    throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'mux' })
  }

  const audio = parsed.data.streams.find(stream => stream.codec_type === 'audio')
  if (!audio || audio.codec_name !== 'aac'
    || (audio.sample_rate !== undefined && audio.sample_rate !== COMPOSE_AUDIO_RATE)
    || (audio.channels !== undefined && audio.channels !== 2)) {
    throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'mux' })
  }

  const expectedDurationMs = timelineDurationMs(edl.clips)
  const actualDurationMs = parsed.data.format.duration * 1000
  const maxDriftMs = 1000 / edl.output.fps + 1e-6
  if (Math.abs(actualDurationMs - expectedDurationMs) > maxDriftMs) {
    throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'mux' })
  }

  return {
    width: video.width,
    height: video.height,
    durationMs: Math.round(actualDurationMs),
    bytes,
    videoCodec: 'h264',
    audioCodec: 'aac',
    sampleRate: audio.sample_rate,
    channels: audio.channels,
  }
}

async function readOutputSize(path: string, signal: AbortSignal): Promise<number> {
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size <= 0) {
      throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'mux' })
    }
    return info.size
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof ComposeError) throw cause
    if (isAbortOrSpaceError(cause)) throw cause
    throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'mux', cause })
  }
}

/**
 * 将已渲染的 H.264 视频与 AAC 音轨封装为 faststart MP4，并在返回前探测核验流、尺寸与时长。
 * @param options - FFmpeg、执行代次、音视频文件路径和私有临时目录。
 * @returns 核验通过的 MP4 路径及探测元数据。
 */
export async function muxOutput(options: MuxOutputOptions): Promise<MuxOutputResult> {
  const { ffmpeg, execution, edl, video, audio, directory } = options
  const { signal } = execution
  if (!isAbsolute(video) || !isAbsolute(audio) || !isAbsolute(directory)) {
    throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'mux' })
  }

  const output = join(directory, 'output.mp4')
  execution.reportProgress({ stage: 'mux', completed: 0, total: 1 })
  signal.throwIfAborted()

  await ffmpeg.run([
    '-protocol_whitelist', 'file', '-i', video,
    '-protocol_whitelist', 'file', '-i', audio,
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy', '-c:a', 'copy',
    '-movflags', '+faststart',
    '-f', 'mp4', output,
  ], { signal })
  signal.throwIfAborted()

  const bytes = await readOutputSize(output, signal)
  let rawProbe: unknown
  try {
    rawProbe = await ffmpeg.probe(output, signal)
  } catch (cause) {
    signal.throwIfAborted()
    if (isAbortOrSpaceError(cause)) throw cause
    throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'mux', cause })
  }
  const probe = verifyComposeOutput(edl, rawProbe, bytes)
  signal.throwIfAborted()
  execution.reportProgress({ stage: 'mux', completed: 1, total: 1 })
  return { path: output, probe }
}
