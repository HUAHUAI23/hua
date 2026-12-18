/** style 链首次提炼与局部修订的输出协议 schema 及确定性解析器，移植自 mina 的 style/bind/schema.ts。 */
import { z } from 'zod'
import { jsonOutputParser, type ChainOutputParser } from '../../json-output.ts'

const summarySchema = z.string().trim().min(1).max(2_000)
const promptSchema = z.string().trim().min(1).max(4_000)
const negativePromptSchema = z.string().trim().min(1).max(2_000)
const referenceNotesSchema = z.array(z.string().trim().min(1).max(500)).max(12)

/** 单个媒介在首次提炼时的严格协议，必须提供正向风格片段，避用元素可选。 */
export const StylePromptProfileStrictSchema = z.strictObject({
  prompt: promptSchema,
  negativePrompt: negativePromptSchema.optional(),
})

/** 域内尚无风格档案时的完整输出协议，同时涵盖摘要、画面、运动与参考说明。 */
export const StyleBindResultSchema = z.strictObject({
  summary: summarySchema,
  image: StylePromptProfileStrictSchema,
  video: StylePromptProfileStrictSchema,
  referenceNotes: referenceNotesSchema.default([]),
})

/**
 * 单个媒介在修订模式下的差量协议。
 * 省略字段表示保持不变，`negativePrompt: null` 表示显式清空；拒绝空对象，确保拼写错误进入修复循环。
 */
export const StylePromptProfilePatchSchema = z.strictObject({
  prompt: promptSchema.optional(),
  negativePrompt: negativePromptSchema.nullable().optional(),
}).refine(
  medium => medium.prompt !== undefined || medium.negativePrompt !== undefined,
  { message: 'Set prompt or negativePrompt, or omit the medium entirely.' },
)

/** 已有风格档案时的差量输出协议，仅包含本次需要覆盖的字段，允许返回空对象表示无变更。 */
export const StyleBindPatchSchema = z.strictObject({
  summary: summarySchema.optional(),
  image: StylePromptProfilePatchSchema.optional(),
  video: StylePromptProfilePatchSchema.optional(),
  referenceNotes: referenceNotesSchema.optional(),
})

/** 首次风格提炼通过校验后的完整结果。 */
export type StyleBindResult = z.infer<typeof StyleBindResultSchema>

/** 已有风格档案修订通过校验后的差量补丁。 */
export type StyleBindPatch = z.infer<typeof StyleBindPatchSchema>

/** 首次提炼的确定性 JSON 输出解析器。 */
export const parseStyleBindResult: ChainOutputParser<StyleBindResult> = jsonOutputParser(StyleBindResultSchema)

/** 已有档案修订的确定性 JSON 输出解析器，保留显式 `negativePrompt: null`。 */
export const parseStyleBindPatch: ChainOutputParser<StyleBindPatch> = jsonOutputParser(StyleBindPatchSchema)
