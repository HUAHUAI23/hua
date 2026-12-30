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
  description: '只传要改的字段。选版本用 canvas_select_output，移动或缩放用 canvas_move_nodes。',
  descriptions: {
    model: '已登记的模型 key，null 清除。',
    params: '整体替换，须包含要保留的参数。',
    mediaSlots: '生图用 inputImages，视频用 firstFrame、lastFrame、referenceImages/Videos/Audios。',
    media: '本地媒体引用，null 清除。',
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
  description: '裁切需传 aspect 或图内像素框 rect，free 时必传 rect。position 默认居中。默认追加版本，asNewNode 为真或上传图无历史时在右侧新建节点。',
  properties: {
    aspect: { type: 'string', enum: CANVAS_CROP_ASPECTS },
    position: { type: 'string', enum: CANVAS_CROP_POSITIONS },
    rect: {
      type: 'object',
      additionalProperties: false,
      properties: {
        x: { type: 'integer', required: true },
        y: { type: 'integer', required: true },
        width: { type: 'integer', required: true },
        height: { type: 'integer', required: true },
      },
    },
    asNewNode: { type: 'boolean' },
  },
} as const

const annotationParameterSpec = {
  type: 'array',
  description: '整组替换标注，坐标按宽高归一化到 0～1，size 取 1～3。画笔传路径，椭圆和方框传对角，箭头传起终点，文字传左上角和 text。',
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
    description: '免费编辑当前画布节点，patch、crop、annotate、collage 四选一。图片坐标从左上起，标注后下游默认用原图。编辑不触发生成，生成按权限设置请求批准。',
    hua: canvasToolMetadata.canvas_update_node,
    parameters: {
      nodeId: { type: 'string', required: true },
      patch: patchParameterSpec,
      crop: cropParameterSpec,
      annotate: annotationParameterSpec,
      collage: {
        type: 'object', additionalProperties: false,
        description: '拼图新建节点，nodeId 为首图，其余按顺序传至少一张，节点不重复。间距 0～512 像素，默认 16。底色用 #RRGGBB，默认 transparent，默认不显示名称。',
        properties: {
          additionalNodeIds: { type: 'array', required: true, items: { type: 'string' } },
          layout: { type: 'string', required: true, enum: COLLAGE_LAYOUTS },
          gap: { type: 'integer' },
          background: { type: 'string' },
          showNames: { type: 'boolean' },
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

      // Keep unrelated fields editable while a draft's generation settings are outdated.
      if ((patch.nodeType === 'image_generation' || patch.nodeType === 'video_generation')
        && (patch.model !== undefined || patch.params !== undefined || patch.mediaSlots?.referenceImages?.length)) {
        const currentGen = existing && existing.data.nodeType === patch.nodeType ? existing.data : undefined
        const effectiveModel = patch.model !== undefined ? patch.model : currentGen?.model
        const effectiveParams = patch.params ?? currentGen?.params
        const effectivePrompt = patch.prompt ?? currentGen?.prompt
        validateGenerationNodeConfig(getGeneration?.(), patch.nodeType, effectiveModel, effectiveParams, effectivePrompt, '',
          !!(patch.mediaSlots ?? currentGen?.mediaSlots)?.referenceImages?.length)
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
