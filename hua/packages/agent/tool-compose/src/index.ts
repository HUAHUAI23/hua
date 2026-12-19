/** 注册本地成片合成、状态查询与取消工具。 */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import { ComposeTaskIdSchema, type ComposeView } from '@hua/compose'
import { ComposePlannerError } from '@hua/compose-planner'
import { LocalTaskError, type LocalTask } from '@hua/gen-tasks'
import { ProjectIdSchema, ShotIdSchema } from '@hua/contracts'

export const name = 'hua-tool-compose'
export const inject = ['huaTools', 'canvas', 'composePlanner', 'compose', 'localTasks']

const requiredString = { type: 'string', minLength: 1 } as const
const terminal = (status: LocalTask['status']) => status === 'succeeded' || status === 'failed' || status === 'cancelled'

function taskForSession(ctx: Context, rawId: string, exec: ToolExecution): LocalTask {
  const parsed = ComposeTaskIdSchema.safeParse(rawId)
  if (!parsed.success) throw new ToolArgsError(['请传入合成任务 ID。'])
  const session = exec.agent?.session
  if (!session) throw new ToolArgsError(['请在 Agent 会话中调用。'])
  const canvasId = ctx.canvas.canvasForSession(session.id)
  const canvas = canvasId ? ctx.canvas.get(canvasId) : undefined
  const projectId = canvas?.projectId
  if (!projectId) throw new HarnessError('当前会话没有可访问的成片项目。', 'HUA_COMPOSE_NOT_FOUND')
  const task = ctx.localTasks.get(projectId, parsed.data)
  if (task.initiator.author !== 'agent' || task.initiator.sessionId !== session.id) {
    throw new HarnessError('找不到当前会话发起的合成任务。', 'HUA_COMPOSE_NOT_FOUND')
  }
  return task
}

function outputSummary(task: ComposeView): string {
  switch (task.status) {
    case 'succeeded': return `合成完成，媒体 ${task.outputMediaId ?? '已导入'}。`
    case 'failed': return `合成失败（${task.error?.code ?? 'HUA_COMPOSE_RENDER_FAILED'}），请按阶段和条目位置修正后重新提交。`
    case 'cancelled': return '合成已取消。'
    case 'queued': return '合成任务已排队。'
    case 'running': return '合成正在本地运行。'
    default: return '合成状态待确认，请用 compose_status 查询。'
  }
}

function taskSummary(task: LocalTask) {
  const progress = task.progress
  const status = task.status
  return {
    taskId: task.taskId,
    status,
    stage: progress.stage,
    completed: progress.completed,
    total: progress.total,
    ...(status === 'succeeded' ? { outputMediaId: task.outputMediaId } : {}),
    ...(status === 'failed' ? { error: task.error } : {}),
  }
}

function composePresentation(task: ComposeView, jobId: JobId, summary: string) {
  return {
    schema: 'hua.compose.final-cut.v1', version: 1,
    taskId: task.taskId, jobId, status: task.status, statusVersion: task.statusVersion,
    durationMs: task.durationMs, progress: task.progress,
    ...(task.outputMediaId ? { outputMediaId: task.outputMediaId } : {}),
    ...(task.error ? { error: task.error } : {}), summary,
  }
}

/**
 * 在当前会话的项目中注册成片合成工具。
 * @param ctx - 提供项目画布、合成规划、本地任务和任务服务的 Host 上下文。
 */
