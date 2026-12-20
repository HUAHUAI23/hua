/** 成片入队前，用发行包实际编码并回读一段本地 MP4。 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { checkCaptionFrames, verifyCaptionFont } from './captions.ts'
import type { Ffmpeg } from './index.ts'

function sample(dissolve: boolean, output: string) {
  const audio = 'anullsrc=r=48000:cl=stereo:d=0.3'
  const inputs = ['color=black:s=320x180:r=30:d=0.3', audio]
  if (dissolve) inputs.push('color=white:s=320x180:r=30:d=0.3', audio)
  return [
    ...inputs.flatMap(source => ['-f', 'lavfi', '-i', source]),
    ...(dissolve ? [
      '-filter_complex', '[0:v][2:v]xfade=transition=fade:duration=0.2:offset=0.1,format=yuv420p[v];'
        + '[1:a][3:a]acrossfade=d=0.2:c1=tri:c2=tri[a]',
      '-map', '[v]', '-map', '[a]',
    ] : []),
    '-c:v', 'h264', '-c:a', 'aac', '-movflags', '+faststart', '-f', 'mp4', output,
  ]
}

function hasStreams(result: unknown) {
  if (!result || typeof result !== 'object' || !('streams' in result) || !Array.isArray(result.streams)) return false
  const codecs = result.streams.map((stream: unknown) =>
    stream && typeof stream === 'object' && 'codec_name' in stream ? stream.codec_name : null)
  return codecs.includes('h264') && codecs.includes('aac')
}

/**
 * 缺少资源或清单所需能力时抛出 HUA_COMPOSE_UNSUPPORTED。保留调用方取消与进程超时原因。
 * @param ffmpeg - Host 的 ctx.ffmpeg。
 * @param needs - 清单使用的可选效果。
 * @param signal - 取消本次探测。
 */
export async function checkComposeCapabilities(ffmpeg: Ffmpeg, needs: { dissolve: boolean; captions: boolean }, signal: AbortSignal) {
  signal.throwIfAborted()
  try {
    const paths = ffmpeg.resolve()
    if (needs.captions) await verifyCaptionFont(dirname(dirname(paths.ffmpeg)))
    const dir = await mkdtemp(join(tmpdir(), 'hua-ffmpeg-'))
    try {
      if (needs.captions) await checkCaptionFrames(ffmpeg, dir, signal)
      const output = join(dir, 'sample.mp4')
      await ffmpeg.run(sample(needs.dissolve, output), { signal })
      if (!hasStreams(await ffmpeg.probe(output, signal))) throw new Error('Missing H.264 or AAC stream')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof DOMException && (cause.name === 'TimeoutError' || cause.name === 'AbortError')) throw cause
    if (cause instanceof Error && 'code' in cause && (cause.code === 'ENOSPC' || cause.code === 'HUA_FFMPEG_NO_SPACE')) {
      throw new HarnessError('Insufficient space for FFmpeg sample', 'HUA_COMPOSE_NO_SPACE', { cause })
    }
    throw new HarnessError('FFmpeg compose capability check failed', 'HUA_COMPOSE_UNSUPPORTED', { cause })
  }
}
