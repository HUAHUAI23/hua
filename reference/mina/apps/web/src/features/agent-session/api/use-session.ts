import { useCallback, useEffect, useState } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { AGENT_REF_NAMESPACE, type AgentSession } from '@mina/contracts/modules/agent-kernel'
import { ChatStepEventBuffer, chatStepAttempt, type ChatMessage } from '@mina/contracts/modules/chat'

import { agentKeys } from '../../agent-plaza/api/agent-keys'
import { agentsClient } from '../../agent-plaza/api/agents-client'
import { parseChatEvent } from '../../chat-core/api/chat-event'
import { keepSocketOpen } from '../../chat-core/api/keep-socket-open'
import { chatEventUrl, getAgentChatClientId } from '../../chat-core/api/chat-ws'
import { mergeChatHistoryPage, shareChatMessageList, upsertChatMessage, type AgentChatMessageListCache } from '../../chat-core/domain/chat-message-cache'
import { CHAT_REALTIME_FALLBACK_MS, chatThreadPresence, useChatThreadRealtimeConnected } from '../../chat-core/domain/chat-realtime'
import { ChatStreamConsumer } from '../../chat-core/domain/chat-stream-consumer'
import { useAgentRunTimelineStore } from '../../workflow-canvas/agent-chat/plan/run-timeline-store'
import { createRefreshCoalescer, sessionRefreshKeys } from '../domain/session-refresh'
import { threadClient } from './thread-client'

const PAGE = 40

export function useSession(id: string) {
  // Unknown until the session is read once; the socket's own state then decides how often to look.
  const threadId = useQueryClient().getQueryData<AgentSession>(agentKeys.session(id))?.threadId
  const live = useChatThreadRealtimeConnected(threadId)
  return useQuery({
    queryKey: agentKeys.session(id), queryFn: ({ signal }) => agentsClient.sessions.get(id, signal), retry: false,
    // Polling only catches an event that never arrived: relaxed while the socket is open, gone when nothing is in flight.
    refetchInterval: query => {
      const session = query.state.data
      if (!session || (session.status !== 'running' && session.status !== 'waiting_jobs' && session.workStatus !== 'working' && session.workStatus !== 'reconciling')) return false
      return live ? CHAT_REALTIME_FALLBACK_MS * 2 : 6_000
    },
  })
}

export const writeSession = (client: QueryClient, session: AgentSession): void => { client.setQueryData(agentKeys.session(session.id), session) }

export const writeSessionMessages = (client: QueryClient, sessionId: string, messages: readonly ChatMessage[]): void => {
  client.setQueryData<AgentChatMessageListCache>(agentKeys.messages(sessionId), current => messages.reduce<AgentChatMessageListCache | undefined>((next, message) => upsertChatMessage(next, message), current))
}

