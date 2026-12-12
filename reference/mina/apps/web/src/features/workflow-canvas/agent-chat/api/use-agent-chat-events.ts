import { ChatStreamConsumer } from '../../../chat-core/domain/chat-stream-consumer'
import { getChatMessageSnapshot, listChatMessages } from './chat-client'
import { RealtimeReconnectDelay, realtimeTerminalCloseCodes } from '../../../../lib/realtime-reconnect'
import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { shareChatMessageList, upsertChatMessage, type AgentChatMessageListCache } from '../../../chat-core/domain/chat-message-cache'
import { upsertChatThread, type AgentChatThreadListCache } from '../domain/chat-thread-cache'
import { parseChatEvent } from '../../../chat-core/api/chat-event'
import { chatKeys } from './chat-keys'
import { useAgentRunTimelineStore } from '../plan/run-timeline-store'
import { wsAuthProtocols } from '../../../auth/ws-auth'
import { chatEventUrl, getAgentChatClientId } from '../../../chat-core/api/chat-ws'
import { chatThreadPresence } from '../../../chat-core/domain/chat-realtime'
import { ChatStepEventBuffer, chatStepAttempt, type ChatDocumentUpdatedEvent } from '@mina/contracts/modules/chat'

const SEEN_EVENT_LIMIT = 512
const nonRecoverableCloseCodes = realtimeTerminalCloseCodes

