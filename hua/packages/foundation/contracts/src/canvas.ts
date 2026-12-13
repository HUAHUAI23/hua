/**
 * M1 画布节点与边的 JSON 形式（CNV 读取结果、ops 输入、Agent 工具与 UI 共用）。
 *
 * Y.Doc 中的存储方式（嵌套 Y.Map、`prompt`/`text` 使用 Y.Text、节点位置单独存放）由 CNV 负责；本模块描述的是
 * 读出与写入时的普通 JSON 值。M1 节点类型为 `image_generation`、`text`、`local_upload`，边只有 `media`。
 * M2 增加视频、分组与文档节点及 `continuation` 边，M3 增加 `reference` 边与 PlanGraph。
 */

import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'
import { EdgeIdSchema, GenTaskIdSchema, MediaObjectIdSchema, NodeIdSchema, SlotItemIdSchema } from './ids.ts'

/** GEN 模型目录中的模型 key，由 GEN 校验是否存在。 */
export type ModelKey = Branded<'HuaModelKey'>

/** 模型 key：非空、最长 200 个字符。 */
export const ModelKeySchema = z.string().min(1).max(200).transform(value => brandString<ModelKey>(value))

/** M1 节点类型。 */
export const NodeTypeSchema = z.enum(['image_generation', 'text', 'local_upload'])

/** 节点的创建者；创建后不可修改。 */
export const NodeCreatorSchema = z.enum(['person', 'agent', 'plan'])

/** 节点标题：去掉首尾空白后 1–200 个字符。 */
export const NodeTitleSchema = z.string().trim().min(1).max(200)

/** M1 媒体槽位名称。`inputImages` 是生图节点的参考图输入；视频相关槽位在 M2 加入。 */
export const MediaSlotNameSchema = z.enum(['inputImages'])

/** 槽位条目的来源：媒体库中的对象，或上游节点的有效输出。 */
export const MediaSlotSourceSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('media_object'), mediaObjectId: MediaObjectIdSchema }),
  z.strictObject({ type: z.literal('node_output'), nodeId: NodeIdSchema }),
])

/** 槽位中的一个输入条目。`order` 决定提交给模型的顺序。 */
export const MediaSlotItemSchema = z.strictObject({
  id: SlotItemIdSchema,
  order: z.number().int().nonnegative(),
  required: z.boolean(),
  source: MediaSlotSourceSchema,
})

/** 节点的全部媒体槽位。槽位数量上限由 GEN 的 ModelSpec 能力检查。 */
export const NodeMediaSlotsSchema = z.partialRecord(MediaSlotNameSchema, z.array(MediaSlotItemSchema))
  .refine(slots => {
    const items = Object.values(slots).flat()
    return new Set(items.map(item => item.id)).size === items.length
  }, 'Media slot item IDs must be unique within a node.')

/** 一次成功生成写回节点的输出版本。 */
export const NodeOutputVersionSchema = z.strictObject({
  taskId: GenTaskIdSchema,
  mediaIds: z.array(MediaObjectIdSchema).min(1),
})

/** 节点上被选中显示、并作为下游输入的输出。 */
export const SelectedOutputSchema = z.strictObject({
  taskId: GenTaskIdSchema,
  index: z.number().int().nonnegative(),
})

/**
 * 节点的输出版本与当前选择。`versions` 由 CNV 在任务成功后按时间追加，`selected` 由用户选择。
 * `selected` 必须指向 `versions` 中存在的任务和下标。
 */
export const NodeMediaViewSchema = z.strictObject({
  versions: z.array(NodeOutputVersionSchema),
  selected: SelectedOutputSchema.optional(),
}).superRefine((view, ctx) => {
  const taskIds = new Set(view.versions.map(version => version.taskId))
  if (taskIds.size !== view.versions.length) {
    ctx.addIssue({ code: 'custom', message: 'Output task IDs must be unique.', path: ['versions'] })
  }
  if (view.selected === undefined) return
  const version = view.versions.find(item => item.taskId === view.selected?.taskId)
  if (version === undefined || view.selected.index >= version.mediaIds.length) {
    ctx.addIssue({ code: 'custom', message: 'Selected output must refer to a stored version.', path: ['selected'] })
  }
})

/** JSON 参数对象，由 GEN 的 `ModelSpec.paramsSchema` 校验具体字段。 */
export const ModelParamsSchema = z.record(z.string(), z.json())

/** 本地上传节点引用的媒体。 */
export const LocalUploadMediaSchema = z.strictObject({
  mediaObjectId: MediaObjectIdSchema,
  kind: z.enum(['image', 'video']),
  mimeType: z.string().min(1),
  name: z.string().trim().min(1).max(500).optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationMs: z.number().int().nonnegative().optional(),
})

/** 节点内容（读取形式）。 */
export const NodeDataSchema = z.discriminatedUnion('nodeType', [
  z.strictObject({
    nodeType: z.literal('image_generation'),
    title: NodeTitleSchema,
    prompt: z.string(),
    model: ModelKeySchema.optional(),
    params: ModelParamsSchema,
    mediaSlots: NodeMediaSlotsSchema,
    mediaView: NodeMediaViewSchema,
  }),
  z.strictObject({
    nodeType: z.literal('text'),
    title: NodeTitleSchema,
    text: z.string(),
  }),
  z.strictObject({
    nodeType: z.literal('local_upload'),
    title: NodeTitleSchema,
    media: LocalUploadMediaSchema.optional(),
  }),
])

