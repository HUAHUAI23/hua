import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { requestDeadline } from '../../../lib/http/abortable-response'
import { runBoundedCommand } from '../../../lib/process/run-command'
import { ScratchSpaceError, ScratchUnavailableError, scratchSpaceFrom, type ScratchSpace } from '../../../lib/process/scratch'
import { apiEnv } from '../../../config/env'

import type { NodeOutputResource, ResourceRole } from '@mina/contracts/modules/tasks'

import { appLogger } from '../../../lib/logger/logger'
import type { MediaObjectService } from '../../media/media-object.service'
import { measureTailFrames, selectTailFrame, TAIL_PROBE_SIZE, TAIL_WINDOW_SECONDS, type TailFrameChoice } from './tail-frame'

export type VideoFrameRole = Extract<ResourceRole, 'first_frame' | 'last_frame' | 'video_cover'>

export interface VideoFrameGeneratorInput {
  signal?: AbortSignal
  accountId: string
  frameRole: VideoFrameRole
  taskId: string
  video: NodeOutputResource
  /**
   * A last frame the provider returned with the video. It is kept when the video's literal last frame
   * is the junction; otherwise the frame chosen from the video replaces it (docs/design/agent-plaza/37 §2).
   */
  existing?: NodeOutputResource
}

export interface VideoFrameGenerator {
  generateFrame(input: VideoFrameGeneratorInput): Promise<NodeOutputResource>
}

type VideoFrameDerivativeStatus = 'generated' | 'fallback'
type VideoFrameFallbackReason = 'video_url_missing' | 'video_read_failed' | 'ffmpeg_failed'
type VideoFrameFailureStage = 'resolve_video' | 'prepare_temp_dir' | 'download_video' | 'extract_frame' | 'store_frame'

const frameMetadataKey = (role: VideoFrameRole): string => {
  if (role === 'first_frame') return 'sourceFirstFrameVideoResourceId'
  if (role === 'last_frame') return 'sourceLastFrameVideoResourceId'
  return 'sourceVideoResourceId'
}

const frameIdSegment = (role: VideoFrameRole): string => role.replaceAll('_', '-')

const frameIndexOffset = (role: VideoFrameRole): number => {
  if (role === 'first_frame') return 1
  if (role === 'last_frame') return 2
  return 3
}

const frameTimeSeconds = (role: VideoFrameRole): number => role === 'last_frame' ? -1 : 0
const fallbackJpeg = Uint8Array.from(Buffer.from(
  '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYwLjMxLjEwMgD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAACAEBAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAIAAgMBIgACEQADEQD/2gAMAwEAAhEDEQA/AJ/AB//Z',
  'base64',
))

const frameMetadata = (
  input: VideoFrameGeneratorInput,
  status: VideoFrameDerivativeStatus,
  fallbackReason?: VideoFrameFallbackReason,
): Record<string, unknown> => {
  const sourceKey = frameMetadataKey(input.frameRole)
  return {
    derivativeStatus: status,
    frameRole: input.frameRole,
    frameTimeSeconds: frameTimeSeconds(input.frameRole),
    parentMediaObjectId: input.video.mediaObjectId,
    ...(fallbackReason ? { fallbackReason } : {}),
    [sourceKey]: input.video.id,
  }
}

const frameResource = (
  input: VideoFrameGeneratorInput,
  media: { id?: string; url: string },
  metadata: Record<string, unknown>,
): NodeOutputResource => ({
  id: `${input.taskId}:${frameIdSegment(input.frameRole)}:${input.video.index}`,
  kind: 'image',
  role: input.frameRole,
  index: input.video.index + frameIndexOffset(input.frameRole),
  url: media.url,
  ...(media.id ? { mediaObjectId: media.id } : {}),
  metadata,
})

const createFallbackCover = async (
  mediaObjectService: Pick<MediaObjectService, 'createFromBuffer'>,
  input: VideoFrameGeneratorInput,
  fallbackReason: VideoFrameFallbackReason,
  failureStage: VideoFrameFailureStage,
): Promise<NodeOutputResource> => {
  input.signal?.throwIfAborted()
  const metadata = { ...frameMetadata(input, 'fallback', fallbackReason), failureStage }
  const mediaObject = await mediaObjectService.createFromBuffer({
    ...(input.signal ? { signal: input.signal } : {}),
    accountId: input.accountId,
    body: fallbackJpeg,
    kind: 'image',
    mimeType: 'image/jpeg',
    metadata,
    objectNameKind: input.frameRole,
    origin: 'system_generated',
    ...(input.video.mediaObjectId ? { parentMediaObjectId: input.video.mediaObjectId } : {}),
    purpose: 'preview',
    retention: 'task_scoped',
    sourceTaskId: input.taskId,
  })
  return frameResource(input, mediaObject, metadata)
}

