import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { defineHuaTool, type HuaToolDefinition } from '@hua/agent-kit'
import { COLLAGE_LAYOUTS, CANVAS_CROP_ASPECTS, CANVAS_CROP_POSITIONS, type CanvasOp, type CanvasSnapshot } from '@hua/canvas'
import { annotationColors, ImageMarksSchema, NodeIdSchema, NodePatchSchema } from '@hua/contracts'
import type { CanvasEdge, CanvasNode, MediaSlotItem, MediaSlotName, NodePatch } from '@hua/contracts'
import type { EdgeId, NodeId } from '@hua/ids'
import { z } from 'zod'
import {
  deriveMergedObjectSpecFromZod,
  formatContractIssues,
  normalizeMediaSlotsInput,
  validateGenerationNodeConfig,
  type GenerationModelLookup,
} from './contract-schema.ts'
import { canvasToolMetadata } from './metadata.ts'
import type { CanvasUpdateNodeResult } from './types.ts'
import { CanvasToolError, canvasFailure, canvasForAgent, promptBinder, requireAgent } from './tool-utils.ts'
import type { CanvasNames, CanvasToolLogger, CanvasToolWriter } from './tool-utils.ts'

const patchParameterSpec = deriveMergedObjectSpecFromZod(NodePatchSchema, {
  discriminator: 'nodeType',
  omitKeys: ['selectedOutput'],
  optionalKeys: ['nodeType'],
  optionalNestedKeys: ['id', 'order', 'required'],
  description: '要替换的可编辑字段（仅传入需修改的字段；选用历史输出版本用 canvas_select_output，移动或改尺寸用 canvas_move_nodes）。',
  descriptions: {
    nodeType: '目标节点类型；省略时按当前画布节点自动匹配。',
    title: '新节点标题。',
    text: '文本节点正文。',
    prompt: '生图或生视频提示词。',
    model: '已登记的生成模型 key，传 null 清除模型。',
    params: '模型参数对象（按该字段整体替换，需保留的参数一并传入）。',
    mediaSlots: '输入素材槽位（生图用 inputImages；生视频用 firstFrame 首帧、lastFrame 尾帧、referenceImages/Videos/Audios 参考素材）。',
    media: '本地媒体节点引用的媒体元数据，传 null 清除。',
    documentId: '文档引用节点关联的文档 ID。',
  },
})

