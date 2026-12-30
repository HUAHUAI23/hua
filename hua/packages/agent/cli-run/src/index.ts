/** 让一次性任务按 hua 的方式运行：归入工作区，确认生成，等生成任务结束，列出画布和文件。 */
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { HeadlessReport } from '@deepseek-ai/dsh-headless'
import type { JobId, JobView } from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-llm'
import type { SessionEventMap, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-workspace'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@hua/agent-kit'
import type {} from '@hua/canvas'
import { GenTaskIdSchema, isSettledGenTaskStatus } from '@hua/contracts'
import type { GenTask } from '@hua/gen-tasks'
import type { CanvasId, GenTaskId, MediaObjectId } from '@hua/ids'
import type {} from '@hua/media-store'
import type {} from '@hua/policy'
import type { HuaRunOptions } from './command.ts'
import { recall, remember, runHome } from './history.ts'
import { exportResults, progress } from './output.ts'
import { createConfirm, internals, type Confirm } from './confirm.ts'
import { HuaRunCredentialsError, UnavailableCredentials } from './credentials.ts'
import { RunFiles } from './files.ts'
import type {} from './startup.ts'

export const name = 'hua-run'
export const inject = [
  'huaRun', 'agentDefaultModel', 'agents', 'approval', 'canvas', 'genTasks', 'huaTools', 'jobs', 'llm', 'mediaStore',
  'workspaceRegistry',
]

/** 生成需要确认但无法确认时的退出码。 */
export const EXIT_UNCONFIRMED = 2

export const Config = Schema.object({
  /** 任务结束后等待结果送达助手的最长毫秒数，超时后保留通知并结束。 */
  noticeTimeoutMs: Schema.natural().min(1).max(2_147_483_647).default(30_000),
  /** 检查结果是否已送达的间隔毫秒数。 */
  noticePollMs: Schema.natural().min(1).max(2_147_483_647).default(100),
})

type SpendRequest = SessionEventMap['hua/approval']

/** 一项生成或合成的最后状态。 */
interface TaskSummary {
  readonly id: string
  readonly kind: 'generation' | 'compose'
  readonly status: string
  readonly settled: boolean
  readonly model?: string
  readonly canvasId?: CanvasId
  readonly nodeId?: string
  readonly errorCode?: string
  readonly message?: string
  readonly files: readonly string[]
}

const specNames: Readonly<Record<string, string>> = { resolution: '分辨率', size: '尺寸', imageSize: '尺寸', quality: '质量' }

function describeSpend({ action, target, model, spec, estimate, sessionSpent, quotaSource }: SpendRequest): string[] {
  const { amount, currency, metrics } = estimate
  const quantity = metrics.nodes ?? metrics.images ?? metrics.count ?? 1
  const cost = currency === 'UNPRICED' ? '暂无报价' : `${amount} ${currency}`
  return [
    '需要确认生成',
    `  操作：${action}`,
    ...target ? [`  目标：${target}`] : [],
    ...model ? [`  模型：${model}`] : [],
    `  数量：${quantity}`,
    ...Object.entries(spec ?? {}).map(([key, value]) => `  ${specNames[key] ?? key}：${value}`),
    `  参考费用：${cost}（${quotaSource === 'cloud' ? '云端额度' : '自备密钥'}）`,
    ...sessionSpent && sessionSpent.amount > 0 ? [`  本会话已用：${sessionSpent.amount} ${sessionSpent.currency}`] : [],
  ]
}

function delay(ms: number): Promise<void> {
  return new Promise(resume => { setTimeout(resume, ms) })
}

/**
 * 接入一次性运行器的扩展点。
 * @param ctx - 提供画布、任务和工作区的 Host 上下文。
 * @param config - 经校验的等待时间。
 */
export function apply(ctx: Context, config: ReturnType<typeof Config>): void {
  const options = ctx.huaRun
  const run = observeRun(ctx, config, options, {
    desktop: false,
    stdout: text => { process.stdout.write(text) },
    stderr: text => { internals.stderr.write(text) },
    interactive: () => internals.interactive(),
    confirm: createConfirm(),
  })
  if (!options.resume) {
    ctx.on('headless/prepare', run.prepare)
    ctx.on('headless/settle', run.settle)
    ctx.on('headless/report', (agent, report) => run.report(agent.id, agent.session.header.cwd ?? process.cwd(), report))
    return
  }
  const exit = ctx.get('appExit')
  if (!exit) throw new HarnessError('无法结束命令行任务。', 'HUA_RUN_NO_EXIT')
  void (async () => {
    await ctx.get('loader')?.await()
    exit(await run.resume(process.cwd()))
  })().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    if (options.json) process.stdout.write(JSON.stringify({ type: 'error', message }) + '\n')
    internals.stderr.write(`hua-run: ${message}\n`)
    exit(1)
  })
}

