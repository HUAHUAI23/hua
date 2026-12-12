import { useState } from 'react'
import { FolderClosed } from 'lucide-react'
import type { FreeChatConversationSummary } from '@mina/contracts/modules/free-chat'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { DropdownMenuItem } from '@mina/ui/components/dropdown-menu'

import { useMessages } from '../../../../app/i18n-provider'
import { useMoveConversation } from '../../api/use-move-conversation'
import { useProjects } from '../../api/use-free-chat'
import { NewProjectDialog } from './NewProjectDialog'
import { ProjectCommand } from './ProjectPicker'

/**
 * A searchable destination dialog opens after the conversation menu has closed. It says where the
 * conversation is now, lists projects with their size, and offers "remove from project" only when
 * there is one to leave. Dragging a row onto a folder does the same without the dialog.
 */
export function useMoveToProject(conversation: Pick<FreeChatConversationSummary, 'id' | 'projectId' | 'title'> | undefined) {
  const m = useMessages()
  const projects = useProjects()
  const update = useMoveConversation()
  const [picking, setPicking] = useState(false)
  const [creating, setCreating] = useState(false)
  const [target, setTarget] = useState<string | null>()
  const current = conversation?.projectId ? projects.data?.find(project => project.id === conversation.projectId) : undefined
  const title = conversation?.title ?? m.free_chat_untitled()
  const move = async (projectId: string | null, name?: string) => {
    if (!conversation || update.isPending) return
    if (projectId === (conversation.projectId ?? null)) { setPicking(false); return }
    setTarget(projectId)
    try {
      await update.mutateAsync({ conversationId: conversation.id, projectId, ...(name ? { projectName: name } : {}) })
      setPicking(false)
    } catch { /* The mutation reports the failure; the destination picker stays available. */ }
    finally { setTarget(undefined) }
  }
  const submenu = conversation ? <DropdownMenuItem onSelect={() => setPicking(true)}><FolderClosed />{m.free_chat_project_move()}</DropdownMenuItem> : null
  const dialog = <>
    <Dialog open={picking} onOpenChange={open => { if (!update.isPending) setPicking(open) }}>
      <DialogContent closeLabel={m.common_cancel()} className="gap-3 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{m.free_chat_project_move()}</DialogTitle>
          <DialogDescription className="truncate">{current ? m.free_chat_project_move_hint_in({ title, project: current.name }) : m.free_chat_project_move_hint_none({ title })}</DialogDescription>
        </DialogHeader>
        <ProjectCommand variant="move" projects={projects.data ?? []} value={conversation?.projectId ?? null} disabled={update.isPending} pendingId={target}
          onSelect={projectId => void move(projectId)} onCreate={() => { setPicking(false); setCreating(true) }} />
      </DialogContent>
    </Dialog>
    {creating ? <NewProjectDialog onClose={() => setCreating(false)} onCreated={project => move(project.id, project.name)} /> : null}
  </>
  return { submenu, dialog }
}
