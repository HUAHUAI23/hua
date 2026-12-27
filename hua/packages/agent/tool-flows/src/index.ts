/** 当前会话画布的流程审批、后台运行和状态查询。 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { budgetedGeneration, defineHuaTool, huaToolText, refreshBudget } from '@hua/agent-kit'
import type {} from '@hua/usage'
import { FlowError, type FlowRunId } from '@hua/flows'
import { isUuidV7 } from '@hua/ids'
import { start } from './job.ts'
import { quote, quoteSnapshot, quoteSpec, sameQuote, type Quote } from './quote.ts'

export const name = 'hua-tool-flows'
export const inject = ['huaTools', 'canvasSelection', 'canvas', 'flows', 'connections', 'generation', 'jobs']

const requiredString = { type: 'string', required: true } as const
const summary = {
  runId: requiredString, status: requiredString, nodeCount: { type: 'integer', required: true },
} as const

function denied() {
  return new HarnessError('无法确认审批或流程输入、账号、计价条件已变化或费用上涨，请重新估价并申请审批。', 'HUA_SPEND_NOT_APPROVED')
}

/**
 * 注册同一画布范围内的流程工具，由 agent-kit 在执行前调用花费策略。
 * @param ctx - 当前 Agent 的 Host 上下文。
 */