export class DeterministicVideoFrameGenerator implements VideoFrameGenerator {
  constructor(private readonly mediaObjectService?: MediaObjectService) {}

  async generateFrame(input: VideoFrameGeneratorInput): Promise<NodeOutputResource> {
    input.signal?.throwIfAborted()
    if (input.existing) return { ...input.existing, metadata: { ...input.existing.metadata, ...frameMetadata(input, 'fallback', 'ffmpeg_failed'), tailFramesFromEnd: 0 } }
    const metadata = frameMetadata(input, 'fallback', 'ffmpeg_failed')
    if (this.mediaObjectService) {
      const mediaObject = await this.mediaObjectService.createFromBuffer({
        ...(input.signal ? { signal: input.signal } : {}),
        accountId: input.accountId,
        body: fallbackJpeg,
        kind: 'image',
        mimeType: 'image/jpeg',
        metadata,
        objectNameKind: input.frameRole,
        origin: 'system_generated',
        ...(input.video.mediaObjectId ? { parentMediaObjectId: input.video.mediaObjectId } : {}),
        purpose: 'preview',
        retention: 'task_scoped',
        sourceTaskId: input.taskId,
      })
      return frameResource(input, mediaObject, metadata)
    }
    return frameResource(input, { url: `${input.video.url}#${input.frameRole}` }, metadata)
  }
}

/** The media calls frame extraction needs: the stored video is read through storage's own (in-cluster) endpoint. */
export type FrameMediaService = Pick<MediaObjectService, 'getReadyMediaObject' | 'readObjectStream' | 'createFromBuffer'>

export class FfmpegVideoFrameGenerator implements VideoFrameGenerator {
  constructor(
    private readonly mediaObjectService: FrameMediaService,
    private readonly scratch: ScratchSpace = scratchSpaceFrom({}),
  ) {}

  async generateFrame(input: VideoFrameGeneratorInput): Promise<NodeOutputResource> {
    const deadline = requestDeadline(60_000, input.signal)
    let stage: VideoFrameFailureStage = 'resolve_video'
    let fallbackReason: VideoFrameFallbackReason = 'video_url_missing'
    try {
      deadline.signal.throwIfAborted()
      if (!input.video.mediaObjectId) {
        throw new Error('Generated video has no managed media object.')
      }
      fallbackReason = 'video_read_failed'
      const video = await this.mediaObjectService.getReadyMediaObject(input.accountId, input.video.mediaObjectId)
      fallbackReason = 'ffmpeg_failed'
      stage = 'prepare_temp_dir'
      // The video and its frame side by side; the frame is small.
      return await this.scratch.use('mina-video-frame-', video.byteSize + 8 * 1024 ** 2, async dir => {
        const videoPath = join(dir.path, 'input-video')
        const framePath = join(dir.path, 'frame.jpg')
        stage = 'download_video'
        // Not a signed URL: that one points at the public endpoint, and reading through it from inside the
        // cluster would be billed as public traffic. Streamed to disk, never held in memory whole.
        const body = await this.mediaObjectService.readObjectStream(input.accountId, video.id, apiEnv.mediaUploadMaxBytes, deadline.signal)
        await pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(videoPath), { signal: deadline.signal })
        stage = 'extract_frame'
        const tail = input.frameRole === 'last_frame' ? await extractTailFrame(videoPath, dir.path, deadline.signal) : undefined
        const tailFacts = tail ? tailMetadata(tail) : {}
        if (tail && input.existing && tail.choice.framesFromEnd === 0) {
          // The provider's own last frame is that same picture, encoded before the video was compressed.
          return { ...input.existing, metadata: { ...input.existing.metadata, ...frameMetadata(input, 'generated'), ...tailFacts, providerFrame: true } }
        }
        const frame = tail ? tail.frame : await extractFrame(videoPath, framePath, input.frameRole, deadline.signal)
        const metadata = { ...frameMetadata(input, 'generated'), ...tailFacts }
        stage = 'store_frame'
        const mediaObject = await this.mediaObjectService.createFromBuffer({
          signal: deadline.signal,
          accountId: input.accountId,
          body: frame,
          kind: 'image',
          // A continuation's opening is fed back into the next video; a lossless frame keeps
          // compression from piling up along a chain of continued shots.
          mimeType: tail ? 'image/png' : 'image/jpeg',
          metadata,
          objectNameKind: input.frameRole,
          origin: 'system_generated',
          parentMediaObjectId: video.id,
          purpose: 'preview',
          retention: 'task_scoped',
          sourceTaskId: input.taskId,
        })
        return frameResource(input, mediaObject, metadata)
      })
    } catch (cause) {
      deadline.signal.throwIfAborted()
      // Scratch-space problems carry paths and volume settings: those go to the log (as the cause), not into task errors.
      const detail = cause instanceof ScratchSpaceError || cause instanceof ScratchUnavailableError ? 'the server has no scratch space for it right now'
        : cause instanceof Error ? cause.message : String(cause)
      const error = new Error(`Unable to extract ${input.frameRole === 'video_cover' ? '' : 'required '}${input.frameRole} from generated video at ${stage}: ${detail}`, { cause })
      appLogger.warn({
        err: error,
        frameRole: input.frameRole,
        mediaObjectId: input.video.mediaObjectId,
        stage,
        taskId: input.taskId,
        videoResourceId: input.video.id,
      }, 'Video frame generation failed.')
      if (input.frameRole !== 'video_cover') throw error
      // Await before asynchronous cleanup so a failed fallback is always handled.
      return await createFallbackCover(this.mediaObjectService, input, fallbackReason, stage)
    } finally {
      deadline.dispose()
    }
  }
}

