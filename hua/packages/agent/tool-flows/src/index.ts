/** 当前会话画布的流程审批、后台运行和状态查询。 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, type ToolExecution, type ToolRunContext, type InferValue } from '@deepseek-ai/dsh-tools'
import { budgetedGeneration, defineHuaTool, huaToolText, refreshBudget } from '@hua/agent-kit'
import type {} from '@hua/usage'
import { FlowError, type FlowRunId } from '@hua/flows'
import { isUuidV7 } from '@hua/ids'
import type { DownstreamRun } from './downstream.ts'
import { start } from './job.ts'
import { quote, quoteSnapshot, quoteSpec, sameQuote, type Quote } from './quote.ts'
import type { RunArgs } from './plan.ts'

export const name = 'hua-tool-flows'
export const inject = ['huaTools', 'canvasSelection', 'canvas', 'flows', 'connections', 'generation', 'jobs', 'huaUsage']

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

  const downstream = new Map<FlowRunId, DownstreamRun>()
  const quotes = new WeakMap<ToolExecution, { initial: Quote; latest: Quote; calls: Set<string> }>()
  const hua = {
    sideEffect: 'spend', kind: 'job', requires: ['canvas', 'canvas-node'], produces: ['flow-run'],
    async estimate(args: RunArgs, exec: ToolExecution) {
      const previous = quotes.get(exec)
      const calls = previous?.calls ?? await callsFor(exec)
      if (calls.has(exec.callId)) throw new ToolArgsError(['此调用已请求运行，请用 check_task 核实，不要重复提交。'])
      const latest = structuredClone(await quote(ctx, args, exec))
      if (previous && !sameQuote(previous.initial, latest)) throw denied()
      quotes.set(exec, { initial: previous?.initial ?? latest, latest, calls })
      return latest.estimate
    },
    approvalDetails(_: RunArgs, exec: ToolExecution) {
      const current = quotes.get(exec)?.latest
      if (!current) throw denied()
      const spec = quoteSpec(current)
      return Promise.resolve({
        canvasId: current.canvasId, target: current.id, targets: current.targets, model: [...new Set(current.items.map(item => item.model))].join('、'),
        quotaSource: current.source, snapshot: quoteSnapshot(current), ...(spec && { spec }),
      })
    },
  } as const
  const parameters = {
    nodeId: { type: 'string' }, groupId: { type: 'string', description: 'flow_group 或 node_group ID。' }, memberIds: { type: 'array', items: { type: 'string' } },
    userOverride: { type: 'boolean' },
  } as const
  ctx.huaTools.register(defineHuaTool({
    name: 'estimate_generation', description: '提交前核对节点或组的参数、数量和预计费用，不生成。',
    parameters: { ...parameters, downstream: { type: 'boolean' }, until: { type: 'string' } },
    hua: { sideEffect: 'read', kind: 'instant', requires: ['canvas'], produces: [] },
    output: { schema: { type: 'string' }, render: (_args, value) => huaToolText(value) },
    async execute(args, exec) {
      const { items, estimate, differences } = await quote(ctx, args, exec)
      const { amount, currency } = estimate
      return JSON.stringify({
        items: items.map(item => item.settings), count: items.reduce((n, item) => n + item.settings.count, 0),
        estimate: currency === 'UNPRICED' ? '费用未知' : { amount, currency }, differences,
      })
    },
  }))
  const schema = {
    type: 'object', additionalProperties: false,
    properties: {
      ...summary, differences: { type: 'string' }, jobId: requiredString, canvasId: requiredString, nodeId: { type: 'string' }, groupId: { type: 'string' },
      estimate: { type: 'object', required: true, additionalProperties: false,
        properties: { amount: { type: 'number', required: true }, currency: requiredString } },
    },
  } as const
  const output = {
    schema,
    render: (_: RunArgs, value: InferValue<typeof schema>) => huaToolText(`流程 ${value.runId} [${value.status}]，共 ${value.nodeCount} 个生成节点。用 check_task 查询。${value.differences ?? ''}`),
    presentationMeta: (_: RunArgs, value: InferValue<typeof schema>) => ({ schema: 'hua.flow.run.v1', version: 1, ...value }),
  }
  async function execute(args: RunArgs, exec: ToolRunContext) {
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
    const { run, jobId } = start(ctx, dispatch, exec, downstream)
    exec.concludeTurn()
    const { amount, currency } = dispatch.estimate
    return {
      runId: run.id, jobId, canvasId: run.canvasId, ...run.target, status: run.status,
      ...(approved.differences.length && { differences: approved.differences.join('，') }),
      nodeCount: approved.items.length, estimate: { amount, currency },
    }
  }
  ctx.huaTools.register(defineHuaTool({
    name: 'flow_run',
    description: '按用户要求运行 nodeId 或 groupId（普通组含嵌套生成节点），可用 memberIds 限定。汇总审批后返回 runId，可能收费，勿自动重试。',
    parameters,
    hua, output, execute,
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'run_downstream',
    description: '按用户要求运行下游（含起止节点），汇总审批后返回 runId，可能收费，勿自动重试。',
    parameters: { nodeId: requiredString, userOverride: { type: 'boolean' }, until: { type: 'string', description: '可达终点的节点 ID，省略则运行所有下游。' } },
    hua, output, execute,
  }))

  ctx.huaTools.registerTask('flow', async (id, exec, cancel) => {
    if (!isUuidV7(id) || !exec.agent) return
    const canvasId = ctx.canvasSelection.current(ctx.canvas, exec.agent.session)
    const runId = brandString<FlowRunId>(id)
    try {
      const chain = downstream.get(runId)
      let view = chain?.view ?? ctx.flows.status(runId)
      const own = view.origin.author === 'agent' && view.origin.sessionId === exec.agent.session.id
      if (!own && view.origin.author !== 'person') return
      if (!own && view.canvasId !== canvasId) {
        if (!canvasId) return
        const { projectId } = ctx.canvas.get(canvasId)
        if (!projectId || !ctx.canvas.list({ projectId }).some(item => item.id === view.canvasId && item.projectId === projectId)) return
      }
      if (cancel) {
        if (chain) await chain.cancel?.()
        else await ctx.flows.cancel(runId)
        view = chain?.view ?? ctx.flows.status(runId)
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
