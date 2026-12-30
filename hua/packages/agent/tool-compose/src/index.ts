/** 注册本地成片合成、状态查询与取消工具。 */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import type {} from '@hua/canvas'
import {
  COMPOSE_MANIFEST_FILE_NAME,
  COMPOSE_SUBTITLE_FILE_NAME,
  ComposeError,
  ComposeTaskIdSchema,
  composeTaskCanvas,
  movieFileName,
  EditListSchema,
  exportComposeMaterials,
  JIANYING_EXTENSION_GUIDE_PATH,
  type ComposeView,
  type EditList,
} from '@hua/compose'
import { ComposePlannerError, planCut as resolveCut, resolveCanvasMediaLabels } from '@hua/compose-planner'
import { ShotIdSchema } from '@hua/contracts'
import {
  CanvasMediaToolError,
  ensureExportDirectory,
  exportMovieFile,
  resolveSessionSandbox,
} from '@hua/tool-media'
import { LocalTaskError, localTaskOwner, type LocalTaskScope } from '@hua/gen-tasks'

export const name = 'hua-tool-compose'
export const inject = ['huaTools', 'canvasSelection', 'canvas']

const requiredString = { type: 'string', required: true } as const
const integer = { type: 'integer', required: true } as const
const source = { mediaId: requiredString, inMs: integer, outMs: integer }
const edl = {
  type: 'object', additionalProperties: false,
  description: '可选 EDL v1，时间单位为毫秒。只使用当前画布的有效视频。按分镜合成时须匹配目标镜头顺序。',
  properties: {
    version: { ...integer, const: 1 },
    clips: { type: 'array', required: true, items: {
      type: 'object', additionalProperties: false,
      properties: { ...source, nodeId: { type: 'string' }, title: { type: 'string' }, audio: { ...requiredString, enum: ['keep', 'mute'] }, dissolveMs: integer },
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
  if (!session) throw new ToolArgsError(['请在对话中调用。'])
  const canvasId = ctx.canvasSelection.current(ctx.canvas, session)
  if (!canvasId) throw new HarnessError('请用 list_canvases 找到目标画布，用 open_canvas 选中后重试。', 'HUA_COMPOSE_NOT_FOUND')
  const projectId: LocalTaskScope = ctx.canvas.get(canvasId).projectId ?? `canvas:${canvasId}`
  return { sessionId: session.id, canvasId, projectId }
}

function taskForSession(ctx: Context, id: string, exec: ToolExecution) {
  const parsed = ComposeTaskIdSchema.safeParse(id)
  if (!parsed.success) return
  if (!exec.agent) return
  const original = ctx.localTasks.projectForSession(parsed.data, exec.agent.session.id)
  if (original) return { projectId: original, taskId: parsed.data }
  const canvasId = ctx.canvasSelection.current(ctx.canvas, exec.agent.session)
  if (!canvasId) return
  const projectId: LocalTaskScope = ctx.canvas.get(canvasId).projectId ?? `canvas:${canvasId}`
  try {
    const { initiator } = ctx.localTasks.get(projectId, parsed.data)
    if (initiator.author === 'person') {
      return { projectId, taskId: parsed.data }
    }
  } catch (error) {
    if (!(error instanceof LocalTaskError && error.code === 'HUA_TASK_NOT_FOUND')) throw error
  }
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
 * 在当前会话的画布上注册成片合成工具。
 * @param ctx - 提供画布、合成规划、本地任务和任务服务的 Host 上下文。
 */
export function apply(ctx: Context): void {
  ctx.inject(['composePlanner', 'compose', 'localTasks', 'mediaStore'], registerComposeTools)
}

const read = { sideEffect: 'read', kind: 'instant' } as const
const render = (_: object, value: object) => huaToolText(JSON.stringify(value))
const cutOutput = {
  schema: { type: 'object', additionalProperties: false, properties: {
    kind: requiredString, draft: edl, durationMs: { type: 'integer' }, requiredBytes: { type: 'integer' },
    shots: { type: 'array', items: { type: 'json' } },
    issues: { type: 'array', items: { type: 'json' } },
  } }, render,
} as const

function planCut(ctx: Context, target: ReturnType<typeof binding>, fromCanvas = false) {
  const { canvasId, projectId } = target
  try {
    const { edl: draft, shots, durationMs } = resolveCut(ctx, { scope: localTaskOwner(projectId), canvasId, fromCanvas })
    return {
      kind: 'planned' as const, durationMs,
      draft: {
        version: draft.version, output: draft.output, tracks: [...draft.tracks], captions: [...draft.captions],
        clips: draft.clips.map(({ nodeId, title, ...cut }) => ({ ...cut, ...(nodeId && { nodeId }), ...(title && { title }) })),
      },
      shots: shots.map(({ itemIndex, shotIndex, shotId, nodeId, mediaId, selected }) =>
        ({ itemIndex, shotIndex, ...(shotId && { shotId }), nodeId, mediaId, selected })),
    }
  } catch (error) {
    if (!(error instanceof ComposePlannerError)) throw error
    const issues = error.issues.length ? error.issues.map(({ itemIndex, shotIndex, shotId, reason }) => ({
      section: itemIndex === undefined ? 'general' : 'clips', code: reason,
      ...(itemIndex !== undefined && { index: itemIndex }), ...(shotIndex !== undefined && { shotIndex }), ...(shotId && { shotId }),
    })) : [{ section: error.itemIndex === undefined ? 'general' : 'clips', code: error.code,
      ...(error.itemIndex !== undefined && { index: error.itemIndex }) }]
    return { kind: 'invalid' as const, issues }
  }
}

const fromCanvas = { type: 'boolean', description: '直接使用画布上传和生成的有效视频，可用 edl 选取和排序。独立画布默认开启。' } as const

const nullableInt = { oneOf: [{ type: 'integer' }, { type: 'null' }], required: true } as const
const nullableNum = { oneOf: [{ type: 'number' }, { type: 'null' }], required: true } as const

const cutMaterialItemSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    index: integer,
    fileName: requiredString,
    kind: { ...requiredString, enum: ['video', 'audio'] },
    role: { ...requiredString, enum: ['clip', 'track'] },
    itemIndex: integer,
    nodeId: { type: 'string' },
    title: requiredString,
    mimeType: requiredString,
    bytes: integer,
    durationMs: nullableInt,
    dimensions: {
      required: true,
      oneOf: [
        { type: 'object', additionalProperties: false, properties: { width: integer, height: integer } },
        { type: 'null' },
      ],
    },
    width: nullableInt,
    height: nullableInt,
    fps: nullableNum,
    inMs: integer,
    outMs: integer,
    audio: { type: 'string', enum: ['keep', 'mute'] },
    dissolveMs: { type: 'integer' },
    atMs: { type: 'integer' },
    gain: { type: 'number' },
  },
} as const

const cutMaterialsOutputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    canvasId: { type: 'string' },
    taskId: { type: 'string' },
    directory: requiredString,
    manifestFile: { ...requiredString, const: COMPOSE_MANIFEST_FILE_NAME },
    subtitleFile: { type: 'string', const: COMPOSE_SUBTITLE_FILE_NAME },
    durationMs: integer,
    totalItems: integer,
    totalBytes: integer,
    jianyingExtensionConnected: { type: 'boolean', required: true },
    deliveryKind: { ...requiredString, const: 'materials_bundle' },
    manualGuide: { ...requiredString, const: JIANYING_EXTENSION_GUIDE_PATH },
    notice: { type: 'string' },
    items: { type: 'array', required: true, items: cutMaterialItemSchema },
  },
} as const

