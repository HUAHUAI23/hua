/** Agent tools for reading and editing the selected canvas through the Host Canvas Service. */

import type { Context } from '@deepseek-ai/cordis'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { defineHuaTool, type HuaToolDefinition } from '@hua/agent-kit'
import { type ApplyResult, type CanvasOp, type CanvasService } from '@hua/canvas'
import {
  NodeFrameSchema,
  NodeInitSchema,
  NodeTypeSchema,
  type NodeFrame,
  type NodeInit,
} from '@hua/contracts'
import { assetNames } from '@hua/story-assets/types'
import { GenerationError, modelParamsUi, resolveCanvasGeneration, sourceFrameUi, durationHint } from '@hua/generation'
import type { CanvasGenerationDefaults } from '@hua/canvas'
import { durationOptions, ModelKeySchema } from '@hua/contracts'
import type { CanvasId, NodeId } from '@hua/ids'
import {
  deriveMergedObjectSpecFromZod,
  deriveValueSpecFromZod,
  formatContractIssues,
  normalizeMediaSlotsInput,
  validateGenerationNodeConfig,
  type GenerationModelLookup,
} from './contract-schema.ts'
import { directoryTools } from './directory.ts'
import { splitTool } from './split.ts'
import { workspaceTools } from './workspaces.ts'
import { historyTools } from './history.ts'
import { graphTools } from './graph.ts'
import { canvasToolMetadata } from './metadata.ts'
import { createCanvasReadTool } from './read.ts'
import { CanvasToolError, canvasFailure, canvasForAgent, promptBinder, requireAgent } from './tool-utils.ts'
import type { CanvasNames, CanvasToolLogger, CanvasToolWriter } from './tool-utils.ts'
import type { AddedCanvasNode } from './types.ts'
import { createCanvasUpdateNodeTool } from './update.ts'

export const name = 'hua-tool-canvas'
export const inject = ['tools', 'canvas', 'huaTools', 'storyAssets', 'canvasSelection']

export type { AddedCanvasNode, CanvasNodesAddedPresentation } from './types.ts'
export { canvasToolMetadata } from './metadata.ts'
export type {
  CanvasNodeSummary,
  CanvasReadNode,
  CanvasReadPresentation,
  CanvasReadResult,
  CanvasUpdateNodePresentation,
  CanvasUpdateNodeResult,
} from './types.ts'
export { CanvasToolError } from './tool-utils.ts'
export {
  deriveMergedObjectSpecFromZod,
  deriveValueSpecFromZod,
  extractContractFields,
  validateGenerationNodeConfig,
  type GenerationModelLookup,
} from './contract-schema.ts'
export { graphTools } from './graph.ts'
export { createCanvasReadTool } from './read.ts'
export { createCanvasUpdateNodeTool } from './update.ts'

interface CanvasAddResult {
  readonly canvasId: CanvasId
  readonly seq: number
  readonly nodes: AddedCanvasNode[]
}

const addNodeFrameSpec = deriveValueSpecFromZod(NodeFrameSchema, {
  omitKeys: ['parentId'],
  description: '可选初始画布位置与正数尺寸；省略时由 Host 自动排版。',
})

const addNodeItemSpec = deriveMergedObjectSpecFromZod(NodeInitSchema, {
  discriminator: 'nodeType',
  optionalKeys: ['nodeType'],
  optionalNestedKeys: ['id', 'order', 'required'],
  extraProperties: { frame: addNodeFrameSpec },
  descriptions: {
    nodeType: '节点类型，省略时默认为 text。分组请用 canvas_group 创建。',
    title: '简短节点标题（1–200 字符）。',
    text: '文本节点正文（text 节点必填非空内容）。',
    prompt: '生图或生视频提示词。',
    model: '已登记的生图或生视频模型 key。',
    params: '模型参数对象，按已登记模型的规格校验。',
    mediaSlots: '生图用 inputImages，视频用 firstFrame、lastFrame、referenceImages/Videos/Audios。仅传 media_object，上游用 canvas_connect。',
    media: '本地上传节点关联的媒体库对象信息。',
    documentId: '文档引用节点关联的文档 ID。',
  },
})

const output = {
  schema: {
    type: 'object',
    properties: {
      canvasId: { type: 'string', required: true },
      seq: { type: 'integer', required: true },
      nodes: {
        type: 'array', required: true,
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            id: { type: 'string', required: true },
            type: { type: 'string', required: true, enum: NodeTypeSchema.options },
            title: { type: 'string', required: true },
            summary: { type: 'string', required: true },
          },
        },
      },
    },
    additionalProperties: false,
  } as const,
  render: (_args: unknown, value: CanvasAddResult) => [{
    type: 'text' as const,
    text: `Added ${value.nodes.length} ${value.nodes.every(node => node.type === 'text') ? 'text ' : ''}node${value.nodes.length === 1 ? '' : 's'} to the canvas at sequence ${value.seq}.\n`
      + value.nodes.map(node => `${node.id} [${node.type}] ${node.title}: ${node.summary}`).join('\n'),
  }],
  presentationMeta: (_args: unknown, value: CanvasAddResult): JsonValue => ({
    schema: 'hua.canvas.nodes-added.v1',
    version: 1,
    canvasId: value.canvasId,
    seq: value.seq,
    nodes: value.nodes.map(node => ({ id: node.id, type: node.type, title: node.title, summary: node.summary })),
  }),
}

