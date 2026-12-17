/** Agent tool for adding explicit text nodes through the Host Canvas Service. */

import type { Context } from '@deepseek-ai/cordis'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ApplyResult, CanvasService } from '@hua/canvas'
import type { CanvasId, NodeId } from '@hua/ids'
import { createCanvasReadTool } from './read.ts'
import type { AddedCanvasNode } from './types.ts'
import { createCanvasUpdateNodeTool } from './update.ts'
import { CanvasToolError, canvasFailure, canvasForAgent, requireAgent } from './tool-utils.ts'
import type { CanvasToolLogger, CanvasToolWriter } from './tool-utils.ts'

export const name = 'hua-tool-canvas'
export const inject = ['tools', 'canvas']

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
            type: { type: 'string', required: true, const: 'text' },
            title: { type: 'string', required: true },
            summary: { type: 'string', required: true },
          },
        },
      },
    },
    additionalProperties: false,
  } as const,
  render: (_args: { nodes: { title: string; text: string }[] }, value: CanvasAddResult) => [{
    type: 'text' as const,
    text: `Added ${value.nodes.length} text node${value.nodes.length === 1 ? '' : 's'} to the canvas at sequence ${value.seq}.\n`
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

/** Define one batched text-node action over the Host Canvas Service. */
export function createCanvasAddNodesTool(canvas: CanvasToolWriter, logger?: CanvasToolLogger): ToolDefinition {
  return defineTool({
    name: 'canvas_add_nodes',
    description: 'Add one or more text nodes to the current main-session canvas when the user has clearly specified their content. The canvas must already be bound to this conversation. Hua assigns node IDs and positions, and this action has no monetary cost.',
    parameters: {
      nodes: {
        type: 'array', required: true,
        description: 'Text nodes to add. Give each node a concise title and its complete text.',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            title: { type: 'string', required: true, description: 'Short node title.' },
            text: { type: 'string', required: true, description: 'Complete text for this node.' },
          },
        },
      },
    },
    output,
    execute(args, exec): Promise<CanvasAddResult> {
      const agent = requireAgent(exec.agent)
      if (Object.keys(args).some(key => key !== 'nodes')) {
        throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide only the nodes to add. Hua assigns author, Session, call ID, node IDs, and positions.')
      }
      validateNodes(args.nodes)
      const canvasId = canvasForAgent(canvas, agent, logger, 'canvas_add_nodes')
      const origin = {
        author: 'agent',
        sessionId: agent.session.id,
        callId: exec.rootCallId,
      } as const
      const nodes = args.nodes.map(node => ({ title: node.title.trim(), text: node.text }))
      const result = applyNodes(canvas, canvasId, nodes, origin, logger)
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
}

function validateNodes(nodes: readonly { readonly title: string; readonly text: string }[]): void {
  if (nodes.length === 0) {
    throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide at least one text node with a title and complete text.')
  }
  for (const [index, node] of nodes.entries()) {
    if (node.title.trim() === '' || node.text.trim() === '') {
      throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', `Text node ${index + 1} needs a non-empty title and complete text.`)
    }
  }
}

function applyNodes(
  canvas: CanvasToolWriter,
  canvasId: CanvasId,
  nodes: readonly { readonly title: string; readonly text: string }[],
  origin: Extract<Parameters<CanvasService['apply']>[2], { author: 'agent' }>,
  logger?: CanvasToolLogger,
): ApplyResult {
  try {
    return canvas.apply(canvasId, nodes.map((node, index) => ({
      op: 'add_node' as const,
      tempId: String(index),
      node: { nodeType: 'text' as const, title: node.title, text: node.text },
    })), origin)
  } catch (error) {
    throw canvasFailure(error, logger, 'canvas_add_nodes')
  }
}

function toToolResult(
  canvasId: CanvasId,
  result: ApplyResult,
  input: readonly { readonly title: string; readonly text: string }[],
): CanvasAddResult {
  const nodes = input.map((node, index): AddedCanvasNode => {
    const id: NodeId | undefined = result.created[String(index)]
    if (id === undefined) {
      throw new CanvasToolError(
        'HUA_CANVAS_RESULT_INCOMPLETE',
        'Canvas accepted the write but did not return every node ID. Read the canvas before retrying this action.',
      )
    }
    return { id, type: 'text', title: node.title, summary: summarize(node.text) }
  })
  return { canvasId, seq: result.seq, nodes }
}

function summarize(text: string): string {
  const summary = text.replaceAll(/\s+/gu, ' ').trim()
  const characters = Array.from(summary)
  return characters.length <= 120 ? summary : `${characters.slice(0, 117).join('')}…`
}
