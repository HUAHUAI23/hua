/** 将等距目标映射到半开选段内可由 MED 按整数毫秒取得的显示帧。 */
import { RangeMsSchema, ReferenceVideoError, type RangeMs } from '@hua/reference-video'
import { z } from 'zod'

/** Host 在创建采样服务时校验，避免按未受限的区间分配时间点。 */
export const SamplingConfig = z.strictObject({
  maxDurationMs: z.int().positive().default(120_000),
  maxFrames: z.int().positive().max(1024).default(48),
})

/**
 * 移植 mina segments.ts 的分析密度与 evenlySpaced 首尾取点规则。
 * @param input - 原片整数毫秒区间。
 * @param durationMs - 原片探测时长。
 * @param config - 已校验的 Host 上限。
 * @returns 独立的选段快照与包含两端的目标毫秒。
 */
export function planSampling(input: RangeMs, durationMs: number, config: z.output<typeof SamplingConfig>) {
  const result = RangeMsSchema.safeParse(input)
  if (!result.success || result.data.endMs > durationMs) throw new ReferenceVideoError('HUA_REF_INVALID_RANGE')
  const range = result.data
  const length = range.endMs - range.startMs
  if (length > config.maxDurationMs) throw new ReferenceVideoError('HUA_REF_INPUT_LIMIT')
  const count = Math.min(length, config.maxFrames, Math.max(4, Math.round(length / 500)))
  const targets = Array.from({ length: count }, (_, index) =>
    range.startMs + Math.round(index * (length - 1) / Math.max(1, count - 1)))
  return { range, targets }
}

/**
 * MED 的 frames 时间是请求值。另读解码 PTS，避免用平均帧率推算变帧率视频。
 * @param path - MED 校验过的本地原件路径。
 * @param range - 以原片为基准的选段。
 * @returns 仅输出相对原片起点的帧元数据，Host 限制输出大小与超时。
 */
export function timingArgs(path: string, range: RangeMs): string[] {
  const trim = `trim=start_pts=${range.startMs * 1000}:end_pts=${range.endMs * 1000}`
  return [
    '-v', 'error', '-protocol_whitelist', 'file', '-copyts', '-start_at_zero',
    '-ss', (range.startMs / 1000).toFixed(3),
    '-noautorotate', '-i', path, '-map', '0:V:0', '-an', '-sn', '-dn',
    '-vf', `settb=AVTB,${trim},metadata=mode=add:key=ref:value=1,metadata=mode=print:key=ref:file=-`,
    '-fps_mode', 'passthrough', '-f', 'null', '-',
  ]
}

/**
 * @param output - FFmpeg metadata 输出，时间基为微秒。
 * @param plan - 原片选段与等距目标。
 * @returns 每个目标上正在显示的帧。起点处若只有区间外的帧，取区间内首帧。
 */
export function displayTimes(output: string, plan: ReturnType<typeof planSampling>): number[] {
  const { range, targets } = plan
  const times = new Set<number>()
  for (const line of output.split(/\r?\n/)) {
    if (!line || line === 'ref=1') continue
    const match = /^frame:\s*\d+\s+pts:\s*(-?\d+)\s+pts_time:/.exec(line)
    const pts = Number(match?.[1])
    if (!Number.isSafeInteger(pts)) throw new ReferenceVideoError('HUA_REF_SAMPLE_FAILED')
    // 向上取整到第一毫秒，向下取整会让 MED 解出上一帧。
    const ms = Math.ceil(pts / 1000)
    if (pts >= range.startMs * 1000 && ms < range.endMs) times.add(ms)
  }
  const sorted = [...times].sort((a, b) => a - b)
  const first = sorted[0]
  if (first === undefined) throw new ReferenceVideoError('HUA_REF_SAMPLE_FAILED')
  return [...new Set(targets.map(target => sorted.findLast(ms => ms <= target) ?? first))]
}
