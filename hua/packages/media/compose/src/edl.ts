/** 成片 EDL v1。时间区间左闭右开，所有时间点均为整数毫秒。 */
import { MediaObjectIdSchema } from '@hua/contracts'
import { z } from 'zod'

const ms = z.int().nonnegative()
const source = { mediaId: MediaObjectIdSchema, inMs: ms, outMs: ms }
const range = ({ inMs, outMs }: { inMs: number; outMs: number }) => inMs < outMs
const rangeError = { path: ['outMs'], message: '裁剪终点必须晚于起点' }

/** 单视频轨的一个片段。dissolveMs 指向下一段，0 表示硬切。 */
export const CutSchema = z.strictObject({
  ...source,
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

/** 外部请求与持久化清单共用。素材可读性和源时长由项目预检确认。 */
export const EditListSchema = z.strictObject({
  version: z.literal(1),
  clips: z.array(CutSchema).min(1).max(120).readonly(),
  tracks: z.array(track).readonly(),
  captions: z.array(caption).readonly(),
  output: z.strictObject({
    size: z.enum(['1920x1080', '1080x1920']),
    fps: z.literal(fps),
    format: z.literal('mp4'),
  }),
}).superRefine(({ clips, captions }, ctx) => {
  let durationMs = 0
  let overlap = 0
  for (const [index, clip] of clips.entries()) {
    const length = clip.outMs - clip.inMs
    const end = durationMs + length
    if (overlap + clip.dissolveMs >= length || (index === clips.length - 1 && clip.dissolveMs !== 0)) {
      ctx.addIssue({ code: 'custom', path: ['clips', index, 'dissolveMs'], message: '首尾叠化之和须小于段长，末段不得向后叠化' })
    }
    if (!Number.isSafeInteger(end) || frame(end) <= frame(durationMs)) {
      ctx.addIssue({ code: 'custom', path: ['clips', index, 'outMs'], message: '累计时间越界或片段取整后无画面' })
    }
    overlap = clip.dissolveMs
    durationMs = end - overlap
  }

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
