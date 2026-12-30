/** 当前会话画布的原子结构与版本选择工具：移动、删除、连接、断开、编组、解组与选用版本。 */
import type { ObjectValueSchemaSpec, ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText, type HuaToolDefinition } from '@hua/agent-kit'
import { groupDisplayPositions, type CanvasOp, type CanvasService, type CanvasSnapshot } from '@hua/canvas'
import {
  EdgeIdSchema,
  EdgeInitSchema,
  NodeFrameSchema,
  NodeIdSchema,
  NodeMediaViewSchema,
  NodeTitleSchema,
  SelectedOutputSchema,
  type CanvasNode,
  type EdgeInit,
  type NodeFrame,
  type SelectedOutput,
} from '@hua/contracts'
import type { EdgeId, NodeId } from '@hua/ids'
import { validateGenerationNodeConfig, deriveMergedObjectSpecFromZod, deriveValueSpecFromZod, formatContractIssues, type DerivedObjectSchemaSpec } from './contract-schema.ts'
import { canvasToolMetadata } from './metadata.ts'
import { CanvasToolError, canvasFailure, canvasForAgent, requireAgent, type CanvasToolLogger } from './tool-utils.ts'

const nodeIdsParam = {
  type: 'array',
  required: true,
  items: { type: 'string' },
  description: '非空、不重复的节点 ID 列表。',
} as const

const edgeIdsParam = {
  type: 'array',
  required: true,
  items: { type: 'string' },
  description: '非空、不重复的连线 ID 列表。',
} as const

const id = { type: 'string', required: true } as const
const receipt = {
  canvasId: id,
  seq: { type: 'integer', required: true },
} as const

const frameFieldsSpec = deriveValueSpecFromZod(NodeFrameSchema, {
  omitKeys: ['parentId'],
  optionalKeys: ['position', 'size'],
}) as ObjectValueSchemaSpec

const moveItemSpec: DerivedObjectSchemaSpec = {
  type: 'object',
  additionalProperties: false,
  properties: {
    nodeId: { type: 'string', required: true, description: '目标节点 ID。' },
    ...(frameFieldsSpec.properties?.position
      ? { position: { ...frameFieldsSpec.properties.position, description: '新画布坐标 { x, y }；仅调整尺寸或移出分组时可省略。分组坐标为 canvas_read full 返回的左上角。' } }
      : {}),
    ...(frameFieldsSpec.properties?.size
      ? {
        size: {
          oneOf: [frameFieldsSpec.properties.size, { type: 'null' }],
          description: '正数尺寸，省略保留，null 恢复默认。非空组由成员决定大小。',
        },
      }
      : {}),
  },
}

const edgeItemSpec = deriveMergedObjectSpecFromZod(EdgeInitSchema, {
  discriminator: 'kind',
  descriptions: {
    kind: 'media 接入生成槽位（需指定 targetSlot），continuation 将上游视频尾帧续接到下游视频首帧，reference 为文本或文档引用。',
    source: '上游节点 ID。',
    target: '下游节点 ID（不能与 source 相同）。',
    targetSlot: '仅 media 必填：生图用 inputImages；生视频用 firstFrame（首帧）、lastFrame（尾帧）、referenceImages（参考图）、referenceVideos（参考视频）、referenceAudios（参考音频）。',
  },
})

const selectedOutputSpec = deriveValueSpecFromZod(SelectedOutputSchema.nullable(), {
  description: '指定要选用的 { taskId, index }（从 canvas_read full 的 mediaView.versions 获取）；传 null 恢复跟随最新成功版本。',
})

function parseUniqueNodeIds(ids: readonly string[], label = '节点 ID'): NodeId[] {
  const result = NodeIdSchema.array().nonempty().safeParse(ids)
  if (!result.success || new Set(ids).size !== ids.length) {
    throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', `请用 canvas_read 确认${label}，至少提供一个且不要重复。`)
  }
  return result.data
}

function parseUniqueEdgeIds(ids: readonly string[]): EdgeId[] {
  const result = EdgeIdSchema.array().nonempty().safeParse(ids)
  if (!result.success || new Set(ids).size !== ids.length) {
    throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', '请用 canvas_read 确认连线 edgeId，至少提供一个且不要重复。')
  }
  return result.data
}

