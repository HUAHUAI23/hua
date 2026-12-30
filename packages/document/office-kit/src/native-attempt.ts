/** Supervision of one POSIX helper launched by the shared LibreOffice Kit patch. */
import { type ChildProcessWithoutNullStreams, execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { OfficeKitError } from './errors.ts'

const run = promisify(execFile)

interface CpuSample {
  at: number
  ticks: Map<string, number>
  report: string
}

async function ticksPerSecond(signal: AbortSignal): Promise<number> {
  if (process.platform !== 'linux') return 100 // macOS ps reports hundredths of a second.
  const { stdout } = await run('/usr/bin/getconf', ['CLK_TCK'], { signal })
  const hz = Number(stdout)
  return Number.isSafeInteger(hz) && hz > 0 ? hz : 0
}

function stalled(before: CpuSample, after: CpuSample, hz: number): boolean {
  if (before.ticks.size !== after.ticks.size) return false
  let delta = 0
  for (const [pid, ticks] of after.ticks) {
    const previous = before.ticks.get(pid)
    if (previous === undefined || ticks < previous) return false
    delta += ticks - previous
  }
  if (!hz) return delta === 0
  // A blocked helper can still wake briefly. Allow less than 1 ms of group CPU per second.
  const cpuMs = delta * 1000 / hz
  return cpuMs < (after.at - before.at) / 1000
}

async function groupCpu(group: number, signal: AbortSignal): Promise<CpuSample | undefined> {
  const at = performance.now()
  const { stdout } = await run('/bin/ps', ['-A', '-o', 'pgid=', '-o', 'pid=', '-o', 'time='], {
    signal, env: { LC_ALL: 'C' },
  })
  const ticks = new Map<string, number>()
  const members: string[] = []
  for (const line of stdout.split('\n')) {
    const [pgid, pid, time] = line.trim().split(/\s+/u)
    if (pgid !== String(group)) continue
    if (!pid || !/^\d+$/u.test(pid) || !time || ticks.has(pid)) return undefined
    if (process.platform === 'linux') {
      // Linux ps truncates to seconds. Fields 14 and 15 count CPU ticks. The suffix starts at field 3.
      const stat = await readFile(`/proc/${pid}/stat`, { encoding: 'utf8', signal })
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      const total = Number(fields[11]) + Number(fields[12])
      if (fields[2] !== pgid || !Number.isSafeInteger(total) || total < 0) return undefined
      ticks.set(pid, total)
      members.push(`${pid}:${total}ticks`)
    } else {
      const match = /^(?:(\d+):)?(\d+):([0-5]\d)\.(\d{2})$/u.exec(time)
      if (!match) return undefined
      const minutes = Number(match[1] ?? 0) * 60 + Number(match[2])
      const total = (minutes * 60 + Number(match[3])) * 100 + Number(match[4])
      if (!Number.isSafeInteger(total)) return undefined
      ticks.set(pid, total)
      members.push(`${pid}:${time}`)
    }
  }
  return members.length ? { at, ticks, report: members.sort().join(',') } : undefined
}

/** The Kit owns termination and waits for close before rejecting the conversion. */
export class NativeAttempt {
  private readonly stop = new AbortController()
  private readonly probes = new AbortController()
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
    let cpu: string | undefined
    let baseline: CpuSample | undefined
    let hz: number | undefined
    const signal = AbortSignal.any([this.signal, this.probes.signal])
    const probe = async () => {
      const since = last
      if (!child.pid) return
      hz ??= await ticksPerSecond(signal).catch(() => 0)
      // A missing sampler or a process exiting during inspection cannot establish a stall.
      const sample = await groupCpu(child.pid, signal).catch(() => undefined)
      if (signal.aborted || since !== last) return
      cpu = baseline && sample ? `${baseline.report}->${sample.report}` : sample?.report
      if (baseline && sample && stalled(baseline, sample, hz)) {
        this.timeout(true)
        return
      }
      baseline = sample
      this.idle?.refresh()
    }
    const progress = () => {
      baseline = undefined
      last = performance.now()
      this.idle?.refresh()
    }
    this.status = () => {
      const now = performance.now()
      const alive = child.exitCode === null && child.signalCode === null
      return `pid=${child.pid} alive=${alive} closed=${closed} elapsedMs=${Math.round(now - start)} idleMs=${Math.round(now - last)} stdinFinished=${stdinFinished} stdoutBytes=${stdoutBytes} groupCpu=${cpu ?? 'unknown'} stderr=${JSON.stringify(stderr)}`
    }
    this.idle = setTimeout(() => { void probe() }, Math.ceil(this.idleMs / 2))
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
      this.probes.abort()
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
    this.probes.abort()
    clearTimeout(this.deadline)
  }
}