export function apply(ctx: Context): void {
  // Flows 每次 run 都创建新的计费任务。会话恢复时也要识别已登记的调用。
  const submitted = new WeakMap<NonNullable<ToolExecution['agent']>['session'], Promise<Set<string>>>()
  async function callsFor(exec: ToolExecution) {
    const session = exec.agent?.session
    if (!session) throw new ToolArgsError(['请在对话中调用。'])
    let calls = submitted.get(session)
    if (!calls) {
      calls = session.readEvents(session.inheritedEventCount).then(events => new Set<string>(
        events.flatMap(event => event.type === 'job/registered' && event.data.kind === 'hua-flow'
          && event.data.owner === session.id && event.data.toolCall ? [event.data.toolCall.callId] : []),
      ))
      submitted.set(session, calls)
    }
    return calls
  }

  const quotes = new WeakMap<ToolExecution, { initial: Quote; latest: Quote; calls: Set<string> }>()
  ctx.huaTools.register(defineHuaTool({
    name: 'flow_run',
    description: '仅在用户明确要求时运行当前画布的一个生成节点或整个流程组。生成节点需配置模型和提示词。按全部生成节点汇总费用，经预算和审批策略放行后在后台运行。每次新调用可能收费，返回 runId 供 check_task 查询，勿自动重试。',
    parameters: {
      nodeId: { type: 'string', description: '生图或视频节点 ID，与 groupId 二选一。' },
      groupId: { type: 'string', description: 'flow_group 的 ID，与 nodeId 二选一。' },
    },
    hua: {
      sideEffect: 'spend', kind: 'job', requires: ['canvas', 'canvas-node'], produces: ['flow-run'],
      async estimate(args, exec) {
        const previous = quotes.get(exec)
        const calls = previous?.calls ?? await callsFor(exec)
        if (calls.has(exec.callId)) throw new ToolArgsError(['此调用已请求运行，请用 check_task 核实，不要重复提交。'])
        const latest = structuredClone(await quote(ctx, args, exec))
        if (previous && !sameQuote(previous.initial, latest)) throw denied()
        quotes.set(exec, { initial: previous?.initial ?? latest, latest, calls })
        return latest.estimate
      },
      approvalDetails(_, exec) {
        const current = quotes.get(exec)?.latest
        if (!current) throw denied()
        const spec = quoteSpec(current)
        return Promise.resolve({
          canvasId: current.canvasId, target: current.id, model: [...new Set(current.items.map(item => item.model))].join('、'),
          quotaSource: current.source, snapshot: quoteSnapshot(current), ...(spec && { spec }),
        })
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ...summary, jobId: requiredString, canvasId: requiredString, nodeId: { type: 'string' }, groupId: { type: 'string' },
          estimate: { type: 'object', required: true, additionalProperties: false,
            properties: { amount: { type: 'number', required: true }, currency: requiredString } },
        },
      },
      render: (_, value) => huaToolText(`流程 ${value.runId} [${value.status}]，共 ${value.nodeCount} 个生成节点。用 check_task 查询。`),
      presentationMeta: (_, value) => ({ schema: 'hua.flow.run.v1', version: 1, ...value }),
    },
    async execute(args, exec) {
      const saved = quotes.get(exec)
      quotes.delete(exec)
      if (!saved || saved.calls.has(exec.callId)) throw denied()
      const { initial: approved, calls } = saved
      let current: Quote
      try {
        current = await quote(ctx, args, exec)
      } catch (error) {
        if (error instanceof ToolArgsError) throw error
        throw denied()
      }
      const { canvasId, seq } = approved
      // 云端询价期间目标画布可能被编辑，另一次重入也可能已提交。
      if (!sameQuote(approved, current) || !await refreshBudget(exec, current.estimate)
        || calls.has(exec.callId)
        || ctx.canvas.read(canvasId).seq !== seq) throw denied()
      exec.signal.throwIfAborted()
      calls.add(exec.callId)
      const dispatch = budgetedGeneration(exec) ? current : approved
      const { run, jobId } = start(ctx, dispatch, exec)
      exec.concludeTurn()
      const { amount, currency } = dispatch.estimate
      return {
        runId: run.id, jobId, canvasId: run.canvasId, ...run.target, status: run.status,
        nodeCount: approved.items.length, estimate: { amount, currency },
      }
    },
  }))

  ctx.huaTools.registerTask('flow', async (id, exec, cancel) => {
    if (!isUuidV7(id) || !exec.agent) return
    const canvasId = ctx.canvasSelection.current(ctx.canvas, exec.agent.session)
    const runId = brandString<FlowRunId>(id)
    try {
      let view = ctx.flows.status(runId)
      const own = view.origin.author === 'agent' && view.origin.sessionId === exec.agent.session.id
      if (!own && view.canvasId !== canvasId) {
        if (!canvasId) return
        const { projectId } = ctx.canvas.get(canvasId)
        if (!projectId || !ctx.canvas.list({ projectId }).some(item => item.id === view.canvasId && item.projectId === projectId)) return
      }
      if (cancel) {
        if (view.origin.author !== 'person' && !(view.origin.author === 'agent' && view.origin.sessionId === exec.agent.session.id)) return
        await ctx.flows.cancel(runId)
        view = ctx.flows.status(runId)
      }
      const nodes = view.nodes.map(({ nodeId, status, stale, genTaskId, errorCode }) => ({
        nodeId, status, ...(stale !== undefined && { stale }), ...(genTaskId && { genTaskId }), ...(errorCode && { errorCode }),
      }))
      const tasks = view.nodes.flatMap(node => node.genTaskId ? [node.genTaskId] : [])
      const charge = ctx.get('huaUsage')?.generationCharges(exec.agent.session.id, tasks)
      const completed = nodes.filter(node => !['queued', 'running', 'unknown'].includes(node.status)).length
      const errorCode = nodes.find(node => node.status === 'failed' && node.errorCode)?.errorCode
        ?? nodes.find(node => node.errorCode)?.errorCode
      return {
        taskId: runId, kind: 'flow', status: view.status, ...view.target, nodes,
        progress: { completed, total: nodes.length },
        cost: { ...charge, unknownSpend: charge?.unknownSpend ?? true, reference: true },
        resultIds: nodes.flatMap(node => node.status === 'succeeded' && node.genTaskId ? [node.genTaskId] : []),
        ...(errorCode && { errorCode }),
      }
    } catch (error) {
      if (error instanceof FlowError && error.code === 'HUA_FLOW_RUN_NOT_FOUND') return
      throw new HarnessError('无法确认流程状态，请在画布核实费用与进度，勿重新提交。', error instanceof FlowError ? error.code : 'HUA_FLOW_STORAGE_FAILED')
    }
  })
}
