/** Agent tools for reading and editing the main canvas through the Host Canvas Service. */

import type { Context } from '@deepseek-ai/cordis'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { episodeSectionTitle, type ApplyResult, type CanvasOp, type CanvasService } from '@hua/canvas'
import { CanvasSectionSchema, ModelKeySchema, type CanvasSection, type ModelKey } from '@hua/contracts'
import type { CanvasId, NodeId } from '@hua/ids'
import { graphTools } from './graph.ts'
import { createCanvasReadTool } from './read.ts'
import type { AddedCanvasNode } from './types.ts'
import { createCanvasUpdateNodeTool } from './update.ts'
import { CanvasToolError, canvasFailure, canvasForAgent, requireAgent } from './tool-utils.ts'
import type { CanvasToolLogger, CanvasToolWriter } from './tool-utils.ts'

export const name = 'hua-tool-canvas'
export const inject = ['tools', 'canvas', 'huaTools']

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
export { createCanvasReadTool } from './read.ts'
export { createCanvasUpdateNodeTool } from './update.ts'

interface CanvasAddResult {
  readonly canvasId: CanvasId
  readonly seq: number
  readonly nodes: AddedCanvasNode[]
  readonly sectionNodeId?: NodeId
}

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
            type: { type: 'string', required: true, enum: ['text', 'image_generation'] },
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

/** Define one batched node action over the Host Canvas Service. */
export function createCanvasAddNodesTool(canvas: CanvasToolWriter, logger?: CanvasToolLogger): ToolDefinition {
  return defineTool({
    name: 'canvas_add_nodes',
    description: 'Add text or image_generation nodes to the current main-session canvas when the user has clearly specified their content. The canvas must already be bound to this conversation. Hua assigns node IDs and positions, and this free action does not generate images.',
    parameters: {
      nodes: {
        type: 'array', required: true,
        description: 'Give each node a title and either text (default) or an image_generation prompt.',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            title: { type: 'string', required: true, description: 'Short node title.' },
            nodeType: { type: 'string', enum: ['text', 'image_generation'], description: 'Defaults to text.' },
            text: { type: 'string', description: 'Required for text nodes only.' },
            prompt: { type: 'string', description: 'Required for image_generation nodes only.' },
            model: { type: 'string', description: 'Optional image model key.' },
            size: { type: 'string', description: 'Optional image size supported by the model, e.g. 1024x1024.' },
          },
        },
      },
      section: {
        type: 'object', additionalProperties: false,
        description: 'Set this when the nodes belong to one episode of a script. Hua finds or creates that episode section and places every new node in it. Omit it for other nodes.',
        properties: {
          kind: { type: 'string', required: true, enum: ['episode_assets', 'episode_shots'], description: 'episode_assets for character, scene and prop images. episode_shots for shot nodes.' },
          scriptId: { type: 'string', required: true, description: 'Script ID returned by playbook_handoff.' },
          episode: { type: 'integer', required: true, description: 'Episode number, starting at 1.' },
        },
      },
    },
    output,
    execute(args, exec): Promise<CanvasAddResult> {
      const agent = requireAgent(exec.agent)
      if (Object.keys(args).some(key => key !== 'nodes' && key !== 'section')) {
        throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide only the nodes to add and an optional section. Hua assigns author, Session, call ID, node IDs, and positions.')
      }
      if (args.nodes.length === 0) throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide at least one node.')
      const nodes = args.nodes.map(parseNode)
      const section = args.section && parseSection(args.section)
      const canvasId = canvasForAgent(canvas, agent, logger, 'canvas_add_nodes')
      const origin = {
        author: 'agent',
        sessionId: agent.session.id,
        callId: exec.rootCallId,
      } as const
      const result = applyNodes(canvas, canvasId, nodes, section, origin, logger)
      return Promise.resolve(toToolResult(canvasId, result, nodes))
    },
  })
}

