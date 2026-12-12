import { waitForModelRetry } from './call-policy'
import { ModelCallError } from './model-errors'

/** Settle the worker even if a database driver stops responding. Ownership checks fence a late save. */
export async function waitForModelResultSave<T>(operation: Promise<T>, signal?: AbortSignal, timeoutMs = 30_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let abort: (() => void) | undefined
  try {
    return await new Promise<T>((resolve, reject) => {
      abort = () => reject(signal?.reason ?? new ModelCallError('AI_RESPONSE_PERSIST_FAILED', { phase: 'cancelled' }))
      timer = setTimeout(() => reject(new ModelCallError('AI_RESPONSE_PERSIST_FAILED', { phase: 'persist', timeoutMs })), timeoutMs)
      operation.then(resolve, reject)
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
    })
  } finally {
    clearTimeout(timer)
    if (abort) signal?.removeEventListener('abort', abort)
  }
}

/** Retry an idempotent save, never the model call that produced its content. */
export async function retryModelResultSave<T>(save: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted()
    try { return await waitForModelResultSave(save(), signal) }
    catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      if (attempt >= 3 || !/^(?:40001|40P01|53300|57P01|080\w\w|ECONNRESET|ETIMEDOUT|ECONNREFUSED)$/.test(code)) throw error
      await waitForModelRetry(process.env.NODE_ENV === 'test' ? 0 : 200 * attempt, signal)
    }
  }
}
