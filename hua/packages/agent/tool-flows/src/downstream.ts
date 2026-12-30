/** 和画布一样以起点的运行 ID 标识下游调用，后继只在前驱成功后交给 Flows。 */
import type { Context } from '@deepseek-ai/cordis'
import { FlowError, type FlowRun, type FlowRunId, type FlowRunView, type NodeRunState } from '@hua/flows'
import { GenerationError } from '@hua/generation'
import type { NodeId } from '@hua/ids'
import type { Quote } from './quote.ts'

// Flows 在提交生成任务前拒绝的目标、输入和审批错误。任务创建或回执读取失败时无法确认是否已提交。
const submissionRejections = new Set<FlowError['code']>([
  'HUA_FLOW_TARGET_INVALID', 'HUA_FLOW_NO_OUTPUT', 'HUA_FLOW_INPUT_UNSUPPORTED',
  'HUA_FLOW_INPUT_LIMIT', 'HUA_FLOW_INPUT_CHANGED',
])

function rejectionCode(error: unknown): FlowError['code'] | undefined {
  // 获批时可用的计费来源在创建运行前已失效，不能沿用原审批。
  if (error instanceof GenerationError && error.code === 'HUA_GEN_CONNECTION_MISSING') return 'HUA_FLOW_INPUT_CHANGED'
  if (error instanceof FlowError && submissionRejections.has(error.code)) return error.code
  return undefined
}

/** 当前会话的下游调用。结束后只保留查询回执。 */
export interface DownstreamRun {
  view: FlowRunView
  cancel?: () => Promise<void>
}

/**
 * @param ctx - 当前助手的 Host 服务。
 * @param first - 起点的运行状态。
 * @param quote - 已获批准的节点和费用。
 * @param submit - 提交一个已获批的节点。
 * @param update - 向会话 Job 报告整体状态。
 * @returns 下游进度与监听器的释放函数。
 */
export function followDownstream(
  ctx: Context, first: FlowRunView, quote: Quote, submit: (nodeId: NodeId, predecessorRuns: readonly FlowRunId[]) => FlowRun,
  update: (view: FlowRunView) => void,
) {
  const states = new Map<NodeId, NodeRunState>(first.nodes.map(node => [node.nodeId, node]))
  const own = new Set<string>([first.id])
  for (const item of quote.items.slice(1)) {
    states.set(item.id, {
      nodeId: item.id, runId: first.id, status: 'queued', createdAt: first.createdAt, updatedAt: first.updatedAt,
    })
  }
  const record: DownstreamRun = { view: first, cancel }
  let cancelled = false
  let cursor = quote.seq
  function publish() {
    const nodes = [...states.values()]
    const has = (status: NodeRunState['status']) => nodes.some(node => node.status === status)
    const status = has('running') || has('queued') ? 'running' : has('unknown') ? 'unknown'
      : has('failed') ? 'failed' : cancelled || has('cancelled') ? 'cancelled' : 'succeeded'
    record.view = { ...first, nodes, status, updatedAt: Date.now() }
    update(record.view)
  }

  function stopDispatch() {
    if (cancelled) return
    cancelled = true
    advance()
  }

  async function cancel() {
    stopDispatch()
    await Promise.all([...states.values()].filter(node => node.status === 'running').map(node => ctx.flows.cancel(node.runId)))
  }

  function state(id: NodeId) {
    const node = states.get(id)
    if (!node) throw new FlowError('HUA_FLOW_TARGET_INVALID')
    return node
  }

  function advance() {
    for (const item of quote.items) {
      const node = state(item.id)
      if (node.status !== 'queued') continue
      const inputs = item.inputs.map(id => state(id).status)
      if (cancelled) {
        states.set(item.id, { ...node, status: 'cancelled' })
      } else if (inputs.some(status => status !== 'running' && status !== 'queued' && status !== 'succeeded')) {
        states.set(item.id, { ...node, status: 'skipped', errorCode: 'HUA_FLOW_UPSTREAM_FAILED' })
      } else if (inputs.every(status => status === 'succeeded')) {
        let child: FlowRun | undefined
        try {
          // 只允许本次运行写回上游输出。外部编辑、选版和来源切换均不能沿用原审批。
          const changes = ctx.canvas.describeChanges(first.canvasId, cursor)
          if (changes.some(({ origin }) => origin.author !== 'plan' || !own.has(origin.planRunId))) {
            states.set(item.id, { ...node, status: 'failed', errorCode: 'HUA_FLOW_INPUT_CHANGED' })
            continue
          }
          cursor = changes.at(-1)?.seq ?? cursor
          child = submit(item.id, item.inputs.map(id => state(id).runId))
          own.add(child.id)
          const [member] = ctx.flows.status(child.id).nodes
          if (!member) throw new FlowError('HUA_FLOW_RUN_NOT_FOUND')
          states.set(item.id, member)
        } catch (error) {
          const errorCode = child ? undefined : rejectionCode(error)
          if (errorCode) {
            states.set(item.id, { ...node, status: 'failed', errorCode })
            continue
          }
          ctx.logger('hua-tool-flows').warn('下游节点提交未确认', { nodeId: item.id, cause: error })
          states.set(item.id, { ...node, status: 'unknown', errorCode: 'HUA_FLOW_TASK_FAILED' })
        }
      }
    }
    publish()
  }

  // 已提交的节点由 Flows 和生成任务接管预留。未启动的成员在等待期间仍占用会话预算。
  const releaseBudget = ctx.huaUsage.registerReservations((_, sessionId) => sessionId !== quote.sessionId ? []
    : quote.items.filter(item => states.get(item.id)?.status === 'queued').map(({ estimate }) => ({
      tool: 'run_downstream', amount: estimate.amount, currency: estimate.currency,
    })))
  const stopCancellation = ctx.on('hua/canvas/run-cancel-requested', ({ id }, related) => {
    if (!own.has(id)) return
    for (const node of states.values()) {
      if (node.status === 'running') related.add(node.runId)
    }
    stopDispatch()
  })
  const stop = ctx.on('hua/canvas/run-state', view => {
    if (!own.has(view.id) || (cancelled && view.status === 'running')) return
    const [node] = view.nodes
    if (!node || states.get(node.nodeId)?.status !== 'running') return
    states.set(node.nodeId, node)
    advance()
  })
  return {
    record, advance,
    stop: () => {
      stop()
      stopCancellation()
      releaseBudget()
      delete record.cancel
    },
  }
}