interface TailExtraction {
  frame: Buffer
  choice: TailFrameChoice
  /** Seconds from the chosen frame's end to the end of the video stream, when the frame rate is known. */
  offsetSeconds?: number
  /** The video stream's duration and frame rate, which place the junction on the video's own timeline. */
  videoDurationSeconds?: number
  videoFrameRate?: number
}

const tailMetadata = (tail: TailExtraction): Record<string, unknown> => ({
  tailFramesFromEnd: tail.choice.framesFromEnd,
  ...(tail.offsetSeconds !== undefined ? { tailOffsetSeconds: Number(tail.offsetSeconds.toFixed(3)) } : {}),
  ...(tail.choice.skipped.length ? { tailSkipped: tail.choice.skipped } : {}),
  ...(tail.choice.endsFlat ? { tailEndsFlat: tail.choice.endsFlat } : {}),
  ...(tail.videoDurationSeconds ? { videoDurationSeconds: Number(tail.videoDurationSeconds.toFixed(3)) } : {}),
  ...(tail.videoFrameRate ? { videoFrameRate: Number(tail.videoFrameRate.toFixed(3)) } : {}),
})

const parseRate = (value: unknown): number | undefined => {
  if (typeof value !== 'string') return undefined
  const [numerator, denominator] = value.split('/').map(Number)
  const rate = denominator ? numerator! / denominator : numerator
  return rate && Number.isFinite(rate) && rate > 0 ? rate : undefined
}

/** The video stream's own duration and frame rate (an audio track can outlast the picture). */
const probeVideoStream = (path: string, signal: AbortSignal): Promise<{ duration?: number; fps?: number }> => new Promise((resolve) => {
  const child = spawn('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=duration,avg_frame_rate,r_frame_rate', '-of', 'json', path], { stdio: ['ignore', 'pipe', 'ignore'] })
  let stdout = ''
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
  const abort = () => child.kill('SIGKILL')
  signal.addEventListener('abort', abort, { once: true })
  child.stdout.on('data', chunk => { stdout += String(chunk) })
  // Without a probe the whole video is measured; nothing here fails the frame.
  child.once('error', () => resolve({}))
  child.once('close', () => {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    try {
      const stream = (JSON.parse(stdout) as { streams?: Array<Record<string, unknown>> }).streams?.[0]
      const duration = Number(stream?.duration)
      const fps = parseRate(stream?.avg_frame_rate) ?? parseRate(stream?.r_frame_rate)
      resolve({ ...(Number.isFinite(duration) && duration > 0 ? { duration } : {}), ...(fps ? { fps } : {}) })
    } catch { resolve({}) }
  })
})

