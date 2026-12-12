/** Runs the bundled media tools with a hard deadline and bounded captured output. */
import { spawn } from 'node:child_process'

export interface MediaCommandResult {
  stderr: string
  stdout: string
}

const MAX_CAPTURED_OUTPUT_CHARS = 8_000
const MAX_FULL_STDERR_CHARS = 4 * 1024 * 1024

/**
 * A media tool that hangs would hold the request (and, for chat, the model call
 * behind it) open for as long as the process lives, so every invocation carries
 * its own deadline and is killed rather than waited on.
 */
export const runMediaCommand = (
  command: 'ffmpeg' | 'ffprobe',
  args: string[],
  timeoutMs: number,
  /** `keepStderr: 'all'` keeps up to 4 MB of stderr, for filters that report on every frame they pick (showinfo, silencedetect). */
  options: { keepStderr?: 'tail' | 'all'; signal?: AbortSignal } = {},
): Promise<MediaCommandResult> =>
  new Promise((resolve, reject) => {
    if (options.signal?.aborted) { reject(options.signal.reason); return }
    let timedOut = false
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    let stdout = ''
    let settled = false
    let timeout: ReturnType<typeof setTimeout>
    const settle = (action: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      options.signal?.removeEventListener('abort', abort)
      action()
    }
    const abort = () => child.kill('SIGKILL')
    options.signal?.addEventListener('abort', abort, { once: true })
    timeout = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      stdout = `${stdout}${String(chunk)}`.slice(-MAX_CAPTURED_OUTPUT_CHARS)
    })
    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${String(chunk)}`.slice(-(options.keepStderr === 'all' ? MAX_FULL_STDERR_CHARS : MAX_CAPTURED_OUTPUT_CHARS))
    })
    child.on('error', (error) => {
      settle(() => reject(error))
    })
    child.on('close', (code) => {
      if (options.signal?.aborted) { settle(() => reject(options.signal!.reason)); return }
      if (timedOut) { settle(() => reject(new Error(`${command} timed out.`))); return }
      if (code === 0) {
        settle(() => resolve({ stderr, stdout }))
        return
      }
      settle(() => reject(new Error(`${command} failed with exit code ${code}: ${stderr.trim().slice(-2_000)}`)))
    })
  })