/** The newest page of the conversation, kept live by the thread socket; older pages are merged in on demand. */
export function useSessionMessages(sessionId: string, threadId: string | undefined) {
  const client = useQueryClient()
  const [loadingOlder, setLoadingOlder] = useState(false)
  const key = agentKeys.messages(sessionId)
  const query = useQuery({
    enabled: Boolean(threadId), queryKey: key, retry: false, structuralSharing: shareChatMessageList,
    queryFn: async ({ signal }) => {
      const page = await threadClient.list(threadId!, { limit: PAGE }, signal)
      useAgentRunTimelineStore.getState().hydrateMessages(page.items)
      return page
    },
  })
  const loadOlder = useCallback(async (): Promise<void> => {
    const cursor = client.getQueryData<AgentChatMessageListCache>(key)?.nextCursor
    if (!threadId || !cursor || loadingOlder) return
    setLoadingOlder(true)
    try {
      const page = await threadClient.list(threadId, { cursor, limit: 100 })
      useAgentRunTimelineStore.getState().hydrateMessages(page.items)
      client.setQueryData<AgentChatMessageListCache>(key, current => {
        const merged = mergeChatHistoryPage(current, page)
        return page.nextCursor ? merged : { items: merged.items }
      })
    } finally { setLoadingOlder(false) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key is derived from sessionId.
  }, [client, sessionId, threadId, loadingOlder])
  return { ...query, loadOlder, loadingOlder, hasOlder: Boolean(query.data?.nextCursor) }
}

/**
 * The session's thread socket (the chat runtime's): streamed text, finished replies, run steps,
 * and signals that session state changed. A signal carries no content; it names what to re-read.
 */
export function useSessionEvents(sessionId: string, threadId: string | undefined) {
  const client = useQueryClient()
  useEffect(() => {
    if (!threadId) return
    const key = agentKeys.messages(sessionId)
    const clientId = getAgentChatClientId()
    const presence = chatThreadPresence(threadId)
    const seen = new Set<string>()
    let stream: ChatStreamConsumer | undefined
    let steps: ChatStepEventBuffer | undefined
    const reads = createRefreshCoalescer(queryKey => { void client.invalidateQueries({ queryKey }) })
    const refresh = (kind: string) => { for (const queryKey of sessionRefreshKeys(sessionId, kind)) reads.request(queryKey) }
    const close = keepSocketOpen(() => chatEventUrl(threadId), 'mina-chat', {
      message: (data, socket) => {
        const event = parseChatEvent(data)
        if (!event || event.threadId !== threadId || event.sourceClientId === clientId || seen.has(event.id)) return
        seen.add(event.id)
        if (seen.size > 512) seen.delete(seen.values().next().value!)
        if (event.type === 'chat.connected') {
          stream?.close(); steps?.close()
          stream = new ChatStreamConsumer({
            read: messageId => client.getQueryData<AgentChatMessageListCache>(key)?.items.find(message => message.id === messageId),
            write: messages => client.setQueryData<AgentChatMessageListCache>(key, current => messages.reduce((next, message) => upsertChatMessage(next, message), current)),
            recover: (messageId, signal) => threadClient.get(threadId, messageId, signal),
            overflow: () => socket.close(1013, 'Resynchronizing chat stream.'),
          })
          steps = new ChatStepEventBuffer(events => {
            const messages = client.getQueryData<AgentChatMessageListCache>(key)?.items
            useAgentRunTimelineStore.getState().applyStepEvents(threadId, events.filter(item => {
              const message = messages?.find(candidate => candidate.id === item.messageId)
              return !message?.generation || (message.generation.runId === item.runId && chatStepAttempt(item) >= message.generation.attempt)
            }))
          })
          // Whatever happened while away is in the newest page and the session itself.
          void threadClient.list(threadId, { limit: PAGE }).then(page => {
            useAgentRunTimelineStore.getState().hydrateMessages(page.items)
            client.setQueryData<AgentChatMessageListCache>(key, current => shareChatMessageList(current, page))
            presence(true)
          }).catch(() => socket.close(1013, 'Chat state refresh failed.'))
          refresh('session')
          return
        }
        if (event.type === 'chat.message.delta' || event.type === 'chat.message.snapshot') { stream?.receive(event); return }
        if (event.type === 'chat.run.step') { steps?.push(event); return }
        if (event.type === 'chat.message.created' || event.type === 'chat.message.updated') {
          steps?.flush()
          stream?.settle(event.message)
          useAgentRunTimelineStore.getState().hydrateMessages([event.message])
          if (event.message.role === 'assistant' && !['streaming', 'retrying'].includes(event.message.status)) useAgentRunTimelineStore.getState().completeThread(threadId)
          return
        }
        if (event.type === 'chat.signal' && event.namespace === AGENT_REF_NAMESPACE) { refresh(event.kind); return }
        if (event.type === 'chat.thread.updated' && event.thread.title) {
          const title = event.thread.title
          client.setQueryData<AgentSession>(agentKeys.session(sessionId), current => current ? { ...current, title } : current)
        }
      },
      closed: () => { presence(false); stream?.flush(); steps?.flush() },
    })
    return () => { close(); presence(false); stream?.close(); steps?.close(); reads.dispose() }
  }, [client, sessionId, threadId])
}
