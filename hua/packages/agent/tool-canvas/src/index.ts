/** Agent tool for adding explicit text nodes through the Host Canvas Service. */

import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { CanvasError } from '@hua/canvas'
import type { ApplyResult, CanvasService } from '@hua/canvas'
import type { CanvasId, NodeId } from '@hua/ids'
import type { AddedCanvasNode } from './types.ts'

export const name = 'hua-tool-canvas'
export const inject = ['agents', 'canvas']

export type { AddedCanvasNode, CanvasNodesAddedPresentation } from './types.ts'
export { canvasToolMetadata } from './metadata.ts'

type CanvasWriter = Pick<CanvasService, 'canvasForSession' | 'apply'>

/** Stable failures that guide a model to a safe correction. */
export class CanvasToolError extends HarnessError {
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'CanvasToolError'
  }
}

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
export function createCanvasAddNodesTool(canvas: CanvasWriter): ToolDefinition {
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
      let bound: CanvasId | undefined
      try {
        bound = canvas.canvasForSession(agent.session.id)
      } catch (error) {
        throw canvasFailure(error)
      }
      const canvasId = requireCanvas(bound)
      const origin = {
        author: 'agent',
        sessionId: agent.session.id,
        callId: exec.rootCallId,
      } as const
      const nodes = args.nodes.map(node => ({ title: node.title.trim(), text: node.text }))
      const result = applyNodes(canvas, canvasId, nodes, origin)
      return Promise.resolve(toToolResult(canvasId, result, nodes))
    },
  })
}

function requireCanvas(canvasId: CanvasId | undefined): CanvasId {
  if (canvasId !== undefined) return canvasId
  throw new CanvasToolError('HUA_CANVAS_NOT_BOUND', 'This conversation has no main canvas. Open or select a conversation with a bound canvas, then call canvas_add_nodes again.')
}

/** Register the batched canvas action in every Agent's scoped tool registry. */
export function apply(ctx: Context): void {
  const tool = createCanvasAddNodesTool(ctx.canvas)
  const registrations = new Map<Agent, () => void | Promise<void>>()
  ctx.effect(() => async () => {
    const disposals = [...registrations.values()]
    registrations.clear()
    await Promise.all(disposals.map(dispose => Promise.resolve(dispose())))
  }, 'hua-tool-canvas: Agent tool registrations')
  ctx.inject(['agents'], scoped => {
    scoped.on('agent/created', ({ agent }) => {
      const dispose = agent.ctx.effect(() => agent.ctx.tools.register(tool), 'canvas_add_nodes: Agent tool')
      registrations.set(agent, dispose)
    })
    scoped.on('agent/disposed', ({ agent }) => {
      const dispose = registrations.get(agent)
      registrations.delete(agent)
      if (dispose) {
        void Promise.resolve(dispose()).catch((error: unknown) => {
          ctx.logger('hua-tool-canvas').warn('Failed to unregister Agent tool', { error })
        })
      }
    })
  })
}

function requireAgent(agent: Agent | undefined): Agent {
  if (agent !== undefined) return agent
  throw new CanvasToolError('HUA_CANVAS_AGENT_REQUIRED', 'Call canvas_add_nodes from an active Hua conversation so its main canvas can be resolved.')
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
  canvas: CanvasWriter,
  canvasId: CanvasId,
  nodes: readonly { readonly title: string; readonly text: string }[],
  origin: Extract<Parameters<CanvasService['apply']>[2], { author: 'agent' }>,
): ApplyResult {
  try {
    return canvas.apply(canvasId, nodes.map((node, index) => ({
      op: 'add_node' as const,
      tempId: String(index),
      node: { nodeType: 'text' as const, title: node.title, text: node.text },
    })), origin)
  } catch (error) {
    throw canvasFailure(error)
  }
}

function canvasFailure(error: unknown): CanvasToolError {
  if (!(error instanceof CanvasError)) {
    return new CanvasToolError('HUA_CANVAS_UNAVAILABLE', 'Canvas unavailable. Check the canvas before retrying.', { cause: error })
  }
  const guidance = error.code === 'HUA_CANVAS_STORAGE_FAILED'
    ? 'The canvas could not confirm this write. Read the canvas state before trying again.'
    : error.code === 'HUA_CANVAS_NOT_FOUND'
      ? 'The main canvas is no longer available. Open a conversation with an active canvas and try again.'
      : 'The canvas rejected this batch. Correct the text-node content and submit the batch again.'
  return new CanvasToolError(error.code, guidance, { cause: error })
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