/** 节点在画布上的位置与尺寸（单位：画布坐标）。 */
export const NodeFrameSchema = z.strictObject({
  position: z.strictObject({ x: z.number(), y: z.number() }),
  size: z.strictObject({ width: z.number().positive(), height: z.number().positive() }).optional(),
})

/** 画布节点（读取形式）。 */
export const CanvasNodeSchema = z.strictObject({
  id: NodeIdSchema,
  createdBy: NodeCreatorSchema,
  data: NodeDataSchema,
  frame: NodeFrameSchema,
})

/** 新建节点的输入。省略的字段由 CNV 填默认值（空文本、空参数、空槽位、空输出）。 */
export const NodeInitSchema = z.discriminatedUnion('nodeType', [
  z.strictObject({
    nodeType: z.literal('image_generation'),
    title: NodeTitleSchema,
    prompt: z.string().optional(),
    model: ModelKeySchema.optional(),
    params: ModelParamsSchema.optional(),
    mediaSlots: NodeMediaSlotsSchema.optional(),
  }),
  z.strictObject({
    nodeType: z.literal('text'),
    title: NodeTitleSchema,
    text: z.string().optional(),
  }),
  z.strictObject({
    nodeType: z.literal('local_upload'),
    title: NodeTitleSchema,
    media: LocalUploadMediaSchema.optional(),
  }),
])

/**
 * 修改已有节点的输入。`nodeType` 必须与目标节点一致，CNV 不一致时拒绝。只写入给出的字段，每个字段整体替换；
 * `model: null`、`media: null`、`selectedOutput: null` 表示清除。`id`、`createdBy`、`mediaView.versions` 不能修改。
 * Agent 工具可修改的字段由 TOOL-CNV 在此基础上收窄。
 */
export const NodePatchSchema = z.discriminatedUnion('nodeType', [
  z.strictObject({
    nodeType: z.literal('image_generation'),
    title: NodeTitleSchema.optional(),
    prompt: z.string().optional(),
    model: ModelKeySchema.nullable().optional(),
    params: ModelParamsSchema.optional(),
    mediaSlots: NodeMediaSlotsSchema.optional(),
    selectedOutput: SelectedOutputSchema.nullable().optional(),
  }),
  z.strictObject({
    nodeType: z.literal('text'),
    title: NodeTitleSchema.optional(),
    text: z.string().optional(),
  }),
  z.strictObject({
    nodeType: z.literal('local_upload'),
    title: NodeTitleSchema.optional(),
    media: LocalUploadMediaSchema.nullable().optional(),
  }),
]).refine(patch => Object.entries(patch).some(([key, value]) => key !== 'nodeType' && value !== undefined), {
  message: 'A node patch must include at least one editable field.',
})

/**
 * 画布边（读取形式）。M1 只有 `media` 边：把 `source` 节点的有效输出接入 `target` 节点的槽位条目
 * `targetSlotItemId`，该条目的来源是 `{ type: 'node_output', nodeId: source }`。
 */
export const CanvasEdgeSchema = z.strictObject({
  id: EdgeIdSchema,
  kind: z.literal('media'),
  source: NodeIdSchema,
  target: NodeIdSchema,
  targetSlot: MediaSlotNameSchema,
  targetSlotItemId: SlotItemIdSchema,
}).refine(edge => edge.source !== edge.target, { message: 'An edge cannot connect a node to itself.', path: ['target'] })

/** 新建边的输入。槽位条目由 CNV 在同一事务中创建。 */
export const EdgeInitSchema = z.strictObject({
  kind: z.literal('media'),
  source: NodeIdSchema,
  target: NodeIdSchema,
  targetSlot: MediaSlotNameSchema,
}).refine(edge => edge.source !== edge.target, { message: 'An edge cannot connect a node to itself.', path: ['target'] })

/** M1 节点类型。 */
export type NodeType = z.infer<typeof NodeTypeSchema>
/** 节点创建者。 */
export type NodeCreator = z.infer<typeof NodeCreatorSchema>
/** 媒体槽位名称。 */
export type MediaSlotName = z.infer<typeof MediaSlotNameSchema>
/** 槽位条目来源。 */
export type MediaSlotSource = z.infer<typeof MediaSlotSourceSchema>
/** 槽位条目。 */
export type MediaSlotItem = z.infer<typeof MediaSlotItemSchema>
/** 节点的全部媒体槽位。 */
export type NodeMediaSlots = z.infer<typeof NodeMediaSlotsSchema>
/** 输出版本。 */
export type NodeOutputVersion = z.infer<typeof NodeOutputVersionSchema>
/** 选中的输出。 */
export type SelectedOutput = z.infer<typeof SelectedOutputSchema>
/** 输出版本与选择。 */
export type NodeMediaView = z.infer<typeof NodeMediaViewSchema>
/** 本地上传媒体。 */
export type LocalUploadMedia = z.infer<typeof LocalUploadMediaSchema>
/** 节点内容。 */
export type NodeData = z.infer<typeof NodeDataSchema>
/** 节点位置与尺寸。 */
export type NodeFrame = z.infer<typeof NodeFrameSchema>
/** 画布节点。 */
export type CanvasNode = z.infer<typeof CanvasNodeSchema>
/** 新建节点输入。 */
export type NodeInit = z.infer<typeof NodeInitSchema>
/** 节点修改输入。 */
export type NodePatch = z.infer<typeof NodePatchSchema>
/** 画布边。 */
export type CanvasEdge = z.infer<typeof CanvasEdgeSchema>
/** 新建边输入。 */
export type EdgeInit = z.infer<typeof EdgeInitSchema>
