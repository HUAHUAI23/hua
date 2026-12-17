/** 在同一画布版本上汇总每个可执行节点的报价，审批前不派生媒体。 */
import type { Context } from '@deepseek-ai/cordis'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { CanvasError, type CanvasSnapshot } from '@hua/canvas'
import type {} from '@hua/connections'
import { NodeIdSchema, type CanvasNode } from '@hua/contracts'
import { FlowError, resolveNodeTaskInput, type FlowTarget } from '@hua/flows'
import { GenerationError, type CostEstimate } from '@hua/generation'
import { Big } from 'big.js'

class InputError extends ToolArgsError {
  constructor(override readonly code: string, guidance: string) {
    super([guidance])
  }
}

/** 从调用会话确定画布，不允许模型指定其他画布。 */
export function binding(ctx: Context, exec: ToolExecution) {
  const sessionId = exec.agent?.session.id
  const canvasId = sessionId && ctx.canvas.canvasForSession(sessionId)
  if (!sessionId || !canvasId) throw new InputError('HUA_CANVAS_NOT_BOUND', '请在绑定画布的会话中调用。')
  return { sessionId, canvasId }
}

function parseTarget(args: { nodeId?: string; groupId?: string }): FlowTarget {
  const id = NodeIdSchema.safeParse(args.nodeId ?? args.groupId)
  if (!id.success || Object.keys(args).length !== 1) {
    throw new InputError('HUA_FLOW_TARGET_INVALID', '请用 canvas_read 获取一个生成节点 nodeId 或流程组 groupId，仅传其中一个。')
  }
  return args.nodeId ? { nodeId: id.data } : { groupId: id.data }
}

function price(ctx: Context, snapshot: CanvasSnapshot, { id, data }: CanvasNode, pending: boolean) {
  if (!('mediaView' in data) || !data.model || !data.prompt.trim()) {
    throw new InputError('HUA_FLOW_TARGET_INVALID', '请选择已设置模型和提示词的生图或视频节点。')
  }
  // 组内上游可能尚无输出，接续的尾帧也要等批准后才能派生。此时按模型参数报价。
  const input = pending ? undefined : resolveNodeTaskInput(ctx, snapshot, id)
  const kind = data.nodeType === 'image_generation' ? 'image' : 'video'
  const { source, draft } = input && typeof input !== 'function' ? input.request : {
    source: ctx.connections.resolveSource(kind, data.model),
    draft: { model: data.model, params: { ...data.params, prompt: data.prompt } },
  }
  const task = ctx.generation.validate(draft)
  if (task.kind !== kind) throw new FlowError('HUA_FLOW_INPUT_UNSUPPORTED')
  const estimate = ctx.generation.estimate(task)
  if (!Number.isFinite(estimate.amount) || estimate.amount < 0 || !estimate.currency.trim()) {
    throw new InputError('HUA_FLOW_ESTIMATE_INVALID', '无法确认节点费用，请检查模型报价。')
  }
  return { id, model: ctx.generation.spec(data.model).displayName, draft, config: task.config, source, estimate }
}

/** 只计算直接属于 flow_group 的生成节点，单节点运行不递归计费。 */
export function quote(ctx: Context, args: { nodeId?: string; groupId?: string }, exec: ToolExecution) {
  const target = parseTarget(args)
  try {
    const scope = binding(ctx, exec)
    const snapshot = ctx.canvas.read(scope.canvasId)
    const id = 'nodeId' in target ? target.nodeId : target.groupId
    const selected = snapshot.nodes.find(node => node.id === id)
    if (!selected || ('groupId' in target && selected.data.nodeType !== 'flow_group')) {
      throw new FlowError('HUA_FLOW_TARGET_INVALID')
    }
    const nodes = 'nodeId' in target ? [selected] : snapshot.nodes.filter(node =>
      node.frame.parentId === id && 'mediaView' in node.data)
    const members = new Set(nodes.map(node => node.id))
    const pending = new Set(snapshot.edges.filter(edge => edge.kind !== 'reference' && members.has(edge.source))
      .map(edge => edge.target))
    const items = nodes.map(node => price(ctx, snapshot, node, pending.has(node.id)))
    const first = items[0]
    if (!first) throw new FlowError('HUA_FLOW_TARGET_INVALID')
    const { source, estimate: { currency } } = first
    let total = new Big(0)
    for (const item of items) {
      if (item.source !== source || item.estimate.currency !== currency) {
        throw new InputError('HUA_FLOW_ESTIMATE_MIXED', '一次审批只支持一种币种和额度来源，请按币种和来源分组运行。')
      }
      total = total.plus(item.estimate.amount)
    }
    const estimate: CostEstimate = items.length === 1 ? first.estimate
      : { amount: total.toNumber(), currency, metrics: { nodes: items.length } }
    return { ...scope, seq: snapshot.seq, target, id, source, items, estimate }
  } catch (error) {
    if (error instanceof CanvasError || error instanceof FlowError || error instanceof GenerationError) {
      throw new InputError(error.code, '请用 canvas_read 检查目标、组内生成节点、模型、参数和上游输出。')
    }
    throw error
  }
}

/** 一次调用获批时的输入和逐项估价。 */
export type Quote = ReturnType<typeof quote>