export const useAgentChatEvents = (
  threadId: string | undefined,
  options: { onDocumentUpdated?: (event: ChatDocumentUpdatedEvent) => void } = {},
): void => {
  const queryClient = useQueryClient()
  const onDocumentUpdated = options.onDocumentUpdated

  useEffect(() => {
    if (!threadId) {
      return
    }
    const activeThreadId = threadId
    const clientId = getAgentChatClientId()
    const seenEventIds = new Set<string>()
    const rememberEvent = (id: string): boolean => {
      if (seenEventIds.has(id)) {
        return false
      }
      seenEventIds.add(id)
      if (seenEventIds.size > SEEN_EVENT_LIMIT) {
        const oldest = seenEventIds.values().next().value
        if (oldest !== undefined) {
          seenEventIds.delete(oldest)
        }
      }
      return true
    }

    let receiver: ChatStreamConsumer | undefined
    let stepReceiver: ChatStepEventBuffer | undefined
    let refreshController: AbortController | undefined
    let socket: WebSocket | undefined
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined
    const backoff = new RealtimeReconnectDelay()
    let disposed = false
    // Live only between a synchronized read and the socket closing: message polls relax meanwhile.
    const setLive = chatThreadPresence(activeThreadId)

    const scheduleReconnect = () => {
      if (disposed) {
        return
      }
      clearTimeout(reconnectTimer)
      const delay = backoff.next()
      reconnectTimer = setTimeout(connect, delay)
    }

    function connect() {
      if (disposed) {
        return
      }
      const next = new WebSocket(chatEventUrl(activeThreadId), wsAuthProtocols('mina-chat'))
      socket = next
      const connected = new AbortController()
      let refreshStarted = false
      let refreshTimeout: ReturnType<typeof setTimeout> | undefined
      connected.signal.addEventListener('abort', () => clearTimeout(refreshTimeout), { once: true })
      refreshController = connected
      const stream = new ChatStreamConsumer({
        read: id => queryClient.getQueryData<AgentChatMessageListCache>(chatKeys.messages(activeThreadId))?.items.find(message => message.id === id),
        write: messages => queryClient.setQueryData<AgentChatMessageListCache>(chatKeys.messages(activeThreadId), current => {
          let updated = current
          for (const message of messages) updated = upsertChatMessage(updated, message)
          return updated
        }),
        recover: async (id, signal) => (await getChatMessageSnapshot(activeThreadId, id, signal)).item,
        overflow: () => next.close(1013, 'Resynchronizing chat stream.'),
      })
      receiver = stream
      const steps = new ChatStepEventBuffer(events => {
        const messages = queryClient.getQueryData<AgentChatMessageListCache>(chatKeys.messages(activeThreadId))?.items
        const accepted = events.filter(event => {
          const message = messages?.find(message => message.id === event.messageId)
          if (!message?.generation) return true
          const attempt = chatStepAttempt(event)
          return message.generation.runId === event.runId && attempt >= message.generation.attempt
            && (attempt > message.generation.attempt || ['streaming', 'retrying'].includes(message.status))
        })
        useAgentRunTimelineStore.getState().applyStepEvents(activeThreadId, accepted)
      })
      stepReceiver = steps
      next.onopen = () => {
        if (disposed || socket !== next) return
        backoff.opened()
      }
      next.onmessage = (message) => {
        if (disposed || socket !== next) return
        if (typeof message.data !== 'string') {
          return
        }
        const event = parseChatEvent(message.data)
        if (!event || event.threadId !== activeThreadId || event.sourceClientId === clientId || !rememberEvent(event.id)) {
          return
        }
        if (event.type === 'chat.connected') {
          if (refreshStarted) return
          refreshStarted = true
          // Read after subscribing. Merge by generation/sequence so an older HTTP
          // response cannot overwrite a preview or terminal event that won the race.
          refreshTimeout = setTimeout(() => {
            connected.abort()
            next.close(1013, 'Chat state refresh timed out.')
          }, 30_000)
          void listChatMessages(activeThreadId, {}, connected.signal).then(page => {
            if (disposed || socket !== next || connected.signal.aborted) return
            queryClient.setQueryData<AgentChatMessageListCache>(chatKeys.messages(activeThreadId), current => shareChatMessageList(current, page))
            setLive(true)
          }).catch(() => { if (!connected.signal.aborted) next.close(1013, 'Chat state refresh failed.') })
            .finally(() => clearTimeout(refreshTimeout))
          return
        }
        if (event.type === 'chat.message.delta' || event.type === 'chat.message.snapshot') {
          stream.receive(event)
          return
        }
        if (event.type === 'chat.run.step') {
          steps.push(event)
          return
        }
        if (event.type === 'chat.document.updated') {
          onDocumentUpdated?.(event)
          return
        }
        if (event.type === 'chat.thread.updated') {
          const { nodeId, projectId, purpose, workflowId } = event.thread
          if (workflowId || projectId) {
            const queryKey = chatKeys.threads({
              ...(projectId ? { projectId } : {}),
              ...(nodeId ? { nodeId } : {}),
              ...(purpose ? { purpose } : {}),
              ...(workflowId ? { workflowId } : {}),
            })
            queryClient.setQueryData<AgentChatThreadListCache>(
              queryKey,
              (current) => upsertChatThread(current, event.thread, { insertIfMissing: false }),
            )
            void queryClient.invalidateQueries({ queryKey })
          }
          return
        }
        if (event.type === 'chat.message.created' || event.type === 'chat.message.updated') {
          steps.flush()
          const accepted = stream.settle(event.message)
          if (accepted && event.type === 'chat.message.updated' && event.message.role === 'assistant' && !['streaming', 'retrying'].includes(event.message.status)) {
            useAgentRunTimelineStore.getState().completeThread(activeThreadId)
          }
          return
        }
      }
      next.onclose = (event) => {
        if (disposed || socket !== next) return
        setLive(false)
        connected.abort(); steps.flush(); steps.close(); stream.flush(); stream.close()
        if (socket === next) {
          socket = undefined
        }
        if (event.code === 1009) void queryClient.invalidateQueries({ queryKey: chatKeys.messages(activeThreadId) })
        if (nonRecoverableCloseCodes.has(event.code)) {
          return
        }
        scheduleReconnect()
      }
      next.onerror = () => {
        next.close()
      }
    }

    connect()

    return () => {
      disposed = true
      setLive(false)
      refreshController?.abort(); receiver?.close(); stepReceiver?.close()
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
      }
      const active = socket
      if (!active) {
        return
      }
      active.onclose = null
      active.onerror = null
      active.onmessage = null
      if (active.readyState === WebSocket.CONNECTING) {
        active.addEventListener('open', () => active.close(), { once: true })
        return
      }
      active.close()
    }
  }, [onDocumentUpdated, queryClient, threadId])
}
