/**
 * The conversation's own model, in the composer: switching takes effect from the next reply, and
 * every list showing the conversation learns of it.
 */
import { useSyncExternalStore } from 'react'
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { ChatThread } from '@mina/contracts/modules/chat'
import { toast } from 'sonner'

import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { LanguageModelSwitcher } from '../../../language-models/components/LanguageModelSwitcher'
import type { LanguageModelUse } from '../../../language-models/domain/language-model-choices'
import { chatKeys } from '../api/chat-keys'
import { updateChatThread } from '../api/chat-client'
import { upsertChatThread, type AgentChatThreadListCache } from '../domain/chat-thread-cache'

/** The conversation as any loaded thread list holds it. */
const findThread = (queryClient: QueryClient, threadId: string | undefined): ChatThread | undefined => {
  if (!threadId) return undefined
  for (const [, data] of queryClient.getQueriesData<AgentChatThreadListCache>({ queryKey: chatKeys.all })) {
    const thread = data?.pages?.flatMap(page => page.items ?? []).find(item => item?.id === threadId)
    if (thread) return thread
  }
  return undefined
}

export function ThreadModelSwitcher({ threadId, use = 'canvas' }: { threadId: string | undefined; use?: LanguageModelUse }) {
  const m = useMessages()
  const queryClient = useQueryClient()
  const thread = useSyncExternalStore(
    listener => queryClient.getQueryCache().subscribe(listener),
    () => findThread(queryClient, threadId),
  )
  const choose = useMutation({
    mutationFn: ({ model }: { model: string | null; name: string | undefined }) => updateChatThread(threadId!, { model }),
    onSuccess: ({ item }, { model, name }) => {
      // Every list that shows this conversation, whichever scope it was loaded for.
      for (const [key, data] of queryClient.getQueriesData<AgentChatThreadListCache>({ queryKey: chatKeys.all })) {
        if (data?.pages?.some(page => page.items?.some(entry => entry?.id === item.id))) {
          queryClient.setQueryData<AgentChatThreadListCache>(key, current => upsertChatThread(current, item, { insertIfMissing: false }))
        }
      }
      toast.success(model ? m.llm_switcher_saved({ model: name ?? model }) : m.llm_switcher_reset())
    },
    onError: failure => toast.error(getErrorMessage(failure)),
  })
  if (!threadId) return null
  return <LanguageModelSwitcher workflowId={thread?.workflowId} projectId={thread?.projectId} use={use} value={thread?.model} disabled={choose.isPending} onChange={(model, name) => choose.mutate({ model, name })} />
}
