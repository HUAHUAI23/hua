/** 注册本地成片合成、状态查询与取消工具。 */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import { ComposeError, ComposeTaskIdSchema, EditListSchema, type ComposeView, type EditList } from '@hua/compose'
import { ComposePlannerError } from '@hua/compose-planner'
import { ShotIdSchema } from '@hua/contracts'
import { LocalTaskError } from '@hua/gen-tasks'

export const name = 'hua-tool-compose'
export const inject = ['huaTools', 'canvas']

const requiredString = { type: 'string', required: true } as const
const integer = { type: 'integer', required: true } as const
const source = { mediaId: requiredString, inMs: integer, outMs: integer }
const edl = {
  type: 'object', additionalProperties: false,
  description: '可选 EDL v1，时间单位为毫秒。视频片段必须按目标镜头顺序使用当前选版，省略时由分镜生成。',
  properties: {
    version: { ...integer, const: 1 },
    clips: { type: 'array', required: true, items: {
      type: 'object', additionalProperties: false,
      properties: { ...source, audio: { ...requiredString, enum: ['keep', 'mute'] }, dissolveMs: integer },
    } },
    tracks: { type: 'array', required: true, items: {
      type: 'object', additionalProperties: false,
      properties: { ...source, atMs: integer, gain: { type: 'number', required: true } },
    } },
    captions: { type: 'array', required: true, items: {
      type: 'object', additionalProperties: false,
      properties: { startMs: integer, endMs: integer, text: requiredString },
    } },
    output: { type: 'object', required: true, additionalProperties: false, properties: {
      size: { ...requiredString, enum: ['1920x1080', '1080x1920'] },
      fps: { ...integer, const: 30 }, format: { ...requiredString, const: 'mp4' },
    } },
  },
} as const

const snapshot = {
  taskId: requiredString, status: requiredString, statusVersion: integer, durationMs: integer,
  stage: requiredString, completed: integer, total: integer, summary: requiredString,
  outputMediaId: { type: 'string' },
  error: { type: 'object', additionalProperties: false, properties: {
    code: requiredString, stage: requiredString, itemIndex: { type: 'integer' },
  } },
} as const

function binding(ctx: Context, exec: ToolExecution) {
  const session = exec.agent?.session
  if (!session) throw new ToolArgsError(['请在绑定项目画布的 Agent 会话中调用。'])
  const canvasId = ctx.canvas.canvasForSession(session.id)
  const projectId = canvasId && ctx.canvas.get(canvasId).projectId
  if (!canvasId || !projectId) throw new HarnessError('请先打开项目画布。', 'HUA_COMPOSE_NOT_FOUND')
  return { sessionId: session.id, canvasId, projectId }
}

function taskForSession(ctx: Context, args: { taskId: string }, exec: ToolExecution) {
  if (Object.keys(args).some(key => key !== 'taskId')) throw new ToolArgsError(['仅支持任务 ID。'])
  const parsed = ComposeTaskIdSchema.safeParse(args.taskId)
  if (!parsed.success) throw new ToolArgsError(['请传入合成任务 ID。'])
  const { projectId, sessionId } = binding(ctx, exec)
  try {
    const { initiator } = ctx.localTasks.get(projectId, parsed.data)
    if (initiator.author === 'agent' && initiator.sessionId === sessionId) {
      return { projectId, taskId: parsed.data }
    }
  } catch (error) {
    if (!(error instanceof LocalTaskError && error.code === 'HUA_TASK_NOT_FOUND')) throw error
  }
  throw new HarnessError('找不到当前会话发起的合成任务。', 'HUA_COMPOSE_NOT_FOUND')
}

function failure(code: string, stage: string, itemIndex?: number) {
  const location = itemIndex === undefined ? '' : `，条目 ${itemIndex}（从 0 开始）`
  const hint = code === 'HUA_COMPOSE_NO_SPACE' ? '请释放磁盘空间后重试。' : '请核对该阶段的素材、选版和裁剪范围。'
  return `合成失败（${code}），阶段 ${stage}${location}。${hint}`
}

function summary(task: ComposeView) {
  switch (task.status) {
    case 'succeeded': return `合成完成，可用 media_view 查看媒体 ${task.outputMediaId}。`
    case 'failed': return failure(task.error?.code ?? 'HUA_COMPOSE_RENDER_FAILED', task.error?.stage ?? task.progress.stage, task.error?.itemIndex)
    case 'cancelled': return '合成已取消。'
    case 'queued': return '合成任务已排队。'
    case 'running': return '合成正在本地运行。'
  }
}

function result(task: ComposeView) {
  const { taskId, status, statusVersion, durationMs, progress, outputMediaId, error } = task
  return {
    taskId, status, statusVersion, durationMs, ...progress, summary: summary(task),
    ...(outputMediaId ? { outputMediaId } : {}), ...(error ? { error: { ...error } } : {}),
  }
}

function presentation<T extends { stage: string; completed: number; total: number }>(schema: string, value: T) {
  const { stage, completed, total, ...fields } = value
  return { schema, version: 1, ...fields, progress: { stage, completed, total } }
}

/**
 * 在当前会话的项目中注册成片合成工具。
 * @param ctx - 提供项目画布、合成规划、本地任务和任务服务的 Host 上下文。
 */
export function apply(ctx: Context): void {
  ctx.inject(['composePlanner', 'compose', 'localTasks'], registerComposeTools)
}

