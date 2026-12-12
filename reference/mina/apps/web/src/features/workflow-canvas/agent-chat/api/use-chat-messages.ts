import { useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { readTaskStatus, TaskStatusPolling } from '../../../../lib/task-status-polling'
import { shareChatMessageList } from '../../../chat-core/domain/chat-message-cache'
import { CHAT_REALTIME_FALLBACK_MS, useChatThreadRealtimeConnected } from '../../../chat-core/domain/chat-realtime'
import { chatKeys } from './chat-keys'
import { listChatMessages } from './chat-client'
import { relaxWhileRealtime, slowWhileHidden } from '../../../../lib/realtime-connectivity'

/**
 * Keep reading an active reply even if its socket misses completion or its dialog closes. While
 * the thread's socket is live it streams the reply into this cache, so the read is only a safety net.
 */
export function useChatMessages(threadId: string | undefined, enabled = true) {
  const polling = useRef(new TaskStatusPolling(Math.random, 5000))
  const realtime = useChatThreadRealtimeConnected(threadId)
  return useQuery({
    enabled: enabled && Boolean(threadId),
    queryKey: chatKeys.messages(threadId ?? 'pending'),
    queryFn: ({ signal }) => readTaskStatus(signal, bounded => listChatMessages(threadId ?? '', {}, bounded)),
    structuralSharing: shareChatMessageList,
    retry: false,
    // A hidden tab keeps polling at a slower cadence; the socket keeps the cache current meanwhile.
    refetchInterval: query => slowWhileHidden(relaxWhileRealtime(polling.current.interval(threadId ?? '', query.state,
      query.state.data?.items.some(message => ['streaming', 'retrying'].includes(message.status)) ?? false),
      realtime, query.state.status === 'error', CHAT_REALTIME_FALLBACK_MS)),
    refetchIntervalInBackground: true,
  })
}
