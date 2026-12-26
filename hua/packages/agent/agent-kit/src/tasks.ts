/** 后台任务按调用 Agent 的作用域分发，查询与取消共用一份公开回执。 */
import { ToolArgsError, type InferValue, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from './index.ts'

const text = { type: 'string', required: true } as const
const number = { type: 'number', required: true } as const
const schema = {
  type: 'object', additionalProperties: true, properties: {
    taskId: text, kind: text, status: text,
    progress: { type: 'object', required: true, additionalProperties: false, properties: {
      completed: number, total: number, stage: { type: 'string' },
    } },
    cost: { type: 'object', required: true, additionalProperties: false, properties: {
      amount: { type: 'number' }, currency: { type: 'string' }, reference: { type: 'boolean' }, unknownSpend: { type: 'boolean', required: true },
    } },
    resultIds: { type: 'array', required: true, items: { type: 'string' } },
    errorCode: { type: 'string' },
  },
} as const

/** amount 只计已入账费用，reference 标识参考费用，未结算或缺少记录时标记 unknownSpend。附加字段须可向模型公开。 */
export type TaskReport = InferValue<typeof schema>

/** 仅在找不到有权访问的任务时返回 undefined。取消前须由模块验证访问权，取消失败须抛出。 */
export type TaskHandler = (
  taskId: string, exec: ToolExecution, cancel: boolean,
) => TaskReport | undefined | Promise<TaskReport | undefined>

class TaskLookupError extends ToolArgsError {
  override readonly code = 'HUA_TASK_NOT_FOUND'
  constructor() {
    super(['当前会话未找到可访问的后台任务，请核对任务 ID，勿重新提交。'])
  }
}

async function submittedId(exec: ToolExecution, jobId: string) {
  const session = exec.agent?.session
  if (!session) return
  const events = await session.readEvents(session.inheritedEventCount)
  for (const event of events) {
    if (event.type !== 'tool/result' || event.data.message.isError) continue
    const { meta } = event.data
    if (!meta || typeof meta !== 'object' || Array.isArray(meta) || meta.jobId !== jobId) continue
    const id = meta.taskId ?? meta.runId
    if (typeof meta.schema === 'string' && meta.schema.startsWith('hua.') && typeof id === 'string') return id
  }
}

function render(_: object, report: TaskReport) {
  const { taskId, status, cost, ...details } = report
  const paid = cost.amount === undefined ? '金额待核实' : `${cost.amount} ${cost.currency ?? ''}`.trim()
  const label = cost.reference ? '已入账参考费用' : '已发生费用'
  const warning = status === 'unknown' ? '任务状态未知，请在任务界面核实，勿重新提交。'
    : cost.unknownSpend ? '费用尚未完全确认，请核实，勿重新提交。' : ''
  return huaToolText(`${taskId} [${status}] ${label}：${paid}。${warning}${JSON.stringify(details)}`)
}

/**
 * @param handlers - 每次调用时读取当前作用域可用的模块。
 * @returns 仅在有任务模块时提供的两个入口。
 */
export function taskTools(handlers: (exec: ToolExecution) => Iterable<TaskHandler>) {
  const tools = [
    {
      name: 'check_task',
      description: '查看后台任务的状态、进度、已发生费用、结果 ID 和失败原因。只读免费，未知状态勿重新提交。',
      hua: { sideEffect: 'read', kind: 'instant' },
    },
    {
      name: 'cancel_task',
      description: '用户要求停止后台任务时请求取消，返回最新状态、进度、已发生费用、结果 ID 和失败原因。未知状态勿重新提交。',
      hua: { sideEffect: 'draft', kind: 'instant' },
    },
  ] as const
  return tools.map(tool => defineHuaTool({
    ...tool,
    parameters: { taskId: { ...text, description: '后台任务返回的 taskId、runId 或本会话的 jobId。' } },
    output: { schema, render, presentationMeta: (_, value) => ({ schema: 'hua.task.v1', ...value }) },
    async execute(args, exec) {
      if (!exec.agent || !args.taskId.trim() || Object.keys(args).length !== 1) throw new TaskLookupError()
      async function dispatch(id: string) {
        for (const handle of handlers(exec)) {
          exec.signal.throwIfAborted()
          const report = await handle(id, exec, tool.name === 'cancel_task')
          if (report) return report
        }
      }
      const direct = await dispatch(args.taskId)
      if (direct) return direct
      // jobId 只用于定位提交回执。再次经过相同的实时权限检查，不继承父会话的作业。
      const id = await submittedId(exec, args.taskId)
      const report = id && id !== args.taskId && await dispatch(id)
      if (!report) throw new TaskLookupError()
      return report
    },
  }))
}
