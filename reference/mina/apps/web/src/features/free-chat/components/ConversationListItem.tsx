import { useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { MoreHorizontal, Pin, PinOff, Trash2, Type } from 'lucide-react'
import type { FreeChatConversationSummary } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { Spinner } from '@mina/ui/components/spinner'
import { cn } from '@mina/ui/lib/utils'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { RenameDialog } from '../../../components/form/RenameDialog'
import { getErrorMessage } from '../../../lib/http'
import { freeChatClient } from '../api/free-chat-client'
import { removeConversationSummary, upsertConversationSummary } from '../api/use-free-chat'
import { useMoveToProject } from './projects/MoveToProject'
import { useConversationTransfer } from './projects/use-conversation-transfer'

export function ConversationListItem({ item, active, onNavigate }: { item: FreeChatConversationSummary; active: boolean; onNavigate(): void }) {
  const m = useMessages()
  const client = useQueryClient()
  const navigate = useNavigate()
  const [renaming, setRenaming] = useState(false)
  const move = useMoveToProject(item)
  const transfer = useConversationTransfer()
  const dragged = transfer?.dragging?.conversationId === item.id
  const title = item.title ?? m.free_chat_untitled()

  const update = async (input: { title?: string; pinned?: boolean }) => {
    const conversation = await freeChatClient.conversations.update(item.id, input)
    upsertConversationSummary(client, conversation)
  }
  const remove = async () => {
    try {
      await freeChatClient.conversations.remove(item.id)
      removeConversationSummary(client, item.id)
      if (active) void navigate({ to: '/chat' })
      toast(m.free_chat_deleted({ title }), {
        action: { label: m.free_chat_undo(), onClick: () => void freeChatClient.conversations.restore(item.id).then(restored => upsertConversationSummary(client, restored)) },
      })
    } catch (error) { toast.error(getErrorMessage(error, m.free_chat_action_failed())) }
  }

  return <li className={cn('group relative min-w-0 transition-opacity', dragged && 'opacity-50')}>
    <Link to="/chat/$conversationId" params={{ conversationId: item.id }} onClick={onNavigate} aria-current={active ? 'page' : undefined}
      {...transfer?.sourceProps(item.id, item.projectId ?? null)}
      className={cn('flex h-8 min-w-0 items-center gap-2 rounded-md pr-8 pl-2 text-sm transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
        active ? 'bg-accent font-medium text-foreground' : 'text-foreground-secondary hover:text-foreground')}>
      <span className="min-w-0 flex-1 truncate">{title}</span>
    </Link>
    <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 group-focus-within:hidden group-hover:hidden">
      {item.running ? <Spinner aria-label={m.free_chat_running()} className="size-3.5 text-muted-foreground" />
        : item.unread ? <span aria-label={m.free_chat_unread()} role="img" className="block size-1.5 rounded-full bg-primary" /> : null}
    </span>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label={m.free_chat_conversation_menu({ title })} size="icon-xs" variant="ghost"
          className="absolute top-1 right-1 text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100">
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-44">
        <DropdownMenuItem onSelect={() => setRenaming(true)}><Type />{m.common_rename()}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void update({ pinned: !item.pinnedAt }).catch(error => toast.error(getErrorMessage(error, m.free_chat_action_failed())))}>
          {item.pinnedAt ? <PinOff /> : <Pin />}{item.pinnedAt ? m.free_chat_unpin() : m.free_chat_pin()}
        </DropdownMenuItem>
        {move.submenu}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => void remove()}><Trash2 />{m.free_chat_delete()}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {renaming ? <RenameDialog name={title} maxLength={200} onClose={() => setRenaming(false)} onSave={name => update({ title: name })} /> : null}
    {move.dialog}
  </li>
}
