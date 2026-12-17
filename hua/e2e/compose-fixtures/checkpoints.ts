import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Ffmpeg } from '@hua/ffmpeg'
import type { MediaMetadata } from '@hua/media-store'
import { probe as medProbe } from '../../packages/media/media-store/src/probe.ts'
import { CANONICAL_DISSOLVE_8S_CAPTIONS } from './samples.ts'

export interface RgbTriplet {
  readonly r: number
  readonly g: number
  readonly b: number
}

export interface FrameMetrics {
  readonly timeMs: number
  readonly sha256: string
  readonly subtitleBandSha256: string
  readonly centerRgb: RgbTriplet
  readonly leftEdgeRgb: RgbTriplet
  readonly rightEdgeRgb: RgbTriplet
}

export interface ProbedFixtureMedia {
  readonly mediaMetadata: MediaMetadata
  readonly videoCodec: string | null
  readonly audioCodec: string | null
  readonly formatName: string
  readonly streamCount: number
}

/**
 * Fixed probe checkpoints for the CMP.md §3 8-second composition fixture
 * (`5s landscape 24fps audio` + `4s portrait 25fps silent`, `1s dissolve`, BGM at `6000..8000 ms`,
 * Chinese captions at `1000..3000 ms` and `5200..7200 ms`).
 */
export const DISSOLVE_8S_CHECKPOINTS = {
  container: {
    mime: 'video/mp4',
    width: 1920,
    height: 1080,
    fps: 30,
    durationMs: 8000,
    /** CMP.md §8 rejects duration drift exceeding one frame at 30 fps (~33.33 ms). */
    maxDurationDriftMs: 34,
    videoCodec: 'h264',
    audioCodec: 'aac',
    hasAudio: true,
  },
  frames: {
    preDissolveNoCaptionMs: 500,
    caption1VisibleMs: 2000,
    preDissolvePostCaption1Ms: 3500,
    dissolveMidpointMs: 4500,
    postDissolveNoCaptionMs: 5100,
    caption2VisibleMs: 6200,
    postDissolvePostCaption2Ms: 7600,
  },
  audio: {
    clipAOriginal: { startMs: 1800, durationMs: 400, minRms: 0.15 },
    dissolveCrossfade: { startMs: 4300, durationMs: 400, minRms: 0.04 },
    clipBSilent: { startMs: 5300, durationMs: 400, maxRms: 0.005 },
    bgmMixed: { startMs: 6800, durationMs: 400, minRms: 0.12 },
  },
  captions: CANONICAL_DISSOLVE_8S_CAPTIONS,
} as const

export interface Dissolve8sVerificationReport {
  readonly probed: ProbedFixtureMedia
  readonly frames: {
    readonly preDissolveNoCaption: FrameMetrics
    readonly caption1Visible: FrameMetrics
    readonly preDissolvePostCaption1: FrameMetrics
    readonly dissolveMidpoint: FrameMetrics
    readonly postDissolveNoCaption: FrameMetrics
    readonly caption2Visible: FrameMetrics
    readonly postDissolvePostCaption2: FrameMetrics
  }
  readonly audioRms: {
    readonly clipAOriginal: number
    readonly dissolveCrossfade: number
    readonly clipBSilent: number
    readonly bgmMixed: number
  }
}

interface RawProbePayload {
  format?: { format_name?: string }
  streams?: Array<{
    codec_type?: string
    codec_name?: string
    disposition?: { attached_pic?: number }
  }>
}

/**
 * Probe a fixture media file via both managed `ctx.ffmpeg.probe` and `@hua/media-store`'s `probe()`
 * so downstream MED import and compose preflight see consistent metadata.
 */
export async function probeFixtureMedia(
  ffmpeg: Ffmpeg,
  mediaPath: string,
  expectedMime: 'video/mp4' | 'audio/mp4',
  signal: AbortSignal,
): Promise<ProbedFixtureMedia> {
  const [raw, mediaMetadata] = await Promise.all([
    ffmpeg.probe(mediaPath, signal) as Promise<RawProbePayload>,
    medProbe(mediaPath, expectedMime, ffmpeg, signal),
  ])
  const streams = Array.isArray(raw?.streams) ? raw.streams : []
  const videoStream = streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const audioStream = streams.find(s => s.codec_type === 'audio')
  return {
    mediaMetadata,
    videoCodec: videoStream?.codec_name ?? null,
    audioCodec: audioStream?.codec_name ?? null,
    formatName: raw?.format?.format_name ?? '',
    streamCount: streams.length,
  }
}

