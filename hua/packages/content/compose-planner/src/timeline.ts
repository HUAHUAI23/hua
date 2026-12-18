/**
 * EDL v1 时间线纯计算：帧对齐裁剪、拆分与时间线位置映射。
 * 纯逻辑移植自 reference/mina/apps/web/src/features/agent-capabilities/production/editing/timeline.ts
 * 及 reference/mina/packages/contracts/src/modules/production/edit-protocol.ts，适配 hua EDL v1 的向后叠化语义。
 */
import { placeClips, type Cut } from '@hua/compose'

const DEFAULT_FPS = 30

/** 时间线某时刻对应的片段与原件时间位置。 */
export interface TimelinePosition {
  readonly index: number
  readonly cut: Cut
  readonly sourceMs: number
  readonly startMs: number
}

/** 经帧对齐与叠化边界校验后的合法切分点。 */
export interface SplitPoint extends TimelinePosition {}

/**
 * 将毫秒时间格式化为 M:SS.cc 展示时间码。
 * @param ms - 毫秒时间戳，负值按 0 处理。
 * @returns 形如 0:08.50 的时间码字符串。
 */
export function timecode(ms: number): string {
  const value = Math.max(0, ms)
  return `${Math.floor(value / 60_000)}:${(value % 60_000 / 1000).toFixed(2).padStart(5, '0')}`
}

/**
 * 将毫秒时间对齐到最近整帧时刻。
 * @param ms - 目标毫秒时间。
 * @param fps - 源视频帧率，默认 30。
 * @returns 对齐到帧边界的整数毫秒。
 */
export function snapToFrame(ms: number, fps = DEFAULT_FPS): number {
  return Math.round(Math.round(ms * fps / 1000) * 1000 / fps)
}

/**
 * 在原件时长范围内按帧对齐调整片段的入点或出点，始终保留非空片段。
 * @param cut - 原 EDL 片段。
 * @param edge - 调整入点 inMs 或出点 outMs。
 * @param ms - 期望的原件毫秒位置。
 * @param durationMs - 原件总时长（毫秒）。
 * @param fps - 源视频帧率，默认 30。
 * @returns 调整后的新片段副本。
 */
export function trimCut(cut: Cut, edge: 'inMs' | 'outMs', ms: number, durationMs: number, fps = DEFAULT_FPS): Cut {
  const frame = Math.max(1, Math.round(1000 / fps))
  const end = Math.max(1, Math.round(durationMs))
  const value = Math.max(0, Math.min(end, snapToFrame(ms, fps)))
  const next = edge === 'inMs'
    ? Math.max(0, Math.min(value, cut.outMs - Math.min(frame, cut.outMs)))
    : Math.min(end, Math.max(value, cut.inMs + Math.min(frame, end - cut.inMs)))
  return { ...cut, [edge]: next }
}

/**
 * 查找成片时间线某时刻显示的片段及其原件时间。
 * 叠化区间从下一段起点开始归属下一段，与 mina 时间线查找一致。
 * @param clips - 按播放顺序排列的 EDL 片段。
 * @param ms - 成片时间线上的毫秒时刻。
 * @returns 命中的片段与原件毫秒位置；空清单返回 null。
 */
export function atTimeline(clips: readonly Cut[], ms: number): TimelinePosition | null {
  if (!clips.length) return null
  const placed = placeClips(clips)
  for (const [index, cut] of clips.entries()) {
    const slot = placed[index]
    if (!slot) continue
    const next = placed[index + 1]
    if (!next || ms < next.startMs) {
      const offsetMs = Math.max(0, ms - slot.startMs)
      const sourceMs = Math.max(cut.inMs, Math.min(cut.outMs, cut.inMs + offsetMs))
      return { index, cut, sourceMs, startMs: slot.startMs }
    }
  }
  return null
}

/**
 * 计算某个片段的原件时刻落在成片时间线上的毫秒位置。
 * @param clips - 按播放顺序排列的 EDL 片段。
 * @param index - 目标片段的 0-based 下标。
 * @param sourceMs - 该片段原件内的毫秒时刻。
 * @returns 对应的成片时间线毫秒；越界下标返回 0。
 */
