/** 工具 JSON 参数。审批、作者、请求键和作用域仅由 Host 提供。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolArgsError, type InferArgs } from '@deepseek-ai/dsh-tools'
import { ShotIdSchema } from '@hua/contracts'
import { REFERENCE_FOCUS, type RefCursor, type RefRunId, type ShotQuery } from '@hua/reference-video'

export const text = { type: 'string' } as const
export const integer = { type: 'integer' } as const
export const required = { ...text, required: true } as const
export const numberField = { ...integer, required: true } as const
export const strings = { type: 'array', items: text } as const
export const shot = {
  type: 'object', additionalProperties: false, required: true,
  properties: {
    startMs: numberField, endMs: numberField, frameMs: { type: 'array', required: true, items: integer },
    framing: required, camera: required, action: required, transition: required, refs: { ...strings, required: true },
    imagePrompt: text, videoPrompt: required, limitations: { ...strings, required: true },
  },
} as const

const focus = { type: 'array', items: { ...text, enum: REFERENCE_FOCUS },
  description: '只记录用户要学的方面。节奏用 structure，运镜用 camera，出场替换用 cast。只看片时留空。' } as const
export const update = {
  referenceId: required, rev: numberField, focus: { ...focus, required: true },
  replacements: { ...text, description: '本片出场安排，例如把原片主角换成 @char_lin。空字符串清除。' },
} as const
export const analyze = {
  attachment: { ...text, description: '用户所附 Video 说明中 media 后的视频 ID。与 nodeId 二选一。' },
  nodeId: { ...text, description: '当前画布上传视频或生视频节点 ID。' },
  focus,
} as const
export const read = {
  referenceId: text, runId: text, shotId: text, cursor: text, limit: { ...integer, description: '每页 1 至 5 镜，默认 5。' },
} as const

export function only(args: object, parameters: object) {
  if (Object.keys(args).some(key => !Object.hasOwn(parameters, key))) {
    throw new ToolArgsError([`只接受参数 ${Object.keys(parameters).join('、')}。`])
  }
}

export function query(args: InferArgs<typeof read>): ShotQuery {
  const source = args.runId === undefined ? {} : { runId: brandString<RefRunId>(args.runId) }
  if (args.shotId !== undefined) {
    if (args.limit !== undefined || args.cursor !== undefined) throw new ToolArgsError(['按镜号读取时请去掉 limit 和 cursor。'])
    return { ...source, shotId: ShotIdSchema.parse(args.shotId) }
  }
  const limit = args.limit ?? 5
  if (limit < 1 || limit > 5) throw new ToolArgsError(['每页只能读取 1 至 5 镜。'])
  return { ...source, limit, ...args.cursor === undefined ? {} : { cursor: brandString<RefCursor>(args.cursor) } }
}
