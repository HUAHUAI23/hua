/** 画布节点、布局、媒体槽位与边的 JSON 契约。运行态不进入画布。 */

import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { ImageAnnotationSchema } from './annotations.ts'
import { z } from 'zod'
import { AssetVariantIdSchema, DocumentIdSchema, EdgeIdSchema, GenTaskIdSchema, MediaObjectIdSchema, NodeIdSchema, ScriptIdSchema, SlotItemIdSchema } from './ids.ts'

/** GEN 模型目录中的模型 key，由 GEN 校验是否存在。 */
export type ModelKey = Branded<'HuaModelKey'>

/** 模型 key：非空、最长 200 个字符。 */
export const ModelKeySchema = z.string().min(1).max(200).transform(value => brandString<ModelKey>(value))

/** 画布节点类型。 */
export const NodeTypeSchema = z.enum(['image_generation', 'text', 'local_upload', 'video_generation', 'flow_group', 'node_group', 'document_ref'])

/** 节点的创建者；创建后不可修改。 */
export const NodeCreatorSchema = z.enum(['person', 'agent', 'plan'])

/** 节点标题：去掉首尾空白后 1–200 个字符。 */
export const NodeTitleSchema = z.string().trim().min(1).max(200)

/** 生图使用 inputImages，视频使用首尾帧和参考媒体。 */
export const MediaSlotNameSchema = z.enum([
  'inputImages', 'firstFrame', 'lastFrame', 'referenceImages', 'referenceVideos', 'referenceAudios',
])

/** 仅从文件导入时标记。引用已有原件和旧数据不带此字段。 */
const uploaded = z.literal(true).optional()

/** 槽位条目的来源：媒体库中的对象，或上游节点的有效输出。 */
export const MediaSlotSourceSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('media_object'), mediaObjectId: MediaObjectIdSchema, uploaded }),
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
  .refine(slots => (slots.firstFrame?.length ?? 0) <= 1 && (slots.lastFrame?.length ?? 0) <= 1,
    'Frame slots accept only one item.')
  .refine(slots => {
    const items = Object.values(slots).flat()
    return new Set(items.map(item => item.id)).size === items.length
  }, 'Media slot item IDs must be unique within a node.')

