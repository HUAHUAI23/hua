/** 在终端逐个显示需要用户决定的请求。 */
import { createInterface } from 'node:readline'
import { isatty } from 'node:tty'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'

/** 提问使用的终端，测试时替换。 */
export const internals: {
  /** 标准输入和标准错误都是终端时才能提问。 */
  interactive(): boolean
  ask(question: string, signal: AbortSignal | undefined): Promise<string>
  stderr: { write(text: string): unknown }
} = {
  interactive: () => isatty(process.stdin.fd) && isatty(process.stderr.fd),
  ask: (question, signal) => new Promise(resolve => {
    // 不接管终端按键，Ctrl+C 仍作为信号交给启动器处理。
    const reader = createInterface({ input: process.stdin, output: process.stderr, terminal: false })
    const abort = () => { reader.close() }
    signal?.addEventListener('abort', abort, { once: true })
    reader.once('close', () => {
      signal?.removeEventListener('abort', abort)
      resolve('')
    })
    reader.question(question, answer => {
      resolve(answer)
      reader.close()
    })
  }),
  stderr: process.stderr,
}

/** 显示说明并等待用户决定。 */
export type Confirm = (lines: readonly string[], question: string, signal?: AbortSignal) => Promise<ApprovalOutcome>

/**
 * 建立按到达顺序提问的函数，同一时刻终端上只有一个问题。
 * @returns 提问函数。只有明确输入 y 或 yes 才同意，关闭输入视为拒绝。停止后忽略迟到的答复。
 */
export function createConfirm(): Confirm {
  let queue: Promise<unknown> = Promise.resolve()
  return (lines, question, signal) => {
    const turn = queue.then(async (): Promise<ApprovalOutcome> => {
      if (signal?.aborted) return 'cancelled'
      internals.stderr.write(`\n${lines.join('\n')}\n`)
      const answer = await internals.ask(`${question}输入 y 同意，其他输入都算拒绝：`, signal)
      signal?.throwIfAborted()
      return /^y(?:es)?$/iu.test(answer.trim()) ? 'allowed-once' : 'rejected'
    }).catch((): ApprovalOutcome => 'cancelled')
    queue = turn
    return turn
  }
}