/**
 * The junction frame (docs/design/agent-plaza/37 §2): the final second is decoded once into small grey
 * frames and measured, the frame is chosen, and that one frame is decoded again at full size.
 */
const extractTailFrame = async (videoPath: string, dir: string, signal: AbortSignal): Promise<TailExtraction> => {
  const probe = await probeVideoStream(videoPath, signal)
  const greyPath = join(dir, 'tail.grey')
  const framePath = join(dir, 'tail.png')
  const measure = async (seekSeconds: number) => {
    await rm(greyPath, { force: true })
    await runFfmpeg([...(seekSeconds > 0 ? ['-ss', seekSeconds.toFixed(3)] : []), '-i', videoPath, '-map', '0:v:0', '-an',
      '-vf', `scale=${TAIL_PROBE_SIZE}:${TAIL_PROBE_SIZE},format=gray`, '-fps_mode', 'passthrough', '-f', 'rawvideo', greyPath], signal)
    const grey = await readFile(greyPath).catch(() => Buffer.alloc(0))
    return { grey, count: Math.floor(grey.byteLength / (TAIL_PROBE_SIZE * TAIL_PROBE_SIZE)), seekSeconds }
  }
  // A little before the window, so the window is whole even when the stream's duration is rounded.
  const seek = probe.duration && probe.duration > TAIL_WINDOW_SECONDS + 0.25 ? probe.duration - TAIL_WINDOW_SECONDS - 0.25 : 0
  let measured = await measure(seek)
  // Timestamps can mislead a seek (an edit list, a broken index): the whole video is measured instead.
  if (!measured.count && seek > 0) measured = await measure(0)
  if (!measured.count) throw new Error('FFmpeg decoded no video frames.')
  const keep = Math.min(measured.count, Math.max(1, Math.ceil((probe.fps ?? 30) * TAIL_WINDOW_SECONDS)))
  const first = measured.count - keep
  const choice = selectTailFrame(measureTailFrames(measured.grey.subarray(first * TAIL_PROBE_SIZE * TAIL_PROBE_SIZE), TAIL_PROBE_SIZE, keep))
  const frameNumber = first + choice.index
  await runFfmpeg([...(measured.seekSeconds > 0 ? ['-ss', measured.seekSeconds.toFixed(3)] : []), '-i', videoPath, '-map', '0:v:0', '-an',
    '-vf', `select=eq(n\\,${frameNumber})`, '-fps_mode', 'passthrough', '-frames:v', '1', framePath], signal)
  const frame = await readFile(framePath)
  if (frame.byteLength === 0) throw new Error('FFmpeg produced an empty video frame.')
  return { frame, choice, ...(probe.fps ? { offsetSeconds: choice.framesFromEnd / probe.fps, videoFrameRate: probe.fps } : {}),
    ...(probe.duration ? { videoDurationSeconds: probe.duration } : {}) }
}

const extractFrame = async (videoPath: string, framePath: string, role: VideoFrameRole, signal: AbortSignal): Promise<Buffer> => {
  const outputArgs = role === 'last_frame'
    ? ['-fps_mode', 'passthrough', '-update', '1']
    : ['-frames:v', '1']
  const args = ['-i', videoPath, '-map', '0:v:0', '-an', ...outputArgs, '-q:v', '2', framePath]
  const readFrame = async (): Promise<Buffer> => {
    const frame = await readFile(framePath)
    if (frame.byteLength === 0) throw new Error('FFmpeg produced an empty video frame.')
    return frame
  }
  if (role === 'last_frame') {
    try {
      // Overwrite the image through EOF to retain the actual last decoded frame.
      await runFfmpeg(['-sseof', '-3', ...args], signal)
      return await readFrame()
    } catch {
      signal.throwIfAborted()
      // End-relative seeking can miss video frames when audio outlasts video or
      // timestamps are unreliable. Retry without seeking and discard partial output.
      await rm(framePath, { force: true })
    }
  }
  await runFfmpeg(args, signal)
  return readFrame()
}

const runFfmpeg = async (args: string[], signal: AbortSignal): Promise<void> => {
  // Lower priority: on a small CPU the API's own requests come before frame extraction.
  await runBoundedCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { signal, timeoutMs: 60_000, niceness: 10 })
}
