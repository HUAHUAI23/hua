import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronRight, FileText, MoreHorizontal, PanelLeft, Pin, PinOff, Settings2, SquarePen, GitCommitVertical, Type } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { useConversationController } from './conversation-context'
import { useFreeChatLayout } from './FreeChatLayout'
import { upsertConversationSummary, useProjects } from '../api/use-free-chat'
import { useMoveToProject } from './projects/MoveToProject'

/**
 * The conversation's quiet header: where it is filed and its title on the left; the floating
 * outputs and outline cards and the overflow menu on the right. Lane and model live in the
 * composer, beside the message they apply to, so nothing here repeats them.
 */
export function ConversationHeader() {
  const m = useMessages()
  const client = useQueryClient()
  const controller = useConversationController()
  const { sidebarOpen, toggleSidebar } = useFreeChatLayout()
  const { conversation } = controller
  const [editing, setEditing] = useState(false)
  const projects = useProjects()
  const move = useMoveToProject(conversation)
  const project = conversation?.projectId ? projects.data?.find(item => item.id === conversation.projectId) : undefined
  const title = conversation?.title ?? m.free_chat_untitled()

  const rename = (value: string) => {
    setEditing(false)
    const next = value.trim()
    if (next && next !== conversation?.title) controller.updateConversation.mutate({ title: next })
  }

  return <header className="flex h-12 flex-none items-center gap-1 px-3">
    <RailControls sidebarOpen={sidebarOpen} onToggle={toggleSidebar} />
    <div className="flex min-w-0 flex-1 items-center gap-1">
      {project ? <>
        <Link to="/chat/projects/$projectId" params={{ projectId: project.id }}
          className="max-w-40 flex-none truncate rounded-md px-2 py-1 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none max-sm:hidden">
          {project.name}
        </Link>
        <ChevronRight aria-hidden="true" className="-mx-1 size-3.5 flex-none text-muted-foreground max-sm:hidden" />
      </> : null}
      {editing
        ? <Input autoFocus defaultValue={conversation?.title ?? ''} maxLength={200} aria-label={m.common_rename()} className="h-8 max-w-80 text-sm font-medium"
          onBlur={event => rename(event.currentTarget.value)}
          onKeyDown={event => { if (event.key === 'Enter') rename(event.currentTarget.value); if (event.key === 'Escape') setEditing(false) }} />
        : <Button variant="ghost" onClick={() => setEditing(true)} title={m.free_chat_rename_hint()}
          className="h-8 min-w-0 truncate rounded-md px-2 text-left text-sm font-medium text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
          {title}
        </Button>}
    </div>
    <div className="flex flex-none items-center gap-0.5">
      <PanelToggle icon={<FileText />} label={m.free_chat_outputs()} pressed={controller.outputsOpen}
        count={conversation?.outputs.length} onClick={() => controller.outputsOpen ? controller.closeOutputs() : controller.openOutputs()} />
      <PanelToggle icon={<GitCommitVertical />} label={m.free_chat_outline()} pressed={controller.outlineOpen} onClick={controller.toggleOutline} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button aria-label={m.free_chat_more()} size="icon" variant="ghost" className="text-muted-foreground hover:text-foreground"><MoreHorizontal /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem onSelect={() => setEditing(true)}><Type />{m.common_rename()}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => controller.updateConversation.mutate({ pinned: !conversation?.pinnedAt }, {
            onSuccess: item => upsertConversationSummary(client, item),
          })}>
            {conversation?.pinnedAt ? <PinOff /> : <Pin />}{conversation?.pinnedAt ? m.free_chat_unpin() : m.free_chat_pin()}
          </DropdownMenuItem>
          {move.submenu}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => controller.setSettingsOpen(true)}><Settings2 />{m.free_chat_context_settings()}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    {move.dialog}
  </header>
}

/** Opens one of the floating cards; the label stays visible so its purpose never needs a tooltip. */
function PanelToggle({ icon, label, pressed, count, onClick }: { icon: React.ReactNode; label: string; pressed: boolean; count?: number | undefined; onClick(): void }) {
  return <Button variant="ghost" aria-pressed={pressed} aria-label={count ? `${label} ${count}` : label} onClick={onClick}
    className={cn('h-8 gap-1.5 px-2 text-caption font-normal text-muted-foreground hover:text-foreground', pressed && 'bg-accent text-foreground')}>
    {icon}
    <span className="max-sm:sr-only">{label}</span>
    {count ? <span className="min-w-4 rounded-sm bg-muted px-1 text-micro leading-4 font-medium text-foreground-secondary tabular-nums">{count}</span> : null}
  </Button>
}

/**
 * With the rail folded away (or on a narrow screen, where it is a drawer) the page keeps the two
 * things the rail offered first: open it, and start a new conversation.
 */
export function RailControls({ sidebarOpen, onToggle }: { sidebarOpen: boolean; onToggle(): void }) {
  const m = useMessages()
  return <div className={cn('flex flex-none items-center gap-0.5', sidebarOpen && 'lg:hidden')}>
    <HoverTooltip label={m.free_chat_sidebar_toggle()} side="bottom">
      <Button aria-label={m.free_chat_sidebar_toggle()} size="icon" variant="ghost" className="text-muted-foreground hover:text-foreground" onClick={onToggle}><PanelLeft /></Button>
    </HoverTooltip>
    <HoverTooltip label={m.free_chat_new()} side="bottom">
      <Button asChild aria-label={m.free_chat_new()} size="icon" variant="ghost" className="text-muted-foreground hover:text-foreground">
        <Link to="/chat"><SquarePen /></Link>
      </Button>
    </HoverTooltip>
  </div>
}
