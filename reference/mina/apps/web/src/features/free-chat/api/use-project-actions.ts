import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { FreeChatProject } from '@mina/contracts/modules/free-chat'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { freeChatClient } from './free-chat-client'
import { freeChatKeys } from './free-chat-keys'

export function useProjectActions(project: FreeChatProject, activeConversationId: string | undefined) {
  const client = useQueryClient()
  const m = useMessages()
  const rename = useMutation({
    mutationFn: (name: string) => freeChatClient.projects.rename(project.id, name),
    onSuccess: renamed => {
      client.setQueryData<FreeChatProject[]>(freeChatKeys.projects(), current => current?.map(item => item.id === project.id ? renamed : item))
      client.setQueryData(freeChatKeys.project(project.id), renamed)
    },
  })
  const remove = useMutation({
    mutationFn: () => freeChatClient.projects.remove(project.id),
    onSuccess: async () => {
      client.setQueryData<FreeChatProject[]>(freeChatKeys.projects(), current => current?.filter(item => item.id !== project.id))
      await Promise.all([
        client.invalidateQueries({ queryKey: freeChatKeys.conversationLists() }),
        ...(activeConversationId ? [client.invalidateQueries({ queryKey: freeChatKeys.conversation(activeConversationId) })] : []),
      ])
    },
    onError: error => toast.error(getErrorMessage(error, m.free_chat_action_failed())),
  })
  return { rename, remove }
}
