import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { ManagedFfmpegHandle } from './managed-ffmpeg.ts'

export interface RangeMs {
  readonly startMs: number
  readonly endMs: number
}

export interface ExpectedShotSpan extends RangeMs {
  readonly label: string
  readonly dominantChannel: 'r' | 'g' | 'b'
}

export interface ReferenceSampleSpec {
  readonly key: ReferenceSampleKey
  readonly fileName: string
  readonly width: number
  readonly height: number
  readonly durationMs: number
  readonly isVfr: boolean
  /** Expected actual displayed frame presentation timestamps (integer ms). */
  readonly expectedFramePtsMs: readonly number[]
  /** Expected true shot spans on the source timeline (half-open `[startMs, endMs)`). */
  readonly shots: readonly ExpectedShotSpan[]
  /** Canonical sampling ranges exercised against this fixture. */
  readonly samplingRanges: readonly {
    readonly name: string
    readonly range: RangeMs
    readonly maxFrames: number
    readonly expectedSamplePtsMs: readonly number[]
  }[]
  readonly description: string
}

export type ReferenceSampleKey = 'singleFrame' | 'vfrTimeline' | 'fastCutThreeShot'

const FAST_CUT_FRAME_PTS_MS: readonly number[] = Array.from({ length: 150 }, (_, index) => index * 40)

/**
 * Deterministic offline reference video specs covering REF §3.1 and §10:
 * 1. `singleFrame`: 1-frame clip (40 ms) testing single-frame sampling and no-camera-motion limitation.
 * 2. `vfrTimeline`: true VFR clip (3700 ms, 11 frames with 500/200/400 ms frame steps) testing PTS dedup and sub-range clamping.
 * 3. `fastCutThreeShot`: 3-shot 6000 ms clip with a 320 ms fast-cut middle shot (`[2400, 2720)`), testing multi-batch overlap and fast-cut risk.
 */
export const REFERENCE_SAMPLE_SPECS: Record<ReferenceSampleKey, ReferenceSampleSpec> = {
  singleFrame: {
    key: 'singleFrame',
    fileName: 'ref-single-frame.mp4',
    width: 320,
    height: 180,
    durationMs: 40,
    isVfr: false,
    expectedFramePtsMs: [0],
    shots: [
      { label: 'shot-1-red', startMs: 0, endMs: 40, dominantChannel: 'r' },
    ],
    samplingRanges: [
      {
        name: 'full-single-frame',
        range: { startMs: 0, endMs: 40 },
        maxFrames: 8,
        expectedSamplePtsMs: [0],
      },
    ],
    description: '单帧短片（40 ms，1 帧，纯红），验证单帧采样与无法判断运镜局限标记',
  },
  vfrTimeline: {
    key: 'vfrTimeline',
    fileName: 'ref-vfr-timeline.mp4',
    width: 320,
    height: 180,
    durationMs: 3700,
    isVfr: true,
    expectedFramePtsMs: [0, 500, 1000, 1500, 1700, 1900, 2100, 2300, 2500, 2900, 3300],
    shots: [
      { label: 'vfr-red-2fps', startMs: 0, endMs: 1500, dominantChannel: 'r' },
      { label: 'vfr-blue-5fps', startMs: 1500, endMs: 2500, dominantChannel: 'b' },
      { label: 'vfr-green-2.5fps', startMs: 2500, endMs: 3700, dominantChannel: 'g' },
    ],
    samplingRanges: [
      {
        name: 'full-vfr-dense-dedup',
        range: { startMs: 0, endMs: 3700 },
        maxFrames: 16,
        expectedSamplePtsMs: [0, 500, 1000, 1500, 1700, 1900, 2100, 2300, 2500, 2900, 3300],
      },
      {
        name: 'subrange-vfr-clamped',
        range: { startMs: 1000, endMs: 2800 },
        maxFrames: 8,
        expectedSamplePtsMs: [1000, 1500, 1700, 1900, 2100, 2500],
      },
    ],
    description: '变帧率三段素材（3700 ms，11 帧，步长 500/200/400 ms），验证按实际显示时间去重排序与子区间裁剪',
  },
  fastCutThreeShot: {
    key: 'fastCutThreeShot',
    fileName: 'ref-fast-cut-three-shot.mp4',
    width: 320,
    height: 180,
    durationMs: 6000,
    isVfr: false,
    expectedFramePtsMs: FAST_CUT_FRAME_PTS_MS,
    shots: [
      { label: 'shot-1-red', startMs: 0, endMs: 2400, dominantChannel: 'r' },
      { label: 'shot-2-blue-fast-cut', startMs: 2400, endMs: 2720, dominantChannel: 'b' },
      { label: 'shot-3-green', startMs: 2720, endMs: 6000, dominantChannel: 'g' },
    ],
    samplingRanges: [
      {
        name: 'full-coarse-misses-fast-cut',
        range: { startMs: 0, endMs: 6000 },
        maxFrames: 16,
        expectedSamplePtsMs: [0, 360, 760, 1160, 1560, 1960, 2360, 2760, 3160, 3560, 3960, 4360, 4760, 5160, 5560, 5960],
      },
      {
        name: 'full-dense-catches-fast-cut',
        range: { startMs: 0, endMs: 6000 },
        maxFrames: 26,
        expectedSamplePtsMs: [
          0, 200, 440, 680, 920, 1160, 1400, 1640, 1880, 2120, 2360, 2600, 2840,
          3080, 3320, 3560, 3800, 4040, 4280, 4520, 4760, 5000, 5240, 5480, 5720, 5960,
        ],
      },
      {
        name: 'subrange-around-fast-cut',
        range: { startMs: 1200, endMs: 4200 },
        maxFrames: 12,
        expectedSamplePtsMs: [1200, 1440, 1720, 2000, 2240, 2520, 2800, 3080, 3320, 3600, 3880, 4160],
      },
    ],
    description: '快切三镜素材（6000 ms，25 fps，红 2400 ms + 蓝快切 320 ms + 绿 3280 ms），验证末端帧、快切漏检风险与多批重叠',
  },
}

