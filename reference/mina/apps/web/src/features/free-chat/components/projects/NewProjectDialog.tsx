import { useQueryClient } from '@tanstack/react-query'
import { FREE_CHAT_LIMITS, type FreeChatProject } from '@mina/contracts/modules/free-chat'

import { useMessages } from '../../../../app/i18n-provider'
import { RenameDialog } from '../../../../components/form/RenameDialog'
import { freeChatClient } from '../../api/free-chat-client'
import { freeChatKeys } from '../../api/free-chat-keys'

/** Name a new project; the caller decides what to file in it. */
export function NewProjectDialog({ onClose, onCreated }: { onClose(): void; onCreated(project: FreeChatProject): void | Promise<unknown> }) {
  const m = useMessages()
  const client = useQueryClient()
  return <RenameDialog name="" title={m.free_chat_project_new()} submitLabel={m.free_chat_project_new()} placeholder={m.free_chat_project_name_placeholder()} maxLength={FREE_CHAT_LIMITS.projectNameChars}
    onClose={onClose} onSave={async name => {
      const project = await freeChatClient.projects.create(name)
      client.setQueryData<FreeChatProject[]>(freeChatKeys.projects(), current => current ? [project, ...current] : [project])
      await onCreated(project)
    }} />
}
