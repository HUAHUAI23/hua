/** 随桌面版安装的 dsh 在持有数据目录锁时启动同一可执行文件，每次请求使用独立的父子进程 IPC。 */
import { spawn, type ChildProcess } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { HuaKeychainError } from './errors.ts'
import type { SafeStorage } from './index.ts'

const inherited = new Set([
  'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL',
])

function unavailable(): HuaKeychainError {
  return new HuaKeychainError('HUA_KEYCHAIN_DESKTOP_CLI_UNAVAILABLE')
}

/** 只有进程正常退出并且授权仍有效，才将解密结果交给凭据服务。 */
export class DesktopCliStorage implements SafeStorage {
  #pending = Promise.resolve()
  #disposed = false
  #active?: ChildProcess | undefined

  constructor(
    private readonly home: string,
    private readonly connect: (child: ChildProcess) => SafeStorage & { dispose(): void },
  ) {}

  encryptString(): Promise<never> { return Promise.reject(unavailable()) }

  decryptString(ciphertext: Buffer): Promise<string> {
    // 并行的模型请求不能同时启动两个争用 Electron 单实例锁的进程。
    const operation = this.#pending.then(() => this.#read(ciphertext))
    this.#pending = operation.then(() => undefined, () => undefined)
    return operation.catch(() => { throw unavailable() })
  }

  /** 停止新请求，等待当前子进程退出并拒绝排队的请求。 */
  async dispose(): Promise<void> {
    this.#disposed = true
    this.#active?.kill('SIGKILL')
    await this.#pending
  }

  #assertActive(): void {
    if (this.#disposed) throw unavailable()
  }

  async #read(ciphertext: Buffer): Promise<string> {
    this.#assertActive()
    if (process.env.HUA_RUN_PREPARED_PID !== String(process.pid)
      || !process.versions.electron || process.env.ELECTRON_RUN_AS_NODE !== '1'
      || !process.argv[1]?.endsWith(join('app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js'))) {
      throw unavailable()
    }
    const path = join(this.home, 'cli-credentials.grant')
    const grant = await readFile(path)
    this.#assertActive()
    if (!grant.length) throw unavailable()
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => inherited.has(key.toUpperCase())))
    const args = ['--hua-cli-credentials']
    const userData = process.env.DSH_DESKTOP_USER_DATA_DIR
    if (userData !== undefined) {
      if (!isAbsolute(userData)) throw unavailable()
      args.push(`--user-data-dir=${userData}`)
    }
    const child = spawn(process.execPath, args, {
      cwd: this.home, env: { ...env, HUA_HOME: this.home }, windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'], timeout: 30_000, killSignal: 'SIGKILL',
    })
    this.#active = child
    const client = this.connect(child)
    const closed = new Promise<boolean>(resolve => {
      child.once('error', () => { client.dispose() })
      child.once('close', (code, signal) => {
        client.dispose()
        resolve(code === 0 && signal === null)
      })
    })
    try {
      const plaintext = await client.decryptString(ciphertext)
      if (!await closed || !grant.equals(await readFile(path))) throw unavailable()
      this.#assertActive()
      return plaintext
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await closed
      this.#active = undefined
    }
  }
}
