/** CMP-3d 字幕纯文本转义、随包字体核验与烧录。 */
import { constants } from 'node:fs'
import { access, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import type { Ffmpeg } from '@hua/ffmpeg'
import type { LocalTaskExecution } from '@hua/gen-tasks'
import { ComposeError } from './contract.ts'
import { outputDimensions, type EditList } from './edl.ts'

/** 随包中文字体文件名，与 @hua/ffmpeg 发行包一致。 */
export const COMPOSE_CAPTION_FONT_FILE = 'NotoSansCJK-Regular.ttc'
/** 随包字体在 ASS 样式中声明的字体族名。 */
export const COMPOSE_CAPTION_FONT_NAME = 'Noto Sans CJK SC'

const captionFontSize = 64

function isAbortOrSpaceError(cause: unknown): boolean {
  if (cause instanceof DOMException && (cause.name === 'AbortError' || cause.name === 'TimeoutError')) return true
  return cause instanceof Error && 'code' in cause && cause.code === 'ENOSPC'
}

/**
 * 按 ASS 数据语义转义纯文本字幕，保留显式换行并阻断控制字符和样式指令。
 * @param text - EDL 中的纯文本字幕内容。
 * @returns 可安全写入 ASS Dialogue 行的单行文本。
 */
export function escapeCaptionText(text: string): string {
  return text
    .replace(/\r\n?|\u2028|\u2029/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
    // libass 不把 \\ 视为单反斜杠转义，插入零宽空格可防止用户输入组成 \N/\n/\h/\{/\} 指令。
    .replace(/\\/g, '\\\u200b')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\n/g, '\\N')
}

/**
 * 将私有目录内的字幕路径按 FFmpeg 选项与滤镜图两层规则转义。
 * @param filePath - 本地 ASS 文件绝对路径。
 * @returns 可拼入 subtitles=filename=... 的转义路径。
 */
export function escapeSubtitlesFilterPath(filePath: string): string {
  return filePath.replace(/[\\':]/g, '\\$&').replace(/[\\'[\],;]/g, '\\$&')
}

function formatAssCentiseconds(centiseconds: number): string {
  const cs = centiseconds % 100
  const totalSeconds = Math.floor(centiseconds / 100)
  const seconds = totalSeconds % 60
  const totalMinutes = Math.floor(totalSeconds / 60)
  const minutes = totalMinutes % 60
  const hours = Math.floor(totalMinutes / 60)
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

/**
 * 为 EDL 字幕生成自包含 ASS 文档，仅引用随包中文字体。
 * @param edl - 已通过 EDL schema 的清单。
 * @returns UTF-8 ASS 文档文本。
 */
export function buildAssDocument(edl: EditList): string {
  const { width, height } = outputDimensions(edl.output.size)
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${COMPOSE_CAPTION_FONT_NAME},${captionFontSize},&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,3,0,2,40,40,60,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ]
  const events = edl.captions.map(cue => {
    const startCs = Math.round(cue.startMs / 10)
    const endCs = Math.max(startCs + 1, Math.round(cue.endMs / 10))
    return `Dialogue: 0,${formatAssCentiseconds(startCs)},${formatAssCentiseconds(endCs)},Default,,0,0,0,,${escapeCaptionText(cue.text)}`
  })
  return `${[...header, ...events].join('\n')}\n`
}

async function ensureBundledCaptionFont(ffmpeg: Ffmpeg, signal: AbortSignal): Promise<void> {
  try {
    const { ffmpeg: binaryPath } = ffmpeg.resolve()
    if (!isAbsolute(binaryPath)) {
      throw new Error('Missing absolute bundled FFmpeg binary path')
    }
    const fontPath = join(dirname(dirname(binaryPath)), 'fonts', COMPOSE_CAPTION_FONT_FILE)
    const info = await stat(fontPath)
    if (!info.isFile() || info.size <= 0) {
      throw new Error('Bundled caption font is missing or empty')
    }
    await access(fontPath, constants.R_OK)
  } catch (cause) {
    signal.throwIfAborted()
    if (isAbortOrSpaceError(cause)) throw cause
    throw new ComposeError('HUA_COMPOSE_UNSUPPORTED', { stage: 'subtitle', cause })
  }
}

async function ensureNonEmptyOutput(path: string, signal: AbortSignal): Promise<void> {
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size <= 0) {
      throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'subtitle' })
    }
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof ComposeError) throw cause
    if (isAbortOrSpaceError(cause)) throw cause
    throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'subtitle', cause })
  }
}

/** 字幕烧录阶段所需的 Host 文件、视频码率和 TSK 进度通道。 */
export interface BurnSubtitlesOptions {
  readonly ffmpeg: Ffmpeg
  readonly execution: LocalTaskExecution
  readonly edl: EditList
  readonly video: string
  readonly directory: string
  readonly bitrate: number
}

/**
 * 使用随包字体将纯文本字幕烧录到拼接画面；空字幕轨跳过烧录并原样返回视频路径。
 * @param options - FFmpeg、执行代次、输入视频、私有临时目录和目标视频码率。
 * @returns 供封装阶段使用的无声视频绝对路径。
 */
export async function burnSubtitles(options: BurnSubtitlesOptions): Promise<string> {
  const { ffmpeg, execution, edl, video, directory, bitrate } = options
  const { signal } = execution
  if (!isAbsolute(video) || !isAbsolute(directory)) {
    throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'subtitle' })
  }
  if (edl.captions.length === 0) return video

  signal.throwIfAborted()
  await ensureBundledCaptionFont(ffmpeg, signal)
  execution.reportProgress({ stage: 'subtitle', completed: 0, total: 1 })
  signal.throwIfAborted()

  const fontConfigFile = join(directory, 'fonts.conf')
  const assPath = join(directory, 'captions.ass')
  const output = join(directory, 'subtitled.mp4')
  await writeFile(fontConfigFile, '<fontconfig></fontconfig>', { encoding: 'utf8', signal })
  await writeFile(assPath, buildAssDocument(edl), { encoding: 'utf8', signal })
  signal.throwIfAborted()

  await ffmpeg.run([
    '-protocol_whitelist', 'file', '-i', video,
    '-vf', `subtitles=filename=${escapeSubtitlesFilterPath(assPath)}:fontsdir=fonts,format=yuv420p`,
    '-map', '0:v:0', '-an',
    '-r', String(edl.output.fps), '-c:v', 'h264', '-pix_fmt', 'yuv420p', '-b:v', String(bitrate),
    '-f', 'mp4', output,
  ], { signal, fontConfigFile })
  signal.throwIfAborted()
  await ensureNonEmptyOutput(output, signal)
  execution.reportProgress({ stage: 'subtitle', completed: 1, total: 1 })
  return output
}
