/** 计算节点表单 AI 的有界视频时间采样计划，并生成 FFmpeg PTS 选择表达式。 */

export const MAX_NODE_FORM_VISUAL_COUNT = 6
export const MIN_NODE_FORM_VIDEO_FRAME_RESERVE = 3

export interface VideoFrameSamplingOptions {
  intervalSeconds: number
  maxFrames: number
}

export interface VideoFrameSamplingPlan {
  effectiveIntervalSeconds: number
  frameCount: number
  reserveTail: boolean
  tailStartSeconds?: number
}

const finitePositive = (value: number | undefined): value is number =>
  value !== undefined && Number.isFinite(value) && value > 0

const boundedMaxFrames = (maxFrames: number): number =>
  Math.max(1, Math.min(MAX_NODE_FORM_VISUAL_COUNT, Math.floor(maxFrames)))

/**
 * 短视频按用户间隔取样并补尾帧；候选超预算时扩大有效间隔，仍然覆盖首尾。
 * 时长不可用时保留配置间隔，由 FFmpeg 帧数上限负责兜底。
 */
export const planVideoFrameSampling = (
  durationSeconds: number | undefined,
  options: VideoFrameSamplingOptions,
): VideoFrameSamplingPlan => {
  const intervalSeconds = Math.max(0.001, options.intervalSeconds)
  const maxFrames = boundedMaxFrames(options.maxFrames)
  if (!finitePositive(durationSeconds)) {
    return {
      effectiveIntervalSeconds: intervalSeconds,
      frameCount: maxFrames,
      reserveTail: false,
    }
  }
  if (maxFrames === 1 || durationSeconds <= 0.05) {
    return {
      effectiveIntervalSeconds: intervalSeconds,
      frameCount: 1,
      reserveTail: false,
    }
  }

  const regularFrameCount = Math.floor(durationSeconds / intervalSeconds) + 1
  const lastRegularTimestamp = (regularFrameCount - 1) * intervalSeconds
  const tailTolerance = Math.min(0.1, intervalSeconds / 4)
  const needsTail = durationSeconds - lastRegularTimestamp > tailTolerance
  const desiredFrameCount = regularFrameCount + (needsTail ? 1 : 0)
  const frameCount = Math.min(maxFrames, desiredFrameCount)
  const constrained = desiredFrameCount > maxFrames
  const effectiveIntervalSeconds = constrained
    ? durationSeconds / (frameCount - 1)
    : intervalSeconds
  const reserveTail = constrained || needsTail
  const tailWindowSeconds = Math.min(0.1, durationSeconds / 10)

  return {
    effectiveIntervalSeconds,
    frameCount,
    reserveTail,
    ...(reserveTail ? { tailStartSeconds: Math.max(0, durationSeconds - tailWindowSeconds) } : {}),
  }
}

const filterNumber = (value: number): string =>
  Number(value.toFixed(6)).toString()

/** 构造不经过 shell 的 FFmpeg select 表达式；逗号转义属于 filtergraph 语法。 */
export const videoFrameSelectFilter = (plan: VideoFrameSamplingPlan): string => {
  const comma = '\\,'
  const interval = filterNumber(plan.effectiveIntervalSeconds)
  if (plan.reserveTail && plan.tailStartSeconds !== undefined && plan.frameCount > 1) {
    const regularCount = plan.frameCount - 1
    const tailStart = filterNumber(plan.tailStartSeconds)
    return `select=if(isnan(prev_selected_t)${comma}1${comma}if(lt(selected_n${comma}${regularCount})${comma}gte(t-prev_selected_t${comma}${interval})${comma}gte(t${comma}${tailStart})))`
  }
  return `select=isnan(prev_selected_t)+gte(t-prev_selected_t${comma}${interval})`
}
