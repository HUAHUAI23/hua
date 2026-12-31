/** 注册基于当前 Agent 会话画布的图片、视频生成与后台任务工具。 */

import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, type ToolExecution, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { assistantGeneration, generationDetails, approvalTargets, defineHuaTool, generationQuote, huaToolText, refreshBudget } from '@hua/agent-kit'
import type {} from '@hua/usage'
import { CanvasError } from '@hua/canvas'
import type {} from '@hua/connections'
import { ConnectionIdSchema, GenTaskStatusSchema, NodeIdSchema } from '@hua/contracts'
import { FlowError, resolveNodeTaskInput, type NodeTaskRequest } from '@hua/flows'
import { GenTaskError, taskApprovalDigest, type GenTask } from '@hua/gen-tasks'
import {
  CloudQuoteError, GenerationError, InputMediaError, quoteStillValid, taskQuote, type CostEstimate, type GenerationTaskDraft, type ValidatedGeneration,
} from '@hua/generation'
import { registerRecovery } from './recovery.ts'
import { accessibleTask, registerDiscovery, taskGuidance } from './tasks.ts'
import { registerConnectionTools } from './connections.ts'
import { registerAccountTools } from './account.ts'
import { registerDefaults } from './defaults.ts'
import { registerReviews } from './reviews.ts'
import { registerModelTools } from './models.ts'

export const name = 'hua-tool-generate'
export const inject = ['huaTools', 'canvasSelection', 'canvas', 'canvasYjs', 'generation', 'connections', 'genTasks', 'flows', 'mediaDerive', 'mediaStore']

// agent-kit 允许可修正的参数错误穿过审批门控，其他估价异常一律拒绝。
class NodeInputError extends ToolArgsError {
  constructor(override readonly code: string, guidance: string) {
    super([guidance])
    this.name = 'NodeInputError'
  }
}

const MODEL_UNAVAILABLE = '节点所用模型不可用，提供该模型的插件可能已停用或卸载。请用户重新启用插件或从 list_models 选择其他模型，勿自动替换。'

function requireModel(ctx: Context, model: GenerationTaskDraft['model']) {
  if (!ctx.generation.models.has(model)) throw new NodeInputError('HUA_GEN_MODEL_NOT_FOUND', MODEL_UNAVAILABLE)
}

const CONNECTION_MISSING = '当前来源没有支持该模型的可用连接。请用户检查连接和密钥或另选模型，勿自动替换。'

// 输入身份与价格上限分别核对，降价不改变草稿和解析后的参数。
function inputDigest(draft: GenerationTaskDraft, validated: ValidatedGeneration, source: NodeTaskRequest['source']) {
  return createHash('sha256').update(JSON.stringify({ draft, validated, source })).digest('hex')
}

type GenerateArgs = { nodeId: string; userOverride?: boolean; serviceId?: string }

const generateParameters = {
  nodeId: { type: 'string', required: true }, userOverride: { type: 'boolean' },
  serviceId: { type: 'string', description: '仅用户指定时传 list_connections 的 serviceId（未分组用 id），只用于本次。' },
} as const

async function price(
  ctx: Context, source: NodeTaskRequest['source'], validated: ValidatedGeneration, exec: ToolExecution,
  approved?: { readonly source: NodeTaskRequest['source']; readonly selectedServiceId?: GenTask['selectedServiceId'] },
  request?: { serviceId?: string; realPersonMode?: boolean },
) {
  if (approved && approved.source !== source) {
    throw new NodeInputError('HUA_SPEND_NOT_APPROVED', '计费来源已变化，请重新估价并申请审批。')
  }
  const estimate = await generationQuote(exec, ctx.generation, validated, source)
  exec.signal.throwIfAborted()
  const params = estimate.direct ? undefined : estimate.spec ?? ctx.generation.priceSpec(validated)
  const requested = ConnectionIdSchema.optional().safeParse(request?.serviceId)
  if (!requested.success) throw new ToolArgsError(['请从 list_connections 选择本次服务。'])
  const selectedServiceId = approved?.selectedServiceId ?? requested.data
  const selection = { kind: validated.kind, model: validated.model, source }
  const service = request && (!estimate.direct || selectedServiceId) ? ctx.connections.preview({
    ...selection, ...(selectedServiceId && { selectedServiceId }),
  }) : undefined
  const images = request?.realPersonMode && validated.media.some(item => item.kind === 'image')
  if (service && images && ctx.get('mediaReview')?.imageStatus(validated.model,
    ctx.connections.selector.candidates(selection).filter(item => item.id === service.connectionId)) !== 'ready') {
    throw new NodeInputError('HUA_GEN_CONNECTION_MISSING', '本次服务未配置图片备案，请用户先配置或更换服务。')
  }
  const spec = service ? { ...params, service: service.upstream, ...(images && { registration: 'image' }) } : params
  return { ...(service && { selectedServiceId: service.serviceId }), estimate, source, modelName: ctx.generation.spec(validated.model).displayName, ...(spec && { spec }) }
}

