/**
 * Ordered map with a fixed worker-pool concurrency limit.
 *
 * The first failure is the result of the whole map, so nothing new is started after it: items
 * already in flight run out, and the rest are never asked for.
 */
export const mapWithConcurrency = async <T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> => {
  const results: R[] = new Array<R>(items.length)
  let nextIndex = 0
  let failed = false
  const runWorker = async (): Promise<void> => {
    while (!failed && nextIndex < items.length) {
      const currentIndex = nextIndex
      nextIndex += 1
      try { results[currentIndex] = await worker(items[currentIndex] as T, currentIndex) }
      catch (error) { failed = true; throw error }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runWorker))
  return results
}

/**
 * Ordered worker-pool map for fan-out work where one item is allowed to fail
 * independently. The regular map above deliberately aborts on the first
 * failure because many chain stages are all-or-nothing. Asset prompt
 * preparation is different: a bad response for one state must be reported on
 * that state while the other states continue. Cancellation still stops the
 * pool before it starts any further work.
 */
export const mapWithConcurrencySettled = async <T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<Array<{ ok: true; value: R } | { ok: false; error: unknown }>> => {
  const results: Array<{ ok: true; value: R } | { ok: false; error: unknown }> = new Array(items.length)
  let nextIndex = 0
  const runWorker = async (): Promise<void> => {
    while (nextIndex < items.length) {
      signal?.throwIfAborted()
      const currentIndex = nextIndex
      nextIndex += 1
      try {
        results[currentIndex] = { ok: true, value: await worker(items[currentIndex] as T, currentIndex) }
      } catch (error) {
        signal?.throwIfAborted()
        results[currentIndex] = { ok: false, error }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, runWorker))
  signal?.throwIfAborted()
  return results
}
