export const distribution = (values: number[]) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  const at = (p: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)]! : null
  return { count: sorted.length, p50: at(.5), p95: at(.95), p99: at(.99), max: sorted.at(-1) ?? null }
}
export const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
export async function parallel<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let index = 0
  await Promise.all(Array.from({ length: Math.min(items.length, limit) }, async () => {
    while (index < items.length) await fn(items[index++]!)
  }))
}
