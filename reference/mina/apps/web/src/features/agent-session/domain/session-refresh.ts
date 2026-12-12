import type { QueryKey } from '@tanstack/react-query'

import { agentKeys } from '../../agent-plaza/api/agent-keys'

/**
 * What one signal can have changed. A signal names a kind, never content: the session row for
 * every kind, and each pack's workspace view when work finished or the session settled. Message
 * pages are never refreshed from here; the socket carries messages themselves.
 */
export const sessionRefreshKeys = (sessionId: string, kind: string): QueryKey[] => kind === 'gate'
  ? [agentKeys.session(sessionId)]
  : [agentKeys.session(sessionId), [...agentKeys.all, 'workspace', sessionId], agentKeys.sessions()]

/** Signals this close together are one change as far as a re-read is concerned. */
export const SESSION_REFRESH_WINDOW_MS = 1_500

type Timer = { set: (run: () => void, ms: number) => unknown; clear: (handle: unknown) => void }
const realTimer: Timer = { set: (run, ms) => setTimeout(run, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) }

/**
 * Re-reads each query once per burst of signals: the first signal re-reads at once, later ones
 * inside the window wait and are answered by one more re-read when it closes, so the screen is
 * never older than the last signal and a run of state changes does not re-read for each one.
 * Each query key has its own window.
 */
export const createRefreshCoalescer = (refetch: (queryKey: QueryKey) => void, windowMs = SESSION_REFRESH_WINDOW_MS, timer: Timer = realTimer) => {
  const windows = new Map<string, { handle: unknown; pending: boolean }>()
  const open = (id: string, queryKey: QueryKey) => {
    const window = { pending: false, handle: undefined as unknown }
    window.handle = timer.set(() => {
      windows.delete(id)
      if (window.pending) { refetch(queryKey); open(id, queryKey) }
    }, windowMs)
    windows.set(id, window)
  }
  return {
    request(queryKey: QueryKey): void {
      const id = JSON.stringify(queryKey)
      const window = windows.get(id)
      if (window) { window.pending = true; return }
      refetch(queryKey)
      open(id, queryKey)
    },
    dispose(): void {
      for (const window of windows.values()) timer.clear(window.handle)
      windows.clear()
    },
  }
}
