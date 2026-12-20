import { AsyncLocalStorage } from 'node:async_hooks'
import { join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { Config, RunOptions } from './index.ts'

const lease = new AsyncLocalStorage<string>()

/**
 * 将本次异步操作内的编码与探测绑定到私有文件，包含经 MED 发起的探测。
 * @param path - 本次执行独占的文件，POSIX 上删除它会终止仍在运行的命令。
 * @param work - 包含全部受管命令的操作。
 * @returns 操作的结果。
 */
export function withFfmpegLease<T>(path: string, work: () => Promise<T>): Promise<T> {
  return process.platform === 'win32' ? work() : lease.run(path, work)
}

// POSIX 上 Host 崩溃会关闭管道。重启时也可撤销该代次的文件。
// 只有启动命令的监护进程持有子进程句柄，等它退出后才结束。
const posixGuardian = `
  const [path, file, ...args] = process.argv.slice(1)
  const watcher = require('node:fs').watch(path)
  const child = require('node:child_process').spawn(file, args, { stdio: ['ignore', 'inherit', 'inherit'] })
  const stop = () => child.kill('SIGKILL')
  watcher.once('change', stop).once('error', stop)
  process.stdin.once('end', stop).once('error', stop).resume()
  child.once('error', () => { process.exitCode = 1 })
  child.once('close', code => {
    watcher.close()
    process.stdin.destroy()
    process.exitCode = code ?? 1
  })
`

// Windows children inherit the launcher's below-normal or idle priority class.
// Keep the launcher and its child in the same subprocess-managed Windows job.
const windowsNice = `
  const [priority, file, ...args] = process.argv.slice(1)
  require('node:os').setPriority(Number(priority))
  const result = require('node:child_process').spawnSync(file, args, { stdio: 'inherit', windowsHide: true })
  process.exitCode = result.status ?? 1
`

function command(file: string, args: readonly string[], niceness: number) {
  if (!niceness) return [file, ...args]
  if (process.platform === 'win32') {
    return [process.execPath, '--input-type=commonjs', '-e', windowsNice, '--', String(niceness), file, ...args]
  }
  return ['/usr/bin/nice', '-n', String(niceness), file, ...args]
}

/** Run one verified executable and retain only bounded, complete text output. */
export async function execute(runtime: SubprocessRuntime, config: Config, stop: AbortSignal,
  file: string, args: readonly string[], options: RunOptions): Promise<string> {
  const timeoutMs = options.timeoutMs ?? config.timeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) throw new RangeError('Invalid timeoutMs')
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = AbortSignal.any(options.signal ? [options.signal, stop, timeout] : [stop, timeout])
  const niceness = options.niceness ?? config.niceness
  if (!Number.isInteger(niceness) || niceness < 0 || niceness > 19) throw new RangeError('Invalid niceness')
  const lib = join(config.resourceRoot, 'lib')
  const bin = join(config.resourceRoot, 'bin')
  signal.throwIfAborted()
  try {
    const path = lease.getStore()
    const argv = command(file, args, niceness)
    const child = runtime.spawn({
      argv: path ? [process.execPath, '--input-type=commonjs', '-e', posixGuardian, '--', path, ...argv] : argv,
      cwd: config.resourceRoot,
      env: {
        PATH: bin, LD_LIBRARY_PATH: lib, DYLD_LIBRARY_PATH: lib, LC_ALL: 'C',
        ...(options.fontConfigFile ? { FONTCONFIG_FILE: options.fontConfigFile } : {}),
        LD_PRELOAD: undefined, DYLD_INSERT_LIBRARIES: undefined,
        ...(path || (process.platform === 'win32' && niceness) ? { ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: undefined } : {}),
      },
      signal,
      graceMs: config.graceMs,
      stdio: { stdin: path ? 'pipe' : 'ignore', stdout: { maxBytes: config.maxOutputBytes }, stderr: { maxBytes: 4096 } },
    })
    const result = await child.done
    if (result.exitCode !== null && result.exitCode !== 0) {
      // FFmpeg 的退出码没有唯一对应的 errno。只识别诊断行末的系统错误，排除缩进的媒体元数据。
      const stderr = child.collected.stderr?.readFrom(0).text
      if (stderr && /^(?:\S[^\r\n]*: )?No space left on device$/m.test(stderr)) {
        throw new HarnessError('Insufficient space for FFmpeg output', 'HUA_FFMPEG_NO_SPACE')
      }
    }
    const output = child.collected.stdout?.readFrom(0)
    if (result.exitCode !== 0 || !output || output.lossy) {
      throw new HarnessError('FFmpeg failed or exceeded the output limit', 'HUA_FFMPEG_FAILED')
    }
    return output.text
  } finally {
    signal.throwIfAborted()
  }
}

/** FFmpeg resets codec options at each input and output file. */
export function limitedArgs(args: readonly string[], threads: number) {
  const count = String(threads)
  const limited = ['-nostdin', '-cpucount', count, '-filter_threads', count, '-filter_complex_threads', count]
  for (const arg of args) {
    if (/^--?(?:threads|cpucount|filter_threads|filter_complex_threads)(?:[:=]|$)/.test(arg)) {
      throw new RangeError('Thread limits are set by @hua/ffmpeg')
    }
    if (arg === '-i') limited.push('-threads', count)
    limited.push(arg)
  }
  const lastInput = limited.lastIndexOf('-i')
  if (lastInput >= 0) limited.splice(lastInput + 2, 0, '-threads', count)
  return limited
}
