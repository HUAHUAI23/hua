import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ChatStepEventBuffer, chatStepAttempt } from '@mina/contracts/modules/chat'
import { FreeChatAccountEventSchema, type FreeChatConversation } from '@mina/contracts/modules/free-chat'

import { webEnv } from '../../../config/env'
import { parseChatEvent } from '../../chat-core/api/chat-event'
import { keepSocketOpen as keepOpen } from '../../chat-core/api/keep-socket-open'
import { chatEventUrl, getAgentChatClientId } from '../../chat-core/api/chat-ws'
import { shareChatMessageList, upsertChatMessage, type AgentChatMessageListCache } from '../../chat-core/domain/chat-message-cache'
import { ChatStreamConsumer } from '../../chat-core/domain/chat-stream-consumer'
import { useAgentRunTimelineStore } from '../../workflow-canvas/agent-chat/plan/run-timeline-store'
import { freeChatClient } from './free-chat-client'
import { freeChatKeys } from './free-chat-keys'
import { removeConversationSummary, upsertConversationSummary, upsertLane } from './use-free-chat'

const freeChatEventUrl = (): string => {
  const base = webEnv.apiBaseUrl === '/' ? window.location.origin : webEnv.apiBaseUrl
  const url = new URL('/api/free-chat/events', base)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

/**
 * The account's free chat activity: replies running in the background, new answers, renames,
 * lanes and outputs changed from another tab or device. One socket for the whole workspace.
 */
export function useFreeChatAccountEvents() {
  const client = useQueryClient()
  useEffect(() => keepOpen(freeChatEventUrl, 'mina-free-chat', {
    message: data => {
      let raw: unknown
      try { raw = JSON.parse(data) } catch { return }
      const parsed = FreeChatAccountEventSchema.safeParse(raw)
      if (!parsed.success) return
      const event = parsed.data
      if (event.type === 'free_chat.connected') void client.invalidateQueries({ queryKey: freeChatKeys.conversationLists() })
      else if (event.type === 'free_chat.conversation.upserted') upsertConversationSummary(client, event.conversation)
      else if (event.type === 'free_chat.conversation.removed') removeConversationSummary(client, event.conversationId)
      else if (event.type === 'free_chat.projects.changed') void client.invalidateQueries({ queryKey: freeChatKeys.projects() })
      else if (event.type === 'free_chat.lane.upserted') upsertLane(client, event.conversationId, event.lane)
      else if (event.type === 'free_chat.lane.activated') {
        client.setQueryData<FreeChatConversation>(freeChatKeys.conversation(event.conversationId), current => current ? { ...current, activeLaneId: event.laneId } : current)
      } else if (event.type === 'free_chat.outputs.changed') {
        void client.invalidateQueries({ queryKey: freeChatKeys.conversation(event.conversationId) })
        void client.invalidateQueries({ queryKey: freeChatKeys.outline(event.conversationId) })
      }
    },
  }), [client])
}

/**
 * The open conversation's thread socket (the chat runtime's): streamed text, finished replies,
 * run steps. Reconnecting re-reads the newest page so nothing that happened while away is missed.
 */
export function useConversationEvents(conversationId: string | undefined) {
  const client = useQueryClient()
  useEffect(() => {
    if (!conversationId) return
    const id = conversationId
    const key = freeChatKeys.messages(id)
    const clientId = getAgentChatClientId()
    const seen = new Set<string>()
    let stream: ChatStreamConsumer | undefined
    let steps: ChatStepEventBuffer | undefined
    const close = keepOpen(() => chatEventUrl(id), 'mina-chat', {
      message: (data, socket) => {
        const event = parseChatEvent(data)
        if (!event || event.threadId !== id || event.sourceClientId === clientId || seen.has(event.id)) return
        seen.add(event.id)
        if (seen.size > 512) seen.delete(seen.values().next().value!)
        if (event.type === 'chat.connected') {
          stream?.close(); steps?.close()
          stream = new ChatStreamConsumer({
            read: messageId => client.getQueryData<AgentChatMessageListCache>(key)?.items.find(message => message.id === messageId),
            write: messages => client.setQueryData<AgentChatMessageListCache>(key, current => messages.reduce((next, message) => upsertChatMessage(next, message), current)),
            recover: async (messageId, signal) => (await freeChatClient.messages.get(id, messageId, signal)).item,
            overflow: () => socket.close(1013, 'Resynchronizing chat stream.'),
          })
          steps = new ChatStepEventBuffer(events => {
            const messages = client.getQueryData<AgentChatMessageListCache>(key)?.items
            useAgentRunTimelineStore.getState().applyStepEvents(id, events.filter(item => {
              const message = messages?.find(candidate => candidate.id === item.messageId)
              return !message?.generation || (message.generation.runId === item.runId && chatStepAttempt(item) >= message.generation.attempt)
            }))
          })
          void freeChatClient.messages.list(id, { limit: 40 }).then(page => {
            useAgentRunTimelineStore.getState().hydrateMessages(page.items)
            client.setQueryData<AgentChatMessageListCache>(key, current => shareChatMessageList(current, page))
          }).catch(() => socket.close(1013, 'Chat state refresh failed.'))
          return
        }
        if (event.type === 'chat.message.delta' || event.type === 'chat.message.snapshot') { stream?.receive(event); return }
        if (event.type === 'chat.run.step') { steps?.push(event); return }
        if (event.type === 'chat.message.created' || event.type === 'chat.message.updated') {
          steps?.flush()
          stream?.settle(event.message)
          useAgentRunTimelineStore.getState().hydrateMessages([event.message])
          const settled = event.message.role === 'assistant' && !['streaming', 'retrying'].includes(event.message.status)
          if (settled) {
            useAgentRunTimelineStore.getState().completeThread(id)
            // A finished compression changes the lane it belongs to.
            if (event.message.parts[0]?.type === 'reference_summary') void client.invalidateQueries({ queryKey: freeChatKeys.conversation(id) })
            void client.invalidateQueries({ queryKey: freeChatKeys.outline(id) })
          }
          return
        }
        if (event.type === 'chat.thread.updated') {
          client.setQueryData<FreeChatConversation>(freeChatKeys.conversation(id), current =>
            current ? { ...current, ...(event.thread.title ? { title: event.thread.title } : {}), ...(event.thread.model ? { model: event.thread.model } : {}) } : current)
        }
      },
      closed: () => { stream?.flush(); steps?.flush() },
    })
    return () => { close(); stream?.close(); steps?.close() }
  }, [client, conversationId])
}