/** 每次编辑使用同一个根调用作为撤销单位。 */
export function graphTools(canvas: CanvasService, logger: CanvasToolLogger): HuaToolDefinition[] {
  function write(exec: ToolExecution, ops: CanvasOp[] | ((snapshot: CanvasSnapshot) => CanvasOp[])) {
    const agent = requireAgent(exec.agent)
    const canvasId = canvasForAgent(canvas, agent, logger, exec.name)
    try {
      const resolvedOps = typeof ops === 'function' ? ops(canvas.read(canvasId)) : ops
      const result = canvas.apply(canvasId, resolvedOps, {
        author: 'agent',
        sessionId: agent.session.id,
        callId: exec.rootCallId,
      })
      return { canvasId, seq: result.seq, created: result.created }
    } catch (error) {
      if (error instanceof CanvasToolError) throw error
      throw canvasFailure(error, logger, exec.name)
    }
  }

  return [
    defineHuaTool({
      name: 'canvas_move_nodes',
      description: '批量移动、缩放节点或移出分组。移动组时成员随行，返回节点 ID。',
      hua: canvasToolMetadata.canvas_move_nodes,
      parameters: {
        moves: {
          type: 'array',
          required: true,
          items: moveItemSpec,
          description: '非空节点移动或尺寸变更列表，节点 ID 不可重复。',
        },
        detach: {
          type: 'boolean',
          description: '设为 true 时将所列分组内节点移出当前普通组或流程组。',
        },
      },
      output: {
        schema: { type: 'object', properties: { ...receipt, nodeIds: nodeIdsParam }, additionalProperties: false },
        render: (_, value) => huaToolText(`已更新节点布局：${value.nodeIds.join('、')}（seq: ${value.seq}）。`),
      },
      execute(args, exec) {
        if (Object.keys(args).some(key => key !== 'moves' && key !== 'detach')) {
          throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', '仅可提供 moves 与可选的 detach。')
        }
        if (args.moves.length === 0) {
          throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', '请至少提供一个要移动或调整尺寸的节点。')
        }
        const detach = args.detach === true
        const ids = parseUniqueNodeIds(args.moves.map(entry => typeof entry.nodeId === 'string' ? entry.nodeId : ''))
        const result = write(exec, snapshot => {
          const byId = new Map(snapshot.nodes.map(node => [node.id, node]))
          const groupPositions = groupDisplayPositions(snapshot.nodes)
          const frames: Record<string, NodeFrame> = {}
          const populated = new Set(snapshot.nodes.map(node => node.frame.parentId))

          const targets = new Map(ids.map((nodeId, index) => {
            const position = NodeFrameSchema.shape.position.safeParse(args.moves[index]?.position)
            return [nodeId, position.data] as const
          }))

          /** 按最近一个指定了新位置的上级分组平移；移出分组的节点留在原处，其后代也不跟随外层分组。 */
          function followedPosition(node: CanvasNode): NodeFrame['position'] {
            if (detach && targets.has(node.id)) return node.frame.position
            for (let parentId = node.frame.parentId; parentId; parentId = byId.get(parentId)?.frame.parentId) {
              const target = targets.get(parentId)
              const from = groupPositions.get(parentId)
              if (target && from) {
                const dx = target.x - from.x
                const dy = target.y - from.y
                const start = groupPositions.get(node.id) ?? node.frame.position
                return dx || dy ? { x: start.x + dx, y: start.y + dy } : node.frame.position
              }
              if (detach && targets.has(parentId)) break
            }
            return node.frame.position
          }

          for (const [index, entry] of args.moves.entries()) {
            const nodeId = ids[index]
            if (!nodeId) continue
            const current = byId.get(nodeId)
            if (!current) {
              throw new CanvasToolError('HUA_CANVAS_NODE_NOT_FOUND', `Node ${nodeId} was not found. Use canvas_read to refresh the node IDs, then try again.`)
            }
            if (entry.position === undefined && entry.size === undefined && !detach) {
              throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', `节点 ${nodeId} 请至少提供 position、size 或 detach: true。`)
            }
            if (entry.size !== undefined && populated.has(nodeId)) {
              throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', `节点 ${nodeId} 是分组，大小由组内节点的位置和尺寸决定，不能传 size。请调整组内节点，或只传 position 移动整组。`)
            }
            const nextSize = entry.size === null
              ? undefined
              : entry.size ?? current.frame.size
            const candidateFrame = {
              position: entry.position ?? followedPosition(current),
              ...(nextSize !== undefined ? { size: nextSize } : {}),
            }
            const parsedFrame = NodeFrameSchema.safeParse(candidateFrame)
            if (!parsedFrame.success) {
              throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', `节点 ${nodeId} 的布局参数无效：${formatContractIssues(parsedFrame.error)}`)
            }
            if (detach) {
              if (!current.frame.parentId) {
                throw new CanvasToolError('HUA_CANVAS_OP_INVALID', `节点 ${nodeId} 不在任何分组内，不能设置 detach: true。`)
              }
            }
            frames[nodeId] = parsedFrame.data
          }

          // 未列出的后代随分组平移，分组成员关系不变。
          const followers: Record<string, NodeFrame> = {}
          for (const node of snapshot.nodes) {
            if (frames[node.id]) continue
            const position = followedPosition(node)
            if (position !== node.frame.position) followers[node.id] = { ...node.frame, position }
          }

          if (!detach) return [{ op: 'move', frames: { ...followers, ...frames } }]

          const ops: CanvasOp[] = []
          if (Object.keys(followers).length > 0) ops.push({ op: 'move', frames: followers })
          ops.push({ op: 'move', detach: true, frames })
          return ops
        })
        return Promise.resolve({ canvasId: result.canvasId, seq: result.seq, nodeIds: ids })
      },
    }),

    defineHuaTool({
      name: 'canvas_remove_nodes',
      description: '仅按用户明确要求删除节点及关联连线，返回节点 ID。解组用 canvas_ungroup。',
      hua: canvasToolMetadata.canvas_remove_nodes,
      parameters: { nodeIds: nodeIdsParam },
      output: {
        schema: { type: 'object', properties: { ...receipt, nodeIds: nodeIdsParam }, additionalProperties: false },
        render: (_, value) => huaToolText(`已删除节点 ${value.nodeIds.join('、')}（seq: ${value.seq}）。`),
      },
      execute(args, exec) {
        if (Object.keys(args).some(key => key !== 'nodeIds')) {
          throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', '请只提供要删除的 nodeIds。')
        }
        const nodeIds = parseUniqueNodeIds(args.nodeIds)
        const result = write(exec, snapshot => {
          const byId = new Map(snapshot.nodes.map(node => [node.id, node]))
          for (const nodeId of nodeIds) {
            const target = byId.get(nodeId)
            if (target && (target.data.nodeType === 'flow_group' || target.data.nodeType === 'node_group')) {
              throw new CanvasToolError(
                'HUA_CANVAS_OP_INVALID',
                `节点 ${nodeId} 是分组（${target.data.nodeType}），请使用 canvas_ungroup 解组；若还需删除成员节点，解组后再调用 canvas_remove_nodes。`,
              )
            }
          }
          return nodeIds.map((nodeId): CanvasOp => ({ op: 'remove_node', nodeId }))
        })
        return Promise.resolve({ canvasId: result.canvasId, seq: result.seq, nodeIds })
      },
    }),

    defineHuaTool({
      name: 'canvas_connect',
      description: '按用户要求批量连接当前画布已有节点，指定媒体用途（首帧、尾帧、参考）、视频尾帧续接或文本/文档引用。连线不触发运行、不收费；更换已有连线的用途时先调用 canvas_disconnect。返回新建连线及 edgeId。',
      hua: canvasToolMetadata.canvas_connect,
      parameters: {
        edges: {
          type: 'array',
          required: true,
          items: edgeItemSpec,
          description: '要新建的一条或多条连线。',
        },
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            ...receipt,
            edges: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: { type: 'string' },
                  kind: { type: 'string', required: true },
                  source: id,
                  target: id,
                  targetSlot: { type: 'string' },
                },
              },
            },
          },
          additionalProperties: false,
        },
        render: (_, value) => huaToolText(
          `已连接 ${value.edges.map(edge => `${edge.source} → ${edge.target}${edge.targetSlot ? ` (${edge.targetSlot})` : ` (${edge.kind})`}${edge.id ? ` [${edge.id}]` : ''}`).join('；')}（seq: ${value.seq}）。`,
        ),
      },
      execute(args, exec) {
        if (Object.keys(args).some(key => key !== 'edges') || args.edges.length === 0) {
          throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', '请在 edges 中提供至少一条连线。')
        }
        const parsedEdges: EdgeInit[] = args.edges.map((rawEdge, index) => {
          const parsed = EdgeInitSchema.safeParse(rawEdge)
          if (!parsed.success) {
            throw new CanvasToolError(
              'HUA_CANVAS_INVALID_ARGS',
              `第 ${index + 1} 条连线参数无效（${formatContractIssues(parsed.error)}）：请使用两个不同的节点 ID，仅在 kind 为 media 时指定 targetSlot。`,
            )
          }
          return parsed.data
        })

        const agent = requireAgent(exec.agent)
        const canvasId = canvasForAgent(canvas, agent, logger, exec.name)
        const snapshot = canvas.read(canvasId)
        for (const edge of parsedEdges) {
          if (edge.kind !== 'media' || edge.targetSlot !== 'referenceImages') continue
          const data = snapshot.nodes.find(item => item.id === edge.target)?.data
          if (data?.nodeType === 'video_generation') {
            validateGenerationNodeConfig(agent.ctx.get('generation'), data.nodeType, data.model, data.params, data.prompt, '', true)
          }
        }
        let beforeIds = new Set<EdgeId>()
        let seq: number
        try {
          beforeIds = new Set(snapshot.edges.map(edge => edge.id))
          seq = canvas.apply(
            canvasId,
            parsedEdges.map((edge): CanvasOp => ({ op: 'connect', edge })),
            { author: 'agent', sessionId: agent.session.id, callId: exec.rootCallId },
          ).seq
        } catch (error) {
          throw canvasFailure(error, logger, exec.name)
        }

        let createdEdges: { id?: string; kind: string; source: string; target: string; targetSlot?: string }[] = parsedEdges.map(edge => ({
          kind: edge.kind,
          source: edge.source,
          target: edge.target,
          ...('targetSlot' in edge ? { targetSlot: edge.targetSlot } : {}),
        }))
        try {
          const after = canvas.read(canvasId)
          if (after.seq === seq) {
            const fresh = after.edges.filter(edge => !beforeIds.has(edge.id))
            const used = new Set<EdgeId>()
            createdEdges = parsedEdges.map(edge => {
              const matched = fresh.find(candidate => !used.has(candidate.id)
                && candidate.kind === edge.kind
                && candidate.source === edge.source
                && candidate.target === edge.target
                && (candidate.kind !== 'media' || ('targetSlot' in edge && candidate.targetSlot === edge.targetSlot)))
              if (matched) used.add(matched.id)
              return {
                ...(matched ? { id: matched.id } : {}),
                kind: edge.kind,
                source: edge.source,
                target: edge.target,
                ...('targetSlot' in edge ? { targetSlot: edge.targetSlot } : {}),
              }
            })
          }
        } catch (error) {
          logger.warn('Cannot read created edge IDs after canvas connect', { cause: error })
        }
        return Promise.resolve({ canvasId, seq, edges: createdEdges })
      },
    }),

    defineHuaTool({
      name: 'canvas_disconnect',
      description: '按 ID 断开连线并清理对应媒体槽位，返回 edgeIds，保留节点。',
      hua: canvasToolMetadata.canvas_disconnect,
      parameters: { edgeIds: edgeIdsParam },
      output: {
        schema: { type: 'object', properties: { ...receipt, edgeIds: edgeIdsParam }, additionalProperties: false },
        render: (_, value) => huaToolText(`已断开连线 ${value.edgeIds.join('、')}（seq: ${value.seq}）。`),
      },
      execute(args, exec) {
        if (Object.keys(args).some(key => key !== 'edgeIds')) {
          throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', '请只提供要断开的 edgeIds。')
        }
        const edgeIds = parseUniqueEdgeIds(args.edgeIds)
        const result = write(exec, edgeIds.map((edgeId): CanvasOp => ({ op: 'disconnect', edgeId })))
        return Promise.resolve({ canvasId: result.canvasId, seq: result.seq, edgeIds })
      },
    }),

    defineHuaTool({
      name: 'canvas_group',
      description: '将同级节点编组，传 groupId 加入已有组，或传空列表和 position 创建空组，返回组 ID，不运行、不收费。流程组（默认 flow_group）和普通组（node_group）均可将 groupId 直接传给 flow_run。普通组也会运行嵌套的图片和视频生成节点，无需解组。',
      hua: canvasToolMetadata.canvas_group,
      parameters: {
        nodeIds: { ...nodeIdsParam, description: '同级节点 ID，创建空组时传 []。' },
        groupId: { type: 'string', description: '加入已有组并保留其 ID，不能同时传 kind、title 或 position。' },
        position: { ...deriveValueSpecFromZod(NodeFrameSchema.shape.position), description: '新建空组的左上角坐标。' },
        kind: { type: 'string', enum: ['flow_group', 'node_group'], description: '默认 flow_group。' },
        title: { type: 'string', description: '可选组标题（1–200 字符）。' },
      },
      output: {
        schema: { type: 'object', properties: { ...receipt, groupId: id }, additionalProperties: false },
        render: (_, value) => huaToolText(`已编组，groupId 为 ${value.groupId}（seq: ${value.seq}）。`),
      },
      execute(args, exec) {
        if (Object.keys(args).some(key => !['nodeIds', 'kind', 'title', 'groupId', 'position'].includes(key))) {
          throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', '仅可提供 nodeIds、kind、title、groupId 或 position。')
        }
        if (args.groupId !== undefined) {
          const parsed = NodeIdSchema.safeParse(args.groupId)
          if (!parsed.success || args.kind !== undefined || args.title !== undefined || args.position !== undefined) {
            throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', '加入已有组时只传 groupId 和 nodeIds。')
          }
          const groupId = parsed.data
          const result = write(exec, [{ op: 'attach_to_group', groupId, nodeIds: parseUniqueNodeIds(args.nodeIds) }])
          return Promise.resolve({ canvasId: result.canvasId, seq: result.seq, groupId })
        }
        const position = NodeFrameSchema.shape.position.optional().safeParse(args.position)
        if (!position.success || (position.data && args.nodeIds.length)) {
          throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', '只有新建空组时可传 position，请提供 x 和 y。')
        }
        const nodeIds = position.data ? [] : parseUniqueNodeIds(args.nodeIds)
        let title: string | undefined
        if (args.title !== undefined) {
          const parsedTitle = NodeTitleSchema.safeParse(args.title)
          if (!parsedTitle.success) {
            throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', '组标题去掉首尾空白后须为 1–200 个字符。')
          }
          title = parsedTitle.data
        }
        const result = write(exec, [{
          op: 'group',
          nodeIds,
          kind: args.kind ?? 'flow_group',
          tempId: 'group',
          ...(position.data && { emptyPosition: position.data }),
          ...(title !== undefined ? { title } : {}),
        }])
        const directId = result.created.group
        if (directId) return Promise.resolve({ canvasId: result.canvasId, seq: result.seq, groupId: directId })
        try {
          const snapshot = canvas.read(result.canvasId)
          const groupId = snapshot.nodes.find(node => node.id === nodeIds[0])?.frame.parentId
          if (snapshot.seq === result.seq && groupId) return Promise.resolve({ canvasId: result.canvasId, seq: result.seq, groupId })
        } catch (error) {
          logger.warn('Cannot read group after canvas write', { cause: error })
        }
        throw new CanvasToolError('HUA_CANVAS_RESULT_INCOMPLETE', '编组已提交，请用 canvas_read 核对组 ID，不要重复编组。')
      },
    }),

    defineHuaTool({
      name: 'canvas_ungroup',
      description: '批量解散当前画布上的流程组或普通节点组，保留组内全部成员节点与连线。用户要求拆开分组或切换组模式时调用。返回已解组的 groupIds，不收费。',
      hua: canvasToolMetadata.canvas_ungroup,
      parameters: {
        groupIds: {
          type: 'array',
          required: true,
          items: { type: 'string' },
          description: '要解组的非空、不重复分组节点 ID 列表。',
        },
      },
      output: {
        schema: { type: 'object', properties: { ...receipt, groupIds: nodeIdsParam }, additionalProperties: false },
        render: (_, value) => huaToolText(`已解组 ${value.groupIds.join('、')}（seq: ${value.seq}）。`),
      },
      execute(args, exec) {
        if (Object.keys(args).some(key => key !== 'groupIds')) {
          throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', '请只提供要解组的 groupIds。')
        }
        const groupIds = parseUniqueNodeIds(args.groupIds, '分组 groupId')
        const result = write(exec, groupIds.map((groupId): CanvasOp => ({ op: 'ungroup', groupId })))
        return Promise.resolve({ canvasId: result.canvasId, seq: result.seq, groupIds })
      },
    }),

    defineHuaTool({
      name: 'canvas_select_output',
      description: '批量为生图或生视频节点选用指定的历史输出版本，或传 null 恢复跟随最新成功版本。切换节点当前展示与下游引用版本时调用。返回更新后的节点 ID，不触发生成、不收费。',
      hua: canvasToolMetadata.canvas_select_output,
      parameters: {
        selections: {
          type: 'array',
          required: true,
          description: '非空版本选择列表，节点 ID 不可重复。',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              nodeId: { type: 'string', required: true, description: '生图或生视频节点 ID。' },
              selectedOutput: { ...selectedOutputSpec, required: true },
            },
          },
        },
      },
      output: {
        schema: { type: 'object', properties: { ...receipt, nodeIds: nodeIdsParam }, additionalProperties: false },
        render: (_, value) => huaToolText(`已更新节点输出版本选择：${value.nodeIds.join('、')}（seq: ${value.seq}）。`),
      },
      execute(args, exec) {
        if (Object.keys(args).some(key => key !== 'selections') || args.selections.length === 0) {
          throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', '请在 selections 中提供至少一个节点的版本选择。')
        }
        const nodeIds = parseUniqueNodeIds(args.selections.map(item => item.nodeId))
        const parsedSelections: { readonly nodeId: NodeId; readonly selectedOutput: SelectedOutput | null }[] = nodeIds.map((nodeId, index) => {
          const parsed = SelectedOutputSchema.nullable().safeParse(args.selections[index]?.selectedOutput)
          if (!parsed.success) {
            throw new CanvasToolError(
              'HUA_CANVAS_INVALID_ARGS',
              `第 ${index + 1} 项 selectedOutput 无效（${formatContractIssues(parsed.error)}）：请传 { taskId, index } 或 null。`,
            )
          }
          return { nodeId, selectedOutput: parsed.data }
        })

        const result = write(exec, snapshot => {
          const byId = new Map(snapshot.nodes.map(node => [node.id, node]))
          return parsedSelections.map(({ nodeId, selectedOutput }): CanvasOp => {
            const target = byId.get(nodeId)
            if (!target) {
              throw new CanvasToolError('HUA_CANVAS_NODE_NOT_FOUND', `Node ${nodeId} was not found. Use canvas_read to refresh the node IDs, then try again.`)
            }
            if (target.data.nodeType !== 'image_generation' && target.data.nodeType !== 'video_generation') {
              throw new CanvasToolError('HUA_CANVAS_OP_INVALID', `节点 ${nodeId} 类型为 ${target.data.nodeType}，只有生图和生视频节点支持选用输出版本。`)
            }
            const candidateView = selectedOutput === null
              ? { versions: target.data.mediaView.versions }
              : { versions: target.data.mediaView.versions, selected: selectedOutput }
            if (!NodeMediaViewSchema.safeParse(candidateView).success) {
              const available = target.data.mediaView.versions
                .map(version => `${version.taskId} (index 0..${version.mediaIds.length - 1})`)
                .join(', ')
              const hint = available
                ? `可选版本：${available}；或传 null 跟随最新成功版本。`
                : '该节点尚无已保存的成功输出版本。'
              throw new CanvasToolError('HUA_CANVAS_OP_INVALID', `节点 ${nodeId} 不存在所请求的输出版本。${hint}`)
            }
            return {
              op: 'update_node',
              nodeId,
              patch: { nodeType: target.data.nodeType, selectedOutput },
            }
          })
        })
        return Promise.resolve({ canvasId: result.canvasId, seq: result.seq, nodeIds })
      },
    }),
  ]
}
