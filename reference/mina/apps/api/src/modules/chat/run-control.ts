/** A deadline must settle the caller even when a transport ignores cancellation. */
export const withAbort = <T>(operation: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error('Operation cancelled.'))
    if (signal.aborted) { operation.catch(() => undefined); abort(); return }
    signal.addEventListener('abort', abort, { once: true })
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })

export interface AssistantRunControl {
  signal: AbortSignal
  deadlineAt: number
  /** Checks the durable attempt before an effect, not just the local signal. */
  assertActive(): Promise<void>
}