function averagePatchRgb(buffer: Buffer, width: number, height: number, centerX: number, centerY: number, halfSize = 8): RgbTriplet {
  const x0 = Math.max(0, Math.floor(centerX) - halfSize)
  const x1 = Math.min(width - 1, Math.floor(centerX) + halfSize)
  const y0 = Math.max(0, Math.floor(centerY) - halfSize)
  const y1 = Math.min(height - 1, Math.floor(centerY) + halfSize)
  let rSum = 0
  let gSum = 0
  let bSum = 0
  let count = 0
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const offset = (y * width + x) * 3
      rSum += buffer[offset] ?? 0
      gSum += buffer[offset + 1] ?? 0
      bSum += buffer[offset + 2] ?? 0
      count += 1
    }
  }
  return {
    r: Math.round(rSum / count),
    g: Math.round(gSum / count),
    b: Math.round(bSum / count),
  }
}

/**
 * Decode a single RGB24 frame at `timeMs` via managed `ctx.ffmpeg.run` into a temporary file,
 * returning frame hashes and center/edge color samples.
 */
export async function sampleFrameMetrics(
  ffmpeg: Ffmpeg,
  videoPath: string,
  timeMs: number,
  width: number,
  height: number,
  workDir: string,
  signal: AbortSignal,
): Promise<FrameMetrics> {
  const rawPath = join(workDir, `frame-${timeMs}-${randomUUID()}.rgb`)
  try {
    await ffmpeg.run([
      '-y',
      '-ss', (timeMs / 1000).toFixed(3),
      '-i', videoPath,
      '-frames:v', '1',
      '-pix_fmt', 'rgb24',
      '-f', 'rawvideo',
      rawPath,
    ], { signal })
    const raw = await readFile(rawPath)
    const expectedBytes = width * height * 3
    assert.equal(raw.byteLength, expectedBytes, `Expected ${expectedBytes} RGB24 bytes at ${timeMs}ms, got ${raw.byteLength}`)
    const sha256 = createHash('sha256').update(raw).digest('hex')
    const subtitleStartRow = Math.floor(height * 0.75)
    const subtitleBandSha256 = createHash('sha256').update(raw.subarray(subtitleStartRow * width * 3)).digest('hex')
    return {
      timeMs,
      sha256,
      subtitleBandSha256,
      centerRgb: averagePatchRgb(raw, width, height, width * 0.5, height * 0.5),
      leftEdgeRgb: averagePatchRgb(raw, width, height, width * 0.1, height * 0.5),
      rightEdgeRgb: averagePatchRgb(raw, width, height, width * 0.9, height * 0.5),
    }
  } finally {
    await rm(rawPath, { force: true })
  }
}

/**
 * Decode a 48 kHz stereo PCM window `[startMs, startMs + durationMs)` via managed `ctx.ffmpeg.run`
 * and return normalized RMS amplitude in `[0, 1]`.
 */
export async function measureAudioRms(
  ffmpeg: Ffmpeg,
  mediaPath: string,
  startMs: number,
  durationMs: number,
  workDir: string,
  signal: AbortSignal,
): Promise<number> {
  const pcmPath = join(workDir, `audio-${startMs}-${randomUUID()}.pcm`)
  try {
    await ffmpeg.run([
      '-y',
      '-ss', (startMs / 1000).toFixed(3),
      '-t', (durationMs / 1000).toFixed(3),
      '-i', mediaPath,
      '-vn',
      '-ar', '48000',
      '-ac', '2',
      '-f', 's16le',
      pcmPath,
    ], { signal })
    const pcm = await readFile(pcmPath)
    const sampleCount = Math.floor(pcm.byteLength / 2)
    assert.ok(sampleCount > 0, `Expected non-empty PCM samples for [${startMs}, ${startMs + durationMs}) ms`)
    let sumSquares = 0
    for (let i = 0; i < sampleCount; i++) {
      const normalized = pcm.readInt16LE(i * 2) / 32768
      sumSquares += normalized * normalized
    }
    return Math.sqrt(sumSquares / sampleCount)
  } finally {
    await rm(pcmPath, { force: true })
  }
}

