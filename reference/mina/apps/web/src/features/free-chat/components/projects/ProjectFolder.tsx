import { useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ChevronRight, FolderClosed, FolderOpen, MoreHorizontal, Plus, Trash2, Type } from 'lucide-react'
import { FREE_CHAT_LIMITS, type FreeChatProject } from '@mina/contracts/modules/free-chat'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Spinner } from '@mina/ui/components/spinner'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import { RenameDialog } from '../../../../components/form/RenameDialog'
import { useProjectActions } from '../../api/use-project-actions'
import { useConversationList } from '../../api/use-free-chat'
import { ConversationListItem } from '../ConversationListItem'
import { useConversationTransfer } from './use-conversation-transfer'

/** Opening a folder leaves the current conversation in place. Only open folders fetch history. */
export function ProjectFolder({ project, initialOpen = false, activeProjectId, activeId, onNavigate }: {
  project: FreeChatProject
  initialOpen?: boolean
  activeProjectId: string | undefined
  activeId: string | undefined
  onNavigate(): void
}) {
  const m = useMessages()
  const navigate = useNavigate()
  const active = project.id === activeProjectId
  const [open, setOpen] = useState(active || initialOpen)
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const actions = useProjectActions(project, activeId)
  const removing = actions.remove.isPending
  const conversations = useConversationList('', { projectId: project.id, enabled: open })
  const items = conversations.data?.pages.flatMap(page => [...page.pinned, ...page.items]) ?? []
  const transfer = useConversationTransfer()
  const dropping = transfer?.active(project.id) ?? false

  useEffect(() => { if (active) setOpen(true) }, [active])
  // A conversation dropped here opens the folder, so the move is visible where it landed.
  useEffect(() => { if (transfer?.revealedProjectId === project.id) setOpen(true) }, [project.id, transfer?.revealedProjectId])

  const start = () => {
    setOpen(true)
    void navigate({ to: '/chat', search: { project: project.id } })
    onNavigate()
  }
  const remove = async () => {
    if (removing) return
    try {
      await actions.remove.mutateAsync()
      if (active && !activeId) void navigate({ to: '/chat' })
      setDeleting(false)
    } catch { /* The mutation reports the failure and leaves the dialog open for retry. */ }
  }

  return <li {...transfer?.targetProps(project.id)} aria-busy={transfer?.moving(project.id) || undefined} data-drop-target={dropping || undefined}
    className={cn('min-w-0 rounded-md transition-colors', dropping && 'bg-accent ring-1 ring-border')}>
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="group relative flex h-8 min-w-0 items-center rounded-md hover:bg-accent">
        <CollapsibleTrigger asChild>
          <Button variant="ghost" className={cn('h-8 min-w-0 flex-1 justify-start gap-2 px-2 pr-14 text-foreground-secondary', active && 'text-foreground font-medium')}
            aria-label={project.name}>
            <ChevronRight aria-hidden="true" className={cn('size-3 flex-none text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
            {open ? <FolderOpen aria-hidden="true" className="size-4 flex-none text-muted-foreground" /> : <FolderClosed aria-hidden="true" className="size-4 flex-none text-muted-foreground" />}
            <span className="min-w-0 truncate">{project.name}</span>
            {transfer?.moving(project.id) ? <Spinner aria-label={m.free_chat_project_moving()} className="size-3.5 text-muted-foreground" /> : null}
          </Button>
        </CollapsibleTrigger>
        <span className="pointer-events-none absolute right-2 text-micro text-muted-foreground tabular-nums group-hover:hidden group-focus-within:hidden max-lg:hidden">{project.conversationCount}</span>
        <div className="absolute right-0.5 flex items-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 has-[[data-state=open]]:opacity-100 max-lg:opacity-100">
          <HoverTooltip label={m.free_chat_project_new_conversation()}>
            <Button variant="ghost" size="icon-xs" aria-label={m.free_chat_project_new_conversation_in({ project: project.name })} className="text-muted-foreground" onClick={start}><Plus /></Button>
          </HoverTooltip>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label={m.free_chat_project_menu({ name: project.name })}><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
              <DropdownMenuItem onSelect={start}><Plus />{m.free_chat_project_new_conversation()}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setRenaming(true)}><Type />{m.common_rename()}</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}><Trash2 />{m.free_chat_delete()}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <CollapsibleContent>
        <div className="ml-5 grid grid-cols-1 gap-1 pt-0.5 pb-1">
          {conversations.isLoading ? <div className="flex items-center gap-2 px-2 py-2"><Spinner className="size-3 text-muted-foreground" /></div>
            : conversations.isError ? <Button size="sm" variant="ghost" className="justify-start text-muted-foreground" onClick={() => void conversations.refetch()}>{m.free_chat_retry()}</Button>
            : items.length ? <ul className="grid grid-cols-1 gap-px">{items.map(item => <ConversationListItem key={item.id} item={item} active={item.id === activeId} onNavigate={onNavigate} />)}</ul>
            : <Button size="sm" variant="ghost" className="justify-start gap-2 text-xs text-muted-foreground" onClick={start}><Plus />{m.free_chat_project_new_conversation()}</Button>}
          {conversations.hasNextPage ? <Button size="sm" variant="ghost" disabled={conversations.isFetchingNextPage} className="justify-start text-xs text-muted-foreground" onClick={() => void conversations.fetchNextPage()}>
            {conversations.isFetchingNextPage ? <Spinner className="size-3" /> : null}{m.free_chat_load_more_conversations()}
          </Button> : null}
        </div>
      </CollapsibleContent>
    </Collapsible>
    {renaming ? <RenameDialog name={project.name} maxLength={FREE_CHAT_LIMITS.projectNameChars} onClose={() => setRenaming(false)} onSave={name => actions.rename.mutateAsync(name)} /> : null}
    <AlertDialog open={deleting} onOpenChange={value => { if (!removing) setDeleting(value) }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{m.free_chat_project_delete_title({ name: project.name })}</AlertDialogTitle><AlertDialogDescription>{m.free_chat_project_delete_hint()}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel disabled={removing}>{m.common_cancel()}</AlertDialogCancel><Button variant="destructive" disabled={removing} onClick={() => void remove()}>{m.free_chat_delete()}</Button></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </li>
}
