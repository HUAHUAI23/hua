/** 按当前 Agent 会话的画布节点估价并提交一次后台生图任务。 */

import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import { CanvasError } from '@hua/canvas'
import type {} from '@hua/connections'
import { GenTaskStatusSchema, NodeIdSchema } from '@hua/contracts'
import { FlowError, resolveNodeTaskInput } from '@hua/flows'
import type { GenTask } from '@hua/gen-tasks'
import { GenerationError } from '@hua/generation'

export const name = 'hua-tool-generate'
export const inject = ['huaTools', 'canvas', 'generation', 'connections', 'genTasks', 'flows']

// agent-kit 允许可修正的参数错误穿过审批门控，其他估价异常一律拒绝。
class NodeInputError extends ToolArgsError {
  constructor(override readonly code: string, guidance: string) {
    super([guidance])
    this.name = 'NodeInputError'
  }
}

function quote(ctx: Context, args: { nodeId: string }, exec: ToolExecution) {
  const sessionId = exec.agent?.session.id
  if (!sessionId) throw new NodeInputError('HUA_CANVAS_AGENT_REQUIRED', '请在绑定画布的会话中调用。')
  const parsed = NodeIdSchema.safeParse(args.nodeId)
  if (!parsed.success || Object.keys(args).length !== 1) {
    throw new ToolArgsError(['请只传入 canvas_read 返回的生图节点 nodeId。'])
  }
  const nodeId = parsed.data
  try {
    const canvasId = ctx.canvas.canvasForSession(sessionId)
    if (!canvasId) throw new NodeInputError('HUA_CANVAS_NOT_BOUND', '请先打开已绑定画布的会话。')
    const snapshot = ctx.canvas.read(canvasId)
    const data = snapshot.nodes.find(node => node.id === nodeId)?.data
    if (!data) throw new NodeInputError('HUA_CANVAS_NODE_NOT_FOUND', '请用 canvas_read 确认生图节点仍然存在。')
    if (data.nodeType !== 'image_generation') throw new NodeInputError('HUA_GEN_UNSUPPORTED', '请选择生图节点。')
    if (!data.model || !data.prompt.trim()) throw new NodeInputError('HUA_GEN_INVALID_CONFIG', '请选择模型并填写提示词。')
    const input = resolveNodeTaskInput(ctx, snapshot, nodeId)
    if (typeof input === 'function') throw new FlowError('HUA_FLOW_TARGET_INVALID')
    const { draft, source } = input.request
    const validated = ctx.generation.validate(draft)
    const estimate = ctx.generation.estimate(validated)
    const modelName = ctx.generation.spec(draft.model).displayName
    return { sessionId, canvasId, nodeId, draft, config: validated.config, estimate, modelName, source }
  } catch (error) {
    if (error instanceof NodeInputError) throw error
    if (error instanceof CanvasError) {
      throw new NodeInputError(error.code, '请用 canvas_read 确认画布和生图节点仍然存在。')
    }
    if (error instanceof GenerationError || error instanceof FlowError) {
      throw new NodeInputError(error.code, '请选择生图节点，检查模型、提示词、参数和参考图后重新估价。')
    }
    throw new HarnessError('无法确认生图费用，请检查画布和模型配置。', 'HUA_GEN_ESTIMATE_UNAVAILABLE')
  }
}

function summary(task: GenTask): string {
  switch (task.status) {
    case 'unknown':
      return '无法确认厂商是否已受理，请用户在任务界面核实，切勿自动重试。'
    case 'failed':
      return `生成失败（${task.errorCode ?? 'HUA_TASK_FAILED'}），请在任务界面检查失败原因。`
    case 'cancelled':
      return '任务已取消。'
    case 'succeeded':
      return '图片已生成。'
    default:
      return '已提交后台生图任务。'
  }
}

function card(task: GenTask, modelName: string) {
  return {
    schema: 'hua.generate-image.v1',
    version: 1,
    canvasId: task.origin.canvasId,
    nodeId: task.origin.nodeId,
    modelName,
    estimate: { amount: task.estimate.amount, currency: task.estimate.currency },
    mediaIds: task.resources.filter(resource => resource.role === 'output').toSorted((a, b) => a.ordinal - b.ordinal).map(resource => resource.mediaId),
  }
}

