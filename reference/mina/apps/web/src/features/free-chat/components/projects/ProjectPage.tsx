import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@mina/ui/components/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@mina/ui/components/empty'
import { Spinner } from '@mina/ui/components/spinner'

import { useMessages } from '../../../../app/i18n-provider'
import { freeChatClient } from '../../api/free-chat-client'
import { freeChatKeys } from '../../api/free-chat-keys'
import { EmptyConversation } from '../EmptyConversation'

/** Existing project URLs open the same composer; conversations stay in the sidebar folder. */
export function ProjectPage({ projectId }: { projectId: string }) {
  const m = useMessages()
  const project = useQuery({ queryKey: freeChatKeys.project(projectId), queryFn: () => freeChatClient.projects.get(projectId), retry: false })
  if (project.isLoading) return <div className="grid h-full place-items-center"><Spinner className="size-4 text-muted-foreground" /></div>
  if (project.error) return <div className="grid h-full place-items-center p-6">
    <Empty>
      <EmptyHeader><EmptyTitle>{m.free_chat_project_missing_title()}</EmptyTitle><EmptyDescription>{m.free_chat_project_missing_hint()}</EmptyDescription></EmptyHeader>
      <Button asChild variant="outline"><Link to="/chat">{m.free_chat_back_to_chat()}</Link></Button>
    </Empty>
  </div>
  return <EmptyConversation initialProjectId={projectId} />
}