function assertRedDominant(rgb: RgbTriplet, label: string): void {
  assert.ok(rgb.r > 150 && rgb.b < 60, `${label}: expected red-dominant Clip A pixel, got rgb(${rgb.r},${rgb.g},${rgb.b})`)
}

function assertBlueDominant(rgb: RgbTriplet, label: string): void {
  assert.ok(rgb.b > 150 && rgb.r < 60, `${label}: expected blue-dominant Clip B pixel, got rgb(${rgb.r},${rgb.g},${rgb.b})`)
}

function assertBlackPillarbox(rgb: RgbTriplet, label: string): void {
  assert.ok(rgb.r < 20 && rgb.g < 20 && rgb.b < 20, `${label}: expected black pillarbox pixel, got rgb(${rgb.r},${rgb.g},${rgb.b})`)
}

/**
 * Verify all fixed container, stream, MED probe, dissolve frame, pillarbox, caption visibility,
 * and audio RMS checkpoints on the canonical 8-second fixture.
 */
export async function verifyDissolve8sCheckpoints(
  ffmpeg: Ffmpeg,
  videoPath: string,
  workDir: string,
  signal: AbortSignal,
): Promise<Dissolve8sVerificationReport> {
  const probed = await probeFixtureMedia(ffmpeg, videoPath, 'video/mp4', signal)
  const expected = DISSOLVE_8S_CHECKPOINTS.container

  assert.equal(probed.mediaMetadata.mime, expected.mime)
  assert.equal(probed.videoCodec, expected.videoCodec)
  assert.equal(probed.audioCodec, expected.audioCodec)
  assert.equal(probed.mediaMetadata.width, expected.width)
  assert.equal(probed.mediaMetadata.height, expected.height)
  assert.equal(probed.mediaMetadata.fps, expected.fps)
  assert.equal(probed.mediaMetadata.hasAudio, expected.hasAudio)
  assert.ok(probed.mediaMetadata.durationMs !== null)
  const durationDrift = Math.abs(probed.mediaMetadata.durationMs - expected.durationMs)
  assert.ok(
    durationDrift <= expected.maxDurationDriftMs,
    `Expected duration ${expected.durationMs}ms ± ${expected.maxDurationDriftMs}ms, got ${probed.mediaMetadata.durationMs}ms`,
  )

  const f = DISSOLVE_8S_CHECKPOINTS.frames
  const sample = (timeMs: number) =>
    sampleFrameMetrics(ffmpeg, videoPath, timeMs, expected.width, expected.height, workDir, signal)

  const preDissolveNoCaption = await sample(f.preDissolveNoCaptionMs)
  const caption1Visible = await sample(f.caption1VisibleMs)
  const preDissolvePostCaption1 = await sample(f.preDissolvePostCaption1Ms)
  const dissolveMidpoint = await sample(f.dissolveMidpointMs)
  const postDissolveNoCaption = await sample(f.postDissolveNoCaptionMs)
  const caption2Visible = await sample(f.caption2VisibleMs)
  const postDissolvePostCaption2 = await sample(f.postDissolvePostCaption2Ms)

  // Pre-dissolve: Clip A landscape fills 16:9 (center and edges are all red).
  assertRedDominant(preDissolveNoCaption.centerRgb, 'preDissolveNoCaption.center')
  assertRedDominant(preDissolveNoCaption.leftEdgeRgb, 'preDissolveNoCaption.leftEdge')
  assertRedDominant(preDissolveNoCaption.rightEdgeRgb, 'preDissolveNoCaption.rightEdge')

  // Caption 1 visible at 2000ms, absent at 500ms and 3500ms.
  assertRedDominant(caption1Visible.centerRgb, 'caption1Visible.center')
  assert.notEqual(
    caption1Visible.subtitleBandSha256,
    preDissolveNoCaption.subtitleBandSha256,
    'Caption 1 should visibly alter the subtitle band at 2000ms',
  )
  assert.notEqual(
    caption1Visible.subtitleBandSha256,
    preDissolvePostCaption1.subtitleBandSha256,
    'Caption 1 should disappear by 3500ms',
  )
  assertRedDominant(preDissolvePostCaption1.centerRgb, 'preDissolvePostCaption1.center')

  // Dissolve midpoint at 4500ms: blended R & B in center, darkened R at pillarbox edges.
  assert.ok(
    dissolveMidpoint.centerRgb.r > 60 && dissolveMidpoint.centerRgb.r < 160
      && dissolveMidpoint.centerRgb.b > 60 && dissolveMidpoint.centerRgb.b < 160,
    `dissolveMidpoint.center: expected blended red/blue, got rgb(${dissolveMidpoint.centerRgb.r},${dissolveMidpoint.centerRgb.g},${dissolveMidpoint.centerRgb.b})`,
  )
  assert.ok(
    dissolveMidpoint.leftEdgeRgb.r > 40 && dissolveMidpoint.leftEdgeRgb.r < preDissolveNoCaption.leftEdgeRgb.r - 30,
    `dissolveMidpoint.leftEdge: expected fading red into black pillarbox, got rgb(${dissolveMidpoint.leftEdgeRgb.r},${dissolveMidpoint.leftEdgeRgb.g},${dissolveMidpoint.leftEdgeRgb.b})`,
  )

  // Post-dissolve: Clip B portrait is centered blue with black pillarbox edges.
  assertBlueDominant(postDissolveNoCaption.centerRgb, 'postDissolveNoCaption.center')
  assertBlackPillarbox(postDissolveNoCaption.leftEdgeRgb, 'postDissolveNoCaption.leftEdge')
  assertBlackPillarbox(postDissolveNoCaption.rightEdgeRgb, 'postDissolveNoCaption.rightEdge')

  // Caption 2 visible at 6200ms (Chinese + `{特殊}&转义 100%`), absent at 5100ms and 7600ms.
  assertBlueDominant(caption2Visible.centerRgb, 'caption2Visible.center')
  assert.notEqual(
    caption2Visible.subtitleBandSha256,
    postDissolveNoCaption.subtitleBandSha256,
    'Caption 2 should visibly alter the subtitle band at 6200ms',
  )
  assert.notEqual(
    caption2Visible.subtitleBandSha256,
    postDissolvePostCaption2.subtitleBandSha256,
    'Caption 2 should disappear by 7600ms',
  )
  assertBlueDominant(postDissolvePostCaption2.centerRgb, 'postDissolvePostCaption2.center')

  // Audio checkpoints: Clip A active -> dissolve crossfade attenuated -> Clip B silent -> BGM active.
  const a = DISSOLVE_8S_CHECKPOINTS.audio
  const clipAOriginal = await measureAudioRms(ffmpeg, videoPath, a.clipAOriginal.startMs, a.clipAOriginal.durationMs, workDir, signal)
  const dissolveCrossfade = await measureAudioRms(ffmpeg, videoPath, a.dissolveCrossfade.startMs, a.dissolveCrossfade.durationMs, workDir, signal)
  const clipBSilent = await measureAudioRms(ffmpeg, videoPath, a.clipBSilent.startMs, a.clipBSilent.durationMs, workDir, signal)
  const bgmMixed = await measureAudioRms(ffmpeg, videoPath, a.bgmMixed.startMs, a.bgmMixed.durationMs, workDir, signal)

  assert.ok(clipAOriginal >= a.clipAOriginal.minRms, `Expected Clip A audio RMS >= ${a.clipAOriginal.minRms}, got ${clipAOriginal}`)
  assert.ok(
    dissolveCrossfade >= a.dissolveCrossfade.minRms && dissolveCrossfade < clipAOriginal,
    `Expected dissolve crossfade RMS in [${a.dissolveCrossfade.minRms}, ${clipAOriginal}), got ${dissolveCrossfade}`,
  )
  assert.ok(clipBSilent <= a.clipBSilent.maxRms, `Expected Clip B silent window RMS <= ${a.clipBSilent.maxRms}, got ${clipBSilent}`)
  assert.ok(bgmMixed >= a.bgmMixed.minRms, `Expected BGM mixed window RMS >= ${a.bgmMixed.minRms}, got ${bgmMixed}`)

  return {
    probed,
    frames: {
      preDissolveNoCaption,
      caption1Visible,
      preDissolvePostCaption1,
      dissolveMidpoint,
      postDissolveNoCaption,
      caption2Visible,
      postDissolvePostCaption2,
    },
    audioRms: {
      clipAOriginal,
      dissolveCrossfade,
      clipBSilent,
      bgmMixed,
    },
  }
}
