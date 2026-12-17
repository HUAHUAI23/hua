import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EditListSchema, type EditList } from '@hua/compose'
import type { MediaObjectId } from '@hua/ids'
import { escapeSubtitlesFilterPath, type ManagedFfmpegHandle } from './managed-ffmpeg.ts'

export interface HeterogeneousSampleSpec {
  readonly key: 'landscape24fpsAudio' | 'portrait25fpsSilent' | 'landscape30fpsCjk' | 'bgmAudio'
  readonly fileName: string
  readonly mime: 'video/mp4' | 'audio/mp4'
  readonly width: number | null
  readonly height: number | null
  readonly fps: number | null
  readonly durationMs: number
  readonly hasAudio: boolean
  readonly videoCodec: 'h264' | null
  readonly audioCodec: 'aac' | null
  readonly description: string
}

/**
 * Deterministic heterogeneous source media specs covering mixed frame rates (24/25/30 fps),
 * landscape & portrait orientations, silent video (no audio track), Chinese + special-character text,
 * and an audio-only BGM track.
 *
 * Adapted from `reference/mina/apps/api/src/modules/media-compose/compose-engine.test.ts` synthetic
 * lavfi fixture patterns, executed strictly through hua's managed `@hua/ffmpeg` Host service.
 */
export const HETEROGENEOUS_SAMPLE_SPECS = {
  landscape24fpsAudio: {
    key: 'landscape24fpsAudio',
    fileName: 'clip-a-landscape-24fps-audio.mp4',
    mime: 'video/mp4',
    width: 640,
    height: 360,
    fps: 24,
    durationMs: 5000,
    hasAudio: true,
    videoCodec: 'h264',
    audioCodec: 'aac',
    description: '横屏 640x360、24fps、5s、纯红底、440Hz 立体声原声',
  },
  portrait25fpsSilent: {
    key: 'portrait25fpsSilent',
    fileName: 'clip-b-portrait-25fps-silent.mp4',
    mime: 'video/mp4',
    width: 360,
    height: 640,
    fps: 25,
    durationMs: 4000,
    hasAudio: false,
    videoCodec: 'h264',
    audioCodec: null,
    description: '竖屏 360x640、25fps、4s、纯蓝底、无音轨（静音）',
  },
  landscape30fpsCjk: {
    key: 'landscape30fpsCjk',
    fileName: 'clip-c-landscape-30fps-cjk.mp4',
    mime: 'video/mp4',
    width: 640,
    height: 360,
    fps: 30,
    durationMs: 2000,
    hasAudio: true,
    videoCodec: 'h264',
    audioCodec: 'aac',
    description: '横屏 640x360、30fps、2s、随包中文字体烧录中文与特殊字符、660Hz 立体声',
  },
  bgmAudio: {
    key: 'bgmAudio',
    fileName: 'track-bgm-48k-stereo.m4a',
    mime: 'audio/mp4',
    width: null,
    height: null,
    fps: null,
    durationMs: 3000,
    hasAudio: true,
    videoCodec: null,
    audioCodec: 'aac',
    description: '纯音频 MP4、48kHz 立体声、3s、880Hz 配乐轨',
  },
} as const satisfies Record<string, HeterogeneousSampleSpec>

export type HeterogeneousSampleKey = keyof typeof HETEROGENEOUS_SAMPLE_SPECS

export type GeneratedHeterogeneousSamples = Readonly<Record<HeterogeneousSampleKey, string>>

export interface CanonicalCaptionCue {
  readonly startMs: number
  readonly endMs: number
  readonly text: string
}

/**
 * Canonical captions for the 5s + 4s dissolve 1s (= 8s) composition fixture.
 * Covers Chinese characters, multi-line wrapping, and ASS/libass style-tag escaping (`{...}`).
 */
export const CANONICAL_DISSOLVE_8S_CAPTIONS: readonly CanonicalCaptionCue[] = [
  { startMs: 1000, endMs: 3000, text: '镜头一：雨夜老港口\n第二行字幕' },
  { startMs: 5200, endMs: 7200, text: '镜头二：{特殊}&转义 100%' },
] as const

