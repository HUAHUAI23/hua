import type { ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { defineHuaTool, type HuaToolDefinition } from '@hua/agent-kit'
import { groupDisplayPositions } from '@hua/canvas'
import type { CanvasEdge, CanvasNode, NodeFrame } from '@hua/contracts'
import { NodeIdSchema, NodeTypeSchema } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import { canvasToolMetadata } from './metadata.ts'
import type { CanvasNodeDetail, CanvasReadNode, CanvasReadPresentation, CanvasReadResult } from './types.ts'
import { CanvasToolError, canvasFailure, requireAgent } from './tool-utils.ts'
import type { CanvasToolLogger, CanvasToolService } from './tool-utils.ts'

const DEFAULT_PAGE_SIZE = 100
const MAX_PAGE_SIZE = 100

const typeCountProperties: ParameterSchemaSpec = Object.fromEntries(
  NodeTypeSchema.options.map(nodeType => [
    nodeType,
    nodeType === 'image_generation' || nodeType === 'text' || nodeType === 'local_upload'
      ? { type: 'integer' as const, required: true as const }
      : { type: 'integer' as const },
  ]),
)

const output = {
  schema: {
    type: 'object',
    properties: {
      canvasId: { type: 'string' },
      generationDefaults: { type: 'json' },
      seq: { type: 'integer', required: true },
      depth: { type: 'string', required: true, enum: ['summary', 'full'] },
      totalNodes: { type: 'integer', required: true },
      returnedNodes: { type: 'integer', required: true },
      edgeCount: { type: 'integer', required: true },
      edges: { type: 'array', required: true, items: { type: 'json' } },
      typeCounts: {
        type: 'object', required: true,
        properties: typeCountProperties,
        additionalProperties: false,
      },
      nodes: { type: 'array', required: true, items: { type: 'json' } },
      nextOffset: { type: 'integer' },
    },
    additionalProperties: false,
  } as const,
  render: (_args: unknown, value: CanvasReadResult) => [{
    type: 'text' as const,
    text: JSON.stringify(value),
  }],
  presentationMeta: (args: ReadCanvasArgs, value: CanvasReadResult): JsonValue => value.canvasId === undefined ? null : ({
    schema: 'hua.canvas.read.v1',
    version: 1,
    canvasId: value.canvasId,
    seq: value.seq,
    depth: value.depth,
    offset: args.offset ?? 0,
    limit: args.limit ?? DEFAULT_PAGE_SIZE,
    totalNodes: value.totalNodes,
    returnedNodes: value.returnedNodes,
    nodes: value.nodes.map(toPresentationNode),
    ...(value.nextOffset === undefined ? {} : { nextOffset: value.nextOffset }),
  }),
}

interface ReadCanvasArgs {
  readonly nodeIds?: readonly string[]
  readonly depth?: 'summary' | 'full'
  readonly offset?: number
  readonly limit?: number
}

/** Read the selected canvas without creating one for an empty conversation. */
export function createCanvasReadTool(canvas: CanvasToolService, logger?: CanvasToolLogger): HuaToolDefinition {
  return defineHuaTool({
    name: 'canvas_read',
    description: '读画布生成默认值、节点与连线。生成前用 check_visual_inputs 核对缺图，createdBy=plan 须传原分镜 documentId 和 shotIds。',
    hua: canvasToolMetadata.canvas_read,
    parameters: {
      nodeIds: {
        type: 'array',
        items: { type: 'string' },
        description: '可选节点 ID 列表；省略时分页返回画布摘要。',
      },
      depth: {
        type: 'string',
        enum: ['summary', 'full'],
        description: 'summary 返回 ID、类型、标题与关联连线；full 需同时指定 nodeIds 并返回完整字段。',
      },
      offset: {
        type: 'integer',
        description: '分页起始下标，默认 0。',
      },
      limit: {
        type: 'integer',
        description: '每页数量（1–100），默认 100。',
      },
    },
    output,
    execute(args, exec): Promise<CanvasReadResult> {
      const agent = requireAgent(exec.agent)
      const nodeIds = parseNodeIds(args.nodeIds)
      const depth = args.depth ?? 'summary'
      const offset = parseOffset(args.offset)
      const limit = parseLimit(args.limit)
      if (depth === 'full' && nodeIds === undefined) {
        throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Specify one or more node IDs when requesting full node details.')
      }
      let snapshot
      try {
        const selection = agent.ctx.get('canvasSelection')
        const id = selection ? selection.current(canvas, agent.session) : canvas.canvasForSession(agent.session.id)
        if (!id) {
          return Promise.resolve({
            seq: 0, depth, totalNodes: 0, returnedNodes: 0, edgeCount: 0, edges: [], typeCounts: countNodeTypes([]), nodes: [],
          })
        }
        snapshot = canvas.read(id)
      } catch (error) {
        throw canvasFailure(error, logger, 'canvas_read')
      }
      const candidates = nodeIds === undefined
        ? [...snapshot.nodes]
        : nodeIds.map(nodeId => {
          const node = snapshot.nodes.find(candidate => candidate.id === nodeId)
          if (node === undefined) {
            throw new CanvasToolError('HUA_CANVAS_NODE_NOT_FOUND', `Node ${nodeId} was not found. Use canvas_read to refresh the node IDs, then try again.`)
          }
          return node
        })
      const page = candidates.slice(offset, offset + limit)
      const pageIds = new Set<NodeId>(page.map(node => node.id))
      const nextOffset = offset + page.length < candidates.length ? offset + page.length : undefined
      const groupPositions = groupDisplayPositions(snapshot.nodes)
      const nodes: CanvasReadNode[] = depth === 'full'
        ? page.map(node => toFullNode(node, groupPositions.get(node.id)))
        : page.map(toSummaryNode)
      const edges = snapshot.edges
        .filter((edge: CanvasEdge) => pageIds.has(edge.source) || pageIds.has(edge.target))
        .map(edge => toJson(edge))
      return Promise.resolve({
        canvasId: snapshot.id,
        generationDefaults: toJson(snapshot.generationDefaults ?? {}),
        seq: snapshot.seq,
        depth,
        totalNodes: snapshot.nodes.length,
        returnedNodes: nodes.length,
        edgeCount: snapshot.edges.length,
        edges,
        typeCounts: countNodeTypes(snapshot.nodes),
        nodes,
        ...(nextOffset === undefined ? {} : { nextOffset }),
      })
    },
  })
}

function parseNodeIds(values: readonly string[] | undefined): readonly NodeId[] | undefined {
  if (values === undefined) return undefined
  if (values.length === 0) throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Provide at least one node ID or omit nodeIds for a canvas summary.')
  const ids: NodeId[] = []
  const seen = new Set<string>()
  for (const value of values) {
    const parsed = NodeIdSchema.safeParse(value)
    if (!parsed.success) throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Each node ID must be a lowercase UUIDv7.')
    if (seen.has(value)) throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'Do not repeat a node ID in one canvas_read request.')
    seen.add(value)
    ids.push(parsed.data)
  }
  return ids
}

