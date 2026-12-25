/** 当前会话画布的流程审批、后台运行和状态查询。 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import { FlowError, type FlowRunId } from '@hua/flows'
import { isUuidV7 } from '@hua/ids'
import { start } from './job.ts'
import { binding, quote, quoteSnapshot, quoteSpec, sameQuote, type Quote } from './quote.ts'

export const name = 'hua-tool-flows'
export const inject = ['huaTools', 'canvas', 'flows', 'connections', 'generation', 'jobs']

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
    if (!session) throw new ToolArgsError(['请在绑定画布的会话中调用。'])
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
    description: '仅在用户明确要求时运行当前画布的一个生成节点或整个流程组。生成节点需配置模型和提示词。按全部生成节点汇总费用，经预算和审批策略放行后在后台运行。每次新调用可能收费，返回 runId 供 flow_status 查询，勿自动重试。',
    parameters: {
      nodeId: { type: 'string', description: '生图或视频节点 ID，与 groupId 二选一。' },
      groupId: { type: 'string', description: 'flow_group 的 ID，与 nodeId 二选一。' },
    },
    hua: {
      sideEffect: 'spend', kind: 'job', requires: ['canvas', 'canvas-node'], produces: ['flow-run'],
      async estimate(args, exec) {
        const previous = quotes.get(exec)
        const calls = previous?.calls ?? await callsFor(exec)
        if (calls.has(exec.callId)) throw new ToolArgsError(['此调用已请求运行，请用 flow_status 核实，不要重复提交。'])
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
          target: current.id, model: [...new Set(current.items.map(item => item.model))].join('、'),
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
      render: (_, value) => huaToolText(`流程 ${value.runId} [${value.status}]，共 ${value.nodeCount} 个生成节点。用 flow_status 查询。`),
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
      const { sessionId, canvasId, seq } = approved
      // 云端询价期间画布可能被编辑或改绑，另一次重入也可能已提交。
      if (!sameQuote(approved, current) || calls.has(exec.callId) || ctx.canvas.canvasForSession(sessionId) !== canvasId
        || ctx.canvas.read(canvasId).seq !== seq) throw denied()
      exec.signal.throwIfAborted()
      calls.add(exec.callId)
      const { run, jobId } = start(ctx, approved, exec)
      exec.concludeTurn()
      const { amount, currency } = approved.estimate
      return {
        runId: run.id, jobId, canvasId: run.canvasId, ...run.target, status: run.status,
        nodeCount: approved.items.length, estimate: { amount, currency },
      }
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'flow_status',
    description: '查询当前画布已提交的流程。传入 flow_run 返回的 runId，取得汇总和逐节点状态、任务 ID、过期标记及错误码。只读免费，状态未知时请用户核实，勿重新提交。',
    parameters: { runId: requiredString },
    hua: { sideEffect: 'read', kind: 'instant', requires: ['canvas', 'flow-run'] },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ...summary, nodeId: { type: 'string' }, groupId: { type: 'string' },
          nodes: { type: 'array', required: true, items: {
            type: 'object', additionalProperties: false, properties: {
              nodeId: requiredString, status: requiredString, stale: { type: 'boolean' },
              genTaskId: { type: 'string' }, errorCode: { type: 'string' },
            },
          } },
        },
      },
      render: (_, value) => huaToolText(JSON.stringify(value)),
    },
    execute({ runId }, exec) {
      if (!isUuidV7(runId)) throw new ToolArgsError(['请传入 flow_run 返回的 runId。'])
      try {
        const { canvasId } = binding(ctx, exec)
        const view = ctx.flows.status(brandString<FlowRunId>(runId))
        if (view.canvasId !== canvasId) throw new FlowError('HUA_FLOW_RUN_NOT_FOUND')
        const nodes = view.nodes.map(({ nodeId, status, stale, genTaskId, errorCode }) => ({
          nodeId, status, ...(stale !== undefined && { stale }), ...(genTaskId && { genTaskId }), ...(errorCode && { errorCode }),
        }))
        return Promise.resolve({ runId, ...view.target, status: view.status, nodeCount: nodes.length, nodes })
      } catch (error) {
        if (error instanceof ToolArgsError) throw error
        if (error instanceof FlowError && error.code === 'HUA_FLOW_RUN_NOT_FOUND') {
          throw new HarnessError('当前画布未找到该流程，请核对 runId。', error.code)
        }
        throw new HarnessError('无法读取运行状态，请在画布核实，勿重新提交。', 'HUA_FLOW_STORAGE_FAILED')
      }
    },
  }))
}
