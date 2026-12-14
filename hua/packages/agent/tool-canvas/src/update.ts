import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { NodeFrameSchema, NodeIdSchema, NodePatchSchema } from '@hua/contracts'
import type { NodeFrame, NodePatch } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import type { CanvasUpdateNodeResult } from './types.ts'
import { canvasFailure, canvasForAgent, requireAgent } from './tool-utils.ts'
import type { CanvasToolLogger, CanvasToolWriter } from './tool-utils.ts'
import { CanvasToolError } from './tool-utils.ts'

const output = {
  schema: {
    type: 'object',
    properties: {
      canvasId: { type: 'string', required: true },
      seq: { type: 'integer', required: true },
      nodeId: { type: 'string', required: true },
      fields: {
        type: 'array', required: true,
        items: { type: 'string', enum: ['title', 'text', 'frame'] },
      },
    },
    additionalProperties: false,
  } as const,
  render: (_args: unknown, value: CanvasUpdateNodeResult) => [{
    type: 'text' as const,
    text: `Updated node ${value.nodeId} fields ${value.fields.join(', ')} at canvas sequence ${value.seq}.`,
  }],
  presentationMeta: (_args: unknown, value: CanvasUpdateNodeResult): JsonValue => ({
    schema: 'hua.canvas.node-updated.v1',
    version: 1,
    canvasId: value.canvasId,
    seq: value.seq,
    nodeId: value.nodeId,
    fields: [...value.fields],
  }),
}

interface UpdateNodeArgs {
  readonly nodeId: string
  readonly patch?: {
    readonly nodeType: 'text'
    readonly title?: string
    readonly text?: string
  }
  readonly frame?: {
    readonly position: { readonly x: number; readonly y: number }
    readonly size?: { readonly width: number; readonly height: number }
  }
}

/** Define a single-node text or frame update over the Host Canvas Service. */
export function createCanvasUpdateNodeTool(canvas: CanvasToolWriter, logger?: CanvasToolLogger): ToolDefinition {
  return defineTool({
    name: 'canvas_update_node',
    description: 'Update one existing text node when the user clearly requests a text or position change. Provide the node ID and only the fields to change. The canvas must already be bound to this conversation, and this action has no monetary cost.',
    parameters: {
      nodeId: { type: 'string', required: true, description: 'Stable node ID returned by canvas_read or another canvas tool.' },
      patch: {
        type: 'object',
        properties: {
          nodeType: { type: 'string', required: true, const: 'text' },
          title: { type: 'string', description: 'Replacement node title.' },
          text: { type: 'string', description: 'Replacement text content.' },
        },
        additionalProperties: false,
        description: 'Fields to replace on a text node. Do not include identity or runtime fields.',
      },
      frame: {
        type: 'object',
        properties: {
          position: {
            type: 'object', required: true,
            properties: {
              x: { type: 'number', required: true },
              y: { type: 'number', required: true },
            },
            additionalProperties: false,
          },
          size: {
            type: 'object',
            properties: {
              width: { type: 'number', required: true },
              height: { type: 'number', required: true },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
        description: 'Replacement canvas position and optional size.',
      },
    },
    output,
    execute(args, exec): Promise<CanvasUpdateNodeResult> {
      const agent = requireAgent(exec.agent)
      const nodeId = parseNodeId(args.nodeId)
      if (args.patch === undefined && args.frame === undefined) {
        throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide at least one text field or a frame to update.')
      }
      const patch = args.patch === undefined ? undefined : parsePatch(args.patch)
      const frame = args.frame === undefined ? undefined : parseFrame(args.frame)
      const ops = [
        ...(patch === undefined ? [] : [{ op: 'update_node' as const, nodeId, patch }]),
        ...(frame === undefined ? [] : [{ op: 'move' as const, frames: { [nodeId]: frame } }]),
      ]
      const canvasId = canvasForAgent(canvas, agent, logger, 'canvas_update_node')
      let result
      try {
        result = canvas.apply(canvasId, ops, { author: 'agent', sessionId: agent.session.id, callId: exec.rootCallId })
      } catch (error) {
        throw canvasFailure(error, logger, 'canvas_update_node')
      }
      const fields: CanvasUpdateNodeResult['fields'] = [
        ...(patch === undefined ? [] : Object.keys(patch).filter(key => key !== 'nodeType') as ('title' | 'text')[]),
        ...(frame === undefined ? [] : ['frame' as const]),
      ]
      return Promise.resolve({ canvasId, seq: result.seq, nodeId, fields })
    },
  })
}

function parseNodeId(value: string): NodeId {
  const result = NodeIdSchema.safeParse(value)
  if (!result.success) throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'nodeId must be a lowercase UUIDv7 returned by canvas_read.')
  return result.data
}

function parsePatch(value: UpdateNodeArgs['patch']): NodePatch {
  if (value === undefined) throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide a text patch or a frame to update.')
  const parsed = NodePatchSchema.safeParse(value)
  if (!parsed.success || parsed.data.nodeType !== 'text') {
    throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Only text-node title and text fields can be updated in this canvas slice.')
  }
  return parsed.data
}

function parseFrame(value: UpdateNodeArgs['frame']): NodeFrame {
  if (value === undefined) throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide a valid frame when moving a node.')
  const parsed = NodeFrameSchema.safeParse(value)
  if (!parsed.success) throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'frame must contain a finite position and an optional positive size.')
  return parsed.data
}
