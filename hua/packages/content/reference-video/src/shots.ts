/** 参考片时间轴与分镜编辑。 */
import { ShotIdSchema, type ShotId } from '@hua/contracts'
import { z } from 'zod'
import type { RefCursor, RefRunId } from './contract.ts'

const time = z.int().nonnegative()
const range = z.strictObject({ startMs: time, endMs: time })

/** 原片上的整数毫秒半开区间，末端还须与当前媒体时长核对。 */
export const RangeMsSchema = range.refine(value => value.startMs < value.endMs)
/** 包含起点，不包含终点。 */
export type RangeMs = Readonly<z.output<typeof RangeMsSchema>>

/** 一镜对应的原片区间、帧、观察结果与改编提示词。 */
export const ShotSchema = range.extend({
  shotId: ShotIdSchema,
  frameMs: z.array(time).readonly(),
  framing: z.string(),
  camera: z.string(),
  action: z.string(),
  transition: z.string(),
  refs: z.array(z.string()).readonly(),
  imagePrompt: z.string().optional(),
  videoPrompt: z.string().refine(value => value.trim().length > 0),
  limitations: z.array(z.string()).readonly(),
}).refine(shot => shot.startMs < shot.endMs
  && shot.frameMs.every(ms => ms >= shot.startMs && ms < shot.endMs))

/** 镜号跨文档版本保持稳定，来源帧均位于本镜内。 */
export type Shot = Readonly<z.output<typeof ShotSchema>>

/** 不传运行 ID 时读取当前文档。按镜号定位与游标翻页互斥。 */
export type ShotQuery = { readonly runId?: RefRunId } & (
  | { readonly limit: number; readonly cursor?: RefCursor; readonly shotId?: never }
  | { readonly shotId: ShotId; readonly limit?: never; readonly cursor?: never }
)

/** 仅允许直接修改描述、引用与提示词，时间和身份由 Host 维护。 */
export type ShotFields = Pick<Shot, 'framing' | 'camera' | 'action' | 'transition' | 'refs' | 'imagePrompt' | 'videoPrompt'>

/** 调整分界或合并时指定相邻两镜。拆分左镜、合并首镜沿用原号。 */
export type ShotEdit =
  | { readonly kind: 'adopt'; readonly runId: RefRunId; readonly shotId: ShotId }
  | { readonly kind: 'add'; readonly shot: Omit<Shot, 'shotId'> }
  | { readonly kind: 'update'; readonly shotId: ShotId; readonly fields: Partial<ShotFields> }
  | { readonly kind: 'boundary'; readonly left: ShotId; readonly right: ShotId; readonly atMs: number }
  | { readonly kind: 'split'; readonly shotId: ShotId; readonly atMs: number }
  | { readonly kind: 'merge'; readonly left: ShotId; readonly right: ShotId }
