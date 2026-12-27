/** 只恢复原产物，不启动新的生成或计费尝试。 */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import type {} from '@hua/canvas-yjs'
import type { FlowRunId } from '@hua/flows'
import { GenTaskError, type GenTask } from '@hua/gen-tasks'
import { accessibleTask } from './tasks.ts'

const text = { type: 'string', required: true } as const
const parameters = {
  taskId: text,
  runId: { type: 'string', description: '可传入原流程 ID，节点已有新运行时停止。' },
} as const
const output = {
  schema: {
    type: 'object', additionalProperties: false, properties: {
      taskId: text, status: text, runId: { type: 'string' }, nodeId: text,
    },
  },
  render: (_args: object, value: object) => huaToolText(JSON.stringify(value)),
} as const

function target(ctx: Context, args: { taskId: string; runId?: string }, exec: ToolExecution) {
  const task = accessibleTask(ctx, args.taskId, exec)
  if (!task) throw new HarnessError('找不到可访问的生成任务。', 'HUA_TASK_NOT_FOUND')
  const { canvasId, nodeId } = task.origin
  const state = ctx.flows.nodeState(canvasId, nodeId)
  if (args.runId !== undefined && (state?.runId !== args.runId || state.genTaskId !== task.id)) {
    throw new ToolArgsError(['原运行与当前节点不符，请重新查询任务。'])
  }
  exec.signal.throwIfAborted()
  return { task, nodeId, state: state?.genTaskId === task.id ? state : undefined }
}

function saveOutput(ctx: Context, task: GenTask, runId: FlowRunId) {
  const { canvasId, nodeId } = task.origin
  const node = ctx.canvas.read(canvasId).nodes.find(item => item.id === nodeId)
  if (!node || !('mediaView' in node.data)) throw new ToolArgsError(['原节点不存在或无法保存媒体。'])
  const { mediaView } = node.data
  if (mediaView.versions.some(item => item.taskId === task.id)) return
  const mediaIds = task.resources.filter(item => item.role === 'output')
    .toSorted((a, b) => a.ordinal - b.ordinal).map(item => item.mediaId)
  if (!mediaIds.length) throw new HarnessError('任务没有可写回的产物。', 'HUA_FLOW_NO_OUTPUT')
  const versions = [...mediaView.versions, { taskId: task.id, mediaIds }]
  try {
    ctx.canvasYjs.transact(canvasId, { author: 'plan', planRunId: runId }, [{
      kind: 'write_node', node: { ...node, data: { ...node.data, mediaView: { ...mediaView, versions } } },
    }])
  } catch (cause) {
    throw new HarnessError('原产物写回未确认，请核对画布，勿重新生成。', 'HUA_FLOW_STORAGE_FAILED', { cause })
  }
}

export function registerRecovery(ctx: Context): void {
  ctx.huaTools.register(defineHuaTool({
    name: 'retry_download',
    description: '仅恢复下载失败的生成产物，沿用原任务，不重新生成或扣费。可用 check_task 查询后续状态。',
    parameters, output,
    hua: { sideEffect: 'draft', kind: 'instant' },
    execute(args, exec) {
      const { task, nodeId, state } = target(ctx, args, exec)
      if (task.errorCode === 'HUA_TASK_RESULT_EXPIRED' || task.cloudDisplay?.phase === 'expired') {
        throw new HarnessError('产物已过期，无法恢复下载。', 'HUA_TASK_RESULT_EXPIRED')
      }
      if (task.status !== 'failed' || task.errorCode !== 'HUA_TASK_DOWNLOAD_FAILED' || task.reconciling) {
        throw new ToolArgsError(['仅能恢复已确认下载失败的产物。结果未知时请先核实。'])
      }
      try {
        const updated = ctx.genTasks.retry(task.id, { downloadOnly: true })
        return Promise.resolve({ taskId: updated.id, status: updated.status, nodeId, ...(state && { runId: state.runId }) })
      } catch (cause) {
        throw new HarnessError('无法确认下载是否已恢复，请核对任务，勿重新生成。',
          cause instanceof GenTaskError ? cause.code : 'HUA_TASK_STATE_CONFLICT', { cause })
      }
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'retry_save',
    description: '把已成功生成但未写回的原产物保存到原节点，按任务 ID 去重，不重新生成或扣费。',
    parameters, output,
    hua: { sideEffect: 'draft', kind: 'instant' },
    execute(args, exec) {
      const { task, nodeId, state } = target(ctx, args, exec)
      if (task.status !== 'succeeded' || state?.status !== 'failed' ||
        (state.errorCode !== 'HUA_FLOW_STORAGE_FAILED' && state.errorCode !== 'HUA_FLOW_TASK_FAILED')) {
        throw new ToolArgsError(['仅可写回当前节点最近一次运行中已成功生成的产物。'])
      }
      saveOutput(ctx, task, state.runId)
      return Promise.resolve({ taskId: task.id, status: task.status, nodeId, runId: state.runId })
    },
  }))
}
