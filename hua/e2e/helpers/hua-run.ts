/** 用构建好的 `dsh` 运行 `hua-run`，与桌面版用例共用模拟厂商。 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const cli = resolve(import.meta.dirname, '../../../apps/cli/lib/bin.js')

export interface HuaRunResult {
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  readonly stdout: string
  readonly stderr: string
}

export interface HuaRunOptions {
  /** `HUA_HOME`，内含 `configureByok` 写好的 `providers.yml`。 */
  readonly home: string
  readonly workspace: string
  readonly env: Readonly<Record<string, string>>
  /** 在伪终端中运行并依次回答确认，输出合并到 `stdout`。省略时三个标准流都不是终端。 */
  readonly answers?: readonly string[]
  /** 模拟厂商已由桌面 Host 加载。 */
  readonly desktop?: boolean
  readonly onStart?: (child: ChildProcess) => void
}

const timeoutMs = 40_000

const quote = (value: string) => `'${value.replaceAll("'", String.raw`'\''`)}'`

/**
 * 运行一次任务并等待退出。
 * @param args - `hua-run` 之后的参数。
 * @param options - 数据目录、工作区和模拟厂商。
 * @returns 退出码和完整输出。
 */
export async function huaRun(args: readonly string[], options: HuaRunOptions): Promise<HuaRunResult> {
  const { home, workspace, env, answers, onStart } = options
  const command = [process.execPath, cli, 'hua-run', ...options.desktop ? [] : ['--patch', join(home, 'providers.yml')], ...args]
  // dsh 自己的选项写在 profile 名之后、任务参数之前。
  const child = answers
    ? spawn('script', ['-qefc', command.map(quote).join(' '), '/dev/null'], { cwd: workspace, env: { ...process.env, ...env, HOME: home, HUA_HOME: home } })
    : spawn(command[0]!, command.slice(1), { cwd: workspace, env: { ...process.env, ...env, HOME: home, HUA_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  let answered = 0
  child.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString()
    if (answers && stdout.split('其他输入都算拒绝').length - 1 > answered && answered < answers.length) {
      child.stdin?.write(`${answers[answered++]}\n`)
    }
  })
  child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
  onStart?.(child)
  return new Promise((done, reject) => {
    // 用例超时不会结束子进程，所以在这里结束，并给出已有的输出。
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`hua-run 在 ${timeoutMs / 1000} 秒内没有结束\nstdout:\n${stdout}\nstderr:\n${stderr}`))
    }, timeoutMs)
    child.once('error', reject)
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      done({ code, signal, stdout, stderr })
    })
  })
}

/**
 * 读取 profile 组合后的插件行，不启动插件。
 * @param profile - 内置 profile 名。
 * @param home - 空的 `HUA_HOME`。
 * @returns 启用的插件包名。按条件启用的行也算启用。
 */
export async function enabledPlugins(profile: string, home: string): Promise<ReadonlySet<string>> {
  const { stdout } = await promisify(execFile)(process.execPath, [cli, '--profile', profile, '--dump-config'], {
    env: { ...process.env, HOME: home, HUA_HOME: home, DSH_HOME: join(home, 'dsh') }, maxBuffer: 64 * 1024 * 1024,
  })
  const names = new Set<string>()
  for (const row of stdout.split(/^- /mu).slice(1)) {
    const name = /^ {0,2}name: ['"]?([^'"\s]+)/mu.exec(row)?.[1]
    if (name && !/^ {2}disabled: true$/mu.test(row)) names.add(name)
  }
  return names
}

/** `--json` 的最后一行。 */
export interface HuaRunFinal {
  readonly type: 'final'
  readonly sessionId: string
  readonly workspace: string
  readonly text: string
  readonly reason: { readonly kind: string } | null
  readonly canvases: readonly { readonly id: string; readonly title: string }[]
  readonly files: readonly string[]
  readonly exported?: readonly string[]
  readonly tasks: readonly { readonly id: string; readonly status: string; readonly files: readonly string[] }[]
  readonly error?: { readonly code: string; readonly message: string }
}

/** @param result - 带 `--json` 的运行结果。 @returns 结尾事件，标准输出必须每行都是 JSON。 */
export function finalOf({ stdout }: HuaRunResult): HuaRunFinal {
  const events = stdout.trim().split('\n').map(line => JSON.parse(line) as { readonly type: string })
  const last = events.at(-1)
  if (last?.type !== 'final') throw new Error(`Missing final event: ${stdout}`)
  return last as HuaRunFinal
}