export function apply(ctx: Context): void {
  const cards = new WeakMap<object, ReturnType<typeof composePresentation>>()
  ctx.huaTools.register(defineHuaTool({
    name: 'compose_final_cut',
    description: '仅在用户明确要求合成成片时调用。按当前项目分镜和已选镜头版本校验并固定 EDL，然后提交本地免费合成任务。不会导出或覆盖外部文件。',
    parameters: {
      shotIds: { type: 'array', items: requiredString, description: '可选镜头 ID 顺序，省略时采用分镜顺序。' },
      requireConfirmedSeams: { type: 'boolean', description: '是否要求接续镜头的尾帧对齐已确认。' },
    },
    hua: { sideEffect: 'draft', kind: 'job', requires: ['compose-planner', 'compose'], produces: ['compose-task', 'video'] },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        taskId: requiredString, jobId: requiredString, status: requiredString, durationMs: { type: 'integer' }, summary: requiredString,
      } },
      render: (_, value) => huaToolText(`${value.taskId} [${value.status}] ${value.summary}`),
      presentationMeta(args) { return cards.get(args) ?? null },
    },
    async execute(args, exec) {
      if (Object.keys(args).some(key => key !== 'shotIds' && key !== 'requireConfirmedSeams')) {
        throw new ToolArgsError(['仅支持镜头顺序和接缝确认选项，不支持导出路径。'])
      }
      const session = exec.agent?.session
      if (!session) throw new ToolArgsError(['请在绑定项目画布的 Agent 会话中调用。'])
      const canvasId = ctx.canvas.canvasForSession(session.id)
      const canvas = canvasId ? ctx.canvas.get(canvasId) : undefined
      const projectId = ProjectIdSchema.safeParse(canvas?.projectId)
      if (!projectId.success) throw new HarnessError('请先打开项目画布，再提交成片合成。', 'HUA_COMPOSE_NOT_FOUND')
      const shotIds = args.shotIds?.map(id => {
        const parsed = ShotIdSchema.safeParse(id)
        if (!parsed.success) throw new ToolArgsError(['镜头 ID 无效，请从当前分镜重新选择。'])
        return parsed.data
      })
      const plan = ctx.composePlanner.plan({
        scope: { kind: 'project', id: projectId.data },
        ...(canvasId ? { canvasId } : {}),
        ...(shotIds ? { shotIds } : {}),
        ...(args.requireConfirmedSeams === undefined ? {} : { requireConfirmedSeams: args.requireConfirmedSeams }),
      })
      exec.signal.throwIfAborted()
      let task: ComposeView
      try {
        task = await ctx.compose.create(projectId.data, plan.edl, {
          author: 'agent', sessionId: session.id, callId: exec.callId,
        }, `${session.id}:${exec.callId}`)
      } catch (error) {
        if (error instanceof ComposePlannerError) throw error
        throw error
      }

      let jobId: JobId
      try {
        jobId = ctx.localTasks.attachJob(projectId.data, task.taskId, session.id)
      } catch (error) {
        const code = error instanceof LocalTaskError ? error.code : 'HUA_TASK_OWNER_MISMATCH'
        throw new HarnessError(`合成任务 ${task.taskId} 已创建，但未关联后台作业。请用 compose_status 查询，切勿重新提交。`, code)
      }
      const summary = outputSummary(task)
      cards.set(args, composePresentation(task, jobId, summary))
      exec.concludeTurn()
      return { taskId: task.taskId, jobId, status: task.status, durationMs: task.durationMs, summary }
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'compose_status',
    description: '查询当前 Agent 会话发起的本地成片任务阶段、进度和结果媒体 ID。只读免费。',
    parameters: { taskId: requiredString },
    hua: { sideEffect: 'read', kind: 'instant', requires: ['compose-task'] },
    output: { schema: { type: 'object', additionalProperties: false, properties: {
      taskId: requiredString, status: requiredString, stage: requiredString,
      completed: { type: 'integer' }, total: { type: 'integer' }, outputMediaId: { type: 'string' },
      error: { type: 'object', additionalProperties: false, properties: {
        code: requiredString, stage: requiredString, itemIndex: { type: 'integer' },
      } },
    } }, render: (_, value) => huaToolText(`${value.taskId} [${value.status}] ${value.stage} ${value.completed}/${value.total}`) },
    execute(args, exec) {
      if (typeof args.taskId !== 'string') throw new ToolArgsError(['请传入合成任务 ID。'])
      return Promise.resolve(taskSummary(taskForSession(ctx, args.taskId, exec)))
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'compose_cancel',
    description: '请求取消当前 Agent 会话发起且仍可取消的本地成片任务。已结束任务保持原状态。',
    parameters: { taskId: requiredString },
    hua: { sideEffect: 'draft', kind: 'instant', requires: ['compose-task'] },
    output: { schema: { type: 'object', additionalProperties: false, properties: { taskId: requiredString, status: requiredString, summary: requiredString } },
      render: (_, value) => huaToolText(`${value.taskId} [${value.status}] ${value.summary}`) },
    async execute(args, exec) {
      if (typeof args.taskId !== 'string') throw new ToolArgsError(['请传入合成任务 ID。'])
      const task = taskForSession(ctx, args.taskId, exec)
      if (terminal(task.status)) return { taskId: task.taskId, status: task.status, summary: '任务已结束，状态保持不变。' }
      const cancelled = await ctx.localTasks.cancel(task.projectId, task.taskId)
      return { taskId: cancelled.taskId, status: cancelled.status, summary: cancelled.status === 'cancelled' ? '已请求取消合成。' : '任务仍在运行，请稍后查询状态。' }
    },
  }))
}
