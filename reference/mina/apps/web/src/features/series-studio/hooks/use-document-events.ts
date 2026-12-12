import { useEffect } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { ChatMessage } from '@mina/contracts/modules/chat'

import { chatKeys } from '../../workflow-canvas/agent-chat/api/chat-keys'
import type { AgentChatMessageListCache } from '../../chat-core/domain/chat-message-cache'
import { refreshStudioExceptBodies, studioKeys } from '../api/studio-keys'

const ACTIVE_STATUSES: ReadonlySet<ChatMessage['status']> = new Set(['streaming', 'retrying'])

/** Ids of the messages still being produced. */
export const activeMessageIds = (cache: AgentChatMessageListCache | undefined): Set<string> =>
  new Set((cache?.items ?? []).filter(message => ACTIVE_STATUSES.has(message.status)).map(message => message.id))

/** Ids of every assistant message in the cache. */
export const knownMessageIds = (cache: AgentChatMessageListCache | undefined): Set<string> =>
  new Set((cache?.items ?? []).filter(message => message.role === 'assistant').map(message => message.id))

/**
 * True only when a turn settled: a message that was active is now settled (or
 * gone), or an assistant message arrived already settled. Never on a streamed chunk.
 */
export const settledSince = (previous: ReadonlySet<string>, current: ReadonlySet<string>, previousKnown?: ReadonlySet<string>, currentKnown?: ReadonlySet<string>): boolean => {
  for (const id of previous) if (!current.has(id)) return true
  // The first load is history, not a turn settling.
  if (previousKnown?.size && currentKnown) for (const id of currentKnown) if (!previousKnown.has(id) && !current.has(id)) return true
  return false
}

/**
 * A settled turn refreshes the studio exactly as every message update used to
 * (bodies excepted, being immutable per version) — once per turn instead of
 * every few dozen milliseconds while it streams.
 */
export const refreshStudioAfterTurn = (client: QueryClient, projectId: string) => Promise.all([
  refreshStudioExceptBodies(client),
  client.invalidateQueries({ queryKey: studioKeys.episodes(projectId) }),
])

/**
 * Refresh studio state when a turn in the active thread settles. Streaming
 * rewrites the message cache every few dozen milliseconds; reacting to those
 * writes re-downloaded the whole workbench many times a second, so this
 * watches only the transition from producing to settled.
 */
export const useStudioRefreshOnThreadSettle = (
  threadId: string | undefined,
  projectId: string,
): void => {
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!threadId) {
      return
    }
    const messagesKey = chatKeys.messages(threadId)
    const serializedKey = JSON.stringify(messagesKey)
    const initial = queryClient.getQueryData<AgentChatMessageListCache>(messagesKey)
    let active = activeMessageIds(initial)
    let known = knownMessageIds(initial)
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success' || JSON.stringify(event.query.queryKey) !== serializedKey) {
        return
      }
      const data = event.query.state.data as AgentChatMessageListCache | undefined
      const next = activeMessageIds(data), nextKnown = knownMessageIds(data)
      const settled = settledSince(active, next, known, nextKnown)
      active = next; known = nextKnown
      if (settled) void refreshStudioAfterTurn(queryClient, projectId)
    })
  }, [projectId, queryClient, threadId])
}
