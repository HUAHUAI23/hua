import { ScriptRunEventSchema, type ScriptRunEvent } from '@mina/contracts/modules/screenwriting'

/** A reset replaces the bounded process view. Durable documents are reloaded by the caller. */
export function scriptReplayReset(event: ScriptRunEvent): { epoch: string; floor: number; sequence: number; events: ScriptRunEvent[] } | undefined {
  if (event.type !== 'stream.reset' || typeof event.payload.streamEpoch !== 'string' || !event.payload.streamEpoch) return
  const floor = event.payload.replayFloor
  if (typeof floor !== 'number' || !Number.isSafeInteger(floor) || floor < 0 || floor > event.sequence) return
  const events = Array.isArray(event.payload.events) ? event.payload.events.slice(-300).flatMap(item => {
    const parsed = ScriptRunEventSchema.safeParse(item)
    return parsed.success && parsed.data.scriptId === event.scriptId && parsed.data.type !== 'stream.reset'
      && parsed.data.sequence <= event.sequence ? [parsed.data] : []
  }) : []
  return { epoch: event.payload.streamEpoch, floor, sequence: event.sequence, events }
}
