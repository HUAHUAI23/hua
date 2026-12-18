/** 在累计帧边界上拼接 MED 规范化的画面，音轨留给混音阶段。 */
import { rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Ffmpeg } from '@hua/ffmpeg'
import type { LocalTaskExecution } from '@hua/gen-tasks'
import { ComposeError } from './contract.ts'
import { placeClips, type EditList } from './edl.ts'

interface Picture {
  path: string
  start: number
  end: number
}

// 120 段最多两层，限制单个进程打开的解码器数量和命令行长度。
const batchSize = 12

function graphFor(parts: readonly Picture[], fps: number, origin: number) {
  const graph: string[] = []
  const seconds = (frames: number) => (frames / fps).toFixed(6)
  const clock = `settb=1/${fps},setpts=N`
  for (const [i, part] of parts.entries()) {
    // MED 按单段时长取整。补末帧再按累计边界裁剪，避免每次硬切都积累误差。
    graph.push(`[${i}:v:0]tpad=stop_mode=clone:stop=-1,trim=end_frame=${part.end - part.start},${clock}[v${i}]`)
    const prior = parts[i - 1]
    if (!prior) continue
    const overlap = prior.end - part.start
    const transition = overlap > 0
      ? `xfade=transition=fade:duration=${seconds(overlap)}:offset=${seconds(part.start - origin)}`
      : 'concat=n=2:v=1:a=0'
    const previous = i === 1 ? 'v0' : `j${i - 1}`
    graph.push(`[${previous}][v${i}]${transition},${clock}[j${i}]`)
  }
  const output = parts.length === 1 ? 'v0' : `j${parts.length - 1}`
  graph.push(`[${output}]format=yuv420p[out]`)
  return graph.join(';')
}

/**
 * 在私有执行目录内渲染无声画面。文件由本次执行持有，供后续封装使用。
 * @param ffmpeg - Host 受管进程服务。
 * @param execution - TSK 的取消与进度通道。
 * @param edl - 通过开工复查的清单。
 * @param paths - 按清单顺序排列的 MED 本地输出。
 * @param directory - 本代次的临时目录。
 * @param bitrate - 预检估算使用的视频码率。
 * @returns 拼接画面的绝对路径。
 */
export async function joinPictures(ffmpeg: Ffmpeg, execution: LocalTaskExecution, edl: EditList,
  paths: readonly string[], directory: string, bitrate: number): Promise<string> {
  const { signal } = execution
  const { fps } = edl.output
  const pictures = placeClips(edl.clips).map(({ startMs, frameCount }, index) => {
    const start = Math.round(startMs * fps / 1000)
    const path = paths[index]
    if (!path) throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'join', itemIndex: index })
    return { path, start, end: start + frameCount }
  })
  const total = pictures.length > batchSize ? Math.ceil(pictures.length / batchSize) + 1 : 1
  let completed = 0
  function report() {
    signal.throwIfAborted()
    execution.reportProgress({ stage: 'join', completed, total })
    signal.throwIfAborted()
  }
  async function render(parts: readonly Picture[]): Promise<Picture> {
    const path = join(directory, `picture-${completed}.mp4`)
    const first = parts[0]
    const last = parts.at(-1)
    if (!first || !last) throw new ComposeError('HUA_COMPOSE_INVALID_EDL', { stage: 'join' })
    const { start } = first
    const { end } = last
    await ffmpeg.run([
      ...parts.flatMap(part => ['-protocol_whitelist', 'file', '-f', 'mov', '-i', part.path]),
      '-filter_complex', graphFor(parts, fps, start), '-map', '[out]', '-an',
      '-r', String(fps), '-c:v', 'h264', '-b:v', String(bitrate), '-f', 'mp4', path,
    ], { signal })
    if (!(await stat(path)).size) throw new ComposeError('HUA_COMPOSE_INVALID_OUTPUT', { stage: 'join' })
    completed++
    report()
    return { path, start, end }
  }

  report()
  if (total === 1) return (await render(pictures)).path
  const batches: Picture[] = []
  for (let i = 0; i < pictures.length; i += batchSize) {
    batches.push(await render(pictures.slice(i, i + batchSize)))
  }
  const output = await render(batches)
  for (const batch of batches) await rm(batch.path)
  return output.path
}
