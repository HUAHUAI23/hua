/** 已持有数据目录锁的桌面 Host 在自己的工作区、画布和任务服务中执行命令行请求。 */
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmod, realpath, rm, stat } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { HeadlessReport } from '@deepseek-ai/dsh-headless'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subagent'
import { UserQuestionError } from '@deepseek-ai/dsh-user-questions'
import { answerSchema, endpointPath, requestSchema, send } from './bridge.ts'
import { huaRunCommand, wantsJson, type HuaRunOptions } from './command.ts'
import { recall, runHome } from './history.ts'
import { Config, inject as runServices, observeRun, type RunIo } from './index.ts'

export { Config }
export const name = 'hua-desktop-cli'
export const inject = [...runServices.filter(id => id !== 'huaRun'), 'sessions', 'sessionController']

function parseArgs(args: string[], stdin?: string): HuaRunOptions {
  let options: HuaRunOptions | undefined
  const command = huaRunCommand(value => { options = value }, false).exitOverride()
  command.configureOutput({ writeOut: () => {}, writeErr: () => {} })
  command.parse(args, { from: 'user' })
  if (!options) throw new HarnessError('命令行参数无效。', 'HUA_RUN_BAD_REQUEST')
  if (options.permissionMode || options.approvalPolicy) {
    throw new HarnessError('桌面版运行时沿用桌面权限。请去掉 --permission-mode 和 --approval-policy，或先退出桌面版。', 'HUA_RUN_POLICY')
  }
  if (options.resume) return options
  const task = options.task ?? stdin
  if (!task?.trim()) throw new HarnessError('缺少命令行任务。', 'HUA_RUN_EMPTY_TASK')
  return { ...options, task }
}

async function execute(ctx: Context, config: ReturnType<typeof Config>, workspace: string, options: HuaRunOptions, io: RunIo): Promise<number> {
  if (await realpath(workspace) !== workspace || !(await stat(workspace)).isDirectory()) {
    throw new HarnessError('工作区目录已更改，请核对 --workspace。', 'HUA_RUN_WORKSPACE')
  }
  const run = observeRun(ctx, config, options, io)
  if (options.resume) return run.resume(workspace)
  const previous = options.continue || options.sessionId ? recall(runHome(), workspace, options.sessionId)[0] : undefined
  io.signal?.throwIfAborted()
  const directory = await ctx.workspaceRegistry.create(workspace)
  const sessionId = previous ?? (await ctx.sessionController.create({ workspaceId: directory.id, agentPreset: 'hua-general' })).sessionId
  const resolved = await ctx.sessionController.resolveAgent(sessionId)
  if ('error' in resolved) throw new HarnessError('桌面版无法打开原会话，请核对会话 ID。', 'HUA_RUN_SESSION', { cause: resolved.error })
  const { agent } = resolved
  const { header } = agent.session
  if (header.cwd !== workspace || header.parentSession || !directory.sessionIds.includes(sessionId)) {
    throw new HarnessError('原会话与当前工作区不符，请核对 --workspace。', 'HUA_RUN_WORKSPACE')
  }
  const busy = () => new HarnessError('会话正在使用中，请在桌面版查看进度，待空闲后继续。', 'HUA_RUN_BUSY')
  const idle = () => agent.status === 'idle' && ctx.agents.get(sessionId) === agent
  if (!idle()) throw busy()
  await run.prepare(agent)
  io.signal?.throwIfAborted()
  if (!idle()) throw busy()
  if (!options.task) throw new HarnessError('缺少命令行任务。', 'HUA_RUN_EMPTY_TASK')
  const message = createUserMessage({ content: [{ type: 'text', text: options.task }], source: { kind: 'user' } })
  let text = ''
  let reason: SessionEvent<'turn/end'>['data']['reason'] | undefined
  let failure: HarnessError | undefined
  function checkRun(): void {
    io.signal?.throwIfAborted()
    if (failure) throw failure
    if (ctx.agents.get(sessionId) !== agent) throw busy()
  }
  const json = (data: object) => { if (options.json) io.stdout(JSON.stringify(data) + '\n') }
  ctx.on('user-questions/request', async (request, next) => {
    if (!request.agent || !run.ownsSession(request.agent.id)) return next()
    throw new UserQuestionError('命令行无法回答此问题。', 'NO_PROVIDER')
  }, { prepend: true })
  ctx.on('agent/error', event => {
    if (event.agent === agent) failure = new HarnessError('助手执行失败，请在桌面版查看会话。', 'HUA_RUN_AGENT', { cause: event.error })
  })
  ctx.on('session/event', (session, event) => {
    if (session !== agent.session) return
    // 同一会话收到窗口的新消息时，命令行的临时授权立即失效。
    if (event.type === 'user/message' && event.data.source.kind === 'user' && event.data.id !== message.id) {
      run.release()
      failure = busy()
    }
    if (event.type === 'turn/start') reason = undefined
    if (event.type === 'assistant/message') {
      const reply = extractTextContent(event.data.message.content)
      if (reply) {
        text = reply
        json({ type: 'text', text })
      }
    }
    if (event.type === 'turn/end') reason = event.data.reason
  })
  json({ type: 'session', sessionId, cwd: workspace })
  agent.followup(message)
  while (true) {
    await agent.whenIdle()
    checkRun()
    const seq = agent.session.seq
    if (!await ctx.get('subagents')?.waitForTreeWork(agent) && !await run.settle(agent)
      && idle() && agent.session.seq === seq) break
  }
  checkRun()
  await ctx.sessions.flush(agent.session)
  const report: HeadlessReport = { lines: [], fields: {}, exitCode: reason?.kind === 'completed' ? 0 : 1 }
  await run.report(sessionId, workspace, report)
  if (options.json) json({ ...report.fields, type: 'final', sessionId, text, reason: reason ?? null })
  else io.stdout([text, ...report.lines].filter(Boolean).join('\n') + '\n')
  if (reason?.kind === 'error') io.stderr(`hua-run: ${reason.error.code}: ${reason.error.message}\n`)
  return report.exitCode
}

