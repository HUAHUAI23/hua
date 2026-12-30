/** Host 重启后，按写作运行 ID 向原助手投递尚未确认的结果。 */
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type MessageSource } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { acknowledgeWritingNotice, pendingWritingNotices, writingSessionId, type RunId } from '@hua/playbooks'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'hua-writing-notice': { readonly kind: 'hua-writing-notice'; readonly runs: readonly RunId[] }
  }
}

type Notice = ReturnType<typeof pendingWritingNotices>[number]

/**
 * @param ctx - 已完成链和稿件对账的 Host。
 * @param liveOnly - 命令行只处理本进程已有的会话。
 */
export function restoreWriting(ctx: Context, liveOnly: boolean): void {
  ctx.inject(['playbooks', 'huaDb', 'chains'], host => {
    let stopped = false
    async function deliver(id: SessionId, notices: Notice[]) {
      const resolved = await host.sessionController.resolveAgent(id)
      if ('error' in resolved) {
        host.logger.warn('写作会话恢复失败，保留通知', id, resolved.error.code)
        return
      }
      const { agent } = resolved
      const seen = new Set<RunId>()
      const settled = new Set<string>()
      function collect(source: MessageSource) {
        if (source.kind === 'hua-writing-notice') {
          for (const run of source.runs) seen.add(run)
        }
      }
      for (const event of await agent.session.readEvents(agent.session.inheritedEventCount)) {
        if (event.type === 'agent/inbox/spliced') {
          for (const message of event.data.inserted) collect(message.source)
        } else if (event.type === 'user/message') collect(event.data.source)
        else if (event.type === 'job/settled' && event.data.owner === id && event.data.cause !== 'teardown') {
          settled.add(event.data.jobId)
        }
      }
      if (stopped || host.agents.get(id) !== agent) return
      const confirmed: Notice[] = []
      const missing: Notice[] = []
      for (const notice of notices) {
        try {
          const { jobId } = host.chains.get(notice.chainRunId, id)
          if (jobId && !seen.has(notice.id) && !settled.has(jobId)) missing.push(notice)
          confirmed.push(notice)
        } catch (error) {
          host.logger.warn('写作链无法核对，保留该条通知', notice.id, error)
        }
      }
      if (!confirmed.length) return
      if (missing.length) {
        const lines = missing.map(run => `写作运行 ${run.id} 的恢复状态为 ${run.state}。`)
        const message = createUserMessage({
          source: { kind: 'hua-writing-notice', runs: missing.map(run => run.id) },
          content: [{ type: 'text', text: [...lines, '请用 check_task 核对结果，勿自动重试写作。'].join('\n') }],
        })
        if (agent.status === 'idle') agent.followup(message)
        else agent.inject(message)
      } else if (agent.status === 'idle') {
        const { inbox } = agent
        const pending = [...inbox.nextStep, ...inbox.nextTurn].find(({ source }) =>
          source.kind === 'hua-writing-notice' && source.runs.some(run => confirmed.some(item => item.id === run)))
        if (pending && inbox.remove(pending.id)) agent.followup(pending)
      }
      if (!await host.sessions.flush(agent.session)) {
        host.logger.warn('会话存储未确认写作通知', id)
        return
      }
      for (const notice of confirmed) acknowledgeWritingNotice(host.huaDb, notice.id, id)
    }

    const pending = Map.groupBy(pendingWritingNotices(host.huaDb).filter(notice => {
      if (notice.sessionId === writingSessionId(notice.scriptId)) return true
      host.logger.warn('作品与待投递会话不匹配，保留通知', notice.id)
      return false
    }), notice => notice.sessionId)
    const work = host.agents.withoutInitiator(async () => {
      for (const [id, notices] of pending) {
        if (stopped) return
        if (liveOnly && !host.agents.get(id)) continue
        try {
          await deliver(id, notices)
        } catch (error) {
          host.logger.warn('写作通知投递未确认', id, error)
        }
      }
    })
    host.effect(() => async () => {
      stopped = true
      await work
    }, 'hua-agent-wake.writing')
  })
}