function registerComposeTools(ctx: Context): void {
  ctx.huaTools.register(defineHuaTool({
    name: 'read_cut', description: '读取当前画布的剪辑清单 draft、选版和可用镜号，或返回逐镜问题。', parameters: { fromCanvas },
    hua: read, output: cutOutput,
    execute(args, exec) { return Promise.resolve(planCut(ctx, binding(ctx, exec), args.fromCanvas)) },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'check_cut', description: '预检当前选版或传入的 edl，返回时长、所需磁盘字节或错误行（index 从 0 开始）。不提交任务。',
    parameters: { edl, fromCanvas }, hua: read, output: cutOutput,
    async execute(args, exec) {
      const target = binding(ctx, exec)
      const plan = args.edl ? undefined : planCut(ctx, target, args.fromCanvas)
      if (plan?.kind === 'invalid') return plan
      const parsed = EditListSchema.safeParse(args.edl ?? plan?.draft)
      if (!parsed.success) {
        return { kind: 'invalid', issues: parsed.error.issues.map(({ path: [section, index, field] }) => ({
          section: section === 'clips' || section === 'tracks' || section === 'captions' ? section : 'general',
          ...(typeof index === 'number' && { index }), code: typeof field === 'string' ? field : 'HUA_COMPOSE_INVALID_EDL',
        })) }
      }
      try {
        return { kind: 'validated', ...await ctx.compose.validate(target.projectId, parsed.data) }
      } catch (error) {
        if (!(error instanceof ComposeError)) throw error
        const { code, section, itemIndex } = error
        return { kind: 'invalid', issues: [itemIndex === undefined ? { section: 'general', code }
          : { section: section ?? 'clips', index: itemIndex, code }] }
      }
    },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'export_movie', description: '将成功的合成任务导出到会话允许的目录，返回相对路径。使用来源画布名称保存 MP4，重名时自动加序号。',
    parameters: { taskId: requiredString, directory: requiredString },
    hua: { sideEffect: 'draft', kind: 'instant' },
    output: { schema: { type: 'object', additionalProperties: false, properties: { taskId: requiredString, path: requiredString } }, render },
    async execute({ taskId, directory }, exec) {
      const owned = taskForSession(ctx, taskId, exec)
      if (!owned) throw new HarnessError('当前会话或画布中找不到该合成任务。', 'HUA_COMPOSE_NOT_FOUND')
      const task = ctx.compose.get(owned.projectId, owned.taskId)
      if (task.status !== 'succeeded' || !task.outputMediaId) {
        throw new HarnessError('该任务没有可导出的成片，请用 check_task 查看进度。', 'HUA_COMPOSE_NOT_FOUND')
      }
      return { taskId, path: await exportMovieFile(ctx, exec, directory, task.outputMediaId, movieFileName(ctx, owned.projectId, owned.taskId)) }
    },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'export_cut_materials',
    description: '将合成任务或指定 EDL 的剪辑素材包导出到会话允许目录，写出按顺序编号的视频、配乐、字幕（subtitles.srt）与清单（manifest.json），与手动成片页「导出剪辑素材」共用同一服务。不覆盖已有文件；未接入剪映扩展时只交付素材包并附使用手册接入说明。',
    parameters: {
      directory: requiredString,
      taskId: { type: 'string', description: '可选合成任务 ID；提供时按该任务已提交的固定清单导出。' },
      edl,
      fromCanvas,
    },
    hua: { sideEffect: 'draft', kind: 'instant' },
    presentCall({ directory }) {
      return {
        card: 'generic',
        kind: 'edit',
        title: `导出剪辑素材到 ${directory}`,
        locations: [{ path: directory }],
      }
    },
    output: {
      schema: cutMaterialsOutputSchema,
      render(_, value) {
        const lines = value.items.map(item => `${item.fileName} (${item.role === 'clip' ? '视频' : '配乐'}: ${item.title}, ${String(item.inMs)}–${String(item.outMs)} ms)`)
        const files = [value.manifestFile, ...(value.subtitleFile ? [value.subtitleFile] : [])].join('、')
        const notice = value.notice ? `\n${value.notice}` : ''
        return huaToolText(`已导出 ${String(value.totalItems)} 个剪辑素材及 ${files} 到 ${value.directory}：\n${lines.join('\n')}${notice}`)
      },
    },
    async execute(args, exec) {
      if (Object.keys(args).some(key => !['directory', 'taskId', 'edl', 'fromCanvas'].includes(key))) {
        throw new ToolArgsError(['仅支持 directory、taskId、edl 与 fromCanvas 参数。'])
      }
      if (args.taskId !== undefined && args.edl !== undefined) {
        throw new ToolArgsError(['请只指定 taskId 或 edl 之一。'])
      }
      let projectId: LocalTaskScope
      let canvasId
      let resolvedTaskId
      let list: EditList
      if (args.taskId !== undefined) {
        const owned = taskForSession(ctx, args.taskId, exec)
        if (!owned) throw new HarnessError('当前会话或画布中找不到该合成任务。', 'HUA_COMPOSE_NOT_FOUND')
        projectId = owned.projectId
        resolvedTaskId = owned.taskId
        list = ctx.compose.edl(projectId, resolvedTaskId)
        canvasId = composeTaskCanvas(projectId, list)
      } else {
        const target = binding(ctx, exec)
        projectId = target.projectId
        canvasId = target.canvasId
        if (args.edl !== undefined) {
          const parsed = EditListSchema.safeParse(args.edl)
          if (!parsed.success) {
            const issue = parsed.error.issues[0]
            throw new ToolArgsError([`请修正 EDL 的 ${issue?.path.join('.')}（索引从 0 开始）：${issue?.message}`])
          }
          list = parsed.data
        } else {
          try {
            const direct = Boolean(args.fromCanvas) || localTaskOwner(projectId).kind === 'canvas'
            list = resolveCut(ctx, {
              ...(direct && { fromCanvas: true }),
              scope: localTaskOwner(projectId),
              canvasId,
            }).edl
          } catch (error) {
            if (error instanceof ComposePlannerError) {
              throw new HarnessError(failure(error.code, 'plan', error.itemIndex), error.code)
            }
            throw error
          }
        }
      }

      const sandbox = await resolveSessionSandbox(ctx, exec.agent, 'write', exec.signal)
      const exportDir = await ensureExportDirectory(args.directory, sandbox, exec.signal)
      let resolvedLabels: ReturnType<typeof resolveCanvasMediaLabels> | undefined
      try {
        if (canvasId) resolvedLabels = resolveCanvasMediaLabels(ctx, canvasId)
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'HUA_CANVAS_NOT_FOUND')) throw error
      }

      try {
        const exported = await exportComposeMaterials(ctx, {
          projectId,
          edl: list,
          targetDir: exportDir.canonicalDir,
          signal: exec.signal,
          ...(resolvedTaskId !== undefined && { taskId: resolvedTaskId }),
          ...(canvasId && { canvasId }),
          ...(resolvedLabels !== undefined && {
            canvasTitle: resolvedLabels.canvasTitle,
            labels: resolvedLabels.labels,
          }),
        })
        const { targetDir: _internalDir, ...summaryFields } = exported
        return {
          ...(canvasId && { canvasId }),
          ...(resolvedTaskId !== undefined && { taskId: resolvedTaskId }),
          directory: exportDir.displayDir,
          ...summaryFields,
          items: [...exported.items],
        }
      } catch (error) {
        exec.signal.throwIfAborted()
        if (error instanceof CanvasMediaToolError) throw error
        if (error instanceof ComposeError) {
          const causeCode = error.cause && typeof error.cause === 'object' && 'code' in error.cause ? error.cause.code : undefined
          if (causeCode === 'EEXIST') {
            throw new CanvasMediaToolError('HUA_MEDIA_EXPORT_EXISTS', '目标文件夹中已存在同名导出文件，导出不会覆盖已有文件。请换用新目录后重试。', { cause: error })
          }
          throw new HarnessError(failure(error.code, error.stage ?? 'check', error.itemIndex), error.code)
        }
        throw error
      }
    },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'compose_final_cut',
    description: '仅在用户明确要求合成成片时调用。固定当前画布的视频版本，提交本地免费任务。不能导出或覆盖外部文件。',
    parameters: {
      edl, fromCanvas,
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
      if (Object.keys(args).some(key => !['edl', 'fromCanvas', 'shotIds', 'requireConfirmedSeams'].includes(key))) {
        throw new ToolArgsError(['仅支持 EDL、画布选片、镜头顺序和接缝确认选项，不支持导出路径。'])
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
        const byShot = shotIds || args.requireConfirmedSeams
        if (args.fromCanvas && byShot) throw new ToolArgsError(['直接选片时不能指定分镜镜号或接缝要求。'])
        const direct = !byShot && (args.fromCanvas || localTaskOwner(projectId).kind === 'canvas')
        const plan = resolveCut(ctx, {
          ...(direct && { fromCanvas: true }),
          scope: localTaskOwner(projectId), canvasId,
          ...(shotIds && { shotIds }),
          ...(args.requireConfirmedSeams === undefined ? {} : { requireConfirmedSeams: args.requireConfirmedSeams }),
        })
        const clips = (submitted ?? plan.edl).clips.map((clip, index) => {
          const matches = plan.edl.clips.filter((current, position) =>
            (direct || position === index) && current.mediaId === clip.mediaId && (!clip.nodeId || clip.nodeId === current.nodeId))
          if (!matches.length) throw new ToolArgsError([`条目 ${index}（从 0 开始）与当前选版不符，请重新核对镜头顺序和媒体 ID。`])
          const { nodeId: _node, title: _title, ...cut } = clip
          return matches.length === 1 ? { ...matches[0], ...cut } : cut
        })
        if (!direct && clips.length !== plan.edl.clips.length) throw new ToolArgsError(['条目数量与当前选版不符，请重新核对镜头顺序。'])
        list = { ...(submitted ?? plan.edl), canvasId, clips }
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
        throw new HarnessError(`合成任务 ${task.taskId} 已创建，但未关联后台作业。请用 check_task 查询，切勿重新提交。`, code)
      }
      exec.concludeTurn()
      return { ...result(task), jobId, shotCount: list.clips.length, outputSize: list.output.size }
    },
  }))

  ctx.huaTools.registerTask('compose', async (id, exec, cancel) => {
    const owned = taskForSession(ctx, id, exec)
    if (!owned) return
    const { projectId, taskId } = owned
    const task = cancel ? await ctx.compose.cancel(projectId, taskId) : ctx.compose.get(projectId, taskId)
    const value = result(task)
    if (cancel && (task.status === 'running' || task.status === 'queued')) value.summary = '已请求取消合成，请稍后查询状态。'
    return {
      ...value, kind: 'compose', progress: { ...task.progress }, cost: { amount: 0, unknownSpend: false },
      resultIds: task.outputMediaId ? [task.outputMediaId] : [],
      ...(task.error && { errorCode: task.error.code }),
    }
  })
}
