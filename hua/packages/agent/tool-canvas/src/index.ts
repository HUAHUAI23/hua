/** Agent tools for reading and editing the selected canvas through the Host Canvas Service. */

import type { Context } from '@deepseek-ai/cordis'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { defineHuaTool, type HuaToolDefinition } from '@hua/agent-kit'
import { episodeSectionTitle, type ApplyResult, type CanvasOp, type CanvasService } from '@hua/canvas'
import {
  CanvasSectionSchema,
  NodeFrameSchema,
  NodeInitSchema,
  NodeTypeSchema,
  type CanvasSection,
  type NodeFrame,
  type NodeInit,
} from '@hua/contracts'
import { assetNames } from '@hua/story-assets/types'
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
  readonly sectionNodeId?: NodeId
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
    mediaSlots: '初始输入素材槽位（生图用 inputImages；生视频用 firstFrame、lastFrame、referenceImages/Videos/Audios）。新建时只能用 media_object，上游节点在新建后用 canvas_connect 接入。',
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
      sectionNodeId: { type: 'string' },
    },
    additionalProperties: false,
  } as const,
  render: (_args: unknown, value: CanvasAddResult) => [{
    type: 'text' as const,
    text: `Added ${value.nodes.length} ${value.nodes.every(node => node.type === 'text') ? 'text ' : ''}node${value.nodes.length === 1 ? '' : 's'} to ${value.sectionNodeId ? `section ${value.sectionNodeId} on ` : ''}the canvas at sequence ${value.seq}.\n`
      + value.nodes.map(node => `${node.id} [${node.type}] ${node.title}: ${node.summary}`).join('\n'),
  }],
  presentationMeta: (_args: unknown, value: CanvasAddResult): JsonValue => ({
    schema: 'hua.canvas.nodes-added.v1',
    version: 1,
    canvasId: value.canvasId,
    seq: value.seq,
    nodes: value.nodes.map(node => ({ id: node.id, type: node.type, title: node.title, summary: node.summary })),
    ...(value.sectionNodeId === undefined ? {} : { sectionNodeId: value.sectionNodeId }),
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
    description: '在当前会话画布批量新建文本、生图、生视频、本地媒体或文档引用节点，可选归入剧集分区。仅在单点或少量节点内容明确时调用；整集分镜落画布请优先用分镜编译工具。返回新建节点 ID 与摘要，不触发生成、不收费。',
    hua: canvasToolMetadata.canvas_add_nodes,
    parameters: {
      nodes: {
        type: 'array', required: true,
        description: '要新建的一个或多个节点（默认由 Host 自动分配 ID 与坐标）。',
        items: addNodeItemSpec,
      },
      section: {
        type: 'object', additionalProperties: false,
        description: '节点属于某一集剧本时传入，在同一撤销事务中找到或新建该集分区并收纳全部新建节点。',
        properties: {
          kind: { type: 'string', required: true, enum: ['episode_assets', 'episode_shots'], description: 'episode_assets 为角色/场景/道具资产分区，episode_shots 为镜头分区。' },
          scriptId: { type: 'string', required: true, description: 'playbook_handoff 返回的剧本 scriptId。' },
          episode: { type: 'integer', required: true, description: '原样传入 playbook_handoff 返回的 episodeId.episode（永久集键）。' },
        },
      },
    },
    output,
    execute(args, exec): Promise<CanvasAddResult> {
      const agent = requireAgent(exec.agent)
      if (Object.keys(args).some(key => key !== 'nodes' && key !== 'section')) {
        throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide only the nodes to add and an optional section. Hua assigns author, Session, call ID, and node IDs.')
      }
      if (args.nodes.length === 0) throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide at least one node.')
      const generation = getGeneration?.()
      const drafts = args.nodes.map((rawNode, index) => parseAddNodeItem(rawNode, index, generation))
      const section = args.section && parseSection(args.section)
      const canvasId = canvasForAgent(canvas, agent, logger, 'canvas_add_nodes')
      const origin = {
        author: 'agent',
        sessionId: agent.session.id,
        callId: exec.rootCallId,
      } as const
      const bind = promptBinder(canvasId, lookup)
      const bound = drafts.map(draft => ({ ...draft, node: bind(draft.node) }))
      const result = applyNodes(canvas, canvasId, bound, section, origin, logger)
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
}

interface ParsedAddDraft {
  readonly node: NodeInit
  readonly frame?: NodeFrame
}

function parseAddNodeItem(
  raw: unknown,
  index: number,
  generation: GenerationModelLookup | undefined,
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

  if (node.nodeType === 'image_generation' || node.nodeType === 'video_generation') {
    validateGenerationNodeConfig(generation, node.nodeType, node.model, node.params, node.prompt, prefix)
  }

  let frame: NodeFrame | undefined
  if (rawFrame !== undefined) {
    const parsedFrame = NodeFrameSchema.safeParse(rawFrame)
    if (!parsedFrame.success || parsedFrame.data.parentId !== undefined) {
      throw invalid('frame must contain a finite position and an optional positive size without parentId.')
    }
    frame = parsedFrame.data
  }

  return { node, ...(frame === undefined ? {} : { frame }) }
}

function parseSection({ kind, scriptId, episode }: { kind: string; scriptId: string; episode: number }): CanvasSection {
  const parsed = CanvasSectionSchema.safeParse({ kind, episodeId: { scriptId, episode } })
  if (!parsed.success) {
    throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide the section kind and both fields of episodeId from playbook_handoff.')
  }
  return parsed.data
}

function applyNodes(
  canvas: CanvasToolWriter,
  canvasId: CanvasId,
  drafts: readonly ParsedAddDraft[],
  section: CanvasSection | undefined,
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
    const ops: CanvasOp[] = section
      ? [
        { op: 'ensure_section', section, title: episodeSectionTitle(section, 'zh-Hans'), tempId: 'section' },
        ...adds,
        { op: 'insert_section_nodes', sectionTempId: 'section', nodeIds: [], memberTempIds: adds.map((_, i) => String(i)) },
      ]
      : adds
    return canvas.apply(canvasId, ops, origin)
  } catch (error) {
    throw canvasFailure(error, logger, 'canvas_add_nodes')
  }
}

function toToolResult(
  canvasId: CanvasId,
  result: ApplyResult,
  input: readonly ParsedAddDraft[],
): CanvasAddResult {
  const nodes = input.map(({ node }, index): AddedCanvasNode => {
    const id: NodeId | undefined = result.created[String(index)]
    if (id === undefined) {
      throw new CanvasToolError(
        'HUA_CANVAS_RESULT_INCOMPLETE',
        'Canvas accepted the write but did not return every node ID. Read the canvas before retrying this action.',
      )
    }
    return { id, type: node.nodeType, title: node.title, summary: summarizeNode(node) }
  })
  const sectionNodeId = result.created.section
  return { canvasId, seq: result.seq, nodes, ...(sectionNodeId === undefined ? {} : { sectionNodeId }) }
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
