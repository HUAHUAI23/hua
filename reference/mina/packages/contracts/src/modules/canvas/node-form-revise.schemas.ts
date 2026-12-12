/** 节点表单 AI 修订所需的快照、输出上下文与结构化变更协议。 */
import { z } from 'zod'

import { MediaSlotNameSchema } from '../media/slot.schemas'
import { NodeOutputSelectorSchema } from '../media/media.schemas'
import { MediaObjectKindSchema } from '../media/media-object.schemas'
import {
  ResourceKindSchema,
  ResourceRoleSchema,
  TaskKindSchema,
  TaskStatusSchema,
} from '../tasks/task.schemas'

const id = z.string().min(1)
// 在运行时校验 JSON，同时避免把 Zod 私有 JSONType 泄漏到 API 消费的声明名中。
const JsonValueSchema: z.ZodType<unknown> = z.json()

export const NodeFormModelRefSchema = z.object({
  kind: TaskKindSchema,
  model: z.string().trim().min(1).max(300),
  provider: z.string().trim().min(1).max(200),
})

/** 安全的结构化媒体上下文；外部 URL 与签名 URL 不进入聊天运行。 */
// Both node-output variants share `type` and differ by `resolve`. A union
// validates both without an ambiguous discriminator crashing media-bearing requests.
export const NodeFormMediaSourceSchema = z.union([
  z.object({
    mediaObjectId: id,
    type: z.literal('media_object'),
  }),
  z.object({
    kind: ResourceKindSchema,
    type: z.literal('external_url'),
  }),
  z.object({
    nodeId: id,
    resolve: z.literal('current_media'),
    /** A frame of the shown video instead of the video itself (a continuation's last frame). */
    selector: NodeOutputSelectorSchema.optional(),
    type: z.literal('node_output'),
  }),
  z.object({
    nodeId: id,
    resolve: z.literal('run_output'),
    selector: NodeOutputSelectorSchema,
    type: z.literal('node_output'),
  }),
])

export const NodeFormMediaItemSchema = z.object({
  byteSize: z.number().int().nonnegative().optional(),
  mediaKind: MediaObjectKindSchema.optional(),
  mimeType: z.string().trim().min(1).max(200).optional(),
  order: z.number().int().nonnegative(),
  /** 服务端解析出的可选上游媒体；读取前仍会校验账号归属。 */
  resolvedMediaObjectId: id.optional(),
  /** 服务端解析的静态视觉材料，用于向模型表示图片或视频输入。 */
  visualContext: z.array(z.object({
    byteSize: z.number().int().nonnegative().optional(),
    label: z.string().trim().min(1).max(200).optional(),
    mediaObjectId: id,
    mimeType: z.string().trim().min(1).max(200).optional(),
    role: ResourceRoleSchema.optional(),
    /** A last frame chosen before a faded, flashed, blank or blurred ending (docs/design/agent-plaza/37 §2). */
    tail: z.object({
      offsetSeconds: z.number().nonnegative(),
      skipped: z.array(z.string().max(40)).max(8).optional(),
      endsFlat: z.string().max(40).optional(),
    }).optional(),
  })).max(3).optional(),
  slot: MediaSlotNameSchema,
  slotItemId: id,
  source: NodeFormMediaSourceSchema,
})

const NodeFormOutputResourceSummarySchema = z.object({
  index: z.number().int().nonnegative(),
  kind: ResourceKindSchema,
  mediaObjectId: id.optional(),
  role: ResourceRoleSchema,
})

export const NodeFormOutputContextSchema = z.object({
  completedAt: z.string().datetime().optional(),
  config: NodeFormModelRefSchema.extend({
    params: z.record(z.string(), JsonValueSchema),
    prompt: z.string().max(20_000),
  }),
  createdAt: z.string().datetime(),
  resources: z.array(NodeFormOutputResourceSummarySchema).max(32),
  /** 当前节点卡实际选中的输出；用于优先读取对应的真实视频，而不是猜测资源数组位置。 */
  selectedResource: NodeFormOutputResourceSummarySchema.optional(),
  status: TaskStatusSchema,
  taskId: id,
  visualContext: z.array(z.object({
    byteSize: z.number().int().nonnegative().optional(),
    label: z.string().trim().min(1).max(200).optional(),
    mediaObjectId: id,
    mimeType: z.string().trim().min(1).max(200).optional(),
    role: ResourceRoleSchema.optional(),
  })).max(3),
})

