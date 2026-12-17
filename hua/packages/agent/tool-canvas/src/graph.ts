/** 当前会话画布的连线、编组与批量删除。 */
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import type { CanvasOp, CanvasService, CanvasSnapshot } from '@hua/canvas'
import { EdgeInitSchema, MediaSlotNameSchema, NodeIdSchema } from '@hua/contracts'
import { canvasToolMetadata } from './metadata.ts'
import { CanvasToolError, canvasFailure, canvasForAgent, requireAgent, type CanvasToolLogger } from './tool-utils.ts'

const members = { type: 'array', required: true, items: { type: 'string' }, description: '从 canvas_read 取得的非空、不重复的节点 ID 列表。' } as const
const id = { type: 'string', required: true } as const
const receipt = {
  canvasId: id,
  seq: { type: 'integer', required: true },
} as const

function parseMembers(ids: string[]) {
  const result = NodeIdSchema.array().nonempty().safeParse(ids)
  if (!result.success || new Set(ids).size !== ids.length) {
    throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', '请用 canvas_read 确认节点 ID，至少提供一个且不要重复。')
  }
  return result.data
}

/** 每次编辑使用同一个根调用作为撤销单位。 */
export function graphTools(canvas: CanvasService, logger: CanvasToolLogger) {
  function write(exec: ToolExecution, ops: CanvasOp[] | ((snapshot: CanvasSnapshot) => CanvasOp[])) {
    const agent = requireAgent(exec.agent)
    const canvasId = canvasForAgent(canvas, agent, logger, exec.name)
    try {
      const { seq } = canvas.apply(canvasId, typeof ops === 'function' ? ops(canvas.read(canvasId)) : ops, { author: 'agent', sessionId: agent.session.id, callId: exec.rootCallId })
      return { canvasId, seq }
    } catch (error) {
      throw canvasFailure(error, logger, exec.name)
    }
  }

  return [
    defineHuaTool({
      name: 'canvas_connect',
      description: '按用户要求连接当前画布已有节点。media 将输出接入目标槽位，continuation 将上游视频尾帧接到下游视频首帧，reference 仅作引用。只创建连线，不运行、不收费。',
      hua: canvasToolMetadata.canvas_connect,
      parameters: {
        source: { type: 'string', required: true, description: '上游节点 ID。' },
        target: { type: 'string', required: true, description: '下游节点 ID。' },
        kind: { type: 'string', required: true, enum: ['media', 'continuation', 'reference'] },
        targetSlot: { type: 'string', enum: MediaSlotNameSchema.options, description: '仅 media 必填。' },
      },
      output: {
        schema: { type: 'object', properties: { ...receipt, source: id, target: id }, additionalProperties: false },
        render: (_, value) => huaToolText(`已连接 ${value.source} → ${value.target}。`),
      },
      execute(args, exec) {
        const edge = EdgeInitSchema.safeParse(args)
        if (!edge.success) throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', '请使用两个不同的节点 ID，仅在连接 media 时指定 targetSlot。')
        return Promise.resolve({ ...write(exec, [{ op: 'connect', edge: edge.data }]), source: edge.data.source, target: edge.data.target })
      },
    }),
    defineHuaTool({
      name: 'canvas_group',
      description: '按用户要求将当前画布同一父级的节点编组，返回 groupId。默认 flow_group 可交给 flow_run，node_group 仅用于整理。编组不运行、不收费。',
      hua: canvasToolMetadata.canvas_group,
      parameters: { nodeIds: members, kind: { type: 'string', enum: ['flow_group', 'node_group'] } },
      output: {
        schema: { type: 'object', properties: { ...receipt, groupId: id }, additionalProperties: false },
        render: (_, value) => huaToolText(`已编组，groupId 为 ${value.groupId}。`),
      },
      execute(args, exec) {
        const nodeIds = parseMembers(args.nodeIds)
        const result = write(exec, [{ op: 'group', nodeIds, kind: args.kind ?? 'flow_group' }])
        // group 没有 tempId，显式核对刚写入的版本，避免返回后续编辑的父级。
        try {
          const snapshot = canvas.read(result.canvasId)
          const groupId = snapshot.nodes.find(node => node.id === nodeIds[0])?.frame.parentId
          if (snapshot.seq === result.seq && groupId) return Promise.resolve({ ...result, groupId })
        } catch (error) {
          logger.warn('Cannot read group after canvas write', { cause: error })
        }
        throw new CanvasToolError('HUA_CANVAS_RESULT_INCOMPLETE', '编组已提交，请用 canvas_read 核对组 ID，不要重复编组。')
      },
    }),
    defineHuaTool({
      name: 'canvas_remove_nodes',
      description: '仅在用户明确要求删除时使用。批量删除当前画布节点及关联边，返回删除的 ID。指定组 ID 只解组并保留成员；删除全部成员时也要指定组 ID。不收费。',
      hua: canvasToolMetadata.canvas_remove_nodes,
      parameters: { nodeIds: members },
      output: {
        schema: { type: 'object', properties: { ...receipt, nodeIds: members }, additionalProperties: false },
        render: (_, value) => huaToolText(`已删除节点 ${value.nodeIds.join('、')}。`),
      },
      execute(args, exec) {
        const nodeIds = parseMembers(args.nodeIds)
        const result = write(exec, snapshot => {
          const groups = new Set(snapshot.nodes.filter(({ data }) =>
            data.nodeType === 'flow_group' || data.nodeType === 'node_group').map(node => node.id))
          return nodeIds.map(nodeId => groups.has(nodeId)
            ? { op: 'ungroup', groupId: nodeId }
            : { op: 'remove_node', nodeId })
        })
        return Promise.resolve({ ...result, nodeIds })
      },
    }),
  ]
}