/** 一次成功生成写回节点的输出版本。 */
export const NodeOutputVersionSchema = z.strictObject({
  taskId: GenTaskIdSchema,
  mediaIds: z.array(MediaObjectIdSchema).min(1),
  annotation: ImageAnnotationSchema.optional(),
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
  const originals = new Set(view.versions.filter(item => !item.annotation).flatMap(item => item.mediaIds))
  for (const version of view.versions) {
    if (version.annotation && (version.mediaIds.length !== 1 || !originals.has(version.annotation.original))) {
      ctx.addIssue({ code: 'custom', message: 'Missing original image for annotation.', path: ['versions'] })
    }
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
  uploaded,
  mediaObjectId: MediaObjectIdSchema,
  kind: z.enum(['image', 'video', 'audio']),
  mimeType: z.string().min(1),
  name: z.string().trim().min(1).max(500).optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationMs: z.number().int().nonnegative().optional(),
})

const imageSlots = NodeMediaSlotsSchema.refine(slots => Object.keys(slots).every(key => key === 'inputImages'))
const videoSlots = NodeMediaSlotsSchema.refine(slots => slots.inputImages === undefined)

// Only the asset preparation action sets this target. Prompt edits do not change it.
const assetVariantId = AssetVariantIdSchema.optional()

const generation = {
  title: NodeTitleSchema,
  prompt: z.string(),
  model: ModelKeySchema.optional(),
  params: ModelParamsSchema,
  mediaView: NodeMediaViewSchema,
}
const textNode = z.strictObject({ nodeType: z.literal('text'), title: NodeTitleSchema, text: z.string() })
const uploadNode = z.strictObject({
  nodeType: z.literal('local_upload'), title: NodeTitleSchema, media: LocalUploadMediaSchema.optional(),
})
// 首次替换前沿用单个 media。之后 media 始终是选用版本的完整快照，供所有读取方直接使用。
const storedUpload = uploadNode.extend({
  uploadHistory: z.strictObject({
    versions: z.array(LocalUploadMediaSchema).min(2),
    annotations: z.array(ImageAnnotationSchema.extend({ index: z.int().positive() })).optional(),
    useAnnotated: z.literal(true).optional(),
    selected: z.number().int().nonnegative(),
  }).optional(),
}).refine(({ media, uploadHistory }) => {
  if (!uploadHistory) return true
  const selected = uploadHistory.versions[uploadHistory.selected]
  return media !== undefined && selected !== undefined
    && uploadHistory.versions.every(version => version.kind === media.kind)
    && (!uploadHistory.annotations || (media.kind === 'image' && uploadHistory.annotations.every(item =>
      item.index < uploadHistory.versions.length && uploadHistory.versions.some(v => v.mediaObjectId === item.original))))
    && JSON.stringify(selected) === JSON.stringify(media)
}, 'Upload history must match the selected media and kind.')

const flowGroup = z.strictObject({ nodeType: z.literal('flow_group'), title: NodeTitleSchema })
/** PLY 以作品和从 1 开始的集号定位分集。全剧稿没有分集归属。 */
export const EpisodeIdSchema = z.strictObject({ scriptId: ScriptIdSchema, episode: z.int().positive() })

/** 产出所属的一集。 */
export type EpisodeId = z.infer<typeof EpisodeIdSchema>

/** 每集各有一个资产分区和一个分镜视频分区。 */
export const CanvasSectionSchema = z.strictObject({
  kind: z.enum(['episode_assets', 'episode_shots']),
  episodeId: EpisodeIdSchema,
})

/** 同一画布内按分区种类和分集定位托管组。 */
export type CanvasSection = z.infer<typeof CanvasSectionSchema>

const nodeGroup = z.strictObject({ nodeType: z.literal('node_group'), title: NodeTitleSchema })
const storedGroup = nodeGroup.extend({ config: z.strictObject({ section: CanvasSectionSchema }).optional() })
const documentRef = z.strictObject({
  nodeType: z.literal('document_ref'),
  title: NodeTitleSchema,
  documentId: DocumentIdSchema,
})

/** 节点内容（读取形式）。 */
export const NodeDataSchema = z.discriminatedUnion('nodeType', [
  z.strictObject({ nodeType: z.literal('image_generation'), assetVariantId, ...generation, mediaSlots: imageSlots }),
  z.strictObject({ nodeType: z.literal('video_generation'), ...generation, mediaSlots: videoSlots }),
  textNode, storedUpload, flowGroup, storedGroup, documentRef,
])

/** 节点在画布上的位置与尺寸（单位：画布坐标）。 */
export const NodeFrameSchema = z.strictObject({
  parentId: NodeIdSchema.optional(),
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

const generationInit = {
  title: NodeTitleSchema,
  prompt: z.string().optional(),
  model: ModelKeySchema.optional(),
  params: ModelParamsSchema.optional(),
}

/** 新建节点的输入。分组通过 group 操作创建。 */
export const NodeInitSchema = z.discriminatedUnion('nodeType', [
  z.strictObject({ nodeType: z.literal('image_generation'), assetVariantId, ...generationInit, mediaSlots: imageSlots.optional() }),
  z.strictObject({ nodeType: z.literal('video_generation'), ...generationInit, mediaSlots: videoSlots.optional() }),
  textNode.partial({ text: true }), uploadNode, documentRef,
])

const generationPatch = {
  title: NodeTitleSchema.optional(),
  prompt: z.string().optional(),
  model: ModelKeySchema.nullable().optional(),
  params: ModelParamsSchema.optional(),
  selectedOutput: SelectedOutputSchema.nullable().optional(),
}

/**
 * 修改已有节点的输入。`nodeType` 必须与目标节点一致，CNV 不一致时拒绝。只写入给出的字段，每个字段整体替换；
 * `model: null`、`media: null`、`selectedOutput: null` 表示清除。`id`、`createdBy`、`mediaView.versions` 不能修改。
 * 上传节点写入 media 追加同类版本，selectedUpload 按从零开始的下标切换，清除 media 同时清空历史。
 * Agent 工具可修改的字段由 TOOL-CNV 在此基础上收窄。
 */
export const NodePatchSchema = z.discriminatedUnion('nodeType', [
  z.strictObject({ nodeType: z.literal('image_generation'), ...generationPatch, mediaSlots: imageSlots.optional() }),
  z.strictObject({ nodeType: z.literal('video_generation'), ...generationPatch, mediaSlots: videoSlots.optional() }),
  textNode.partial({ title: true, text: true }),
  uploadNode.partial({ title: true }).extend({
    media: LocalUploadMediaSchema.nullable().optional(),
    selectedUpload: z.number().int().nonnegative().optional(),
  }).refine(patch => patch.media === undefined || patch.selectedUpload === undefined, 'Cannot append and select an upload together.'),
  flowGroup.partial({ title: true }), nodeGroup.partial({ title: true }),
  documentRef.partial({ title: true, documentId: true }),
]).refine(patch => Object.entries(patch).some(([key, value]) => key !== 'nodeType' && value !== undefined), {
  message: 'A node patch must include at least one editable field.',
})

const endpoints = { source: NodeIdSchema, target: NodeIdSchema }
const media = z.strictObject({ kind: z.literal('media'), ...endpoints, targetSlot: MediaSlotNameSchema })
const continuation = z.strictObject({ kind: z.literal('continuation'), ...endpoints })
const reference = z.strictObject({ kind: z.literal('reference'), ...endpoints })
const distinct = (edge: { source: string; target: string }) => edge.source !== edge.target
const selfLoop = { message: 'An edge cannot connect a node to itself.', path: ['target'] }

/** 仅 media 边绑定槽位条目。接续边占用首帧，引用边不参与执行。 */
export const CanvasEdgeSchema = z.discriminatedUnion('kind', [
  media.extend({ id: EdgeIdSchema, targetSlotItemId: SlotItemIdSchema }),
  continuation.extend({ id: EdgeIdSchema }),
  reference.extend({ id: EdgeIdSchema }),
]).refine(distinct, selfLoop)

/** 新建边的输入。槽位条目由 CNV 在同一事务中创建。 */
export const EdgeInitSchema = z.discriminatedUnion('kind', [media, continuation, reference]).refine(distinct, selfLoop)

/** 画布节点类型。 */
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

/**
 * @param data - 上传或生成节点。
 * @param id - 查看器中实际打开的版本。
 * @returns 对应版本的原图与可编辑标注。
 */
export function imageAnnotation(data: NodeData, id: LocalUploadMedia['mediaObjectId']) {
  if (data.nodeType === 'image_generation') {
    return data.mediaView.versions.findLast(version => version.mediaIds.includes(id))?.annotation
  }
  if (data.nodeType !== 'local_upload') return undefined
  const history = data.uploadHistory
  return history?.annotations?.findLast(item => history.versions[item.index]?.mediaObjectId === id)
}

/**
 * @param data - 可能已有版本历史的上传节点。
 * @returns 默认传递原图。明确选用标注版本后才传递合成图。
 */
export function uploadInput(data: Extract<NodeData, { nodeType: 'local_upload' }>) {
  const history = data.uploadHistory
  const annotation = history?.annotations?.find(item => item.index === history.selected)
  return annotation && !history?.useAnnotated ? annotation.original : data.media?.mediaObjectId
}
