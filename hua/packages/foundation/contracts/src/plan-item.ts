/** CHN 逐镜编译产物。计划键在落到画布前使用，画布实体 id 由 CNV 分配。 */

import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'
import { MediaSlotNameSchema, ModelKeySchema, ModelParamsSchema, NodeTitleSchema } from './canvas.ts'
import { DocumentIdSchema, MediaObjectIdSchema } from './ids.ts'
import { ReferenceKeySchema } from './reference.ts'

/** 文档内跨版本稳定的镜号。 */
export const ShotIdSchema = z.string().min(1).max(64).regex(/^\S+$/).transform(value => brandString<Branded<'HuaShotId'>>(value))
/** 镜头身份不包含文档版本、镜头顺序或输入指纹。 */
export const PlanItemIdentitySchema = z.strictObject({
  kind: z.literal('shot'),
  documentId: DocumentIdSchema,
  shotId: ShotIdSchema,
})
/** 编译正文、引用绑定、风格、模型参数和编译版本的 SHA-256 小写十六进制摘要。 */
export const InputFingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/)

/**
 * @param identity - 镜头身份。
 * @returns 同一文档、同一镜号重编时不变的投影键。
 */
export function planItemIdentityKey(identity: PlanItemIdentity): string {
  return `shot:${identity.documentId}:${identity.shotId}`
}

const code = z.string().trim().min(1).max(120)
const value = z.union([z.string(), z.number(), z.boolean(), z.null()])
/** 编译器实际采用的调整、未能绑定的引用和按严重程度区分的诊断。 */
export const CompileReportSchema = z.strictObject({
  adjustments: z.array(z.strictObject({ code, before: value, after: value })),
  blockedRefs: z.array(z.strictObject({
    refKey: ReferenceKeySchema,
    expectedKind: z.enum(['image', 'audio', 'video']),
    reason: code,
  })),
  issues: z.array(z.strictObject({
    code, severity: z.enum(['info', 'warning', 'error']), message: z.string().trim().min(1).optional(),
  })),
  durationSeconds: z.number().positive().optional(),
  /** 当前模式、分辨率和素材约束下的单镜秒数。 */
  availableDurationSeconds: z.array(z.int().positive()).min(1).optional(),
  mode: z.enum(['text_to_video', 'first_frame', 'first_last_frame', 'reference_images']).optional(),
})

const order = z.number().int().nonnegative()
/** 同槽位的同一媒体只占一项，保留首次出现顺序及所有解析到它的清单键供应用前复核。 */
export const PlanBindingSchema = z.strictObject({
  refKeys: z.array(ReferenceKeySchema).min(1),
  mediaObjectId: MediaObjectIdSchema,
  slot: MediaSlotNameSchema,
  order,
  required: z.boolean(),
}).refine(binding => binding.refKeys.every(key => {
  if (key.startsWith('upload_')) return true
  if (key.startsWith('voice_')) return binding.slot === 'referenceAudios'
  return binding.slot !== 'referenceAudios' && binding.slot !== 'referenceVideos'
}), { message: 'Reference kind does not match the media slot.', path: ['refKeys'] })

/** 重编时用于定位节点的稳定键，区别于画布的 NodeId。 */
export const PlanNodeKeySchema = z.string().regex(/^\S+$/).transform(value => brandString<Branded<'HuaPlanNodeKey'>>(value))
const base = { key: PlanNodeKeySchema, title: NodeTitleSchema }
const generation = {
  ...base,
  model: ModelKeySchema,
  params: ModelParamsSchema,
  prompt: z.string(),
  bindings: z.array(PlanBindingSchema),
}