function sameQuote<T extends { readonly estimate: CostEstimate }>(approved: T, current: T): boolean {
  const { estimate, ...input } = approved
  const { estimate: currentEstimate, ...currentInput } = current
  return quoteStillValid(estimate, currentEstimate) && isDeepStrictEqual(input, currentInput)
}

function approvalChanged() {
  return new HarnessError('节点、账号或计价条件已变化，或费用上涨，请重新估价并申请审批。', 'HUA_SPEND_NOT_APPROVED')
}

async function quote(ctx: Context, args: GenerateArgs, exec: ToolExecution, approved?: Parameters<typeof price>[4]) {
  if (!exec.agent) throw new NodeInputError('HUA_CANVAS_AGENT_REQUIRED', '请在对话中调用。')
  const sessionId = exec.agent.session.id
  const parsed = NodeIdSchema.safeParse(args.nodeId)
  if (!parsed.success || Object.keys(args).some(key => !Object.hasOwn(generateParameters, key))) {
    throw new ToolArgsError(['请只传入 canvas_read 返回的生图节点 nodeId。'])
  }
  const nodeId = parsed.data
  try {
    const canvasId = ctx.canvasSelection.target(ctx.canvas, exec.agent.session, exec)
    const { snapshot, differences } = assistantGeneration(ctx.generation, ctx.canvas.read(canvasId), new Set([nodeId]), args.userOverride)
    const data = snapshot.nodes.find(node => node.id === nodeId)?.data
    if (!data) throw new NodeInputError('HUA_CANVAS_NODE_NOT_FOUND', '请用 canvas_read 确认生图节点仍然存在。')
    if (data.nodeType !== 'image_generation') throw new NodeInputError('HUA_GEN_UNSUPPORTED', '请选择生图节点。')
    if (!data.model || !data.prompt.trim()) throw new NodeInputError('HUA_GEN_INVALID_CONFIG', '请选择模型并填写提示词。')
    requireModel(ctx, data.model)
    const input = resolveNodeTaskInput(ctx, snapshot, nodeId)
    if (typeof input === 'function') throw new FlowError('HUA_FLOW_TARGET_INVALID')
    const { draft, source } = input.request
    const validated = ctx.generation.validate(draft)
    const priced = await price(ctx, input.request.source, validated, exec, approved, args)
    return { sessionId, callId: exec.callId, canvasId, nodeId, differences, targets: approvalTargets(ctx.canvas, snapshot, [{ id: nodeId, draft, settings: generationDetails(ctx.generation, validated) }]),
      digest: inputDigest(draft, validated, source), ...priced }
  } catch (error) {
    if (exec.signal.aborted) throw error
    if (error instanceof ToolArgsError) throw error
    if (error instanceof CloudQuoteError || error instanceof InputMediaError) throw new NodeInputError(error.code, error.message)
    if (error instanceof CanvasError) {
      throw new NodeInputError(error.code, '请用 canvas_read 确认画布和生图节点仍然存在。')
    }
    if (error instanceof GenerationError || error instanceof FlowError) {
      if (error.code === 'HUA_GEN_CONNECTION_MISSING') throw new NodeInputError(error.code, 'image 模型连接不可用，请用户重新选择或检查连接。')
      throw new NodeInputError(error.code, error.code === 'HUA_GEN_MODEL_NOT_FOUND' ? MODEL_UNAVAILABLE : '请选择生图节点，检查模型、提示词、参数和参考图后重新估价。')
    }
    throw new HarnessError('无法确认生图费用，请检查画布和模型配置。', 'HUA_GEN_ESTIMATE_UNAVAILABLE')
  }
}

