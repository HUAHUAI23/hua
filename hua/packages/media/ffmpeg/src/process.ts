import { join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { Config, RunOptions } from './index.ts'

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
    const child = runtime.spawn({
      argv: command(file, args, niceness),
      cwd: config.resourceRoot,
      env: {
        PATH: bin, LD_LIBRARY_PATH: lib, DYLD_LIBRARY_PATH: lib,
        ...(options.fontConfigFile ? { FONTCONFIG_FILE: options.fontConfigFile } : {}),
        LD_PRELOAD: undefined, DYLD_INSERT_LIBRARIES: undefined,
        ...(process.platform === 'win32' && niceness ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      },
      signal,
      graceMs: config.graceMs,
      stdio: { stdin: 'ignore', stdout: { maxBytes: config.maxOutputBytes }, stderr: { maxBytes: 4096 } },
    })
    const result = await child.done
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