type Dispatch = (workspace: string, options: HuaRunOptions, io: RunIo) => Promise<number>

async function serve(socket: Socket, token: string, dispatch: Dispatch): Promise<void> {
  const disconnected = new AbortController()
  const lines = createInterface({ input: socket, crlfDelay: Infinity })
  const close = () => { disconnected.abort(); lines.close() }
  socket.once('close', close)
  socket.on('error', close)
  let json = false
  try {
    const reader = lines[Symbol.asyncIterator]()
    const first = await reader.next()
    if (first.done) return
    const request = requestSchema.parse(JSON.parse(first.value))
    if (request.token !== token) return
    json = wantsJson(request.args)
    const options = parseArgs(request.args, request.stdin)
    const code = await dispatch(request.workspace, options, {
      desktop: true,
      signal: disconnected.signal,
      stdout: text => { send(socket, { type: 'stdout', text }) },
      stderr: text => { send(socket, { type: 'stderr', text }) },
      interactive: () => request.interactive,
      confirm: async (lines, question, signal) => {
        const id = randomUUID()
        send(socket, { type: 'confirm', id, lines: [...lines], question })
        const reply = await reader.next()
        if (reply.done || signal?.aborted) return 'cancelled'
        const answer = answerSchema.parse(JSON.parse(reply.value))
        return answer.id === id && answer.allowed ? 'allowed-once' : 'rejected'
      },
    })
    send(socket, { type: 'exit', code })
  } catch (error) {
    const message = error instanceof HarnessError ? error.message : '桌面版无法完成命令行任务，请在桌面版核对会话和生成记录。'
    if (json) send(socket, { type: 'stdout', text: JSON.stringify({ type: 'error', message }) + '\n' })
    send(socket, { type: 'stderr', text: `hua-run: ${message}\n` })
    send(socket, { type: 'exit', code: error instanceof HarnessError && error.code === 'HUA_RUN_BUSY' ? 3 : 1 })
  } finally {
    lines.close()
    socket.end()
  }
}

/**
 * 向同一系统用户公布随机命名的本机管道。关闭时撤销端点并断开所有客户端。
 * @param ctx - 持有数据锁的桌面 Host。
 * @param config - 等待结果送达助手的时间限制。
 */
export async function apply(ctx: Context, config: ReturnType<typeof Config>): Promise<void> {
  const token = randomUUID()
  const file = endpointPath(runHome())
  const path = process.platform === 'win32' ? '\\\\.\\pipe\\hua-' + randomUUID() : join(tmpdir(), 'hua-' + randomUUID())
  const sockets = new Set<Socket>()
  let active = false
  const dispatch: Dispatch = async (workspace, options, io) => {
    if (!options.resume && active) throw new HarnessError('桌面版正在执行另一条命令行任务，请等它结束后重试。', 'HUA_RUN_BUSY')
    if (!options.resume) active = true
    const stopped = new AbortController()
    const scope = ctx.plugin(function desktopCommand(child) {
      child.effect(() => () => { stopped.abort() })
    })
    try {
      await scope
      const signal = io.signal ? AbortSignal.any([io.signal, stopped.signal]) : stopped.signal
      return await execute(scope.ctx, config, workspace, options, { ...io, signal })
    } finally {
      if (!options.resume) active = false
      await scope.dispose()
    }
  }
  const server = createServer(socket => {
    sockets.add(socket)
    socket.once('close', () => { sockets.delete(socket) })
    void serve(socket, token, dispatch).catch(() => { socket.destroy() })
  })
  ctx.effect(() => async () => {
    for (const socket of sockets) socket.destroy()
    if (server.listening) await new Promise<void>(done => { server.close(() => { done() }) })
    await rm(file, { force: true })
  })
  server.listen(path)
  await once(server, 'listening')
  if (process.platform !== 'win32') await chmod(path, 0o600)
  await writeFileAtomic(file, JSON.stringify({ version: 1, pid: process.pid, path, token }), { mode: 0o600 })
}
