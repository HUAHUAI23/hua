/**
 * Keep undispatched work out of the provider queue. Capacity is re-read as work settles;
 * lowering it drains active work, and cancellation never starts another item. Results retain
 * input order and completed items survive a sibling's failure.
 */
export async function settleWithConcurrency<T, R>(
  items: readonly T[], capacity: () => number, work: (item: T) => Promise<R>, signal?: AbortSignal,
): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length)
  let next = 0
  const active = new Set<Promise<void>>()
  const start = (index: number) => {
    const task = Promise.resolve().then(() => {
      signal?.throwIfAborted()
      return work(items[index]!)
    }).then(value => { results[index] = { status: 'fulfilled', value } }, reason => { results[index] = { status: 'rejected', reason } })
      .finally(() => { active.delete(task) })
    active.add(task)
  }
  while (next < items.length || active.size) {
    const configured = capacity()
    const limit = Number.isFinite(configured) ? Math.max(1, Math.floor(configured)) : 1
    while (!signal?.aborted && next < items.length && active.size < limit) start(next++)
    if (!active.size) break
    await Promise.race(active)
  }
  signal?.throwIfAborted()
  return results
}
