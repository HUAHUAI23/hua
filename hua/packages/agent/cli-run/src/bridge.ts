/** 桌面 Host 的本机管道。客户端只传递任务和本次终端决策，不传递 profile、插件或环境变量。 */
import { readFile } from 'node:fs/promises'
import { createConnection, type Socket } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'
import type { HuaRunOptions } from './command.ts'
import { createConfirm, internals } from './confirm.ts'

const endpoint = z.strictObject({
  version: z.literal(1), pid: z.number().int().positive(), path: z.string().min(1), token: z.uuid(),
})

export const requestSchema = z.strictObject({
  token: z.uuid(), interactive: z.boolean(), workspace: z.string().min(1), args: z.array(z.string()),
  stdin: z.string().optional(),
})

export const answerSchema = z.strictObject({ id: z.uuid(), allowed: z.boolean() })

const response = z.discriminatedUnion('type', [
  z.strictObject({ type: z.enum(['stdout', 'stderr']), text: z.string() }),
  z.strictObject({ type: z.literal('confirm'), id: z.uuid(), lines: z.array(z.string()), question: z.string() }),
  z.strictObject({ type: z.literal('exit'), code: z.number().int().min(0).max(3) }),
])

/** @param home - 本机数据目录。 @returns 仅当前用户可读的端点记录路径。 */
export function endpointPath(home: string): string {
  return join(home, 'cli', 'desktop.json')
}

/** @param socket - 已连接的本机管道。 @param frame - 单条消息。 */
export function send(socket: Socket, frame: z.infer<typeof response> | z.infer<typeof requestSchema> | z.infer<typeof answerSchema>): void {
  if (socket.writable) socket.write(JSON.stringify(frame) + '\n')
}

async function readTask(): Promise<string> {
  const chunks: string[] = []
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) chunks.push(String(chunk))
  const task = chunks.join('')
  if (!task.trim()) throw new HarnessError('标准输入中没有任务。', 'HUA_RUN_EMPTY_TASK')
  return task
}

/**
 * 只连接持有数据锁的桌面进程。发出请求后即使断线也不能改用本机执行或重试。
 * @param home - 本机数据目录。
 * @param pid - 数据目录锁的持有人。
 * @param workspace - 绝对工作区路径。
 * @param args - 已校验的 hua-run 参数。
 * @param options - 解析后的参数。
 * @returns 桌面 Host 报告的退出码。
 */
export async function forward(home: string, pid: number, workspace: string, args: readonly string[], options: HuaRunOptions): Promise<number> {
  const address = endpoint.parse(JSON.parse(await readFile(endpointPath(home), 'utf8')))
  if (address.pid !== pid) throw new HarnessError('桌面版正在重新启动。', 'HUA_RUN_STALE_HOST')
  const stdin = options.task === undefined && !options.resume ? await readTask() : undefined
  const socket = createConnection(address.path)
  const abort = new AbortController()
  const interrupt = () => { abort.abort(); socket.destroy() }
  const confirm = createConfirm()
  process.once('SIGINT', interrupt)
  const lines = createInterface({ input: socket, crlfDelay: Infinity })
  const closed = new AbortController()
  socket.once('close', () => { closed.abort(); lines.close() })
  const state = { submitted: false }
  let cause: unknown
  try {
    socket.once('connect', () => {
      state.submitted = true
      send(socket, { token: address.token, workspace, args: [...args], interactive: internals.interactive(), stdin })
    })
    for await (const line of lines) {
      const frame = response.parse(JSON.parse(line))
      switch (frame.type) {
        case 'stdout': process.stdout.write(frame.text); break
        case 'stderr': process.stderr.write(frame.text); break
        case 'exit': return frame.code
        case 'confirm': {
          const decision = await confirm(frame.lines, frame.question, closed.signal)
          send(socket, { id: frame.id, allowed: decision === 'allowed-once' })
          break
        }
      }
    }
  } catch (error) {
    cause = error
  } finally {
    process.off('SIGINT', interrupt)
    lines.close()
    socket.destroy()
  }
  if (abort.signal.aborted) return 130
  if (state.submitted) throw new HarnessError('与桌面版的连接中断，任务可能已提交。请用 --resume 核对结果，不要重新提交。', 'HUA_RUN_INTERRUPTED', { cause })
  throw new HarnessError('未连接到桌面版。', 'HUA_RUN_UNAVAILABLE', { cause })
}