export interface GeneratedReferenceSample {
  readonly spec: ReferenceSampleSpec
  readonly path: string
  readonly durationMs: number
  readonly width: number
  readonly height: number
  readonly avgFrameRate: string
  readonly rFrameRate: string
  readonly actualFramePtsMs: readonly number[]
}

export type GeneratedReferenceSamples = Record<ReferenceSampleKey, GeneratedReferenceSample>

interface FfprobeFormatStreamPayload {
  format?: { duration?: string }
  streams?: Array<{
    codec_type?: string
    width?: number
    height?: number
    avg_frame_rate?: string
    r_frame_rate?: string
  }>
}

function buildEncodeArgs(key: ReferenceSampleKey, outputPath: string): string[] {
  switch (key) {
    case 'singleFrame':
      return [
        '-v', 'error', '-y',
        '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=25:d=0.04',
        '-frames:v', '1',
        '-video_track_timescale', '1000',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        outputPath,
      ]
    case 'vfrTimeline':
      return [
        '-v', 'error', '-y',
        '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=2:d=1.5',
        '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=5:d=1.0',
        '-f', 'lavfi', '-i', 'color=c=green:s=320x180:r=2.5:d=1.2',
        '-filter_complex',
        '[0:v]settb=1/1000,setpts=N*500[v0];[1:v]settb=1/1000,setpts=N*200[v1];[2:v]settb=1/1000,setpts=N*400[v2];[v0][v1][v2]concat=n=3:v=1:a=0[v]',
        '-map', '[v]',
        '-fps_mode', 'passthrough',
        '-video_track_timescale', '1000',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        outputPath,
      ]
    case 'fastCutThreeShot':
      return [
        '-v', 'error', '-y',
        '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=25:d=2.4',
        '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=25:d=0.32',
        '-f', 'lavfi', '-i', 'color=c=green:s=320x180:r=25:d=3.28',
        '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
        '-map', '[v]',
        '-video_track_timescale', '1000',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        outputPath,
      ]
  }
}

/**
 * Generate all three deterministic offline reference video fixtures inside `outputDir`
 * using the managed `@hua/ffmpeg` Host service, and probe their container metadata and actual frame PTS.
 */
export async function generateReferenceSamples(
  managed: ManagedFfmpegHandle,
  outputDir: string,
  signal?: AbortSignal,
): Promise<GeneratedReferenceSamples> {
  await mkdir(outputDir, { recursive: true })
  const keys: ReferenceSampleKey[] = ['singleFrame', 'vfrTimeline', 'fastCutThreeShot']
  const entries: Partial<GeneratedReferenceSamples> = {}

  for (const key of keys) {
    const spec = REFERENCE_SAMPLE_SPECS[key]
    const filePath = join(outputDir, spec.fileName)
    await managed.ffmpeg.run(buildEncodeArgs(key, filePath), signal ? { signal } : {})

    const rawProbe = await managed.ffmpeg.probe(filePath, signal ?? AbortSignal.timeout(30_000)) as FfprobeFormatStreamPayload
    const videoStream = rawProbe.streams?.find(stream => stream.codec_type === 'video')
    if (!videoStream || !videoStream.width || !videoStream.height) {
      throw new Error(`Missing video stream metadata for sample ${key}`)
    }
    const durationSec = Number(rawProbe.format?.duration ?? 0)
    const durationMs = Math.round(durationSec * 1000)
    const actualFramePtsMs = await managed.probeFramePtsMs(filePath, signal)

    entries[key] = {
      spec,
      path: filePath,
      durationMs,
      width: videoStream.width,
      height: videoStream.height,
      avgFrameRate: videoStream.avg_frame_rate ?? '0/0',
      rFrameRate: videoStream.r_frame_rate ?? '0/0',
      actualFramePtsMs,
    }
  }

  return entries as GeneratedReferenceSamples
}
