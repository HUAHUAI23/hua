import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { setPriority } from 'node:os'
import { requestDeadline } from '../http/abortable-response'

/** A child that grew past its memory budget; it was killed before the container's own limit was reached. */
export class ProcessMemoryLimitError extends Error {
  override readonly name = 'ProcessMemoryLimitError'
  constructor(readonly command: string, readonly limitBytes: number, readonly rssBytes: number) {
    super(`${command} used ${Math.round(rssBytes / 1024 ** 2)} MiB, over its ${Math.round(limitBytes / 1024 ** 2)} MiB budget, and was stopped.`)
  }
}

export interface CommandStats {
  wallMs: number
  /** Largest resident memory seen while it ran; absent where /proc is not readable. */
  peakRssBytes?: number
}

const MEMORY_SAMPLE_MS = 250
const FIRST_SAMPLE_MS = 50

/** Resident memory of one process from /proc; undefined where that is not available (not Linux, already gone). */
export const residentBytes = async (pid: number): Promise<number | undefined> => {
  const status = await readFile(`/proc/${pid}/status`, 'utf8').catch(() => undefined)
  const kib = status?.match(/^VmRSS:\s+(\d+)\s+kB/m)?.[1]
  return kib ? Number(kib) * 1024 : undefined
}

/** No shell or detached children. Wait for close before callers remove files or release a slot. */
export async function runBoundedCommand(command: string, args: string[], options: {
  signal?: AbortSignal
  timeoutMs: number
  killGraceMs?: number
  /** Kill the child when its resident memory passes this many bytes. */
  maxRssBytes?: number
  /** Scheduling niceness for the child (0–19); higher leaves the CPU to the API's own requests first. */
  niceness?: number
}): Promise<CommandStats> {
  options.signal?.throwIfAborted()
  const deadline = requestDeadline(options.timeoutMs, options.signal)
  const started = Date.now()
  let peakRssBytes: number | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] })
      let stderr = Buffer.alloc(0)
      let failure: Error | undefined
      let exited = false
      let killTimer: ReturnType<typeof setTimeout> | undefined
      let sampler: ReturnType<typeof setTimeout> | undefined
      const stop = () => {
        if (exited) return
        child.kill('SIGTERM')
        killTimer = setTimeout(() => { if (!exited) child.kill('SIGKILL') }, options.killGraceMs ?? 1_000)
      }
      const abort = () => stop()
      if (child.pid && options.niceness) {
        try { setPriority(child.pid, options.niceness) } catch { /* Not permitted here: the child runs at normal priority. */ }
      }
      if (child.pid) {
        const pid = child.pid
        const sample = () => {
          void residentBytes(pid).then(rss => {
            if (exited) return
            if (rss !== undefined) {
              peakRssBytes = Math.max(peakRssBytes ?? 0, rss)
              if (options.maxRssBytes && rss > options.maxRssBytes && !failure) {
                failure = new ProcessMemoryLimitError(command, options.maxRssBytes, rss)
                child.kill('SIGKILL')
                return
              }
            }
            sampler = setTimeout(sample, MEMORY_SAMPLE_MS)
            sampler.unref()
          })
        }
        sampler = setTimeout(sample, FIRST_SAMPLE_MS)
        sampler.unref()
      }
      child.stderr.on('data', chunk => { stderr = Buffer.concat([stderr, Buffer.from(chunk)]).subarray(-8_192) })
      child.once('error', error => { failure ??= error })
      child.once('exit', () => { exited = true; clearTimeout(killTimer) })
      child.once('close', code => {
        exited = true
        clearTimeout(killTimer)
        clearTimeout(sampler)
        deadline.signal.removeEventListener('abort', abort)
        if (failure) reject(failure)
        else if (deadline.signal.aborted) reject(deadline.signal.reason)
        else if (code !== 0) reject(new Error(`${command} failed with exit code ${code}: ${stderr.toString().trim()}`))
        else resolve()
      })
      if (deadline.signal.aborted) abort()
      else deadline.signal.addEventListener('abort', abort, { once: true })
    })
  } finally { deadline.dispose() }
  return { wallMs: Date.now() - started, ...(peakRssBytes !== undefined ? { peakRssBytes } : {}) }
}
