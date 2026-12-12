import { realtimePresence, useRealtimeConnected } from '../../../lib/realtime-connectivity'

/**
 * A chat thread's event socket, keyed by thread: every surface that opens one (canvas, studio,
 * free chat) reports to the same channel, and message reads relax to a safety net while it is live.
 */
const key = (threadId: string) => `chat:${threadId}`

/** A thread socket counts as live once the thread's latest page has been read back after subscribing. */
export const chatThreadPresence = (threadId: string): ((open: boolean) => void) => realtimePresence(key(threadId))

export const useChatThreadRealtimeConnected = (threadId: string | undefined): boolean => useRealtimeConnected(threadId ? key(threadId) : '')

/** Message page reads while the socket streams the thread: only catches an event that never arrived. */
export const CHAT_REALTIME_FALLBACK_MS = 15_000