function summary(task: GenTask): string {
  const guidance = taskGuidance(task)
  if (guidance) return guidance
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

function videoSummary(task: GenTask): string {
  const guidance = taskGuidance(task)
  if (guidance) return guidance
  switch (task.status) {
    case 'unknown': return '无法确认厂商是否已受理，请用户在任务界面核实，切勿自动重试。'
    case 'failed': return `生成失败（${task.errorCode ?? 'HUA_TASK_FAILED'}），请在任务界面检查失败原因。`
    case 'cancelled': return '任务已取消。'
    case 'succeeded': return '视频已生成。'
    default: return '已提交后台视频生成任务。'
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

async function quoteVideo(ctx: Context, args: GenerateArgs, exec: ToolExecution, approved?: Parameters<typeof price>[4]) {
  if (!exec.agent) throw new NodeInputError('HUA_CANVAS_AGENT_REQUIRED', '请在对话中调用。')
  const sessionId = exec.agent.session.id
  const parsed = NodeIdSchema.safeParse(args.nodeId)
  if (!parsed.success || Object.keys(args).some(key => !Object.hasOwn(generateParameters, key))) throw new ToolArgsError(['请只传入 canvas_read 返回的视频生成节点 nodeId。'])
  const nodeId = parsed.data
  try {
    const canvasId = ctx.canvasSelection.target(ctx.canvas, exec.agent.session, exec)
    const { snapshot, differences } = assistantGeneration(ctx.generation, ctx.canvas.read(canvasId), new Set([nodeId]), args.userOverride)
    const data = snapshot.nodes.find(node => node.id === nodeId)?.data
    if (!data) throw new NodeInputError('HUA_CANVAS_NODE_NOT_FOUND', '请用 canvas_read 确认视频生成节点仍然存在。')
    if (data.nodeType !== 'video_generation') throw new NodeInputError('HUA_GEN_UNSUPPORTED', '请选择视频生成节点。')
    if (!data.model || !data.prompt.trim()) throw new NodeInputError('HUA_GEN_INVALID_CONFIG', '请选择模型并填写提示词。')
    requireModel(ctx, data.model)
    const plan = resolveNodeTaskInput(ctx, snapshot, nodeId)
    const input = typeof plan === 'function' ? await plan(exec.signal) : plan
    exec.signal.throwIfAborted()
    const { draft } = input.request
    const validated = ctx.generation.validate(draft)
    if (validated.kind !== 'video' || validated.mode !== 'async') {
      throw new NodeInputError('HUA_GEN_UNSUPPORTED', '请选择支持异步生成的视频模型。')
    }
    return { sessionId, canvasId, nodeId, input, config: validated.config, differences, targets: approvalTargets(ctx.canvas, snapshot, [{ id: nodeId, draft, settings: generationDetails(ctx.generation, validated) }]),
      ...await price(ctx, input.request.source, validated, exec, approved, { ...args, ...(draft.realPersonMode && { realPersonMode: true }) }) }
  } catch (error) {
    exec.signal.throwIfAborted()
    if (error instanceof ToolArgsError) throw error
    if (error instanceof CloudQuoteError || error instanceof InputMediaError) throw new NodeInputError(error.code, error.message)
    if (error instanceof CanvasError) throw new NodeInputError(error.code, '请用 canvas_read 确认画布和视频生成节点仍然存在。')
    if (error instanceof GenerationError || error instanceof FlowError) {
      if (error.code === 'HUA_GEN_CONNECTION_MISSING') throw new NodeInputError(error.code, 'video 模型连接不可用，请用户重新选择或检查连接。')
      throw new NodeInputError(error.code, error.code === 'HUA_GEN_MODEL_NOT_FOUND' ? MODEL_UNAVAILABLE : '请选择视频生成节点，检查模型、提示词、参数和参考媒体后重新估价。')
    }
    throw new HarnessError('无法确认视频生成费用，请检查画布和模型配置。', 'HUA_GEN_ESTIMATE_UNAVAILABLE')
  }
}

function taskSummary(task: GenTask) {
  return {
    taskId: task.id, status: task.status, model: task.model,
    ...(task.serviceName && { serviceName: task.serviceName }),
    createdAt: task.createdAt, updatedAt: task.updatedAt,
    ...(task.actualAmount !== undefined && { actualAmount: task.actualAmount }),
    estimate: { amount: task.estimate.amount, currency: task.estimate.currency },
    resultIds: task.resources.filter(resource => resource.role === 'output').toSorted((a, b) => a.ordinal - b.ordinal).map(resource => resource.mediaId),
    ...(task.errorCode ? { errorCode: task.errorCode } : {}),
    ...(task.modelDisplay?.unavailable && { modelUnavailable: true }),
  }
}

function videoCard(task: GenTask, modelName: string) {
  return {
    schema: 'hua.generate-video.v1', version: 1,
    canvasId: task.origin.canvasId, nodeId: task.origin.nodeId, modelName,
    estimate: { amount: task.estimate.amount, currency: task.estimate.currency },
    mediaIds: task.resources.filter(resource => resource.role === 'output').toSorted((a, b) => a.ordinal - b.ordinal).map(resource => resource.mediaId),
  }
}

function acceptedTask(ctx: Context, exec: ToolExecution) {
  if (!exec.agent) return
  const acceptedCall = { author: 'agent', sessionId: exec.agent.session.id, callId: exec.callId } as const
  return ctx.genTasks.list({ acceptedCall, limit: 1 })[0]
}

function originalCall(task: GenTask, exec: ToolExecution) {
  const { initiator } = task.origin
  return initiator.author === 'agent' && initiator.sessionId === exec.agent?.session.id && initiator.callId === exec.callId
}

function replayGeneration(ctx: Context, kind: 'image' | 'video', cards: WeakMap<object, ReturnType<typeof card>>) {
  return (args: GenerateArgs, exec: ToolExecution) => {
    const task = acceptedTask(ctx, exec)
    if (!task || !exec.agent) return
    const sessionId = exec.agent.session.id
    if (!originalCall(task, exec) || (args.serviceId !== undefined && args.serviceId !== task.selectedServiceId) || Object.keys(args).some(key => !Object.hasOwn(generateParameters, key)) || task.origin.nodeId !== args.nodeId
      || !task.model.startsWith(`${kind}/`) || task.origin.canvasId !== ctx.canvasSelection.current(ctx.canvas, exec.agent.session)) {
      throw new NodeInputError('HUA_TASK_STATE_CONFLICT', '此调用已用于其他任务，请核实原任务，勿重复提交。')
    }
    return (input: object, run: ToolRunContext) => {
      const jobId = ctx.genTasks.attachJob(task.id, sessionId)
      const model = task.draft.model
      const modelName = ctx.generation.models.has(model) ? ctx.generation.spec(model).displayName : task.model
      cards.set(input, kind === 'image' ? card(task, modelName) : videoCard(task, modelName))
      run.concludeTurn()
      return Promise.resolve({ taskId: task.id, jobId, status: task.status, summary: kind === 'image' ? summary(task) : videoSummary(task) })
    }
  }
}

/**
 * 注册受 agent-kit 花费门控保护的生成与任务工具。
 * @param ctx - 提供画布、生成和任务服务的 Host 上下文。
 */
export function apply(ctx: Context): void {
  registerModelTools(ctx)
  registerDefaults(ctx)
  ctx.inject(['mediaReview'], registerReviews)
  registerConnectionTools(ctx)
  registerAccountTools(ctx)
  type Quote = Awaited<ReturnType<typeof quote>>
  const quotes = new WeakMap<ToolExecution, { initial: Quote; current: Quote }>()
  // Harness 为每次调用快照参数，execute 和 presentationMeta 共享该参数对象。
  const cards = new WeakMap<object, ReturnType<typeof card>>()
  ctx.huaTools.register(defineHuaTool({
    name: 'generate_image',
    replay: replayGeneration(ctx, 'image', cards),
    description: '按用户要求提交生图，可能收费，返回任务 ID。',
    parameters: generateParameters,
    hua: {
      sideEffect: 'spend', kind: 'job',
      requires: ['canvas', 'image-generation-node'], produces: ['gen-task', 'image'],
      async estimate(args, exec) {
        const initial = quotes.get(exec)?.initial
        const current = await quote(ctx, args, exec, initial)
        quotes.set(exec, { initial: initial ?? current, current })
        return current.estimate
      },
      approvalDetails(_args, exec) {
        const current = quotes.get(exec)?.current
        if (!current) throw new HarnessError('无法确认审批信息，请重新估价。', 'HUA_GEN_ESTIMATE_UNAVAILABLE')
        return Promise.resolve({
          canvasId: current.canvasId, target: current.nodeId, targets: current.targets, model: current.modelName, quotaSource: current.source,
          ...(current.spec && { spec: current.spec }),
          snapshot: { canvasId: current.canvasId, digest: current.digest },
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
    async execute(args, exec) {
      const previous = quotes.get(exec)?.initial
      quotes.delete(exec)
      const current = previous && await quote(ctx, args, exec, previous)
      if (!current || !sameQuote(previous, current) || !await refreshBudget(exec, current.estimate)
        || !ctx.canvas.read(previous.canvasId).nodes.some(node => node.id === previous.nodeId)) {
        throw approvalChanged()
      }
      const { sessionId, callId, canvasId, nodeId, modelName } = previous
      exec.signal.throwIfAborted()
      let task: GenTask | undefined
      try {
        const initiator = { author: 'agent', sessionId, callId } as const
        // 每次 run 都会新建计费任务，同一次工具调用重入时复用已提交的任务。
        task = ctx.genTasks.list({ origin: { kind: 'canvas_node', canvasId, nodeId, initiator }, limit: 1 })[0]
        if (!task) {
          const run = ctx.flows.run(canvasId, { nodeId, selectedServiceId: current.selectedServiceId }, initiator, ({ draft, source }) => {
            const validated = ctx.generation.validate(draft)
            if (inputDigest(draft, validated, source) !== previous.digest) return undefined
            const latest = current.estimate.cloud || current.estimate.direct ? current.estimate : ctx.generation.estimate(validated)
            if (!quoteStillValid(previous.estimate, latest)) return undefined
            const estimate = taskQuote(previous.estimate, latest)
            return { approvalDigest: taskApprovalDigest(draft, validated, estimate, source, current.selectedServiceId), ...((estimate.cloud || estimate.direct) && { quote: estimate }) }
          })
          const member = ctx.flows.status(run.id).nodes.find(node => node.nodeId === nodeId)
          task = member?.genTaskId ? ctx.genTasks.get(member.genTaskId) : undefined
          if (!task) throw new HarnessError('无法确认生图任务。', 'HUA_TASK_SUBMISSION_UNKNOWN')
        }
        const jobId = ctx.genTasks.attachJob(task.id, sessionId)
        cards.set(args, card(task, modelName))
        exec.concludeTurn()
        return { taskId: task.id, jobId, status: task.status, summary: [summary(task), ...current.differences].join(' ') }
      } catch (error) {
        if (error instanceof FlowError && error.code === 'HUA_FLOW_TARGET_INVALID') throw approvalChanged()
        const code = error instanceof HarnessError ? error.code : 'HUA_TASK_SUBMISSION_UNKNOWN'
        ctx.logger(name).warn('生图任务提交或关联失败', { code, taskId: task?.id })
        const reason = task ? `任务 ${task.id} 已创建，但未能关联后台作业` : '无法确认任务是否已创建'
        throw new HarnessError(`${reason}，请在任务界面核实，切勿自动重试。`, code)
      }
    },
  }))

  const videoQuotes = new WeakMap<ToolExecution, Awaited<ReturnType<typeof quoteVideo>>>()
  const videoDetails = new WeakSet<ToolExecution>()
  const videoCards = new WeakMap<object, ReturnType<typeof videoCard>>()
  ctx.huaTools.register(defineHuaTool({
    name: 'generate_video',
    replay: replayGeneration(ctx, 'video', videoCards),
    description: '按用户要求提交视频，可能收费，返回任务 ID。',
    parameters: generateParameters,
    hua: {
      sideEffect: 'spend', kind: 'job',
      requires: ['canvas', 'video-generation-node'], produces: ['gen-task', 'video'],
      async estimate(args, exec) {
        const current = await quoteVideo(ctx, args, exec, videoQuotes.get(exec))
        if (!videoQuotes.has(exec)) videoQuotes.set(exec, structuredClone(current))
        return current.estimate
      },
      async approvalDetails(args, exec) {
        const initial = videoQuotes.get(exec)
        if (!initial) throw new HarnessError('无法确认审批信息，请重新估价。', 'HUA_GEN_ESTIMATE_UNAVAILABLE')
        const current = videoDetails.has(exec) ? await quoteVideo(ctx, args, exec, initial) : initial
        videoDetails.add(exec)
        return { canvasId: current.canvasId, target: current.nodeId, targets: current.targets, model: current.modelName, quotaSource: current.source,
          ...(current.spec && { spec: current.spec }),
          snapshot: structuredClone(current.input) }
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        taskId: { type: 'string', required: true }, jobId: { type: 'string', required: true },
        status: { type: 'string', required: true, enum: GenTaskStatusSchema.options },
        summary: { type: 'string', required: true },
      } },
      render: (_args, value) => huaToolText(`${value.taskId} [${value.status}] ${value.summary}`),
      presentationMeta(args, { taskId, jobId, status }) { return { ...videoCards.get(args), taskId, jobId, status } },
    },
    async execute(args, exec) {
      const previous = videoQuotes.get(exec)
      videoQuotes.delete(exec)
      const current = previous && await quoteVideo(ctx, args, exec, previous)
      if (!current || !sameQuote(previous, current) || !await refreshBudget(exec, current.estimate)
        || !ctx.canvas.read(previous.canvasId).nodes.some(node => node.id === previous.nodeId)) {
        throw approvalChanged()
      }
      const { sessionId, canvasId, nodeId, modelName } = previous
      exec.signal.throwIfAborted()
      let task: GenTask | undefined
      try {
        const initiator = { author: 'agent', sessionId, callId: exec.callId } as const
        task = ctx.genTasks.list({ origin: { kind: 'canvas_node', canvasId, nodeId, initiator }, limit: 1 })[0]
        if (!task) {
          const run = ctx.flows.run(canvasId, { nodeId, selectedServiceId: current.selectedServiceId }, initiator, {
            input: previous.input, config: previous.config, estimate: taskQuote(previous.estimate, current.estimate), signal: exec.signal,
          })
          const member = ctx.flows.status(run.id).nodes.find(node => node.nodeId === nodeId)
          task = member?.genTaskId ? ctx.genTasks.get(member.genTaskId) : undefined
          if (!task) throw new HarnessError('无法确认视频生成任务。', 'HUA_TASK_SUBMISSION_UNKNOWN')
        }
        const jobId = ctx.genTasks.attachJob(task.id, sessionId)
        videoCards.set(args, videoCard(task, modelName))
        exec.concludeTurn()
        return { taskId: task.id, jobId, status: task.status, summary: [videoSummary(task), ...current.differences].join(' ') }
      } catch (error) {
        if (exec.signal.aborted && error === exec.signal.reason) throw error
        if (error instanceof FlowError && error.code === 'HUA_FLOW_INPUT_CHANGED') {
          throw approvalChanged()
        }
        const code = error instanceof HarnessError ? error.code : 'HUA_TASK_SUBMISSION_UNKNOWN'
        ctx.logger(name).warn('视频生成任务提交或关联失败', { code, taskId: task?.id })
        const reason = task ? `任务 ${task.id} 已创建，但未能关联后台作业` : '无法确认任务是否已创建'
        throw new HarnessError(`${reason}，请在任务界面核实，切勿自动重试。`, code)
      }
    },
  }))

  registerDiscovery(ctx)
  registerRecovery(ctx)
  registerRetry(ctx)
  ctx.huaTools.registerTask('generation', async (id, exec, cancel) => {
    let task = accessibleTask(ctx, id, exec)
    if (!task || !exec.agent) return
    if (cancel) {
      try {
        await ctx.genTasks.cancel(task.id)
      } catch (error) {
        const code = error instanceof GenTaskError ? error.code : 'HUA_TASK_STATE_CONFLICT'
        throw new HarnessError(taskGuidance(task) ?? '任务当前无法取消，请在任务界面核实状态和费用，勿重新提交。', code)
      }
      task = accessibleTask(ctx, id, exec)
      if (!task) throw new HarnessError('取消结果未确认，请核实状态和费用，勿重新提交。', 'HUA_TASK_NOT_FOUND')
    }
    const value = taskSummary(task)
    const guidance = taskGuidance(task)
    const charge = ctx.get('huaUsage')?.generationCharges(exec.agent.session.id, [task.id])
    const cost = task.status === 'cancelled' && task.attempt === 0 && charge?.amount === undefined
      ? { amount: 0, currency: task.estimate.currency, unknownSpend: false }
      : { ...charge, unknownSpend: charge?.unknownSpend ?? true, reference: true }
    return {
      ...value, kind: 'generation',
      progress: { completed: task.status === 'succeeded' ? 1 : 0, total: 1, stage: task.status },
      cost,
      ...(guidance && { summary: guidance }),
    }
  })
}

function failedTask(ctx: Context, id: string, exec: ToolExecution) {
  const task = accessibleTask(ctx, id, exec)
  if (!task) throw new NodeInputError('HUA_TASK_NOT_FOUND', '找不到可访问的生成任务。')
  if (task.status === 'unknown' || task.errorCode === 'HUA_TASK_SUBMISSION_UNKNOWN') {
    throw new NodeInputError('HUA_TASK_STATE_CONFLICT', '生成结果未知，可能已扣费。请告知用户并先核实结果和费用，由用户决定是否重新生成，勿自动重试。')
  }
  if (task.status !== 'failed' || task.reconciling ||
    task.errorCode === 'HUA_TASK_CANCEL_UNCONFIRMED' || task.resources.some(resource => resource.role === 'output')) {
    throw new NodeInputError('HUA_TASK_STATE_CONFLICT', '仅能重试已确认失败且没有产物的任务。')
  }
  if (task.errorCode === 'HUA_TASK_RESULT_EXPIRED' || task.cloudDisplay?.phase === 'expired') {
    throw new NodeInputError('HUA_TASK_RESULT_EXPIRED', '原产物已过期，勿重试生成。')
  }
  if (task.errorCode === 'HUA_TASK_DOWNLOAD_FAILED' || task.cloudDisplay?.phase === 'download_failed') {
    throw new NodeInputError('HUA_TASK_DOWNLOAD_FAILED', '已有产物，请用 retry_download 恢复下载，勿重新生成。')
  }
  if (task.errorCode === 'HUA_TASK_APPROVAL_REQUIRED') {
    throw new NodeInputError(task.errorCode, '原审批不可用，请核实节点后重新申请生成。')
  }
  if ((task.attempt > 0 || task.providerTaskId !== undefined) && !task.providerFailureConfirmed) {
    throw new NodeInputError('HUA_TASK_STATE_CONFLICT', '尚未确认原任务失败，可能已扣费。请先核实原任务的结果和费用，勿重新提交。')
  }
  return task
}

async function retryQuote(ctx: Context, id: string, exec: ToolExecution) {
  const task = failedTask(ctx, id, exec)
  requireModel(ctx, task.draft.model)
  const validated = ctx.generation.validate(task.draft)
  // 重试绑定原来的计费来源，不能改用当前选中的来源。
  if (!ctx.connections.selector.candidates({ kind: validated.kind, model: validated.model, source: task.source }).length) {
    throw new NodeInputError('HUA_GEN_CONNECTION_MISSING', CONNECTION_MISSING)
  }
  const digest = inputDigest(task.draft, validated, task.source)
  const quoted = await price(ctx, task.source, validated, exec, undefined, task.selectedServiceId
    ? { serviceId: task.selectedServiceId, ...(task.draft.realPersonMode && { realPersonMode: true }) } : undefined)
  const { canvasId, nodeId } = task.origin
  const settings = generationDetails(ctx.generation, validated)
  const targets = approvalTargets(ctx.canvas, ctx.canvas.read(canvasId), [{ id: nodeId, draft: task.draft, retry: true, settings }])
  return { taskId: task.id, statusVersion: task.statusVersion, digest, targets, settings, ...quoted }
}

function registerRetry(ctx: Context) {
  type Quote = Awaited<ReturnType<typeof retryQuote>>
  const quotes = new WeakMap<ToolExecution, Quote>()
  ctx.huaTools.register(defineHuaTool({
    name: 'estimate_retry', description: '重试前按失败任务原参数与来源只读核价。',
    parameters: { taskId: { type: 'string', required: true } },
    hua: { sideEffect: 'read', kind: 'instant', produces: [] },
    output: { schema: { type: 'string' }, render: (_args, value) => huaToolText(value) },
    async execute({ taskId }, exec) {
      const { settings: item, source, estimate } = await retryQuote(ctx, taskId, exec)
      return JSON.stringify({ taskId, items: [item], count: item.count, source,
        estimate: { amount: estimate.amount, currency: estimate.currency } })
    },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'retry_task',
    replay(args, exec) {
      const task = acceptedTask(ctx, exec)
      if (!task) return
      if (task.id !== args.taskId || originalCall(task, exec) || !accessibleTask(ctx, task.id, exec)) {
        throw new NodeInputError('HUA_TASK_STATE_CONFLICT', '此调用已用于其他任务，请核实原任务，勿重复提交。')
      }
      return (_, run) => {
        run.concludeTurn()
        return Promise.resolve({ taskId: task.id, status: task.status, statusVersion: task.statusVersion })
      }
    },
    description: '仅按用户明确要求重试已确认失败的原任务，需审批，可能收费。结果未知勿重试，恢复用 retry_download 或 retry_save。',
    parameters: { taskId: { type: 'string', required: true } },
    hua: {
      sideEffect: 'spend', kind: 'job',
      async estimate(args, exec) {
        const current = await retryQuote(ctx, args.taskId, exec)
        const initial = quotes.get(exec)
        if (initial && !sameQuote(initial, current)) throw approvalChanged()
        if (!initial) quotes.set(exec, current)
        return current.estimate
      },
      approvalDetails(_args, exec) {
        const quote = quotes.get(exec)
        if (!quote) throw approvalChanged()
        return Promise.resolve({
          canvasId: quote.targets.canvasId, target: quote.taskId, targets: quote.targets, model: quote.modelName, quotaSource: quote.source,
          ...(quote.spec && { spec: quote.spec }),
          snapshot: { statusVersion: quote.statusVersion, digest: quote.digest },
        })
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false, properties: {
          taskId: { type: 'string', required: true }, status: { type: 'string', required: true },
          statusVersion: { type: 'integer', required: true },
        },
      },
      render: (_args, result) => huaToolText(`${result.taskId} [${result.status}] 已接受重试，请用 check_task 核实进度，勿重复提交。`),
    },
    async execute(args, exec) {
      const initial = quotes.get(exec)
      quotes.delete(exec)
      const current = initial && await retryQuote(ctx, args.taskId, exec)
      if (!current || !sameQuote(initial, current) || !await refreshBudget(exec, current.estimate)) throw approvalChanged()
      exec.signal.throwIfAborted()
      const task = failedTask(ctx, args.taskId, exec)
      const validated = ctx.generation.validate(task.draft)
      if (!exec.agent || task.statusVersion !== initial.statusVersion || task.source !== initial.source ||
        inputDigest(task.draft, validated, task.source) !== initial.digest) throw approvalChanged()
      const estimate = taskQuote(initial.estimate, current.estimate)
      try {
        const updated = ctx.genTasks.retry(task.id, { approval: {
          initiator: { author: 'agent', sessionId: exec.agent.session.id, callId: exec.callId },
          estimate, digest: taskApprovalDigest(task.draft, validated, estimate, task.source, task.selectedServiceId),
        } })
        exec.concludeTurn()
        return { taskId: updated.id, status: updated.status, statusVersion: updated.statusVersion }
      } catch (cause) {
        throw new HarnessError('重试结果未确认，请用 check_task 核实，勿重复提交。',
          cause instanceof GenTaskError ? cause.code : 'HUA_TASK_SUBMISSION_UNKNOWN', { cause })
      }
    },
  }))
}