export const NodeFormSnapshotSchema = NodeFormModelRefSchema.extend({
  baseHash: z.string().min(8).max(128),
  mediaSlots: z.array(NodeFormMediaItemSchema).max(32).default([]),
  nodeId: id.optional(),
  nodeTitle: z.string().trim().max(200).optional(),
  /** 可信结果上下文由 API 覆盖，绝不把浏览器值当作事实来源。 */
  outputContext: NodeFormOutputContextSchema.optional(),
  params: z.record(z.string(), JsonValueSchema),
  prompt: z.string().max(20_000),
  workflowId: id,
})

export const NodeFormParamValueSchema = z.discriminatedUnion('present', [
  z.object({ present: z.literal(false) }),
  z.object({ present: z.literal(true), value: JsonValueSchema }),
])

export const NodeFormMediaAddValueSchema = z.discriminatedUnion('present', [
  z.object({ present: z.literal(false) }),
  z.object({
    item: z.object({
      mediaKind: MediaObjectKindSchema,
      mediaObjectId: id,
      refKey: z.string().trim().min(1).max(200),
      slotItemId: id,
    }),
    present: z.literal(true),
  }),
])

const NodeFormChangeBaseSchema = z.object({
  groupId: z.string().min(1).max(128).optional(),
  id: z.string().min(1).max(128),
  reason: z.string().trim().min(1).max(600),
})

export const NodeFormChangeSchema = z.discriminatedUnion('field', [
  NodeFormChangeBaseSchema.extend({
    after: z.string().max(20_000),
    before: z.string().max(20_000),
    field: z.literal('prompt'),
  }),
  NodeFormChangeBaseSchema.extend({
    after: NodeFormModelRefSchema,
    before: NodeFormModelRefSchema,
    field: z.literal('model'),
    resetParamKeys: z.array(z.string().min(1).max(100)).max(64).default([]),
  }),
  NodeFormChangeBaseSchema.extend({
    after: NodeFormParamValueSchema,
    before: NodeFormParamValueSchema,
    field: z.literal('param'),
    key: z.string().min(1).max(100),
  }),
  NodeFormChangeBaseSchema.extend({
    after: z.array(id).max(32),
    before: z.array(id).max(32),
    field: z.literal('media'),
    op: z.enum(['remove', 'reorder']),
    slot: MediaSlotNameSchema,
  }),
  NodeFormChangeBaseSchema.extend({
    after: NodeFormMediaAddValueSchema,
    before: NodeFormMediaAddValueSchema,
    field: z.literal('media_add'),
    slot: MediaSlotNameSchema,
  }),
])

/** A bound prompt and its storyboard prose are accepted as one revision. */
export const StoryboardPromptRevisionSchema = z.object({
  documentId: id,
  workflowId: id,
  shotId: id,
  nodeId: id,
  baseVersion: z.number().int().positive(),
  fingerprint: z.string().min(1),
  expectedAuxiliaryBindings: z.array(z.object({ nodeId: id, fingerprint: z.string().min(1) })).max(500).optional(),
  beforeBody: z.string().max(20_000),
  body: z.string().trim().min(1).max(20_000),
  prompt: z.string().trim().min(1).max(20_000),
})
export type StoryboardPromptRevision = z.infer<typeof StoryboardPromptRevisionSchema>

export const NodeFormProposalSchema = z.object({
  storyboardRevision: StoryboardPromptRevisionSchema.optional(),
  baseHash: z.string().min(8).max(128),
  changes: z.array(NodeFormChangeSchema).min(1).max(24),
  summary: z.string().trim().min(1).max(600),
})

const stableJson = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(',')}}`
}

/** 仅用于展示与并发判断；鉴权不依赖这个非密码学哈希。 */
export const nodeFormSnapshotHash = (
  snapshot: Pick<
    z.infer<typeof NodeFormSnapshotSchema>,
    'kind' | 'mediaSlots' | 'model' | 'params' | 'prompt' | 'provider'
  >,
): string => {
  const value = stableJson({
    kind: snapshot.kind,
    mediaSlots: snapshot.mediaSlots.map((item) => ({
      order: item.order,
      slot: item.slot,
      slotItemId: item.slotItemId,
      source: item.source,
    })),
    model: snapshot.model,
    params: snapshot.params,
    prompt: snapshot.prompt,
    provider: snapshot.provider,
  })
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `nfs_${(hash >>> 0).toString(36).padStart(8, '0')}`
}

export type NodeFormChange = z.infer<typeof NodeFormChangeSchema>
export type NodeFormMediaItem = z.infer<typeof NodeFormMediaItemSchema>
export type NodeFormOutputContext = z.infer<typeof NodeFormOutputContextSchema>
export type NodeFormParamValue = z.infer<typeof NodeFormParamValueSchema>
export type NodeFormProposal = z.infer<typeof NodeFormProposalSchema>
export type NodeFormSnapshot = z.infer<typeof NodeFormSnapshotSchema>
