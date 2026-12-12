import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { freeChatClient } from './free-chat-client'
import { freeChatKeys } from './free-chat-keys'
import { upsertConversationSummary, useProjects } from './use-free-chat'

export interface MoveConversationInput {
  conversationId: string
  projectId: string | null
  /** A project created a moment ago may not be in the list cache yet. */
  projectName?: string
}

/** Files a conversation in a project, or takes it out; shared by the destination dialog and drag and drop. */
export function useMoveConversation() {
  const m = useMessages()
  const client = useQueryClient()
  const projects = useProjects()
  return useMutation({
    mutationFn: ({ conversationId, projectId }: MoveConversationInput) => freeChatClient.conversations.update(conversationId, { projectId }),
    onSuccess: (saved, input) => {
      upsertConversationSummary(client, saved)
      void client.invalidateQueries({ queryKey: freeChatKeys.projects() })
      const name = input.projectName ?? projects.data?.find(project => project.id === input.projectId)?.name
      toast.success(name ? m.free_chat_project_moved({ project: name }) : m.free_chat_project_removed())
    },
    onError: error => toast.error(getErrorMessage(error, m.free_chat_action_failed())),
  })
}