/**
 * Build and validate the canonical CMP.md §3 EditList (5s + 4s with 1s dissolve = 8s)
 * against `@hua/compose`'s `EditListSchema`.
 */
export function buildCanonicalDissolve8sEdl(mediaIds: {
  readonly clipA: MediaObjectId
  readonly clipB: MediaObjectId
  readonly bgm: MediaObjectId
}): EditList {
  return EditListSchema.parse({
    version: 1,
    clips: [
      { mediaId: mediaIds.clipA, inMs: 0, outMs: 5000, audio: 'keep', dissolveMs: 1000 },
      { mediaId: mediaIds.clipB, inMs: 0, outMs: 4000, audio: 'mute', dissolveMs: 0 },
    ],
    tracks: [
      { mediaId: mediaIds.bgm, inMs: 0, outMs: 2000, atMs: 6000, gain: 0.8 },
    ],
    captions: CANONICAL_DISSOLVE_8S_CAPTIONS.map(cue => ({ ...cue })),
    output: { size: '1920x1080', fps: 30, format: 'mp4' },
  })
}

/**
 * Escape plain subtitle text for ASS dialogue lines so control characters and `{style}` override tags
 * render as literal text while preserving explicit newlines.
 */
export function escapeAssText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\n/g, '\\N')
}

