/** CNV 完成计划插入或重投后，返回逐镜节点映射、跳过原因与保留的孤儿节点。 */

import { z } from 'zod'
import { CanvasIdSchema, NodeIdSchema } from './ids.ts'
import { InputFingerprintSchema, planItemIdentityKey, PlanItemIdentitySchema, PlanNodeKeySchema } from './plan-item.ts'

/** 无需改动，或因人工编辑而保留提示词。 */
export const PlanSkipReasonSchema = z.enum(['unchanged', 'prompt_edited'])

const mapping = { key: PlanNodeKeySchema, nodeId: NodeIdSchema }
const existing = { ...mapping, staleOutput: z.boolean() }

/** 既有节点保留成功输出。即使跳过手改提示词，仍可更新其余字段。 */
export const PlanNodeReceiptSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...mapping, action: z.literal('created') }),
  z.strictObject({ ...existing, action: z.literal('updated'), skipReason: z.literal('prompt_edited').optional() }),
  z.strictObject({ ...existing, action: z.literal('skipped'), skipReason: PlanSkipReasonSchema }),
])

/** 指纹对应本次请求的计划输入。分组 id 和节点 id 均由画布分配。 */
export const PlanItemReceiptSchema = z.strictObject({
  identity: PlanItemIdentitySchema,
  inputFingerprint: InputFingerprintSchema,
  groupId: NodeIdSchema.optional(),
  nodes: z.array(PlanNodeReceiptSchema).min(1),
})

/** 整图插入回执。seq 是画布序号，孤儿仅报告，不自动清理。sectionNodeId 是计划所属分集的托管分区；计划没有分集归属，或分区已不存在且本次没有新建节点时缺省。 */
export const InsertPlanResultSchema = z.strictObject({
  canvasId: CanvasIdSchema,
  seq: z.number().int().nonnegative(),
  items: z.array(PlanItemReceiptSchema).min(1),
  orphanNodeIds: z.array(NodeIdSchema),
  sectionNodeId: NodeIdSchema.optional(),
}).superRefine(({ items, orphanNodeIds, sectionNodeId }, ctx) => {
  const identities = items.map(item => planItemIdentityKey(item.identity))
  if (new Set(identities).size !== items.length) {
    ctx.addIssue({ code: 'custom', path: ['items'], message: 'Duplicate shot receipt.' })
  }
  const nodes = items.flatMap(item => item.nodes)
  if (new Set(nodes.map(node => node.key)).size !== nodes.length) {
    ctx.addIssue({ code: 'custom', path: ['items'], message: 'Duplicate plan node receipt.' })
  }
  const ids = [
    ...items.flatMap(item => item.groupId ? [item.groupId] : []),
    ...nodes.map(node => node.nodeId),
    ...orphanNodeIds,
    ...(sectionNodeId ? [sectionNodeId] : []),
  ]
  if (new Set(ids).size !== ids.length) {
    ctx.addIssue({ code: 'custom', message: 'Sections, groups, projected nodes and orphans require distinct canvas node IDs.' })
  }
})

/** 跳过原因。 */
export type PlanSkipReason = z.infer<typeof PlanSkipReasonSchema>
/** 节点投影回执。 */
export type PlanNodeReceipt = z.infer<typeof PlanNodeReceiptSchema>
/** 单镜插入回执。 */
export type PlanItemReceipt = z.infer<typeof PlanItemReceiptSchema>
/** 画布插入计划的完整回执。 */
export type InsertPlanResult = z.infer<typeof InsertPlanResultSchema>
