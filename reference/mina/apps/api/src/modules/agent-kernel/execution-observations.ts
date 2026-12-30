import { ExecutionRefusal } from './public/execution'

type Operation = {
  phase: 'session_lock' | 'quote' | 'submit' | 'admission' | 'recovery' | 'step_read'
  entry: 'model' | 'person' | 'approval' | 'system'
  tool?: string
  version?: number
}
export type ExecutionObservation = Operation & { ms: number; outcome: string }
export type ExecutionObserver = (observation: ExecutionObservation) => void

/** Measurements must never change a decision or take a worker down. */
export async function measureExecution<T>(observe: ExecutionObserver | undefined, operation: Operation, work: () => Promise<T>): Promise<T> {
  if (!observe) return work()
  const start = performance.now()
  let outcome = 'ok'
  try {
    const result = await work()
    if (result && typeof result === 'object' && 'refusal' in result) outcome = 'blocked'
    return result
  } catch (error) {
    outcome = error instanceof ExecutionRefusal ? error.code : 'failed'
    throw error
  } finally {
    try { observe({ ...operation, outcome, ms: performance.now() - start }) } catch { /* telemetry is best effort */ }
  }
}

export const percentiles = (samples: number[]) => {
  const ordered = samples.filter(Number.isFinite).sort((a, b) => a - b)
  const at = (p: number) => ordered.length ? Number(ordered[Math.ceil(p * ordered.length) - 1]!.toFixed(3)) : null
  return { n: ordered.length, p50: at(0.5), p95: at(0.95) }
}

/** Fixed-size process-local batches, no per-account labels, background timers or synchronous I/O. */
export function executionObserver(logger: { info(fields: Record<string, unknown>, message: string): void },
  batchSize = 100): ExecutionObserver {
  const batches = new Map<string, number[]>()
  return ({ ms, ...labels }) => {
    const key = JSON.stringify(labels)
    const values = batches.get(key) ?? []
    values.push(ms)
    if (values.length >= batchSize) {
      batches.delete(key)
      logger.info({ ...labels, ...percentiles(values), unit: 'ms' }, 'agent.execution.duration')
    } else if (batches.size < 512 || batches.has(key)) batches.set(key, values)
  }
}
