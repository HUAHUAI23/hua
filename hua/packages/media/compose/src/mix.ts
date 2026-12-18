/** CMP-3c 音频时间线和多轨混音的 FFmpeg 图。 */
import { stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { Ffmpeg } from '@hua/ffmpeg'
import type { LocalTaskExecution } from '@hua/gen-tasks'
import { ComposeError } from './contract.ts'
import { timelineDurationMs, type EditList } from './edl.ts'

/** CMP 音频中间格式的固定采样率。 */
export const COMPOSE_AUDIO_RATE = 48_000
/** CMP 音频中间格式的固定声道布局。 */
export const COMPOSE_AUDIO_LAYOUT = 'stereo'
/** 硬切仍保持原时长，叠化区使用 EDL 指定的交叉淡化。 */

function seconds(milliseconds: number): string {
  return (milliseconds / 1000).toFixed(6)
}

function gain(value: number): string {
  return value.toFixed(6)
}

/**
 * 生成 CMP 音频时间线的 filter_complex 片段。
 *
 * 输入按约定排列为规范化视频片段，再排列 EDL 的附加音轨。规范化片段已经
 * 为无声或静音镜头提供等长静音，因此这里只负责时间线叠化和附加轨混音。
 * @param edl - 已通过 EDL schema 的清单。
 * @returns 供 FFmpeg 使用的音频 filter_complex 字符串。
 */
export function audioGraphFor(edl: EditList): string {
  const durationMs = timelineDurationMs(edl.clips)
  const graph: string[] = []
  const clipLengths = edl.clips.map(clip => clip.outMs - clip.inMs)

  for (const [index, length] of clipLengths.entries()) {
    graph.push(
      `[${index}:a:0]atrim=duration=${seconds(length)},asetpts=PTS-STARTPTS,`
      + `aresample=${COMPOSE_AUDIO_RATE},aformat=sample_fmts=fltp:channel_layouts=${COMPOSE_AUDIO_LAYOUT}[clip${index}]`,
    )
    if (index === 0) continue
    const previous = edl.clips[index - 1]
    if (!previous) throw new Error('Missing previous clip for audio timeline')
    const overlap = previous.dissolveMs
    const prior = index === 1 ? 'clip0' : `timeline${index - 1}`
    const output = `timeline${index}`
    graph.push(overlap > 0
      ? `[${prior}][clip${index}]acrossfade=d=${seconds(overlap)}:c1=tri:c2=tri[${output}]`
      : `[${prior}][clip${index}]concat=n=2:v=0:a=1[${output}]`)
  }

  const timeline = edl.clips.length === 1 ? 'clip0' : `timeline${edl.clips.length - 1}`
  const tracks: string[] = []
  const inputOffset = edl.clips.length
  for (const [index, track] of edl.tracks.entries()) {
    const label = `track${index}`
    graph.push(
      `[${inputOffset + index}:a:0]atrim=start=${seconds(track.inMs)}:end=${seconds(track.outMs)},`
      + `asetpts=PTS-STARTPTS,aresample=${COMPOSE_AUDIO_RATE},`
      + `aformat=sample_fmts=fltp:channel_layouts=${COMPOSE_AUDIO_LAYOUT},`
      + `volume=${gain(track.gain)},adelay=${track.atMs}:all=1,apad,atrim=duration=${seconds(durationMs)}[${label}]`,
    )
    tracks.push(label)
  }

  const inputs = [timeline, ...tracks]
  if (inputs.length === 1) {
    graph.push(`[${timeline}]alimiter=limit=0.95,apad,atrim=duration=${seconds(durationMs)}[audio]`)
  } else {
    graph.push(
      `[${inputs.join('][' )}]amix=inputs=${inputs.length}:duration=longest:dropout_transition=0:normalize=0,`
      + `alimiter=limit=0.95,apad,atrim=duration=${seconds(durationMs)}[audio]`,
    )
  }
  return graph.join(';')
}

/** 音频混音阶段所需的 Host 文件和 TSK 进度通道。 */
export interface MixAudioOptions {
  readonly ffmpeg: Ffmpeg
  readonly execution: LocalTaskExecution
  readonly edl: EditList
  readonly normalized: readonly string[]
  readonly trackPaths: readonly string[]
  readonly directory: string
  readonly bitrate: number
}

/**
 * 将规范化片段和附加音轨混成与画面等长的 AAC 文件。
 * @param options - FFmpeg、执行代次、输入文件和输出码率。
 * @returns 私有执行目录内的音频文件绝对路径。
 */
export async function mixAudio(options: MixAudioOptions): Promise<string> {
  const { ffmpeg, execution, edl, normalized, trackPaths, directory, bitrate } = options
  const { signal } = execution
  if (normalized.length !== edl.clips.length || trackPaths.length !== edl.tracks.length) {
    throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'mix' })
  }
  if (!normalized.every(isAbsolute) || !trackPaths.every(isAbsolute) || !isAbsolute(directory)) {
    throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'mix' })
  }
  const output = join(directory, 'audio.m4a')
  execution.reportProgress({ stage: 'mix', completed: 0, total: 1 })
  signal.throwIfAborted()
  await ffmpeg.run([
    ...normalized.flatMap(path => ['-protocol_whitelist', 'file', '-i', path]),
    ...trackPaths.flatMap(path => ['-protocol_whitelist', 'file', '-i', path]),
    '-filter_complex', audioGraphFor(edl), '-map', '[audio]', '-vn',
    '-c:a', 'aac', '-b:a', String(bitrate), '-ar', String(COMPOSE_AUDIO_RATE), '-ac', '2',
    '-movflags', '+faststart', output,
  ], { signal })
  signal.throwIfAborted()
  if (!(await stat(output)).size) throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'mix' })
  execution.reportProgress({ stage: 'mix', completed: 1, total: 1 })
  return output
}