/** Define one batched node-creation action over the Host Canvas Service. */
export function createCanvasAddNodesTool(
  canvas: CanvasToolWriter,
  logger?: CanvasToolLogger,
  getGeneration?: () => GenerationModelLookup | undefined,
  lookup?: CanvasNames,
): HuaToolDefinition {
  return defineHuaTool({
    name: 'canvas_add_nodes',
    description: '批量建节点，沿用画布默认值，视频按镜选秒数。分镜用 compile_shots。不生成。',
    hua: canvasToolMetadata.canvas_add_nodes,
    parameters: {
      userOverride: { type: 'boolean', description: '仅用户明确指定不同参数时传 true。' },
      nodes: {
        type: 'array', required: true,
        description: '节点列表，自动排版。',
        items: addNodeItemSpec,
      },
    },
    output,
    execute(args, exec): Promise<CanvasAddResult> {
      const agent = requireAgent(exec.agent)
      if (Object.keys(args).some(key => key !== 'nodes' && key !== 'userOverride')) {
        throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide only the nodes to add. Hua assigns author, Session, call ID, and node IDs.')
      }
      if (args.nodes.length === 0) throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide at least one node.')
      const generation = getGeneration?.()
      const canvasId = canvasForAgent(canvas, agent, logger, 'canvas_add_nodes')
      const defaults = canvas.read?.(canvasId).generationDefaults
      const drafts = args.nodes.map((rawNode, index) => parseAddNodeItem(rawNode, index, generation, defaults, args.userOverride))
      const connections = agent.ctx.get('connections')
      for (const { node } of drafts) {
        if (!connections || (node.nodeType !== 'image_generation' && node.nodeType !== 'video_generation')) continue
        const kind = node.nodeType === 'image_generation' ? 'image' : 'video'
        if (node.model && node.model === defaults?.[kind]?.model) {
          try {
            connections.resolveSource(kind, node.model)
          } catch (error) {
            if (!(error instanceof GenerationError) || error.code !== 'HUA_GEN_CONNECTION_MISSING') throw error
            throw new CanvasToolError(error.code, `${kind} 默认模型没有可用连接，请用户恢复连接或重新选择。`)
          }
        }
      }
      const origin = {
        author: 'agent',
        sessionId: agent.session.id,
        callId: exec.rootCallId,
      } as const
      const bind = promptBinder(canvasId, lookup)
      const bound = drafts.map(draft => ({ ...draft, node: bind(draft.node) }))
      const result = applyNodes(canvas, canvasId, bound, origin, logger)
      return Promise.resolve(toToolResult(canvasId, result, drafts))
    },
  })
}

/** Register all atomic canvas actions on the preset so Agent restrictions and switches apply. */
export function apply(ctx: Context): void {
  const logger = ctx.logger('hua-tool-canvas')
  if (!scopeOf(ctx)) throw new Error('Canvas tools require an Agent scope')
  const getGeneration = () => ctx.get('generation')
  const lookup: CanvasNames = id => {
    const { projectId } = ctx.canvas.get(id)
    return assetNames(ctx.storyAssets.list(projectId ? { kind: 'project', id: projectId } : { kind: 'canvas', id }))
  }
  const tools: readonly HuaToolDefinition[] = [
    ...directoryTools(ctx),
    splitTool(ctx),
    createCanvasReadTool(ctx.canvas, logger),
    createCanvasAddNodesTool(ctx.canvas, logger, getGeneration, lookup),
    createCanvasUpdateNodeTool(ctx.canvas, logger, getGeneration, lookup),
    ...graphTools(ctx.canvas, logger),
    ...historyTools(ctx.canvas, logger),
  ]
  for (const tool of tools) ctx.huaTools.register(tool)
  ctx.inject(['workspaceController', 'workspaceRegistry', 'sessionController'], scoped => {
    for (const tool of workspaceTools(scoped)) scoped.effect(() => ctx.huaTools.register(tool), tool.name)
  })
}

interface ParsedAddDraft {
  readonly guidance?: string
  readonly node: NodeInit
  readonly frame?: NodeFrame
}

