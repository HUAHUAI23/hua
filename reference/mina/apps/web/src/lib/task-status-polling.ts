import { ApiClientError } from './http'

export type TaskPollState = {
  status: 'pending' | 'error' | 'success'
  error: unknown
  errorUpdateCount: number
  dataUpdatedAt: number
}

/** One retry owner for status GETs. Keep retry:false on the query; never resubmit generation. */
export class TaskStatusPolling {
  private scope = ''
  private errorCount = -1
  private dataUpdatedAt = -1
  private attempts = 0
  private delay: number
  constructor(private readonly random = Math.random, private readonly activeIntervalMs = 1500) {
    this.delay = activeIntervalMs
  }

  interval(scope: string, state: TaskPollState, active: boolean): number | false {
    if (scope !== this.scope) {
      this.scope = scope; this.errorCount = -1; this.dataUpdatedAt = -1; this.attempts = 0
      this.delay = this.activeIntervalMs
    }
    if (state.dataUpdatedAt !== this.dataUpdatedAt) {
      this.dataUpdatedAt = state.dataUpdatedAt; this.attempts = 0
      this.delay = this.activeIntervalMs + Math.floor(this.random() * 500)
    }
    if (state.status === 'error') {
      const error = state.error
      if (error instanceof ApiClientError && [400, 401, 403, 404, 422].includes(error.status)) return false
      if (state.errorUpdateCount !== this.errorCount) {
        this.errorCount = state.errorUpdateCount
        const ceiling = Math.min(30_000, 3000 * 2 ** Math.min(this.attempts++, 4))
        this.delay = Math.floor(ceiling * (0.5 + this.random() * 0.5))
        if (error instanceof ApiClientError && Number.isFinite(error.retryAfterSeconds) && error.retryAfterSeconds! > 0) {
          this.delay = Math.min(2_147_483_647, Math.max(this.delay, error.retryAfterSeconds! * 1000))
        }
      }
      return this.delay
    }
    return active ? this.delay : false
  }
}

/** Bound a single status read, without bounding how long its task can keep being polled. */
export async function readTaskStatus<T>(signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(new DOMException('Status request timed out', 'TimeoutError')), 30_000)
  try { return await read(AbortSignal.any([signal, deadline.signal])) }
  finally { clearTimeout(timer) }
}
