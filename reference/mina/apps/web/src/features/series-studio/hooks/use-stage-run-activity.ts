import { useQueryClient } from '@tanstack/react-query'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'

import { useChatMessages } from '../../workflow-canvas/agent-chat/api/use-chat-messages'
import { chatKeys } from '../../workflow-canvas/agent-chat/api/chat-keys'
import type { AgentChatMessageListCache } from '../../chat-core/domain/chat-message-cache'
import { useAgentRunTimelineStore } from '../../workflow-canvas/agent-chat/plan/run-timeline-store'
import { stageRunIsWorking } from '../domain/stage-run-activity'

/**
 * Whether this stage's conversation is still producing. The document
 * panel reads it to stay read-only and say so while a run is writing
 * the next version, instead of showing a stale draft as if it were
 * final.
 *
 * Scoped to the stage's own chain when it has one. An episode thread
 * carries every stage of the pipeline, and without the scope a shot
 * compile in progress — or one left unfinished — puts the script panel
 * into "generating" and locks its editor with nothing to show for it.
 */
export const useStageRunActivity = (
  threadId: string | undefined,
  chainKey?: ChainKey,
): boolean => {
  const queryClient = useQueryClient()
  const timelines = useAgentRunTimelineStore(state => state.timelineByMessageId)
  const query = useChatMessages(threadId)
  const cached = threadId
    ? queryClient.getQueryData<AgentChatMessageListCache>(chatKeys.messages(threadId))
    : undefined
  const messages = cached?.items ?? query.data?.items ?? []
  return stageRunIsWorking(messages, chainKey, timelines)
}