function parseAddNodeItem(
  raw: unknown,
  index: number,
  generation: GenerationModelLookup | undefined,
  defaults?: CanvasGenerationDefaults, userOverride?: boolean,
): ParsedAddDraft {
  const prefix = `Node ${index + 1}: `
  const invalid = (message: string) => new CanvasToolError('HUA_CANVAS_INVALID_ARGS', `${prefix}${message}`)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw invalid('Provide a node object.')
  }
  const { frame: rawFrame, ...rawNode } = raw as Record<string, unknown>
  const nodeType = rawNode.nodeType ?? 'text'
  if (nodeType === 'text') {
    if (typeof rawNode.text !== 'string' || !rawNode.text.trim()) {
      throw invalid('Provide non-empty text. For an image or video prompt, set nodeType to image_generation or video_generation.')
    }
  }
  if ((nodeType === 'image_generation' || nodeType === 'video_generation')
    && typeof rawNode.prompt === 'string' && !rawNode.prompt.trim()) {
    throw invalid('Provide a non-empty prompt or omit prompt for an empty draft.')
  }

  const candidateNode: Record<string, unknown> = {
    ...rawNode,
    nodeType,
    ...(rawNode.mediaSlots !== undefined ? { mediaSlots: normalizeMediaSlotsInput(rawNode.mediaSlots) } : {}),
  }
  const parsedNode = NodeInitSchema.safeParse(candidateNode)
  if (!parsedNode.success) {
    throw invalid(formatContractIssues(parsedNode.error))
  }
  const node = parsedNode.data
  const notes: string[] = []

  if (node.nodeType === 'image_generation' || node.nodeType === 'video_generation') {
    const kind = node.nodeType === 'image_generation' ? 'image' : 'video'
    const choice = defaults?.[kind]
    const key = node.model ?? (choice && ModelKeySchema.parse(choice.model))
    const spec = key && generation?.models.has(key) ? generation.models.get(key) : undefined
    if (choice && key === choice.model && generation && !spec) {
      throw new CanvasToolError('HUA_GEN_MODEL_NOT_FOUND', `${prefix}${kind} 默认模型 ${key} 不可用，请用户重新选择。`)
    }
    const ui = spec && modelParamsUi(spec)
    if (choice) {
      const resolved = resolveCanvasGeneration(choice, key, node.params ?? {}, ui, sourceFrameUi(generation?.models, choice, key))
      if (resolved.differences.length) {
        if (!userOverride) throw invalid('与画布默认值不同，仅当用户明确要求时可传 userOverride。')
        notes.push('按用户要求调整 ' + resolved.differences.join('，'))
      }
      node.model = key
      node.params = resolved.params
    }
    if (kind === 'video') {
      const options = durationOptions(ui, node.params, !!node.mediaSlots?.referenceImages?.length)
      if (options) {
        const hint = durationHint(options)
        notes.push(hint)
      }
    }
    validateGenerationNodeConfig(generation, node.nodeType, node.model, node.params, node.prompt, prefix, !!node.mediaSlots?.referenceImages?.length)
  }

  let frame: NodeFrame | undefined
  if (rawFrame !== undefined) {
    const parsedFrame = NodeFrameSchema.safeParse(rawFrame)
    if (!parsedFrame.success || parsedFrame.data.parentId !== undefined) {
      throw invalid('frame must contain a finite position and an optional positive size without parentId.')
    }
    frame = parsedFrame.data
  }

  return { node, ...(notes.length && { guidance: notes.join('。') }), ...(frame === undefined ? {} : { frame }) }
}

function applyNodes(
  canvas: CanvasToolWriter,
  canvasId: CanvasId,
  drafts: readonly ParsedAddDraft[],
  origin: Extract<Parameters<CanvasService['apply']>[2], { author: 'agent' }>,
  logger?: CanvasToolLogger,
): ApplyResult {
  try {
    const adds = drafts.map((draft, index): CanvasOp => ({
      op: 'add_node',
      tempId: String(index),
      node: draft.node,
      ...(draft.frame === undefined ? {} : { frame: draft.frame }),
    }))
    return canvas.apply(canvasId, adds, origin)
  } catch (error) {
    throw canvasFailure(error, logger, 'canvas_add_nodes')
  }
}

function toToolResult(
  canvasId: CanvasId,
  result: ApplyResult,
  input: readonly ParsedAddDraft[],
): CanvasAddResult {
  const nodes = input.map(({ node, guidance }, index): AddedCanvasNode => {
    const id: NodeId | undefined = result.created[String(index)]
    if (id === undefined) {
      throw new CanvasToolError(
        'HUA_CANVAS_RESULT_INCOMPLETE',
        'Canvas accepted the write but did not return every node ID. Read the canvas before retrying this action.',
      )
    }
    return { id, type: node.nodeType, title: node.title, summary: [summarizeNode(node), guidance].filter(Boolean).join(' · ') }
  })
  return { canvasId, seq: result.seq, nodes }
}

function summarizeNode(node: NodeInit): string {
  switch (node.nodeType) {
    case 'text':
      return summarize(node.text ?? node.title)
    case 'image_generation':
    case 'video_generation':
      return summarize(node.prompt || (node.model ? String(node.model) : node.title))
    case 'local_upload':
      return summarize(node.media?.name ?? node.media?.kind ?? node.title)
    case 'document_ref':
      return summarize(node.documentId)
  }
}

function summarize(text: string): string {
  const summary = text.replaceAll(/\s+/gu, ' ').trim()
  const characters = Array.from(summary)
  return characters.length <= 120 ? summary : `${characters.slice(0, 117).join('')}…`
}
