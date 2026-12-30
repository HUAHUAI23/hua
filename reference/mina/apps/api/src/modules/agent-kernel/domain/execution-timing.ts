type Span = { at: Date; end: Date | null }
type ModelSpan = Span & {
  chain: string | null; purpose: string; ms: number; failed: boolean
  queueWaitMs: number | null; firstChunkMs: number | null; outputMs: number | null
}

/** Union, in milliseconds. Open intervals are counted separately by the caller. */
function elapsed(spans: readonly Span[]) {
  let total = 0, through = -Infinity
  for (const { at, end } of [...spans].sort((a, b) => +a.at - +b.at)) {
    if (!end || end <= at) continue
    total += Math.max(0, +end - Math.max(through, +at))
    through = Math.max(through, +end)
  }
  return total
}

function distribution(input: (number | null)[]) {
  const values = input.filter((n): n is number => n !== null && Number.isFinite(n) && n >= 0).sort((a, b) => a - b)
  if (!values.length) return { samples: 0 }
  const percentile = (fraction: number) => values[Math.ceil(values.length * fraction) - 1]!
  return { samples: values.length, p50: percentile(.5), p95: percentile(.95), max: values.at(-1)! }
}

/** Bounded operator report. Never add parent and child durations or count parallel waits twice. */
export function executionTiming(models: readonly ModelSpan[], jobs: readonly Span[], decisions: readonly Span[], limit: number) {
  const groups = new Map<string, ModelSpan[]>()
  for (const model of models) {
    const key = JSON.stringify([model.chain, model.purpose])
    const group = groups.get(key) ?? []
    group.push(model)
    groups.set(key, group)
  }
  const work = [...models, ...jobs]
  const workMs = elapsed(work)
  const coveredMs = elapsed([...work, ...decisions])
  const open = [...jobs, ...decisions].filter(row => !row.end).length
  return {
    limited: [models, jobs, decisions].some(rows => rows.length >= limit), open,
    coveredMs, workMs, modelMs: elapsed(models), decisionMs: elapsed(decisions),
    // A decision running in parallel with unfinished work does not block all progress.
    decisionOnlyMs: coveredMs - workMs,
    calls: [...groups.values()].map(rows => {
      const good = rows.filter(row => !row.failed)
      return { chain: rows[0]!.chain, purpose: rows[0]!.purpose, failed: rows.length - good.length,
        durationMs: distribution(good.map(row => row.ms)), queueWaitMs: distribution(good.map(row => row.queueWaitMs)),
        firstChunkMs: distribution(good.map(row => row.firstChunkMs)), outputMs: distribution(good.map(row => row.outputMs)) }
    }),
  }
}
