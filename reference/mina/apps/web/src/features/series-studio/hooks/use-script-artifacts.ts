import { useMemo } from 'react'

import { useChatMessages } from '../../workflow-canvas/agent-chat/api/use-chat-messages'
import { deriveScriptBatchArtifacts } from '../domain/script-artifacts'

export const useScriptArtifacts = (threadId: string | undefined) => {
  const query = useChatMessages(threadId)
  const batches = useMemo(
    () => deriveScriptBatchArtifacts(query.data?.items ?? []),
    [query.data?.items],
  )
  return { batches }
}