/**
 * 注册受 agent-kit 花费门控保护的生图工具。
 * @param ctx - 提供画布、生成和任务服务的 Host 上下文。
 */
export function apply(ctx: Context): void {
  const quotes = new WeakMap<ToolExecution, ReturnType<typeof quote>>()
  const initialDetails = new WeakSet<ToolExecution>()
  // Harness 为每次调用快照参数，execute 和 presentationMeta 共享该参数对象。
  const cards = new WeakMap<object, ReturnType<typeof card>>()
  ctx.huaTools.register(defineHuaTool({
    name: 'generate_image',
    description: '按当前生图节点的提示词和参数提交图片生成。需要用户明确要求生成，且节点已配置可用模型。执行前会展示费用估算并按当前自主度和预算请求审批；通过后后台运行并返回任务 ID。此操作可能产生费用。',
    parameters: {
      nodeId: { type: 'string', required: true, description: '当前画布中已配置好的生图节点 ID，可从 canvas_read 获取。' },
    },
    hua: {
      sideEffect: 'spend', kind: 'job',
      requires: ['canvas', 'image-generation-node'], produces: ['gen-task', 'image'],
      estimate(args, exec) {
        const current = quote(ctx, args, exec)
        if (!quotes.has(exec)) quotes.set(exec, structuredClone(current))
        return Promise.resolve(current.estimate)
      },
      approvalDetails(args, exec) {
        const initial = quotes.get(exec)
        if (!initial) throw new HarnessError('无法确认审批信息，请重新估价。', 'HUA_GEN_ESTIMATE_UNAVAILABLE')
        const current = initialDetails.has(exec) ? quote(ctx, args, exec) : initial
        initialDetails.add(exec)
        return Promise.resolve({
          target: current.nodeId, model: current.modelName, quotaSource: current.source,
          snapshot: structuredClone({ draft: current.draft, source: current.source }),
        })
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          taskId: { type: 'string', required: true },
          jobId: { type: 'string', required: true },
          status: { type: 'string', required: true, enum: GenTaskStatusSchema.options },
          summary: { type: 'string', required: true },
        },
      },
      render: (_args, value) => huaToolText(`${value.taskId} [${value.status}] ${value.summary}`),
      presentationMeta(args, { taskId, jobId, status }) {
        return { ...cards.get(args), taskId, jobId, status }
      },
    },
    execute(args, exec) {
      const previous = quotes.get(exec)
      quotes.delete(exec)
      if (!previous || !isDeepStrictEqual(previous, quote(ctx, args, exec))) {
        throw new HarnessError('节点或费用已变化，请重新估价并申请审批。', 'HUA_SPEND_NOT_APPROVED')
      }
      const { sessionId, canvasId, nodeId, modelName } = previous
      const callId = exec.callId
      exec.signal.throwIfAborted()
      let task: GenTask | undefined
      try {
        const initiator = { author: 'agent', sessionId, callId } as const
        // 每次 run 都会新建计费任务，同一次工具调用重入时复用已提交的任务。
        task = ctx.genTasks.list({ origin: { kind: 'canvas_node', canvasId, nodeId, initiator }, limit: 1 })[0]
        if (!task) {
          const run = ctx.flows.run(canvasId, { nodeId }, initiator)
          const member = ctx.flows.status(run.id).nodes.find(node => node.nodeId === nodeId)
          task = member?.genTaskId ? ctx.genTasks.get(member.genTaskId) : undefined
          if (!task) throw new HarnessError('无法确认生图任务。', 'HUA_TASK_SUBMISSION_UNKNOWN')
        }
        const jobId = ctx.genTasks.attachJob(task.id, sessionId)
        cards.set(args, card(task, modelName))
        exec.concludeTurn()
        return Promise.resolve({ taskId: task.id, jobId, status: task.status, summary: summary(task) })
      } catch (error) {
        const code = error instanceof HarnessError ? error.code : 'HUA_TASK_SUBMISSION_UNKNOWN'
        ctx.logger(name).warn('生图任务提交或关联失败', { code, taskId: task?.id })
        const reason = task ? `任务 ${task.id} 已创建，但未能关联后台作业` : '无法确认任务是否已创建'
        throw new HarnessError(`${reason}，请在任务界面核实，切勿自动重试。`, code)
      }
    },
  }))
}
