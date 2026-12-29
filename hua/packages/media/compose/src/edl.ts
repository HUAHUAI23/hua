/** 成片 EDL v1。时间区间左闭右开，所有时间点均为整数毫秒。 */
import { CanvasIdSchema, MediaObjectIdSchema, NodeIdSchema } from '@hua/contracts'
import { z } from 'zod'

const ms = z.int().nonnegative()
const source = { mediaId: MediaObjectIdSchema, inMs: ms, outMs: ms }
const range = ({ inMs, outMs }: { inMs: number; outMs: number }) => inMs < outMs
const rangeError = { path: ['outMs'], message: '裁剪终点必须晚于起点' }

/** 单视频轨的一个片段。dissolveMs 指向下一段，0 表示硬切。 */
export const CutSchema = z.strictObject({
  ...source,
  nodeId: NodeIdSchema.optional(),
  title: z.string().trim().min(1).optional(),
  audio: z.enum(['keep', 'mute']),
  dissolveMs: ms.max(3000),
}).refine(range, rangeError)

/** 按原件时间裁剪的视频片段。 */
export type Cut = z.infer<typeof CutSchema>

const track = z.strictObject({
  ...source,
  atMs: ms,
  gain: z.number().min(0).max(2),
}).refine(range, rangeError)

const caption = z.strictObject({
  startMs: ms,
  endMs: ms,
  text: z.string().refine(text => text.trim().length > 0),
}).refine(item => item.startMs < item.endMs, { path: ['endMs'], message: '字幕区间不能为空' })

const fps = 30
const frame = (timeMs: number) => Math.round(timeMs * fps / 1000)

/** EDL 中片段在成片时间线上的裁剪后位置。 */
export interface PlacedClip {
  readonly startMs: number
  readonly endMs: number
  readonly frameCount: number
}

/**
 * 按片段裁剪时长与前一段指向本段的叠化时长放置视频片段。
 * @param clips - 按播放顺序排列的 EDL 视频片段。
 * @returns 每段在时间线上的起止时间和累计取整后的帧数。
 */
export function placeClips(clips: readonly Cut[]): PlacedClip[] {
  const placed: PlacedClip[] = []
  let endMs = 0
  for (const [index, clip] of clips.entries()) {
    const previous = clips[index - 1]
    const startMs = previous ? endMs - previous.dissolveMs : 0
    endMs = startMs + clip.outMs - clip.inMs
    placed.push({ startMs, endMs, frameCount: frame(endMs) - frame(startMs) })
  }
  return placed
}

/**
 * 返回末段结束位置，等于各段时长之和减去叠化总时长。
 * @param clips - 按播放顺序排列的 EDL 视频片段。
 * @returns 成片时长，单位为毫秒。
 */
export function timelineDurationMs(clips: readonly Cut[]): number {
  return placeClips(clips).at(-1)?.endMs ?? 0
}

/** 外部请求与持久化清单共用。素材可读性和源时长由项目预检确认。 */
export const EditListSchema = z.strictObject({
  version: z.literal(1),
  canvasId: CanvasIdSchema.optional(),
  clips: z.array(CutSchema).min(1).max(120).readonly(),
  tracks: z.array(track).readonly(),
  captions: z.array(caption).readonly(),
  output: z.strictObject({
    size: z.enum(['1920x1080', '1080x1920']),
    fps: z.literal(fps),
    format: z.literal('mp4'),
  }),
}).superRefine(({ clips, captions }, ctx) => {
  const placed = placeClips(clips)
  for (const [index, clip] of clips.entries()) {
    const length = clip.outMs - clip.inMs
    const overlap = (clips[index - 1]?.dissolveMs ?? 0) + clip.dissolveMs
    if (overlap >= length || (index === clips.length - 1 && clip.dissolveMs !== 0)) {
      ctx.addIssue({ code: 'custom', path: ['clips', index, 'dissolveMs'], message: '首尾叠化之和须小于段长，末段不得向后叠化' })
    }
    const item = placed[index]
    if (!item || !Number.isSafeInteger(item.endMs) || item.frameCount <= 0) {
      ctx.addIssue({ code: 'custom', path: ['clips', index, 'outMs'], message: '累计时间越界或片段取整后无画面' })
    }
  }

  const durationMs = placed.at(-1)?.endMs ?? 0
  let previousEnd = 0
  for (const [index, item] of captions.entries()) {
    if (item.startMs < previousEnd || item.endMs > durationMs) {
      ctx.addIssue({ code: 'custom', path: ['captions', index], message: '字幕须按时间排序、互不重叠且在成片内' })
    }
    previousEnd = item.endMs
  }
})

/** 已排序的视频片段、混音轨、字幕和输出规格。 */
export type EditList = z.infer<typeof EditListSchema>

/**
 * 将 EDL 输出画幅规格解析为像素宽高。
 * @param size - EDL 输出画幅规格。
 * @returns 目标视频的宽度和高度（像素）。
 */
export function outputDimensions(size: EditList['output']['size']): { readonly width: number; readonly height: number } {
  return size === '1920x1080' ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 }
}
