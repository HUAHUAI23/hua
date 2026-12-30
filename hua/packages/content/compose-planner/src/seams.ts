/**
 * 接续镜头接缝对齐纯计算（沿用 mina 设计稿 37 §8）。
 * 纯逻辑移植自 reference/mina/apps/api/src/modules/agent-capabilities/video-studio/tools/generation.ts 的 junctionTrims。
 */
import type { ShotId } from '@hua/contracts'

const FALLBACK_CONTINUATION_FPS = 24

/** 计算接缝裁剪所需的单镜只读信息。 */
export interface JunctionShot {
  readonly shotId: ShotId
  readonly durationMs: number
  readonly fps?: number | null
  readonly continuesShotId?: ShotId
  /** 该镜视频是否确以所接续前驱当前版本的尾帧开场。 */
  readonly opensOnContinuedTail?: boolean
  /** 该镜作为前驱时，尾帧距离其视频末尾的毫秒偏移；0 表示取末帧。 */
  readonly tailOffsetMs?: number
}

/** 单个镜头由接缝对齐引入的入出点建议；缺省字段表示沿用原件边界。 */
export interface JunctionTrim {
  readonly inMs?: number
  readonly outMs?: number
}

/**
 * 为相邻且确认以前驱当前尾帧开场的接续镜头计算接缝裁剪：
 * 前驱剪至接缝帧（偏移为 0 时不剪），接续镜头从第二帧开始，避免接缝重复帧。
 * 不相邻、前驱已换版或未确认以前驱尾帧开场时按原样拼接。
 * @param shots - 按成片播放顺序排列的镜头信息。
 * @returns 与输入等长的接缝入出点建议数组。
 */
export function computeJunctionTrims(shots: readonly JunctionShot[]): JunctionTrim[] {
  const trims: Array<{ inMs?: number; outMs?: number }> = shots.map(() => ({}))
  for (let index = 1; index < shots.length; index++) {
    const current = shots[index]
    const previous = shots[index - 1]
    const currentTrim = trims[index]
    const previousTrim = trims[index - 1]
    if (!current || !previous || !currentTrim || !previousTrim) continue
    if (current.continuesShotId !== previous.shotId || !current.opensOnContinuedTail) continue

    const fps = current.fps && current.fps > 0 ? current.fps : FALLBACK_CONTINUATION_FPS
    // 向下取整保证第二帧时刻落在单帧周期之内，跳过重复的接缝首帧。
    const startMs = Math.max(1, Math.floor(1000 / fps))
    if (startMs < current.durationMs) {
      currentTrim.inMs = startMs
    }

    const offsetMs = previous.tailOffsetMs ?? 0
    if (offsetMs > 0 && previous.durationMs > offsetMs) {
      const endMs = Math.round(previous.durationMs - offsetMs)
      if (endMs > (previousTrim.inMs ?? 0)) {
        previousTrim.outMs = endMs
      }
    }
  }
  return trims
}
