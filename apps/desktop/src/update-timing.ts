/** Main-process scheduling for deferred restarts and payment-safe mandatory updates. */

import type { DesktopUpdateBlocker } from './host-process.ts'
import type { DesktopMessages } from './locale.ts'

const pollMs = 15_000
const idleMs = 60_000
const countdownMs = 60_000

interface TimingOptions {
  inspect(): Promise<readonly DesktopUpdateBlocker[]>
  publish(blocking: boolean, tasks: readonly DesktopUpdateBlocker[] | undefined): void
  canPrompt(): boolean
  prompt(deadline: number, signal: AbortSignal): Promise<boolean>
  install(): Promise<void>
}

/**
 * Combine repeated probes of the same kind without exposing individual task data.
 * @param tasks - Remaining work reported by the Host.
 * @param messages - Shell language for each category.
 * @returns Localized task counts in inspection order.
 */
export function describeUpdateTasks(tasks: readonly DesktopUpdateBlocker[], messages: DesktopMessages): string {
  const counts = new Map<DesktopUpdateBlocker['kind'], number>()
  for (const { kind, count } of tasks) counts.set(kind, (counts.get(kind) ?? 0) + count)
  return Array.from(counts, ([kind, count]) => `${messages[`updateTask_${kind}`]} × ${count}`).join(' · ')
}

/** One local inspection at a time, shared by the mandatory window and an optional restart request. */
export class DesktopUpdateTiming {
  private mandatory = false
  private blocking = false
  private waiting = false
  private idleSince: number | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private countdown: AbortController | undefined
  private generation = 0
  private disposed = false

  /** @param options - Host inspection, shell presentation and version-bound installation. */
  constructor(private readonly options: TimingOptions) {}

  /** Whether the user has queued this release for automatic restart. */
  get pending(): boolean { return this.waiting }

  /**
   * Apply a newer foreground inspection before a pending background check can show the window.
   * @param tasks - Work found when preparing or locking the Host for installation.
   */
  inspected(tasks: readonly DesktopUpdateBlocker[]): void {
    if (this.disposed) return
    this.generation++
    this.report(tasks)
    this.schedule()
  }

  /** Start a fresh idle interval after a user request or a refused admission lock. */
  wait(): void {
    if (this.disposed) return
    this.generation++
    this.waiting = true
    this.resetIdle()
    this.schedule()
  }

  /**
   * @param mandatory - The last verified manifest decision.
   * @param ready - Only the current downloaded release may retain a queued restart.
   */
  sync(mandatory: boolean, ready: boolean): void {
    if (this.disposed) return
    if (mandatory === this.mandatory && (ready || !this.waiting)) return
    if (!ready) this.waiting = false
    this.mandatory = mandatory
    this.generation++
    clearTimeout(this.timer)
    this.resetIdle()
    if (mandatory) void this.poll(this.generation)
    else {
      this.blocking = false
      this.options.publish(false, [])
      this.schedule()
    }
  }

  /** Prevent pending inspections or a countdown from authorizing a restart after quit. */
  dispose(): void {
    this.disposed = true
    this.waiting = false
    this.generation++
    clearTimeout(this.timer)
    this.resetIdle()
  }

  private resetIdle(): void {
    this.idleSince = undefined
    this.countdown?.abort()
    this.countdown = undefined
  }

  private schedule(): void {
    clearTimeout(this.timer)
    if (!this.disposed && (this.mandatory || this.waiting)) {
      this.timer = setTimeout(() => { void this.poll(this.generation) }, pollMs)
    }
  }

  private report(tasks: readonly DesktopUpdateBlocker[] | undefined): void {
    if (tasks !== undefined) this.blocking = this.mandatory && !tasks.some(task => task.kind === 'payment')
    this.options.publish(this.blocking, tasks)
  }

  private async poll(generation: number): Promise<void> {
    const tasks = await this.options.inspect().catch(() => undefined)
    if (generation !== this.generation) return
    this.report(tasks)
    if (!this.waiting || tasks?.length !== 0) this.resetIdle()
    else {
      this.idleSince ??= Date.now()
      if (Date.now() - this.idleSince >= idleMs && this.countdown === undefined && this.options.canPrompt()) {
        void this.confirm().catch((error: unknown) => { console.error(error) })
      }
    }
    this.schedule()
  }

  private async confirm(): Promise<void> {
    const controller = new AbortController()
    this.countdown = controller
    const timeout = setTimeout(() => { controller.abort() }, countdownMs)
    let approved: boolean
    try {
      const accepted = await this.options.prompt(Date.now() + countdownMs, controller.signal)
      if (this.countdown !== controller) return
      approved = accepted || controller.signal.aborted
    } finally {
      clearTimeout(timeout)
      if (this.countdown === controller) {
        this.waiting = false
        this.resetIdle()
        this.options.publish(this.blocking, [])
        this.schedule()
      }
    }
    if (approved && this.options.canPrompt()) await this.options.install()
  }
}
