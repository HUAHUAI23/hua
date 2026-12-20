/** 工具 JSON 参数。审批、作者、请求键和作用域仅由 Host 提供。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolArgsError, type InferArgs } from '@deepseek-ai/dsh-tools'
import { ModelKeySchema, ShotIdSchema } from '@hua/contracts'
import { REFERENCE_FOCUS, type AnalysisInput, type ReferenceId, type SampleId, type RefCursor, type RefRunId, type ShotEdit, type ShotQuery } from '@hua/reference-video'

export const text = { type: 'string' } as const
export const integer = { type: 'integer' } as const
export const required = { ...text, required: true } as const
export const numberField = { ...integer, required: true } as const
export const strings = { type: 'array', items: text } as const
const fields = {
  framing: text, camera: text, action: text, transition: text, refs: strings, imagePrompt: text, videoPrompt: text,
} as const
export const shot = {
  type: 'object', additionalProperties: false, required: true,
  properties: {
    startMs: numberField, endMs: numberField, frameMs: { type: 'array', required: true, items: integer },
    framing: required, camera: required, action: required, transition: required, refs: { ...strings, required: true },
    imagePrompt: text, videoPrompt: required, limitations: { ...strings, required: true },
  },
} as const

const pair = { left: required, right: required }
const closed = { type: 'object', additionalProperties: false } as const
export const save = {
  referenceId: required, expectedVersion: numberField,
  edits: { type: 'array', required: true, items: { oneOf: [
    { ...closed, properties: { kind: { ...required, const: 'adopt' }, runId: required, shotId: required } },
    { ...closed, properties: { kind: { ...required, const: 'add' }, shot } },
    { ...closed, properties: { kind: { ...required, const: 'update' }, shotId: required,
      fields: { ...closed, required: true, properties: fields } } },
    { ...closed, properties: { kind: { ...required, const: 'split' }, shotId: required, atMs: numberField } },
    { ...closed, properties: { kind: { ...required, const: 'merge' }, ...pair } },
    { ...closed, properties: { kind: { ...required, const: 'boundary' }, ...pair, atMs: numberField } },
  ] } },
} as const
export const analyze = {
  referenceId: required, sampleId: required, model: { ...required, description: '已配置视觉路由 provider/model。' },
  focus: { type: 'array', required: true, items: { ...text, enum: REFERENCE_FOCUS } }, instructions: required,
} as const
export const read = {
  referenceId: text, runId: text, shotId: text, cursor: text, limit: { ...integer, description: '每页 1 至 5 镜，默认 5。' },
} as const

export function only(args: object, parameters: object) {
  if (Object.keys(args).some(key => !Object.hasOwn(parameters, key))) {
    throw new ToolArgsError([`只接受参数 ${Object.keys(parameters).join('、')}。`])
  }
}

export function analysisInput(args: InferArgs<typeof analyze>): AnalysisInput {
  only(args, analyze)
  return {
    referenceId: brandString<ReferenceId>(args.referenceId), sampleId: brandString<SampleId>(args.sampleId),
    focus: args.focus, model: ModelKeySchema.parse(args.model), instructions: args.instructions,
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

export function edit(item: InferArgs<typeof save>['edits'][number]): ShotEdit {
  switch (item.kind) {
    case 'add': return item
    case 'adopt': return { ...item, shotId: ShotIdSchema.parse(item.shotId), runId: brandString<RefRunId>(item.runId) }
    case 'split':
    case 'update': return { ...item, shotId: ShotIdSchema.parse(item.shotId) }
    case 'merge':
    case 'boundary': return { ...item, left: ShotIdSchema.parse(item.left), right: ShotIdSchema.parse(item.right) }
  }
}