const collageArgs = z.strictObject({
  additionalNodeIds: z.array(NodeIdSchema).min(1),
  layout: z.enum(COLLAGE_LAYOUTS),
  gap: z.int().min(0).max(512).default(16),
  background: z.string().regex(/^(?:transparent|#[a-fA-F0-9]{6})$/u).default('transparent'),
  showNames: z.boolean().default(false),
})

const cropArgSchema = z.strictObject({
  aspect: z.enum(CANVAS_CROP_ASPECTS).optional(),
  position: z.enum(CANVAS_CROP_POSITIONS).optional(),
  rect: z.strictObject({
    x: z.int().nonnegative(),
    y: z.int().nonnegative(),
    width: z.int().positive(),
    height: z.int().positive(),
  }).optional(),
  asNewNode: z.boolean().optional(),
}).refine(crop => crop.rect !== undefined || (crop.aspect !== undefined && crop.aspect !== 'free'), {
  message: 'Provide aspect (original, 1:1, 16:9, 9:16, 4:3, 3:4) or an explicit integer pixel rect.',
})

const cropParameterSpec = {
  type: 'object',
  additionalProperties: false,
  description: '非破坏性裁切该图片节点（生图或图片上传）的当前图片并设为新版本；不能同时传 patch、annotate 或 collage。',
  properties: {
    aspect: {
      type: 'string',
      enum: CANVAS_CROP_ASPECTS,
      description: '目标比例（original、1:1、16:9、9:16、4:3、3:4；仅在给出 rect 时可为 free）。',
    },
    position: {
      type: 'string',
      enum: CANVAS_CROP_POSITIONS,
      description: '可选主体保留位置（center 居中、top 偏上、bottom 偏下、left 偏左、right 偏右及四角），默认 center。',
    },
    rect: {
      type: 'object',
      additionalProperties: false,
      description: '可选精确像素选框（不放大，须在原图尺寸内）。',
      properties: {
        x: { type: 'integer', required: true },
        y: { type: 'integer', required: true },
        width: { type: 'integer', required: true },
        height: { type: 'integer', required: true },
      },
    },
    asNewNode: {
      type: 'boolean',
      description: '设为 true 或上传节点没有版本记录时，在源节点右侧新建图片节点。其余情况追加为当前节点新版本。',
    },
  },
} as const

const annotationParameterSpec = {
  type: 'array',
  description: '替换当前图片的整组标注，原图保留。坐标从左上起按宽高归一化到 0～1。画笔传路径，圆圈和方框传对角，箭头传起终点，文字传左上角和 text。粗细 size 取 1、2、3。',
  items: {
    type: 'object', additionalProperties: false,
    properties: {
      kind: { type: 'string', required: true, enum: ['pen', 'ellipse', 'box', 'arrow', 'text'] },
      color: { type: 'string', required: true, enum: annotationColors },
      size: { type: 'integer', required: true },
      text: { type: 'string' },
      points: { type: 'array', required: true, items: {
        type: 'object', additionalProperties: false,
        properties: { x: { type: 'number', required: true }, y: { type: 'number', required: true } },
      } },
    },
  },
} as const

const output = {
  schema: {
    type: 'object',
    properties: {
      canvasId: { type: 'string', required: true },
      seq: { type: 'integer', required: true },
      nodeId: { type: 'string', required: true },
      fields: {
        type: 'array', required: true,
        items: { type: 'string' },
      },
      mediaId: { type: 'string' },
      width: { type: 'integer' },
      height: { type: 'integer' },
      versionNumber: { type: 'integer' },
    },
    additionalProperties: false,
  } as const,
  render: (_args: unknown, value: CanvasUpdateNodeResult) => [{
    type: 'text' as const,
    text: value.mediaId !== undefined && value.width !== undefined && value.height !== undefined
      ? value.fields.includes('collage')
        ? `Created collage node ${value.nodeId} (${value.width}×${value.height}), mediaId ${value.mediaId} at canvas sequence ${value.seq}.`
        : `${value.fields.includes('annotate') ? 'Annotated' : 'Cropped'} node ${value.nodeId} to ${value.width}×${value.height}${value.versionNumber === undefined ? '' : ` (v${value.versionNumber})`}, mediaId ${value.mediaId} at canvas sequence ${value.seq}.`
      : `Updated node ${value.nodeId} fields ${value.fields.join(', ')} at canvas sequence ${value.seq}.`,
  }],
  presentationMeta: (_args: unknown, value: CanvasUpdateNodeResult): JsonValue => ({
    schema: 'hua.canvas.node-updated.v1',
    version: 1,
    canvasId: value.canvasId,
    seq: value.seq,
    nodeId: value.nodeId,
    fields: [...value.fields],
    ...(value.mediaId === undefined ? {} : { mediaId: value.mediaId }),
    ...(value.width === undefined ? {} : { width: value.width }),
    ...(value.height === undefined ? {} : { height: value.height }),
    ...(value.versionNumber === undefined ? {} : { versionNumber: value.versionNumber }),
  }),
}

/** Define a contract-derived node content update over the Host Canvas Service. */
export function createCanvasUpdateNodeTool(
  canvas: CanvasToolWriter,
  logger?: CanvasToolLogger,
  getGeneration?: () => GenerationModelLookup | undefined,
  lookup?: CanvasNames,
): HuaToolDefinition {
  return defineHuaTool({
    name: 'canvas_update_node',
    description: '修改当前画布的单个节点（标题、正文、提示词、模型、参数、输入素材槽位、媒体或文档引用），或标注图片，或按比例与主体位置裁切图片（无版本记录的上传图片会在右侧新建节点），也可用 collage 将多张图片按顺序拼到新节点。位置尺寸用 canvas_move_nodes，选用版本用 canvas_select_output。返回更新字段或新媒体尺寸，不触发生成、不收费。',
    hua: canvasToolMetadata.canvas_update_node,
    parameters: {
      nodeId: { type: 'string', required: true, description: '目标节点 ID（从 canvas_read 或 canvas_add_nodes 获取）。' },
      patch: patchParameterSpec,
      crop: cropParameterSpec,
      annotate: annotationParameterSpec,
      collage: {
        type: 'object', additionalProperties: false,
        description: '第一张用 nodeId，其余图片按阅读顺序写入 additionalNodeIds。不能同时传 patch、annotate 或 crop。',
        properties: {
          additionalNodeIds: { type: 'array', required: true, items: { type: 'string' } },
          layout: { type: 'string', required: true, enum: COLLAGE_LAYOUTS, description: 'horizontal 横排、vertical 竖排、grid 网格。' },
          gap: { type: 'integer', description: '图片间距，0–512 像素，默认 16。' },
          background: { type: 'string', description: '底色 #RRGGBB，默认 transparent 透明。' },
          showNames: { type: 'boolean', description: '在每张图片下方显示名称，默认关闭。' },
        },
      },
    },
    output,
    async execute(args, exec): Promise<CanvasUpdateNodeResult> {
      const agent = requireAgent(exec.agent)
      if (Object.keys(args).some(key => key !== 'nodeId' && key !== 'patch' && key !== 'crop' && key !== 'annotate' && key !== 'collage')) {
        throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide only nodeId with patch, crop, annotate or collage. Use canvas_move_nodes for layout and canvas_select_output for version selection.')
      }
      const nodeId = parseNodeId(args.nodeId)
      if ([args.patch, args.crop, args.annotate, args.collage].filter(value => value !== undefined).length !== 1) {
        throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide exactly one of patch, crop, annotate or collage.')
      }
      if (args.collage !== undefined) {
        const parsed = collageArgs.safeParse(args.collage)
        if (!parsed.success) {
          throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Use collage alone with distinct image nodes, layout, gap (0–512) and transparent or #RRGGBB background.')
        }
        const { additionalNodeIds, ...options } = parsed.data
        const canvasId = canvasForAgent(canvas, agent, logger, 'canvas_update_node')
        if (!canvas.collageImages) throw new CanvasToolError('HUA_CANVAS_UNAVAILABLE', 'Collage service unavailable.')
        const result = await canvas.collageImages({
          canvasId, nodeIds: [nodeId, ...additionalNodeIds], ...options,
        }, { author: 'agent', sessionId: agent.session.id, callId: exec.rootCallId }, exec.signal)
          .catch((error: unknown) => { throw canvasFailure(error, logger, 'canvas_update_node') })
        if (result.status === 'count') {
          throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', `Select at most ${result.maxImages} images.`)
        }
        if (result.status === 'size') {
          throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', `Collage ${result.width}×${result.height} exceeds ${result.maxEdge} px per side or ${result.maxPixels} total pixels. Change layout or use fewer images.`)
        }
        if (result.status !== 'created') throw new CanvasToolError('HUA_CANVAS_UNAVAILABLE', 'No collage created.')
        const { seq, nodeId: createdId, mediaId, width, height } = result
        return { canvasId, seq, nodeId: createdId, fields: ['collage'], mediaId, width, height }
      }
      if (args.patch === undefined) {
        const canvasId = canvasForAgent(canvas, agent, logger, 'canvas_update_node')
        const origin = { author: 'agent' as const, sessionId: agent.session.id, callId: exec.rootCallId }
        const edit = () => {
          if (args.annotate !== undefined) {
            const marks = ImageMarksSchema.safeParse(args.annotate)
            if (!marks.success) throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', formatContractIssues(marks.error))
            return canvas.annotateImage?.({ canvasId, nodeId, marks: marks.data }, origin, exec.signal)
          }
          const crop = cropArgSchema.safeParse(args.crop)
          if (!crop.success) throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', `Invalid crop parameters: ${formatContractIssues(crop.error)}`)
          return canvas.cropImage?.({ canvasId, nodeId, ...crop.data }, origin, exec.signal)
        }
        const edited = await edit()?.catch((error: unknown) => { throw canvasFailure(error, logger, 'canvas_update_node') })
        if (!edited) throw new CanvasToolError('HUA_CANVAS_UNAVAILABLE', 'Image editing is unavailable on this Host.')
        return {
          canvasId, seq: edited.seq, nodeId: edited.nodeId, fields: [args.annotate === undefined ? 'crop' : 'annotate'],
          mediaId: edited.mediaId, width: edited.width, height: edited.height, versionNumber: edited.versionNumber,
        }
      }

      const rawPatch: Record<string, unknown> = args.patch
      if ('selectedOutput' in rawPatch) {
        throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', '请改用 canvas_select_output 选用或清除节点输出版本。')
      }

      const canvasId = canvasForAgent(canvas, agent, logger, 'canvas_update_node')
      let snapshot: CanvasSnapshot | undefined
      if (typeof canvas.read === 'function') {
        try {
          snapshot = canvas.read(canvasId)
        } catch (error) {
          throw canvasFailure(error, logger, 'canvas_update_node')
        }
      }
      const existing = snapshot?.nodes.find(node => node.id === nodeId)
      if (snapshot !== undefined && existing === undefined) {
        throw new CanvasToolError('HUA_CANVAS_NODE_NOT_FOUND', `Node ${nodeId} was not found. Use canvas_read to refresh the node IDs, then try again.`)
      }

      const resolvedNodeType = rawPatch.nodeType ?? existing?.data.nodeType
      if (typeof resolvedNodeType !== 'string') {
        throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide patch.nodeType matching the target canvas node.')
      }
      if (existing !== undefined && existing.data.nodeType !== resolvedNodeType) {
        throw new CanvasToolError(
          'HUA_CANVAS_OP_INVALID',
          `Node ${nodeId} has nodeType "${existing.data.nodeType}", not "${resolvedNodeType}". Check the requested node fields or frame, then try again.`,
        )
      }

      const candidatePatch: Record<string, unknown> = {
        ...rawPatch,
        nodeType: resolvedNodeType,
        ...(rawPatch.mediaSlots !== undefined ? { mediaSlots: normalizeMediaSlotsInput(rawPatch.mediaSlots) } : {}),
      }
      const parsed = NodePatchSchema.safeParse(candidatePatch)
      if (!parsed.success) {
        throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', `Invalid node patch: ${formatContractIssues(parsed.error)}`)
      }
      const patch = promptBinder(canvasId, lookup)(parsed.data)

      // Validate only edits to model or params so other fields stay editable while an existing draft's configuration is outdated.
      if ((patch.nodeType === 'image_generation' || patch.nodeType === 'video_generation')
        && (patch.model !== undefined || patch.params !== undefined)) {
        const currentGen = existing && existing.data.nodeType === patch.nodeType ? existing.data : undefined
        const effectiveModel = patch.model !== undefined ? patch.model : currentGen?.model
        const effectiveParams = patch.params ?? currentGen?.params
        const effectivePrompt = patch.prompt ?? currentGen?.prompt
        validateGenerationNodeConfig(getGeneration?.(), patch.nodeType, effectiveModel, effectiveParams, effectivePrompt)
      }

      const ops = buildUpdateOps(nodeId, patch, snapshot, existing)
      let result
      try {
        result = canvas.apply(canvasId, ops, { author: 'agent', sessionId: agent.session.id, callId: exec.rootCallId })
      } catch (error) {
        throw canvasFailure(error, logger, 'canvas_update_node')
      }
      const fields = Object.entries(patch)
        .filter(([key, value]) => key !== 'nodeType' && value !== undefined)
        .map(([key]) => key)
      return Promise.resolve({ canvasId, seq: result.seq, nodeId, fields })
    },
  })
}

function parseNodeId(value: string): NodeId {
  const result = NodeIdSchema.safeParse(value)
  if (!result.success) throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'nodeId must be a lowercase UUIDv7 returned by canvas_read.')
  return result.data
}

/**
 * Reconcile `mediaSlots` edits that move or change connected `node_output` items across slots
 * (e.g. `firstFrame` ↔ `lastFrame` ↔ `referenceImages`) so the two-way CanvasEdge invariant holds in one transaction.
 * Items kept on a connected slot take the edge's `targetSlotItemId`, so callers may omit `id`.
 */
function buildUpdateOps(
  nodeId: NodeId,
  patch: NodePatch,
  snapshot: CanvasSnapshot | undefined,
  existing: CanvasNode | undefined,
): CanvasOp[] {
  if (
    !snapshot
    || !existing
    || (patch.nodeType !== 'image_generation' && patch.nodeType !== 'video_generation')
    || patch.mediaSlots === undefined
  ) {
    return [{ op: 'update_node', nodeId, patch }]
  }

  const incomingMedia = snapshot.edges.filter(
    (edge): edge is Extract<CanvasEdge, { kind: 'media' }> => edge.kind === 'media' && edge.target === nodeId,
  )
  const claimedEdgeIds = new Set<EdgeId>()
  const retainedSlots: Partial<Record<MediaSlotName, MediaSlotItem[]>> = {}
  const edgesToConnect: { kind: 'media'; source: NodeId; target: NodeId; targetSlot: MediaSlotName }[] = []

  for (const [rawSlot, items] of Object.entries(patch.mediaSlots) as [MediaSlotName, MediaSlotItem[] | undefined][]) {
    if (!items) continue
    const retained: MediaSlotItem[] = []
    for (const item of [...items].sort((a, b) => a.order - b.order)) {
      const source = item.source
      if (source.type === 'media_object') {
        retained.push({ ...item, order: retained.length })
        continue
      }
      const exactMatch = incomingMedia.find(
        edge => !claimedEdgeIds.has(edge.id)
          && edge.targetSlot === rawSlot
          && edge.targetSlotItemId === item.id
          && edge.source === source.nodeId,
      ) ?? incomingMedia.find(
        edge => !claimedEdgeIds.has(edge.id)
          && edge.targetSlot === rawSlot
          && edge.source === source.nodeId,
      )
      if (exactMatch) {
        claimedEdgeIds.add(exactMatch.id)
        retained.push({ ...item, id: exactMatch.targetSlotItemId, order: retained.length })
      } else {
        edgesToConnect.push({ kind: 'media', source: source.nodeId, target: nodeId, targetSlot: rawSlot })
      }
    }
    if (retained.length > 0) retainedSlots[rawSlot] = retained
  }

  const disconnects: CanvasOp[] = incomingMedia
    .filter(edge => !claimedEdgeIds.has(edge.id))
    .map(edge => ({ op: 'disconnect', edgeId: edge.id }))

  const reconciledPatch: NodePatch = patch.nodeType === 'image_generation'
    ? { ...patch, mediaSlots: retainedSlots }
    : { ...patch, mediaSlots: retainedSlots }

  return [
    ...disconnects,
    { op: 'update_node', nodeId, patch: reconciledPatch },
    ...edgesToConnect.map((edge): CanvasOp => ({ op: 'connect', edge })),
  ]
}