function registerComposeTools(ctx: Context): void {
  ctx.huaTools.register(defineHuaTool({
    name: 'compose_final_cut',
    description: '仅在用户明确要求合成成片时调用。固定当前项目分镜的已选版本，提交本地免费任务。不能导出或覆盖外部文件。',
    parameters: {
      edl,
      shotIds: { type: 'array', items: { type: 'string' }, description: '可选镜头 ID 顺序，省略时采用分镜顺序。' },
      requireConfirmedSeams: { type: 'boolean', description: '是否要求接续镜头的尾帧对齐已确认。' },
    },
    hua: { sideEffect: 'draft', kind: 'job', requires: ['compose-planner', 'compose'], produces: ['compose-task', 'video'] },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        ...snapshot, jobId: requiredString, shotCount: integer, outputSize: requiredString,
      } },
      render: (_, v) => huaToolText(`${v.taskId} [${v.status}] job ${v.jobId}，预计 ${v.durationMs} ms。${v.summary}`),
      presentationMeta: (_, value) => presentation('hua.compose.final-cut.v1', value),
    },
    async execute(args, exec) {
      if (Object.keys(args).some(key => !['edl', 'shotIds', 'requireConfirmedSeams'].includes(key))) {
        throw new ToolArgsError(['仅支持 EDL、镜头顺序和接缝确认选项，不支持导出路径。'])
      }
      const { sessionId, canvasId, projectId } = binding(ctx, exec)
      const shotIds = args.shotIds?.map(id => {
        const parsed = ShotIdSchema.safeParse(id)
        if (!parsed.success) throw new ToolArgsError(['镜头 ID 无效，请从当前分镜重新选择。'])
        return parsed.data
      })
      const parsed = EditListSchema.optional().safeParse(args.edl)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        throw new ToolArgsError([`请修正 EDL 的 ${issue?.path.join('.')}（索引从 0 开始）：${issue?.message}`])
      }
      const submitted = parsed.data
      let task: ComposeView
      let list: EditList
      try {
        const plan = ctx.composePlanner.plan({
          scope: { kind: 'project', id: projectId }, canvasId,
          ...(shotIds && { shotIds }),
          ...(args.requireConfirmedSeams === undefined ? {} : { requireConfirmedSeams: args.requireConfirmedSeams }),
        })
        list = submitted ?? plan.edl
        const mismatch = list.clips.findIndex((clip, i) => clip.mediaId !== plan.edl.clips[i]?.mediaId)
        if (mismatch >= 0 || list.clips.length !== plan.edl.clips.length) {
          throw new ToolArgsError([`条目 ${mismatch >= 0 ? mismatch : list.clips.length}（从 0 开始）与当前选版不符，请重新核对镜头顺序和媒体 ID。`])
        }
        exec.signal.throwIfAborted()
        task = await ctx.compose.create(projectId, list, { author: 'agent', sessionId, callId: exec.callId }, `${sessionId}:${exec.callId}`)
      } catch (error) {
        if (error instanceof ComposePlannerError || error instanceof ComposeError) {
          const stage = error instanceof ComposeError ? error.stage ?? 'check' : 'plan'
          throw new HarnessError(failure(error.code, stage, error.itemIndex), error.code)
        }
        throw error
      }

      let jobId
      try {
        jobId = ctx.localTasks.attachJob(projectId, task.taskId, sessionId)
      } catch (error) {
        const code = error instanceof LocalTaskError ? error.code : 'HUA_COMPOSE_JOB_BIND_FAILED'
        throw new HarnessError(`合成任务 ${task.taskId} 已创建，但未关联后台作业。请用 compose_status 查询，切勿重新提交。`, code)
      }
      exec.concludeTurn()
      return { ...result(task), jobId, shotCount: list.clips.length, outputSize: list.output.size }
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'compose_status',
    description: '查询当前 Agent 会话发起的本地成片任务阶段、进度和结果媒体 ID。只读免费。',
    parameters: { taskId: requiredString },
    hua: { sideEffect: 'read', kind: 'instant', requires: ['compose-task'] },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: snapshot },
      render: (_, v) => huaToolText(`${v.taskId} [${v.status}] ${v.stage} ${v.completed}/${v.total}，${v.durationMs} ms。${v.summary}`),
      presentationMeta: (_, value) => presentation('hua.compose.status.v1', value),
    },
    execute(args, exec) {
      const { projectId, taskId } = taskForSession(ctx, args, exec)
      return Promise.resolve(result(ctx.compose.get(projectId, taskId)))
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'compose_cancel',
    description: '请求取消当前 Agent 会话发起的本地成片任务。已结束任务保持原状态。',
    parameters: { taskId: requiredString },
    hua: { sideEffect: 'draft', kind: 'instant', requires: ['compose-task'] },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: snapshot },
      render: (_, v) => huaToolText(`${v.taskId} [${v.status}] ${v.summary}`),
      presentationMeta: (_, value) => presentation('hua.compose.cancel.v1', value),
    },
    async execute(args, exec) {
      const { projectId, taskId } = taskForSession(ctx, args, exec)
      const task = await ctx.compose.cancel(projectId, taskId)
      const value = result(task)
      if (task.status === 'running' || task.status === 'queued') value.summary = '已请求取消合成，请稍后查询状态。'
      return value
    },
  }))
}