/** Register canvas actions on the preset so Agent restrictions and switches apply. */
export function apply(ctx: Context): void {
  const logger = ctx.logger('hua-tool-canvas')
  const tools = [createCanvasReadTool(ctx.canvas, logger), createCanvasAddNodesTool(ctx.canvas, logger), createCanvasUpdateNodeTool(ctx.canvas, logger)]
  if (!scopeOf(ctx)) throw new Error('Canvas tools require an Agent scope')
  for (const tool of tools) ctx.tools.register(tool)
  for (const tool of graphTools(ctx.canvas, logger)) ctx.huaTools.register(tool)
}

interface NodeInput {
  title: string
  nodeType?: 'text' | 'image_generation'
  text?: string
  prompt?: string
  model?: string
  size?: string
}

type DraftNode =
  | { nodeType: 'text'; title: string; text: string }
  | { nodeType: 'image_generation'; title: string; prompt: string; model?: ModelKey; params?: { size: string } }

function parseNode(node: NodeInput, index: number): DraftNode {
  const invalid = (message: string) => new CanvasToolError('HUA_CANVAS_INVALID_ARGS', `Node ${index + 1}: ${message}`)
  const title = node.title.trim()
  if (!title) throw invalid('Provide a non-empty title.')
  if (node.nodeType === 'image_generation') {
    if (!node.prompt?.trim() || node.text !== undefined) throw invalid('Provide an image prompt and omit text.')
    const draft: DraftNode = { nodeType: 'image_generation', title, prompt: node.prompt }
    if (node.model !== undefined) {
      const model = ModelKeySchema.safeParse(node.model.trim())
      if (!model.success) throw invalid('Provide a valid image model key.')
      draft.model = model.data
    }
    if (node.size !== undefined) {
      if (!node.size.trim()) throw invalid('Provide a non-empty image size.')
      draft.params = { size: node.size.trim() }
    }
    return draft
  }
  if (!node.text?.trim() || node.prompt !== undefined || node.model !== undefined || node.size !== undefined) {
    throw invalid('Provide complete text. For an image prompt, set nodeType to image_generation.')
  }
  return { nodeType: 'text', title, text: node.text }
}

function parseSection({ kind, scriptId, episode }: { kind: string; scriptId: string; episode: number }): CanvasSection {
  const parsed = CanvasSectionSchema.safeParse({ kind, episodeId: { scriptId, episode } })
  if (!parsed.success) {
    throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide the section kind, the scriptId from playbook_handoff, and a positive episode number.')
  }
  return parsed.data
}

function applyNodes(
  canvas: CanvasToolWriter,
  canvasId: CanvasId,
  nodes: readonly DraftNode[],
  section: CanvasSection | undefined,
  origin: Extract<Parameters<CanvasService['apply']>[2], { author: 'agent' }>,
  logger?: CanvasToolLogger,
): ApplyResult {
  try {
    const adds = nodes.map((node, index) => ({ op: 'add_node' as const, tempId: String(index), node }))
    const ops: CanvasOp[] = section
      ? [
        { op: 'ensure_section', section, title: episodeSectionTitle(section, 'zh-Hans'), tempId: 'section' },
        ...adds,
        { op: 'insert_section_nodes', sectionTempId: 'section', nodeIds: [], memberTempIds: adds.map(add => add.tempId) },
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
  input: readonly DraftNode[],
): CanvasAddResult {
  const nodes = input.map((node, index): AddedCanvasNode => {
    const id: NodeId | undefined = result.created[String(index)]
    if (id === undefined) {
      throw new CanvasToolError(
        'HUA_CANVAS_RESULT_INCOMPLETE',
        'Canvas accepted the write but did not return every node ID. Read the canvas before retrying this action.',
      )
    }
    return { id, type: node.nodeType, title: node.title, summary: summarize(node.nodeType === 'text' ? node.text : node.prompt) }
  })
  const sectionNodeId = result.created.section
  return { canvasId, seq: result.seq, nodes, ...(sectionNodeId === undefined ? {} : { sectionNodeId }) }
}

function summarize(text: string): string {
  const summary = text.replaceAll(/\s+/gu, ' ').trim()
  const characters = Array.from(summary)
  return characters.length <= 120 ? summary : `${characters.slice(0, 117).join('')}…`
}
