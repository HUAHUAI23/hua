import type { ScriptRunEvent } from '@mina/contracts/modules/screenwriting'

/** Keep lifecycle history and the latest observation per call, rather than hundreds of heartbeats. */
export function mergeScriptProgressEvents(current: readonly ScriptRunEvent[], batch: readonly ScriptRunEvent[]): ScriptRunEvent[] {
  const events = new Map<string, ScriptRunEvent>()
  for (const event of [...current, ...batch]) {
    const key = event.payload.phase === 'model_progress' && typeof event.payload.modelCallId === 'string'
      ? `progress:${event.payload.stepRunId}:${event.payload.modelCallId}` : event.id
    const previous = events.get(key)
    const observation = event.payload.phase === 'model_progress' && typeof event.payload.modelObservedAt === 'number'
    let newer = !previous || previous.sequence < event.sequence
    if (previous && observation && typeof previous.payload.modelObservedAt === 'number') {
      const started = Number(event.payload.modelCallStartedAt ?? 0), oldStart = Number(previous.payload.modelCallStartedAt ?? 0)
      newer = started > oldStart || started === oldStart && previous.payload.modelCallFinished !== true
        && (Number(event.payload.modelObservedAt) > previous.payload.modelObservedAt
          || event.payload.modelObservedAt === previous.payload.modelObservedAt && event.payload.modelCallFinished === true)
    }
    if (newer) events.set(key, event)
  }
  return [...events.values()].sort((a, b) => a.sequence - b.sequence).slice(-300)
}
