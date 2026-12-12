import { useSyncExternalStore } from 'react'

/**
 * Which realtime channels currently have an open socket, by key. While one is
 * open, status polling is only a slow safety net for a missed event; while it
 * is down, polling returns to its active cadence.
 */
const connected = new Map<string, number>()
const listeners = new Set<() => void>()
const notify = () => { for (const listener of listeners) listener() }

export const markRealtimeConnected = (key: string, open: boolean): void => {
  const count = connected.get(key) ?? 0
  const next = Math.max(0, count + (open ? 1 : -1))
  if (next === 0) connected.delete(key)
  else connected.set(key, next)
  if ((count > 0) !== (next > 0)) notify()
}

export const isRealtimeConnected = (key: string): boolean => (connected.get(key) ?? 0) > 0

/**
 * One socket's share of a channel's presence. Setting the same state twice counts once, so a
 * socket can report on every open, close and teardown without unbalancing other sockets of the key.
 */
export const realtimePresence = (key: string): ((open: boolean) => void) => {
  let live = false
  return (open) => {
    if (live === open) return
    live = open
    markRealtimeConnected(key, open)
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const useRealtimeConnected = (key: string): boolean =>
  useSyncExternalStore(subscribe, () => isRealtimeConnected(key), () => false)

/** Keeps error backoff and stop decisions; only stretches a healthy cadence while the socket is open. */
export const relaxWhileRealtime = (interval: number | false, connected: boolean, failing: boolean, fallbackMs: number): number | false =>
  interval === false || failing || !connected ? interval : Math.max(interval, fallbackMs)

/** Hidden tabs keep their safety-net polls, at this slower cadence. */
export const HIDDEN_POLL_MS = 30_000

/** Keeps a poll alive in a hidden tab (a missed completion is still noticed) without its foreground rate. */
export const slowWhileHidden = (interval: number | false, hiddenMs = HIDDEN_POLL_MS): number | false =>
  interval === false || typeof document === 'undefined' || document.visibilityState !== 'hidden' ? interval : Math.max(interval, hiddenMs)
