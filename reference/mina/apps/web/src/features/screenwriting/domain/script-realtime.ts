import { markRealtimeConnected, relaxWhileRealtime as relax, useRealtimeConnected } from '../../../lib/realtime-connectivity'

/** Script event sockets, keyed by script: status polls relax while one is open. */
const key = (scriptId: string) => `script:${scriptId}`

export const markScriptRealtime = (scriptId: string, open: boolean): void => markRealtimeConnected(key(scriptId), open)

export const useScriptRealtimeConnected = (scriptId: string): boolean => useRealtimeConnected(key(scriptId))

/** Fallback cadence for status reads while live events are flowing. */
export const SCRIPT_REALTIME_FALLBACK_MS = 15_000

export const relaxWhileRealtime = (interval: number | false, connected: boolean, failing: boolean): number | false =>
  relax(interval, connected, failing, SCRIPT_REALTIME_FALLBACK_MS)
