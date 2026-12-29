/** Supervision of one POSIX helper launched by the shared LibreOffice Kit patch. */
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { OfficeKitError } from './errors.ts'

/** The Kit owns termination and waits for close before rejecting the conversion. */
export class NativeAttempt {
  private readonly stop = new AbortController()
  private idle?: NodeJS.Timeout
  private readonly deadline: NodeJS.Timeout
  private status = () => 'no native helper started'
  readonly signal: AbortSignal
  stalled = false

  constructor(parent: AbortSignal, remainingMs: number, private readonly idleMs: number) {
    this.signal = AbortSignal.any([parent, this.stop.signal])
    this.deadline = setTimeout(() => { this.timeout(false) }, remainingMs)
  }

  /** Observe progress without consuming the Kit's response or logging rendered image data. */
  readonly onNativeSpawn = (child: ChildProcessWithoutNullStreams): void => {
    const start = performance.now()
    let last = start
    let stderr = ''
    let stdoutBytes = 0
    let stdinFinished = false
    let closed = false
    const progress = () => {
      last = performance.now()
      this.idle?.refresh()
    }
    this.status = () => {
      const now = performance.now()
      const alive = child.exitCode === null && child.signalCode === null
      return `pid=${child.pid} alive=${alive} closed=${closed} elapsedMs=${Math.round(now - start)} idleMs=${Math.round(now - last)} stdinFinished=${stdinFinished} stdoutBytes=${stdoutBytes} stderr=${JSON.stringify(stderr)}`
    }
    this.idle = setTimeout(() => { this.timeout(true) }, this.idleMs)
    child.stdin.once('finish', () => {
      stdinFinished = true
      progress()
    })
    child.stdout.on('data', (chunk: string | Buffer) => {
      stdoutBytes += Buffer.byteLength(chunk)
      progress()
    })
    child.stderr.on('data', (chunk: string | Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-512)
      progress()
    })
    child.once('close', () => {
      closed = true
      clearTimeout(this.idle)
    })
  }

  private timeout(stalled: boolean): void {
    if (this.signal.aborted) return
    this.stalled = stalled
    this.stop.abort(new OfficeKitError('timeout', 'LibreOffice conversion timed out.', { cause: new Error(this.status()) }))
  }

  /** Release both clocks after the Kit settles, including worker and startup failures. */
  dispose(): void {
    clearTimeout(this.idle)
    clearTimeout(this.deadline)
  }
}
