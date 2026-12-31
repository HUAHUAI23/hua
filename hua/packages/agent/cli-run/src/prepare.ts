/** `dsh hua-run` 启动插件之前的准备：核对参数，独占数据目录，沿用桌面版设置，进入工作区。 */
import { mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseEntryYaml, stringifyEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { claimHuaData, HuaDataInUseError, HuaDbError, huaDatabaseReady } from '@hua/hua-base/migrations'
import { CommanderError } from 'commander'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { forward } from './bridge.ts'
import { recall } from './history.ts'
import { huaRunCommand, wantsJson, type HuaRunOptions } from './command.ts'

/** 数据目录被占用时的退出码。 */
export const EXIT_IN_USE = 3

/** 标明本进程已完成准备的环境变量，值为进程号，子进程继承后不生效。 */
export const PREPARED_ENVIRONMENT = 'HUA_RUN_PREPARED_PID'

/** 启动器随后的动作：直接退出，或带上这些 patch 启动 profile。 */
export type HuaRunPreparation = { readonly exitCode: number } | { readonly patches: readonly string[] }

/** 由命令行决定、不能被桌面版设置改动的插件行。 */
const COMMAND_ROWS = new Set([
  'headless-startup', 'headless-runner', 'hua-run-startup', 'hua-run', 'sandbox-policy',
  'connection', 'webserver', 'web-startup', 'web-runtime',
])

const holderMessages = {
  desktop: 'hua 桌面版正在使用这份数据。请退出桌面版后重试。',
  web: 'dsh hua 浏览器界面正在使用这份数据。请先结束它再重试。',
  cli: '另一个 dsh hua-run 任务正在使用这份数据。请等它结束后重试。',
}

/** 与桌面版 `resolveHuaHome` 相同的规则，两者必须落在同一目录。 */
function huaHome(): string {
  const explicit = process.env.HUA_HOME?.trim()
  if (explicit === '~') return homedir()
  if (explicit?.startsWith('~/') || explicit?.startsWith('~\\')) return resolve(homedir(), explicit.slice(2))
  if (explicit) return resolve(explicit)
  if (process.platform === 'win32') {
    return join(process.env.APPDATA?.trim() || join(homedir(), 'AppData', 'Roaming'), 'Hua')
  }
  return join(homedir(), '.hua')
}

/** 桌面版在自己的 profile 中保存设置。只取各行的配置和关闭状态，不加载用户在桌面版安装的插件。 */
async function desktopSettings(home: string): Promise<string | undefined> {
  const source = join(home, 'profiles', 'hua', 'cordis.patch.yml')
  let text: string
  try {
    text = readFileSync(source, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
  const rows: unknown = parseEntryYaml(text) ?? []
  if (!Array.isArray(rows)) throw new Error('内容不是插件列表')
  const kept = rows.flatMap((row: unknown) => {
    if (typeof row !== 'object' || row === null || 'insert' in row || !('id' in row)) return []
    const { id } = row
    if (typeof id !== 'string' || COMMAND_ROWS.has(id)) return []
    // 桌面补丁会整行替换 profile 的 config。沿用并发等设置，旧任务仍留给桌面版。
    let config = 'config' in row ? row.config : undefined
    if ((id === 'hua-gen-tasks' || id === 'hua-flows') && config !== undefined) {
      if (config !== null && (typeof config !== 'object' || Array.isArray(config))) throw new Error(`${id} 的配置无效`)
      config = { ...config, recoverOnStartup: false }
    }
    const settings = {
      ...config !== undefined ? { config } : {},
      ...'disabled' in row && row.disabled === true ? { disabled: true } : {},
    }
    return Object.keys(settings).length ? [{ id, ...settings }] : []
  })
  const directory = join(home, 'cli')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const target = join(directory, 'desktop-settings.yml')
  await writeFileAtomic(target, stringifyEntryYaml(kept), { mode: 0o600 })
  return target
}

/**
 * 在读取配置和启动插件之前运行一次。成功后本进程独占数据目录到退出，当前目录切换为工作区。
 * @param args - profile 名之后的原始参数。
 * @param patches - 用户用 `--patch` 指定的文件，按切换前的当前目录解析。
 * @returns 需要立即退出时的退出码，或启动 profile 使用的 patch 列表。
 */
export async function prepareHuaRun(args: readonly string[], patches: readonly string[]): Promise<HuaRunPreparation> {
  const json = wantsJson(args)
  const fail = (message: string, exitCode = 1): HuaRunPreparation => {
    if (json) process.stdout.write(`${JSON.stringify({ type: 'error', message })}\n`)
    process.stderr.write(`hua-run: ${message}\n`)
    return { exitCode }
  }

  const parsed: { options?: HuaRunOptions } = {}
  const program = huaRunCommand(options => { parsed.options = options }, process.stdin.isTTY)
    .exitOverride()
    .configureOutput({ writeErr: text => { fail(text.trim().replace(/^error: /u, '')) } })
  try {
    program.parse([...args], { from: 'user' })
  } catch (error) {
    if (!(error instanceof CommanderError)) throw error
    return { exitCode: error.exitCode }
  }

  const overlays = patches.map(file => resolve(file))
  const requested = parsed.options?.workspace ?? process.cwd()
  let workspace: string
  try {
    // 与桌面 Host 的 fs.promises.realpath 一致，展开 Windows 的 8.3 短路径。
    workspace = realpathSync.native(resolve(requested))
    if (!statSync(workspace).isDirectory()) return fail(`工作区不是目录：${requested}`)
  } catch (error) {
    return fail(`无法打开工作区 ${requested}（${error instanceof Error && 'code' in error ? String(error.code) : '未知原因'}）`)
  }

  const home = huaHome()
  process.env.HUA_HOME = home
  process.env.DSH_HOME = join(home, 'dsh')
  // 云端账号依赖桌面主进程，命令行只使用自备密钥的连接，继承的云端地址不生效。
  process.env.HUA_CLOUD_ENVIRONMENT = 'none'

  try {
    await claimHuaData('cli')
  } catch (error) {
    if (!(error instanceof HuaDataInUseError)) throw error
    if (error.holder?.program === 'desktop' && parsed.options) {
      if (patches.length) return fail('桌面版运行时不能加载 --patch，请先退出桌面版。', EXIT_IN_USE)
      try {
        return { exitCode: await forward(home, error.holder.pid, workspace, args, parsed.options) }
      } catch (cause) {
        if (cause instanceof HarnessError) return fail(cause.message, cause.code === 'HUA_RUN_EMPTY_TASK' ? 1 : EXIT_IN_USE)
        return fail('无法连接正在使用数据的桌面版。请确认版本一致，等待桌面版就绪或退出桌面版后重试。', EXIT_IN_USE)
      }
    }
    return fail(error.holder ? holderMessages[error.holder.program] : '另一个 hua 进程正在使用这份数据。请等它结束后重试。', EXIT_IN_USE)
  }
  try {
    if (!huaDatabaseReady()) return fail('hua 的数据需要升级。请先打开一次桌面版，由它备份并升级后再运行。')
  } catch (error) {
    if (!(error instanceof HuaDbError)) throw error
    if (error.code === 'HUA_DB_DATA_INCOMPATIBLE') return fail(error.message)
    if (error.code === 'HUA_DB_MODULE_TOO_NEW') return fail('hua 的数据来自更新的版本。请把桌面版和命令行更新到同一版本。')
    return fail(`无法打开 hua 的数据（${error.code}）。请打开桌面版查看并恢复。`)
  }

  const options = parsed.options
  delete process.env.HUA_RUN_RESUME_PID
  if (options?.continue || options?.resume) {
    try {
      recall(home, workspace, options.sessionId)
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error))
    }
    if (options.resume) process.env.HUA_RUN_RESUME_PID = String(process.pid)
  }

  let settings: string | undefined
  try {
    settings = await desktopSettings(home)
  } catch (error) {
    return fail(`无法读取桌面版设置：${error instanceof Error ? error.message : String(error)}`)
  }
  process.chdir(workspace)
  process.env[PREPARED_ENVIRONMENT] = String(process.pid)
  return { patches: settings === undefined ? overlays : [settings, ...overlays] }
}
