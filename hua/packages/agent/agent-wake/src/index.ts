/** 从持久收据恢复生成和合成任务通知，Session 日志负责跨重启去重。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { JobView } from '@deepseek-ai/dsh-jobs'
import { createUserMessage, type MessageSource } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import Schema from '@deepseek-ai/schemastery'
import type { TaskNotice as Notice } from '@hua/gen-tasks'
import { restoreWriting } from './writing.ts'

type DeliveredNotice = Notice & { readonly result?: Readonly<Record<string, string>> }

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'hua-task-notice': { readonly kind: 'hua-task-notice'; readonly notices: readonly DeliveredNotice[]; readonly completed?: 'image' | 'video' | 'compose' }
  }
}

/** Host 插件依赖。genTasks 可用时，任务表迁移已完成。 */
export const name = 'hua-agent-wake'
export const inject = ['genTasks', 'localTasks', 'jobs', 'agents', 'sessionController', 'sessions']

/** 投递租约和写入方占用时的重查间隔，单位为毫秒。 */
export const Config = Schema.object({
  /** 只投递给本进程已打开的会话，不恢复其他会话。其余收据保持原状，由下一个 Host 投递。 */
  liveOnly: Schema.boolean().default(false),
  leaseMs: Schema.natural().min(1).max(2_147_483_647).default(60_000),
  retryMs: Schema.natural().min(1).max(2_147_483_647).default(30_000),
})

function key({ kind, taskId, statusVersion }: Notice): string {
  return `${kind ?? 'generation'}:${taskId}:${statusVersion}`
}

async function missing(session: Session, notices: readonly Notice[]) {
  const seen = new Set<string>()
  function collect(source: MessageSource) {
    if (source.kind === 'hua-task-notice') {
      for (const notice of source.notices) seen.add(key(notice))
    }
  }
  // 入队后进程就可能退出，此时还没有 user/message。
  for (const event of await session.readEvents(session.inheritedEventCount)) {
    if (event.type === 'agent/inbox/spliced') {
      for (const message of event.data.inserted) collect(message.source)
    } else if (event.type === 'user/message') {
      collect(event.data.source)
    }
  }
  return notices.filter(notice => !seen.has(key(notice)))
}

function describe(ctx: Context, agentCtx: Context, session: SessionId, notice: Notice) {
  if (notice.kind === 'compose') {
    const task = ctx.localTasks.get(notice.projectId, notice.taskId)
    if (task.initiator.author !== 'agent' || task.initiator.sessionId !== session || task.statusVersion !== notice.statusVersion) {
      throw new Error('Local task delivery does not match its session or version')
    }
    switch (task.status) {
      case 'cancelled': return '成片合成已取消。'
      case 'failed': return `成片合成失败（${task.error.code}，阶段 ${task.error.stage}）。`
      case 'succeeded': return { summary: `成片合成成功。媒体 ID：${task.outputMediaId}`, completed: 'compose' as const }
      default: throw new Error('Local task delivery has no settled result')
    }
  }
  const task = ctx.genTasks.get(notice.taskId)
  if (task?.origin.initiator.author !== 'agent' || task.origin.initiator.sessionId !== session) {
    throw new Error('Task delivery does not match its initiating session')
  }
  // 显式重试会替换任务当前状态，不能将新产物归入旧版本。
  if (task.statusVersion > notice.statusVersion) return '此前的生成请求已重试。'
  const receipt = agentCtx.bail('hua/task/describe-result', task)
  const kind = task.model.split('/')[0]
  const completed: 'image' | 'video' | undefined = task.status === 'succeeded' && (kind === 'image' || kind === 'video') ? kind : undefined
  function delivery(summary: string) {
    if (!task?.serviceName) return { ...receipt, summary, completed }
    return {
      summary: `服务：${task.serviceName}。${summary}`, completed,
      result: { ...receipt?.result, serviceName: task.serviceName },
    }
  }
  if (receipt) return delivery(receipt.summary)
  switch (task.status) {
    case 'unknown': return delivery('生成请求的提交结果未决，需用户确认，请勿自动重试。')
    case 'failed': return delivery(`生成失败${task.errorCode ? `（${task.errorCode}）` : ''}。`)
    case 'cancelled': return delivery('生成已取消。')
    case 'succeeded': {
      const outputs = task.resources.filter(resource => resource.role === 'output')
      return delivery(`生成成功。媒体 ID：${outputs.map(resource => resource.mediaId).join('、')}`)
    }
    default: throw new Error('Task delivery has no settled result')
  }
}

/**
 * 启动和订阅建立时扫描未完成收据。后续事件只触发扫描，不提供消息内容。
 * @param ctx - Host 的任务、会话与 Agent 服务。
 * @param config - 经校验的投递配置。
 */
