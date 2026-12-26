/** 校验分批视觉回复，并将成功区间合并为供预览的半开分镜。 */
import { ShotSchema, ReferenceVideoError, type RangeMs, type Sample, type Shot } from '@hua/reference-video'
import { observations, summarize } from './brief.ts'
import { z } from 'zod'

/** 模型对一个切点之后镜头的描述。切点必须来自对应批次的实际采样时间。 */
export const VisionCutSchema = z.strictObject({
  timeMs: z.number().int().nonnegative(),
  framing: z.string(), camera: z.string(), action: z.string(), transition: z.string(),
  refs: z.array(z.string()), imagePrompt: z.string().optional(), videoPrompt: z.string().min(1).refine(value => value.trim().length > 0), limitations: z.array(z.string()),
})

/** 单批结果保留解析失败状态，成功输出按切点时间排序。 */
export type VisionBatchReply =
  | { readonly state: 'succeeded'; readonly overview?: z.output<typeof observations>; readonly cuts: readonly z.output<typeof VisionCutSchema>[] }
  | { readonly state: 'failed' }

/** 一个未完成区间的本地预览缺口。 */
export interface VisionGap extends RangeMs {
  readonly batch: number
}

/** 合并结果可预览成功批次，存在缺口时整体禁止采纳。 */
export interface VisionMerge {
  readonly shots: readonly Shot[]
  readonly gaps: readonly VisionGap[]
  readonly limitations: readonly string[]
  readonly overview: z.output<typeof observations>
  readonly adoptable: boolean
}

const MIN_SHOT_MS = 400

/**
 * @param range - 原片上的半开分析区间。
 * @param sample - 当前获批的采样帧。
 * @param batches - 与报价计划顺序一致的帧批次。
 * @param replies - 每批解析结果，失败项保留预览缺口。
 * @param newShotId - Host 提供的镜号分配器。
 * @returns 连续成功区间的预览分镜、坏批缺口和快切提示。
 */
export function mergeVisionBatches(
  range: RangeMs,
  sample: Sample,
  batches: readonly (readonly Sample['frames'][number][])[],
  replies: readonly VisionBatchReply[],
  newShotId: () => Shot['shotId'],
): VisionMerge {
  if (batches.length !== replies.length || batches.length === 0) throw new ReferenceVideoError('HUA_REF_INVALID_OUTPUT')
  const frameTimes = new Set(sample.frames.map(frame => frame.timeMs))
  const merged = new Map<number, { cut: z.output<typeof VisionCutSchema>; batch: number }>()
  const gaps: VisionGap[] = []
  const limitations = new Set<string>()

  for (let index = 0; index < batches.length; index += 1) {
    const frames = batches[index]
    const reply = replies[index]
    if (!frames || !reply) throw new ReferenceVideoError('HUA_REF_INVALID_OUTPUT', { batch: index })
    const firstFrame = frames[0]
    const lastFrame = frames.at(-1)
    if (!firstFrame || !lastFrame) throw new ReferenceVideoError('HUA_REF_INVALID_OUTPUT', { batch: index })
    const startMs = index === 0 ? range.startMs : firstFrame.timeMs
    const endMs = index === batches.length - 1 ? range.endMs : lastFrame.timeMs
    if (startMs >= endMs || frames.some((frame, at) => !frameTimes.has(frame.timeMs)
      || (at > 0 && frame.timeMs <= (frames[at - 1]?.timeMs ?? -1)))) {
      throw new ReferenceVideoError('HUA_REF_INVALID_OUTPUT', { batch: index })
    }
    if (reply.state === 'failed') {
      gaps.push({ startMs, endMs, batch: index })
      limitations.add(`第 ${index + 1} 批分析失败，${startMs}–${endMs} 毫秒内容未解析`)
      continue
    }
    const allowed = new Set(frames.map(frame => frame.timeMs))
    let previous = -1
    for (const raw of reply.cuts) {
      const parsed = VisionCutSchema.safeParse(raw)
      if (!parsed.success || !allowed.has(raw.timeMs) || raw.timeMs < firstFrame.timeMs || raw.timeMs >= range.endMs
        || raw.timeMs <= previous) {
        throw new ReferenceVideoError('HUA_REF_INVALID_OUTPUT', { batch: index })
      }
      previous = raw.timeMs
      const pointMs = index === 0 && raw.timeMs === firstFrame.timeMs ? range.startMs : raw.timeMs
      const existing = merged.get(pointMs)
      if (!existing || existing.batch < index) merged.set(pointMs, { cut: parsed.data, batch: index })
    }
    if (index === 0 && reply.cuts[0]?.timeMs !== firstFrame.timeMs) {
      throw new ReferenceVideoError('HUA_REF_INVALID_OUTPUT', { batch: index })
    }
  }

  const cutPoints = [...merged.entries()].sort(([a], [b]) => a - b)
  const shots: Shot[] = []
  for (const [index, point] of cutPoints.entries()) {
    const [startMs, { cut, batch }] = point
    const nextCut = cutPoints[index + 1]?.[0] ?? range.endMs
    const nextGap = gaps.find(item => item.startMs > startMs)
    const next = Math.min(nextCut, nextGap?.startMs ?? range.endMs)
    if (gaps.some(item => startMs >= item.startMs && startMs < item.endMs)
      || startMs < range.startMs || next > range.endMs || next <= startMs) continue
    const limitationsForShot = [...cut.limitations]
    if (next - startMs < MIN_SHOT_MS) {
      limitationsForShot.push('镜头短于 400 毫秒，可能是快切或采样误差')
      limitations.add('存在短于 400 毫秒的相邻切点，请检查快切')
    }
    const frameMs = sample.frames.map(frame => frame.timeMs).filter(time => time >= startMs && time < next)
    const result = ShotSchema.safeParse({
      shotId: newShotId(), startMs, endMs: next, frameMs,
      framing: cut.framing, camera: cut.camera, action: cut.action, transition: cut.transition,
      refs: cut.refs, ...(cut.imagePrompt === undefined ? {} : { imagePrompt: cut.imagePrompt }),
      videoPrompt: cut.videoPrompt, limitations: limitationsForShot,
    })
    if (!result.success) throw new ReferenceVideoError('HUA_REF_INVALID_OUTPUT', { batch })
    shots.push(result.data)
  }
  const overview = summarize(replies.flatMap(reply => reply.state === 'succeeded' && reply.overview ? [reply.overview] : []))
  return { shots, gaps, overview, limitations: [...limitations], adoptable: gaps.length === 0 && shots.length > 0 }
}
