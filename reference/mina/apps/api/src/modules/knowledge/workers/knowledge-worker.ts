import type { ClaimedKnowledgeJob, KnowledgeJobKind, KnowledgeJobsRepository } from '../repositories/knowledge-jobs.repository'

export interface KnowledgeJobHandler {
  /** Resolve only after all output/checkpoints have committed with the lease fence. */
  run(claim: ClaimedKnowledgeJob, signal: AbortSignal): Promise<void>
}
export class KnowledgeJobFailure extends Error {
  constructor(readonly code: string, readonly retryable = false) { super(code) }
}
export interface KnowledgeWorkerOptions {
  owner?: string
  concurrency?: number
  leaseMs?: number
  heartbeatMs?: number
  pollMs?: number
  maxAttempts?: number
  /** Reconcile durable work before polling; failure must not block other jobs. */
  prepare?(): Promise<unknown>
  report?(error: unknown, jobId?: string): void
}

/** A process-local bounded consumer of the durable queue. Jobs/checkpoints never
 * live only in these promises. A crashed process is recovered after lease expiry. */
export class KnowledgeWorker {
  private accepting = false
  private timer: ReturnType<typeof setInterval> | undefined
  private preparing: Promise<void> | undefined
  private readonly active = new Map<Promise<void>, AbortController>()
  private readonly owner: string
  private readonly leaseMs: number
  private readonly heartbeatMs: number
  private readonly concurrency: number
  constructor(private readonly jobs: KnowledgeJobsRepository, private readonly handlers: Partial<Record<KnowledgeJobKind, KnowledgeJobHandler>>, private readonly options: KnowledgeWorkerOptions = {}) {
    this.owner = options.owner ?? `knowledge-${crypto.randomUUID()}`
    this.leaseMs = Math.max(100, options.leaseMs ?? 60_000)
    this.heartbeatMs = Math.max(25, Math.min(options.heartbeatMs ?? 15_000, this.leaseMs / 3))
    this.concurrency = Math.min(8, Math.max(1, options.concurrency ?? 2))
  }
  start() {
    if (this.accepting) return
    this.accepting = true
    this.timer = setInterval(() => { void this.tick() }, this.options.pollMs ?? 15_000)
    this.timer.unref?.()
    void this.tick()
  }
  stop() { this.accepting = false; if (this.timer) clearInterval(this.timer); this.timer = undefined }
  abort() { this.stop(); for (const controller of this.active.values()) controller.abort(new KnowledgeJobFailure('KNOWLEDGE_WORKER_STOPPED', true)) }
  async drain(timeoutMs: number): Promise<boolean> {
    this.stop()
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([Promise.allSettled([...this.active.keys(), ...(this.preparing ? [this.preparing] : [])]).then(() => true), new Promise<boolean>(resolve => { timeout = setTimeout(() => resolve(false), Math.max(1, timeoutMs)) })])
    } finally { if (timeout) clearTimeout(timeout) }
  }
  async tick(): Promise<void> {
    if (!this.accepting) return
    if (this.options.prepare) {
      this.preparing ??= Promise.resolve().then(() => this.options.prepare!()).then(() => {}).catch(error => this.options.report?.(error)).finally(() => { this.preparing = undefined })
      await this.preparing
    }
    const launched: Promise<void>[] = []
    while (this.accepting && this.active.size < this.concurrency) {
      const controller = new AbortController()
      let claimed = false
      const work = this.runOne(controller).then(value => { claimed = value }).catch(error => this.options.report?.(error)).finally(() => {
        this.active.delete(work)
        // Drain ready work promptly; an empty scan waits for the next poll/wake.
        if (claimed && this.accepting) queueMicrotask(() => { void this.tick() })
      })
      this.active.set(work, controller); launched.push(work)
    }
    await Promise.all(launched)
  }
  private async runOne(controller: AbortController): Promise<boolean> {
    const claim = await this.jobs.claim(this.owner, Object.keys(this.handlers) as KnowledgeJobKind[], this.leaseMs)
    if (!claim) return false
    let lost = false, heartbeat: Promise<void> | undefined
    const pulse = () => {
      if (heartbeat || lost) return
      heartbeat = this.jobs.heartbeat(claim.lease, this.leaseMs).then(result => {
        if (!result.valid || result.cancelRequested) {
          lost = !result.valid
          controller.abort(new KnowledgeJobFailure(result.cancelRequested ? 'KNOWLEDGE_JOB_CANCELED' : 'KNOWLEDGE_LEASE_LOST'))
        }
      }).catch(() => {
        // Uncertain ownership is a fence failure, never permission to keep calling.
        lost = true; controller.abort(new KnowledgeJobFailure('KNOWLEDGE_LEASE_LOST'))
      }).finally(() => { heartbeat = undefined })
    }
    const timer = setInterval(pulse, this.heartbeatMs)
    try {
      if (!this.accepting || controller.signal.aborted) throw new KnowledgeJobFailure('KNOWLEDGE_WORKER_STOPPED', true)
      if (claim.job.attempt > (this.options.maxAttempts ?? 3)) throw new KnowledgeJobFailure('KNOWLEDGE_RETRY_EXHAUSTED')
      await this.handlers[claim.job.kind]!.run(claim, controller.signal)
      if (!lost) await this.jobs.finish(claim.lease)
    } catch (error) {
      if (!lost) {
        const failure = error instanceof KnowledgeJobFailure ? error : controller.signal.reason instanceof KnowledgeJobFailure ? controller.signal.reason : new KnowledgeJobFailure('KNOWLEDGE_JOB_FAILED')
        const retry = failure.retryable && claim.job.attempt < (this.options.maxAttempts ?? 3)
        const delay = Math.min(60_000, 1000 * 2 ** Math.max(0, claim.job.attempt - 1)) + Math.floor(Math.random() * 250)
        try { await this.jobs.fail(claim.lease, failure.code, retry ? delay : undefined) }
        catch (settlementError) { this.options.report?.(settlementError, claim.job.id) }
      }
    } finally { clearInterval(timer); await heartbeat }
    return true
  }
}