function formatAssTimestamp(ms: number): string {
  const centiseconds = Math.round(ms / 10)
  const cs = centiseconds % 100
  const totalSeconds = Math.floor(centiseconds / 100)
  const seconds = totalSeconds % 60
  const totalMinutes = Math.floor(totalSeconds / 60)
  const minutes = totalMinutes % 60
  const hours = Math.floor(totalMinutes / 60)
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

/** Build a self-contained ASS document referencing the pinned `Noto Sans CJK SC` font. */
export function buildAssDocument(
  cues: readonly CanonicalCaptionCue[],
  resolution: { readonly width: number; readonly height: number },
  fontSize = 64,
): string {
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${resolution.width}`,
    `PlayResY: ${resolution.height}`,
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,Noto Sans CJK SC,${fontSize},&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,3,0,2,40,40,60,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ]
  const events = cues.map(cue =>
    `Dialogue: 0,${formatAssTimestamp(cue.startMs)},${formatAssTimestamp(cue.endMs)},Default,,0,0,0,,${escapeAssText(cue.text)}`,
  )
  return `${[...header, ...events].join('\n')}\n`
}

/**
 * Reproducibly generate all four heterogeneous source media fixtures into `outputDir`
 * using only the managed `@hua/ffmpeg` Host service.
 */
export async function generateHeterogeneousSamples(
  managed: ManagedFfmpegHandle,
  outputDir: string,
  signal: AbortSignal,
): Promise<GeneratedHeterogeneousSamples> {
  await mkdir(outputDir, { recursive: true })

  const clipAPath = join(outputDir, HETEROGENEOUS_SAMPLE_SPECS.landscape24fpsAudio.fileName)
  await managed.ffmpeg.run([
    '-y',
    '-f', 'lavfi', '-i', 'color=c=0xd02020:s=640x360:r=24:d=5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=5',
    '-filter_complex', '[1:a]volume=4,aformat=sample_fmts=fltp:channel_layouts=stereo[a]',
    '-map', '0:v:0', '-map', '[a]',
    '-c:v', 'h264', '-pix_fmt', 'yuv420p', '-r', '24',
    '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '128k',
    '-shortest', '-movflags', '+faststart', '-f', 'mp4', clipAPath,
  ], { signal })

  const clipBPath = join(outputDir, HETEROGENEOUS_SAMPLE_SPECS.portrait25fpsSilent.fileName)
  await managed.ffmpeg.run([
    '-y',
    '-f', 'lavfi', '-i', 'color=c=0x2040d0:s=360x640:r=25:d=4',
    '-map', '0:v:0', '-an',
    '-c:v', 'h264', '-pix_fmt', 'yuv420p', '-r', '25',
    '-movflags', '+faststart', '-f', 'mp4', clipBPath,
  ], { signal })

  const clipCPath = join(outputDir, HETEROGENEOUS_SAMPLE_SPECS.landscape30fpsCjk.fileName)
  const clipCAssPath = join(outputDir, 'clip-c-cjk.ass')
  await writeFile(
    clipCAssPath,
    buildAssDocument(
      [{ startMs: 0, endMs: 2000, text: '中文样片：雨夜老港口\n{转义}&100%' }],
      { width: 640, height: 360 },
      36,
    ),
    { encoding: 'utf8', signal },
  )
  await managed.ffmpeg.run([
    '-y',
    '-f', 'lavfi', '-i', 'color=c=0x182028:s=640x360:r=30:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=2',
    '-filter_complex',
    `[0:v]subtitles=filename=${escapeSubtitlesFilterPath(clipCAssPath)}:fontsdir=fonts,format=yuv420p[v];`
      + '[1:a]aformat=sample_fmts=fltp:channel_layouts=stereo[a]',
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'h264', '-pix_fmt', 'yuv420p', '-r', '30',
    '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '128k',
    '-shortest', '-movflags', '+faststart', '-f', 'mp4', clipCPath,
  ], { signal, fontConfigFile: managed.fontConfigFile })

  const bgmPath = join(outputDir, HETEROGENEOUS_SAMPLE_SPECS.bgmAudio.fileName)
  await managed.ffmpeg.run([
    '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=3',
    '-filter_complex', '[0:a]volume=4,aformat=sample_fmts=fltp:channel_layouts=stereo[a]',
    '-map', '[a]', '-vn',
    '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '128k',
    '-movflags', '+faststart', '-f', 'mp4', bgmPath,
  ], { signal })

  return {
    landscape24fpsAudio: clipAPath,
    portrait25fpsSilent: clipBPath,
    landscape30fpsCjk: clipCPath,
    bgmAudio: bgmPath,
  }
}

/**
 * Render the canonical CMP.md §3 8-second fixture (`5s landscape 24fps audio` + `4s portrait 25fps silent`
 * with `1s dissolve` + BGM mixed at `6000..8000 ms` + burned-in Chinese captions) using managed `@hua/ffmpeg`.
 */
export async function generateDissolve8sFixture(
  managed: ManagedFfmpegHandle,
  samples: Pick<GeneratedHeterogeneousSamples, 'landscape24fpsAudio' | 'portrait25fpsSilent' | 'bgmAudio'>,
  outputDir: string,
  signal: AbortSignal,
): Promise<string> {
  await mkdir(outputDir, { recursive: true })

  const assPath = join(outputDir, 'dissolve-8s-captions.ass')
  await writeFile(
    assPath,
    buildAssDocument(CANONICAL_DISSOLVE_8S_CAPTIONS, { width: 1920, height: 1080 }, 72),
    { encoding: 'utf8', signal },
  )

  const outputPath = join(outputDir, 'compose-dissolve-8s.mp4')
  const filterGraph = [
    '[0:v]fps=30,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS[v0]',
    '[1:v]fps=30,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS[v1]',
    `[v0][v1]xfade=transition=fade:duration=1:offset=4,subtitles=filename=${escapeSubtitlesFilterPath(assPath)}:fontsdir=fonts,format=yuv420p[vout]`,
    '[0:a]atrim=start=0:end=5,asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a0]',
    '[2:a]atrim=start=0:end=4,asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a1]',
    '[a0][a1]acrossfade=d=1:c1=tri:c2=tri[abase]',
    '[3:a]atrim=start=0:end=2,asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=0.8,adelay=6000|6000[abgm]',
    '[abase][abgm]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.98,atrim=start=0:end=8,asetpts=PTS-STARTPTS[aout]',
  ].join(';')

  await managed.ffmpeg.run([
    '-y',
    '-i', samples.landscape24fpsAudio,
    '-i', samples.portrait25fpsSilent,
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=4',
    '-i', samples.bgmAudio,
    '-filter_complex', filterGraph,
    '-map', '[vout]', '-map', '[aout]',
    '-c:v', 'h264', '-pix_fmt', 'yuv420p', '-r', '30',
    '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '160k',
    '-movflags', '+faststart', '-f', 'mp4', outputPath,
  ], { signal, fontConfigFile: managed.fontConfigFile })

  return outputPath
}