export function timelineAt(clips: readonly Cut[], index: number, sourceMs: number): number {
  const cut = clips[index]
  if (!cut) return 0
  const startMs = placeClips(clips)[index]?.startMs ?? 0
  const clamped = Math.max(cut.inMs, Math.min(cut.outMs, sourceMs))
  return startMs + (clamped - cut.inMs)
}

/**
 * 计算时间线某时刻是否可在帧边界合法拆分当前片段。
 * 拆分后两段均至少保留一帧，且不破坏前驱叠入与自身向后叠出约束。
 * @param clips - 按播放顺序排列的 EDL 片段。
 * @param ms - 目标成片时间线毫秒。
 * @param fpsOf - 可选的片段源帧率读取器，默认 30。
 * @returns 合法切分点，或无法切分时返回 null。
 */
export function splitPoint(
  clips: readonly Cut[],
  ms: number,
  fpsOf?: (cut: Cut, index: number) => number,
): SplitPoint | null {
  const point = atTimeline(clips, ms)
  if (!point) return null
  const fps = fpsOf?.(point.cut, point.index) ?? DEFAULT_FPS
  const frame = Math.max(1, Math.round(1000 / fps))
  const sourceMs = snapToFrame(point.sourceMs, fps)
  const leftSpan = sourceMs - point.cut.inMs
  const rightSpan = point.cut.outMs - sourceMs
  if (leftSpan < frame || rightSpan < frame) return null
  const incomingDissolve = clips[point.index - 1]?.dissolveMs ?? 0
  if (incomingDissolve >= leftSpan || point.cut.dissolveMs >= rightSpan) return null
  return { ...point, sourceMs }
}

/**
 * 在成片时间线时刻按帧边界拆分片段。
 * 左半段与右半段之间为硬切（dissolveMs 置 0），原向后叠化保留在右半段。
 * @param clips - 按播放顺序排列的 EDL 片段。
 * @param ms - 目标成片时间线毫秒。
 * @param fpsOf - 可选的片段源帧率读取器，默认 30。
 * @returns 拆分后的新片段数组，或无法切分时返回 null。
 */
export function splitCut(
  clips: readonly Cut[],
  ms: number,
  fpsOf?: (cut: Cut, index: number) => number,
): Cut[] | null {
  const point = splitPoint(clips, ms, fpsOf)
  if (!point) return null
  const left: Cut = { ...point.cut, outMs: point.sourceMs, dissolveMs: 0 }
  const right: Cut = { ...point.cut, inMs: point.sourceMs }
  return [
    ...clips.slice(0, point.index),
    left,
    right,
    ...clips.slice(point.index + 1),
  ]
}

/**
 * 在播放头位置裁剪指定片段的入点或出点，不越过该片段边界且保持叠化约束。
 * @param clips - 按播放顺序排列的 EDL 片段。
 * @param index - 选中片段的 0-based 下标。
 * @param edge - 调整入点 inMs 或出点 outMs。
 * @param ms - 播放头所在的成片时间线毫秒。
 * @param durationMs - 该片段原件的总时长（毫秒）。
 * @param fps - 该片段原件帧率，默认 30。
 * @returns 裁剪后的新片段，或无变化/非法时返回 null。
 */
export function trimCutAtPlayhead(
  clips: readonly Cut[],
  index: number,
  edge: 'inMs' | 'outMs',
  ms: number,
  durationMs: number,
  fps = DEFAULT_FPS,
): Cut | null {
  const cut = clips[index]
  if (!cut) return null
  const slot = placeClips(clips)[index]
  if (!slot || ms <= slot.startMs || ms >= slot.endMs) return null
  const sourceMs = cut.inMs + (ms - slot.startMs)
  const next = trimCut(cut, edge, sourceMs, durationMs, fps)
  if (next[edge] === cut[edge]) return null
  const incomingDissolve = clips[index - 1]?.dissolveMs ?? 0
  if (incomingDissolve + next.dissolveMs >= next.outMs - next.inMs) return null
  return next
}