/** 编译后的节点草稿，key 在图中唯一，重编时同一镜头的同一角色沿用原键。 */
export const PlanNodeSchema = z.discriminatedUnion('nodeType', [
  z.strictObject({ nodeType: z.literal('image_generation'), ...generation }),
  z.strictObject({ nodeType: z.literal('video_generation'), ...generation }),
  z.strictObject({ nodeType: z.literal('text'), ...base, text: z.string() }),
]).superRefine((node, ctx) => {
  if (node.nodeType === 'text') return
  const refs = new Set<string>()
  const media = new Set<string>()
  for (const [index, binding] of node.bindings.entries()) {
    const path = ['bindings', index]
    if ((node.nodeType === 'image_generation') !== (binding.slot === 'inputImages')) {
      ctx.addIssue({ code: 'custom', path, message: 'Binding slot does not match node type.' })
    }
    const key = `${binding.slot}:${binding.mediaObjectId}`
    if (media.has(key)) ctx.addIssue({ code: 'custom', path, message: 'Merge bindings for the same slot and media.' })
    media.add(key)
    for (const ref of binding.refKeys) {
      if (refs.has(ref)) ctx.addIssue({ code: 'custom', path, message: 'A reference can bind only once per node.' })
      refs.add(ref)
    }
  }
})

const endpoints = { source: PlanNodeKeySchema, target: PlanNodeKeySchema }
/** 按目标镜头收录。节点输出由边绑定，接续边取前镜视频尾帧。 */
export const PlanEdgeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('media'), ...endpoints, targetSlot: MediaSlotNameSchema, order }),
  z.strictObject({ kind: z.literal('continuation'), ...endpoints }),
  z.strictObject({ kind: z.literal('reference'), ...endpoints }),
]).refine(edge => edge.source !== edge.target, { message: 'Plan edges cannot connect a node to itself.', path: ['target'] })

/** 可选的镜头分组，包含该镜头的全部节点。 */
export const PlanGroupSchema = z.strictObject({
  containerType: z.enum(['flow_group', 'node_group']),
  title: NodeTitleSchema,
})

/** 单镜编译结果。阻塞时保留报告，允许尚未生成节点。 */
export const PlanItemSchema = z.strictObject({
  identity: PlanItemIdentitySchema,
  inputFingerprint: InputFingerprintSchema,
  group: PlanGroupSchema.optional(),
  nodes: z.array(PlanNodeSchema),
  edges: z.array(PlanEdgeSchema),
  report: CompileReportSchema,
}).refine(item => item.nodes.length > 0 || (!item.group && isPlanItemBlocked(item)), {
  message: 'Only a blocked shot without a group can have no nodes.', path: ['nodes'],
})

/**
 * @param item - 单镜编译报告。
 * @returns 引用阻塞、错误诊断或镜头时长被改写时禁止插入。
 */
export function isPlanItemBlocked(item: { report: CompileReport }): boolean {
  return item.report.blockedRefs.length > 0 || item.report.issues.some(issue => issue.severity === 'error')
    || item.report.adjustments.some(adjustment => adjustment.code === 'duration_clamped')
}

/**
 * @param report - 单镜编译报告。
 * @returns 本镜请求和实际采用的秒数，以及当前模式可选的秒数。
 */
export function shotTiming(report: CompileReport) {
  const change = report.adjustments.find(item => item.code === 'duration_clamped')
  const seconds = report.durationSeconds
  if (!seconds || !report.availableDurationSeconds?.includes(seconds)) return
  const requested = typeof change?.before === 'number' ? change.before : seconds
  return { requested, seconds, options: report.availableDurationSeconds, needsAdjustment: requested !== seconds }
}

/** 文档内镜号。 */
export type ShotId = z.infer<typeof ShotIdSchema>
/** 跨版本的镜头身份。 */
export type PlanItemIdentity = z.infer<typeof PlanItemIdentitySchema>
/** 输入摘要。 */
export type InputFingerprint = z.infer<typeof InputFingerprintSchema>
/** 逐镜诊断与调整。 */
export type CompileReport = z.infer<typeof CompileReportSchema>
/** 已解析的清单引用。 */
export type PlanBinding = z.infer<typeof PlanBindingSchema>
/** 计划节点的稳定键。 */
export type PlanNodeKey = z.infer<typeof PlanNodeKeySchema>
/** 计划中的节点。 */
export type PlanNode = z.infer<typeof PlanNodeSchema>
/** 计划中的边。 */
export type PlanEdge = z.infer<typeof PlanEdgeSchema>
/** 镜头分组。 */
export type PlanGroup = z.infer<typeof PlanGroupSchema>
/** 单镜编译结果。 */
export type PlanItem = z.infer<typeof PlanItemSchema>