/** 仅在本次命令有效的输出和授权。 */
export interface RunIo {
  readonly desktop: boolean
  readonly signal?: AbortSignal
  stdout(text: string): void
  stderr(text: string): void
  interactive(): boolean
  confirm: Confirm
}

/**
 * 为本次运行收集任务、文件和会话结果。监听器随运行上下文卸载。
 * @param ctx - 本次运行的插件上下文。
 * @param config - 结果送达等待时间。
 * @param options - 已校验的命令行参数。
 * @param io - 本次命令的输入输出。
 * @returns 新任务和恢复生成共用的结果处理。
 */
export function observeRun(ctx: Context, config: ReturnType<typeof Config>, options: HuaRunOptions, io: RunIo) {
  const { allowSpend, json } = options
  const home = runHome()
  const { confirm } = io
  const receipts = ctx.genTasks.deliveryReceipts(1)
  /** 本次运行中打开过的会话，含子任务。启动时恢复的旧任务不属于这里。 */
  const sessions = new Set<SessionId>()
  const tasks = new Map<string, TaskSummary>()
  const downloads = new Set<GenTaskId>()
  const failedJobs = new Map<JobId, string>()
  const spends = new Map<string, SpendRequest>()
  const runFiles = new RunFiles(ctx)
  const waiting = new Set<() => void>()
  let knownCanvases: ReadonlySet<CanvasId> = new Set()
  let owner: Agent | undefined
  let released = false
  let unconfirmed: string | undefined
  let history = Promise.resolve()

  function note(message: string): void {
    io.stderr(`hua-run: ${message}\n`)
  }

  function outputs(ids: readonly MediaObjectId[]): string[] {
    return ids.map(id => ctx.mediaStore.pathFor(id))
  }

  function ownsSession(id: SessionId): boolean {
    if (sessions.has(id)) return true
    const parent = ctx.agents.get(id)?.session.header.parentSession
    if (!parent || !ownsSession(parent)) return false
    sessions.add(id)
    const cwd = owner?.session.header.cwd
    if (cwd) {
      history = history.then(() => remember(home, cwd, [...sessions], false))
      void history.catch(wake)
    }
    return true
  }

  function wake(): void {
    for (const resume of waiting) resume()
    waiting.clear()
  }

  if (io.signal) {
    const signal = io.signal
    ctx.effect(() => {
      signal.addEventListener('abort', wake)
      return () => { signal.removeEventListener('abort', wake) }
    })
  }

  function recordTask(task: GenTask): void {
    const { canvasId, nodeId } = task.origin
    const initiator = task.retryInitiator ?? task.origin.initiator
    if (!downloads.has(task.id) && (initiator.author !== 'agent' || !ownsSession(initiator.sessionId))) return
    if (tasks.get(task.id)?.status !== task.status) {
      const line = progress(task, json) + '\n'
      if (json) io.stdout(line)
      else io.stderr(line)
    }
    const missingKey = !io.desktop && task.source === 'byok' && task.errorCode === 'HUA_GEN_CONNECTION_MISSING'
    const settled = isSettledGenTaskStatus(task.status)
    if (settled) downloads.delete(task.id)
    // 同一个任务也能被再次入队，按本次尝试更新同节点的先后顺序。
    else if (tasks.get(task.id)?.settled) tasks.delete(task.id)
    tasks.set(task.id, {
      id: task.id, kind: 'generation', status: task.status, settled, model: task.model, canvasId, nodeId,
      ...task.errorCode === undefined ? {} : { errorCode: task.errorCode },
      ...missingKey ? { message: new HuaRunCredentialsError().message } : {},
      files: outputs(task.resources.filter(resource => resource.role === 'output').map(resource => resource.mediaId)),
    })
  }

  ctx.on('hua/task/updated', recordTask)
  ctx.on('hua/task/settled', task => {
    recordTask(task)
    wake()
  })
  ctx.on('hua/task/local-settled', task => {
    if (task.initiator.author !== 'agent' || !ownsSession(task.initiator.sessionId)) return
    tasks.set(task.taskId, {
      id: task.taskId, kind: 'compose', status: task.status, settled: true,
      ...task.status === 'failed' ? { errorCode: task.error.code } : {},
      files: task.status === 'succeeded' ? outputs([task.outputMediaId]) : [],
    })
    wake()
  })
  function observeJob(job: JobView): boolean {
    if (!job.owner || !job.kind.startsWith('hua-') || !ownsSession(job.owner)) return false
    // 生成和合成的监视 Job 不代表新的尝试，失败与恢复以任务终态为准。
    if (job.kind !== 'hua-generation' && job.kind !== 'hua-compose' && job.status === 'failed') {
      failedJobs.set(job.id, job.kind)
    }
    return job.status === 'running' || job.status === 'stopping'
  }

  function scanJobs(): boolean {
    for (const live of ctx.agents.list()) ownsSession(live.id)
    let working = false
    for (const id of sessions) {
      for (const job of ctx.jobs.list(id)) if (observeJob(job)) working = true
    }
    return working
  }

  // 不用 jobs.wait：它会让流程和写作任务的完成通知不再送给助手。
  ctx.effect(() => ctx.jobs.events.subscribe({ owners: 'all' }, event => {
    if (event.type === 'registered' || event.type === 'settled') observeJob(event.job)
    if (event.type === 'settled') wake()
  }))

  ctx.on('session/event', (session, event) => {
    if (!ownsSession(session.id)) return
    if (event.type === 'hua/approval') {
      const { callId, stage } = event.data
      if (stage === 'request') spends.set(callId, event.data)
      else spends.delete(callId)
    } else if (event.type === 'workspace/changes') {
      runFiles.changed(session.id, event.seq)
    } else if (event.type === 'turn/end') {
      runFiles.collect(session.id)
    }
  })
  ctx.on('tools/result', (exec, result) => {
    if (result.isError || typeof result.value !== 'object' || result.value === null || Array.isArray(result.value)) return
    if (!exec.agent || !ownsSession(exec.agent.session.id)) return
    if (exec.name === 'retry_download') {
      // 下载沿用原审批和发起人。工具返回前可能已结束，直接读取当前版本。
      const id = GenTaskIdSchema.parse(result.value.taskId)
      const task = ctx.genTasks.get(id)
      if (!task) {
        tasks.set(id, {
          id, kind: 'generation', status: 'unknown', settled: true, files: [],
          errorCode: 'HUA_TASK_NOT_FOUND', message: '无法确认下载结果，请在桌面版核对原任务。',
        })
        return
      }
      downloads.add(id)
      recordTask(task)
    } else {
      runFiles.exported(exec, result.value)
    }
  })

  ctx.on('approval/request', async (request, next): Promise<ApprovalOutcome> => {
    if (!owner || released || !ownsSession(request.agent.id)) return next()
    if (io.signal?.aborted || request.signal?.aborted) return 'cancelled'
    const spend = request.callId === undefined ? undefined : spends.get(request.callId)
    if (spend?.budgetDecision === 'deny_budget') {
      note(request.reason ?? '本次生成超出会话预算，没有提交。')
      return 'rejected'
    }
    const { agent, toolName, signal } = request
    if (ctx.huaTools.get(toolName, agent)?.sideEffect !== 'spend') {
      if (!io.interactive()) return io.desktop ? 'unavailable' : next()
      return confirm(['助手请求权限', `  操作：${toolName}`, ...request.reason ? [`  原因：${request.reason}`] : []], '是否允许？', signal)
    }
    if (allowSpend) return 'allowed-once'
    const lines = spend ? describeSpend(spend) : ['需要确认生成', `  ${request.reason ?? toolName}`]
    if (io.interactive()) return confirm(lines, '提交生成？', signal)
    if (unconfirmed === undefined) {
      unconfirmed = '生成需要确认，但当前不能在终端确认，所以没有提交。确认费用后可加 --allow-spend 重新运行。'
      io.stderr(`\n${lines.join('\n')}\n`)
      note(unconfirmed)
    }
    // 留给助手继续只会反复请求同一次确认。
    queueMicrotask(() => { owner?.cancel({ kind: 'user' }) })
    return 'unavailable'
  }, { prepend: true })

  async function prepare(agent: Agent): Promise<void> {
    const { provider } = ctx.agentDefaultModel.currentSelection()
    if (!ctx.llm.listProviders().some(item => item.id === provider)) {
      throw new HarnessError('没有可用的助手模型。请先在桌面版的设置中连接模型并设为默认，再重新运行。', 'HUA_RUN_NO_MODEL')
    }
    owner = agent
    sessions.add(agent.session.id)
    const { cwd } = agent.session.header
    if (cwd === undefined) throw new Error('会话没有记录工作区目录')
    const workspace = await ctx.workspaceRegistry.create(cwd)
    await workspace.attachSession(agent.session.id)
    if (!io.desktop) knownCanvases = new Set(ctx.canvas.list().map(canvas => canvas.id))
    await remember(home, cwd, [...sessions], true)
  }

  async function settle(agent: Agent): Promise<true | undefined> {
    if (unconfirmed !== undefined || released) return undefined
    // 子任务结束后不再有对应的 Job，但它提交的生成仍在进行。
    if (scanJobs() || [...tasks.values()].some(task => !task.settled)) {
      io.signal?.throwIfAborted()
      await new Promise<void>(resume => { waiting.add(resume) })
      return true
    }
    // 任务已结束，结果由 hua-agent-wake 送进会话。
    const deadline = Date.now() + config.noticeTimeoutMs
    const seq = agent.session.seq
    let waited = false
    while (receipts.undelivered(agent.session.id)) {
      if (Date.now() >= deadline) {
        note('部分生成结果没有送达助手，会在下次打开这个会话时补送。')
        return undefined
      }
      waited = true
      await delay(config.noticePollMs)
    }
    return waited || agent.session.seq !== seq ? true : undefined
  }

  async function report(sessionId: SessionId, workspace: string, report: HeadlessReport): Promise<void> {
    if (owner) scanJobs()
    await history
    const ids = new Set<CanvasId>()
    if (owner && !io.desktop) for (const canvas of ctx.canvas.list()) if (!knownCanvases.has(canvas.id)) ids.add(canvas.id)
    for (const task of tasks.values()) if (task.canvasId) ids.add(task.canvasId)
    for (const id of sessions) for (const canvas of ctx.canvas.canvasesChangedBy?.(id) ?? []) ids.add(canvas)
    const canvases = ctx.canvas.list().filter(canvas => ids.has(canvas.id))
      .sort((left, right) => left.createdAt - right.createdAt).map(({ id, title }) => ({ id, title }))
    const summaries = [...tasks.values()]
    const outputs = summaries.flatMap(task => task.files)
    const exported = options.export ? await exportResults(resolve(workspace, options.export), outputs) : []
    const files = runFiles.list(outputs)
    const jobs = [...failedJobs].map(([id, kind]) => ({ id, kind, status: 'failed', files: [] }))
    // 同一节点重试后以最后一次为准。
    const latest = new Map(summaries.map(task => [task.nodeId === undefined ? task.id : `${task.canvasId}/${task.nodeId}`, task]))
    const failed = [...latest.values()].filter(task => task.status === 'failed' || task.status === 'unknown' || task.status === 'cancelled')
    if ((failed.length || jobs.length) && report.exitCode === 0) report.exitCode = 1
    if (unconfirmed !== undefined) report.exitCode = EXIT_UNCONFIRMED

    if (json) {
      Object.assign(report.fields, {
        workspace, canvases, files, ...options.export ? { exported } : {}, tasks: [...summaries.map(({ settled: _settled, ...task }) => task), ...jobs],
        ...unconfirmed === undefined ? {} : { error: { code: 'HUA_RUN_UNCONFIRMED', message: unconfirmed } },
      })
      return
    }
    report.lines.push(
      ...canvases.map(canvas => `画布：${canvas.title}（${canvas.id}）`),
      ...files.map(file => `文件：${file}`),
      ...exported.map(file => `已导出：${file}`),
      ...failed.map(task => `生成失败：${task.model ?? '成片合成'}（${task.message ?? task.errorCode ?? '结果未知，请在桌面版核对'}）`),
      ...jobs.map(job => `后台任务失败：${job.kind}（${job.id}），请在桌面版查看会话。`),
      `会话：${sessionId}`,
    )
  }

  async function resume(workspace: string): Promise<number> {
    const ids = recall(home, workspace, options.sessionId)
    const sessionId = ids[0]
    if (!sessionId) throw new HarnessError('缺少命令行会话。', 'HUA_RUN_NO_SESSION')
    for (const id of ids) sessions.add(id)
    if (json) io.stdout(JSON.stringify({ type: 'session', sessionId }) + '\n')
    const locked = !io.desktop && ctx.get('credentials') instanceof UnavailableCredentials && existsSync(join(home, 'credentials.enc'))
    for (const task of ctx.genTasks.resumeSessions(ids, io.desktop || locked ? 'observe' : 'recover')) {
      if (!isSettledGenTaskStatus(task.status)) {
        if (task.source === 'cloud' && (!io.desktop || task.cloudDisplay?.pause)) {
          throw new HarnessError('请在桌面版联网并登录原账号以继续云端任务。', 'HUA_RUN_CLOUD_TASK')
        }
        if (locked) throw new HuaRunCredentialsError()
      }
      recordTask(task)
    }
    if (!tasks.size) throw new HarnessError('此会话没有可恢复的生成任务，请检查会话 ID。', 'HUA_RUN_NO_TASKS')
    while ([...tasks.values()].some(task => !task.settled)) {
      io.signal?.throwIfAborted()
      await new Promise<void>(resolve => { waiting.add(resolve) })
    }
    const result: HeadlessReport = { lines: [], fields: {}, exitCode: 0 }
    await report(sessionId, workspace, result)
    const text = result.exitCode ? '请核对生成结果。' : '生成已完成。'
    io.stdout((json
      ? JSON.stringify({ ...result.fields, type: 'final', sessionId, text, reason: null })
      : [text, ...result.lines].join('\n')) + '\n')
    return result.exitCode
  }

  return {
    prepare, settle, report, resume,
    ownsSession: (id: SessionId) => !released && ownsSession(id),
    release() {
      released = true
      wake()
    },
  }
}