export function apply(ctx: Context, config: ReturnType<typeof Config>): void {
  restoreWriting(ctx, config.liveOnly)
  const receipts = ctx.genTasks.deliveryReceipts(config.leaseMs)
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let scheduled = Infinity
  const workers = new Map<SessionId, Promise<void>>()
  const queued = new Set<SessionId>()

  function schedule(at: number) {
    if (stopped || at >= scheduled) return
    clearTimeout(timer)
    scheduled = at
    timer = setTimeout(() => {
      scheduled = Infinity
      rescan()
    }, Math.max(0, at - Date.now()))
  }

  async function deliver(id: SessionId) {
    const lease = receipts.claim(id, Date.now())
    if (!lease) return
    let state: 'pending' | 'unknown' | 'delivered' = 'pending'
    try {
      const resolved = await ctx.sessionController.resolveAgent(id)
      if ('error' in resolved) {
        const code = resolved.error.code
        ctx.logger.warn('hua-agent-wake: 会话恢复失败，保留通知', id, code)
        if (code === 'session/writer-held') schedule(Date.now() + config.retryMs)
        return
      }
      const { agent } = resolved
      const notices = await missing(agent.session, lease.notices)
      if (stopped) return
      if (ctx.agents.get(id) !== agent) {
        schedule(Date.now() + config.retryMs)
        return
      }
      const delivered: DeliveredNotice[] = []
      let completed: 'image' | 'video' | 'compose' | undefined
      const text = notices.map(notice => {
        const detail = describe(ctx, agent.ctx, id, notice)
        if (typeof detail === 'string') {
          delivered.push(notice)
          return detail
        }
        if (notices.length === 1) completed = detail.completed
        delivered.push('result' in detail ? { ...notice, result: detail.result } : notice)
        return detail.summary
      }).join('\n')
      if (!receipts.renew(lease, Date.now())) {
        schedule(Date.now())
        return
      }
      state = 'unknown'
      if (notices.length) {
        const message = createUserMessage({
          source: { kind: 'hua-task-notice', notices: delivered, ...(completed && { completed }) },
          content: [{ type: 'text', text }],
        })
        if (agent.status === 'idle') agent.followup(message)
        else agent.inject(message)
      } else if (agent.status === 'idle') {
        // 历史入队记录也包含已消费或已撤回的消息。只用当前仍排队的原消息唤醒。
        const claimed = new Set(lease.notices.map(key))
        const { inbox } = agent
        const pending = [...inbox.nextStep, ...inbox.nextTurn].find(({ source }) =>
          source.kind === 'hua-task-notice' && source.notices.some(notice => claimed.has(key(notice))))
        if (pending && inbox.remove(pending.id)) agent.followup(pending)
      }
      // 日志可能包含尚未刷盘的入队事件，即使全部命中也要确认。
      if (await ctx.sessions.flush(agent.session)) state = 'delivered'
      else ctx.logger.warn('hua-agent-wake: 会话存储未确认通知', id)
    } finally {
      receipts.finish(lease, state, Date.now())
    }
  }

  function scan() {
    if (stopped) return
    const { sessions, next } = receipts.scan(Date.now())
    schedule(next)
    for (const id of sessions) {
      if (config.liveOnly && !ctx.agents.get(id)) continue
      queued.add(id)
      if (workers.has(id)) continue
      const work = Promise.resolve().then(async () => {
        while (!stopped && queued.delete(id)) {
          try {
            await ctx.agents.withoutInitiator(() => deliver(id))
          } catch (error) {
            ctx.logger.warn('hua-agent-wake: 通知投递未确认', id, error)
          }
        }
        workers.delete(id)
      })
      workers.set(id, work)
    }
  }

  function rescan() {
    try {
      scan()
    } catch (error) {
      ctx.logger.warn('hua-agent-wake: 收据扫描失败，稍后重试', error)
      schedule(Date.now() + config.retryMs)
    }
  }

  // ToolJobs 只为无人等待的 Job 发送通用通知。生成和合成任务的结果由持久收据投递。
  const controller = new AbortController()
  async function collect(job: JobView) {
    if ((job.kind !== 'hua-generation' && job.kind !== 'hua-compose') || !job.owner) return
    try {
      while (job.status === 'running' || job.status === 'stopping') {
        job = await ctx.jobs.wait(job.id, 2_147_483_647, job.owner, controller.signal)
      }
    } catch (error) {
      if (!controller.signal.aborted) ctx.logger.warn('hua-agent-wake: 等待任务 Job 结算失败', job.id, error)
    }
  }

  ctx.effect(() => async () => {
    stopped = true
    controller.abort()
    clearTimeout(timer)
    await Promise.allSettled(workers.values())
  }, 'hua-agent-wake.lifecycle')
  ctx.jobs.events.subscribe({ owners: 'all' }, event => {
    if (event.type === 'registered') void collect(event.job)
  })
  for (const agent of ctx.agents.list()) {
    for (const job of ctx.jobs.list(agent.id)) void collect(job)
  }
  scan()
  ctx.on('hua/task/settled', rescan)
  ctx.on('hua/task/local-settled', rescan)
  scan()
}