function parseOffset(value: number | undefined): number {
  if (value === undefined) return 0
  if (!Number.isSafeInteger(value) || value < 0) throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', 'offset must be a non-negative integer.')
  return value
}

function parseLimit(value: number | undefined): number {
  if (value === undefined) return DEFAULT_PAGE_SIZE
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_PAGE_SIZE) {
    throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', `limit must be an integer from 1 to ${MAX_PAGE_SIZE}.`)
  }
  return value
}

function countNodeTypes(nodes: readonly CanvasNode[]): CanvasReadResult['typeCounts'] {
  type Counts = CanvasReadResult['typeCounts']
  const counts: { -readonly [K in keyof Counts]: Counts[K] } = { image_generation: 0, text: 0, local_upload: 0 }
  for (const { data } of nodes) counts[data.nodeType] = (counts[data.nodeType] ?? 0) + 1
  return counts
}

function toSummaryNode(node: CanvasNode): CanvasReadNode {
  return { id: node.id, type: node.data.nodeType, title: node.data.title }
}

/** 分组返回界面显示的坐标，与 canvas_move_nodes 的位移起点一致。 */
function toFullNode(node: CanvasNode, groupPosition: NodeFrame['position'] | undefined): CanvasNodeDetail {
  return {
    id: node.id,
    type: node.data.nodeType,
    title: node.data.title,
    createdBy: node.createdBy,
    data: toJson(node.data),
    frame: toJson(groupPosition ? { ...node.frame, position: groupPosition } : node.frame),
  }
}

function toPresentationNode(node: CanvasReadNode): CanvasReadPresentation['nodes'][number] {
  return { id: node.id, type: node.type, title: node.title }
}

function toJson(value: unknown): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map(toJson)
  if (typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, toJson(entry)]))
  throw new CanvasToolError('HUA_CANVAS_UNAVAILABLE', 'Canvas returned a value that cannot be represented safely.')
}
