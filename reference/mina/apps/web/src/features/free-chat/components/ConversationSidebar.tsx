import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { ArrowLeft, FolderMinus, Library, PanelLeftClose, Plus, SquarePen } from 'lucide-react'
import type { FreeChatConversationSummary } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Spinner } from '@mina/ui/components/spinner'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { workspaceReturnPath } from '../../../app/workspace-return'
import { ListSearchField } from '../../../components/search/ListSearchField'
import { useConversation, useConversationList, useProjects } from '../api/use-free-chat'
import { groupConversations, type ConversationGroupKey } from '../domain/conversation-groups'
import { useFreeChatLayout } from './FreeChatLayout'
import { ConversationListItem } from './ConversationListItem'
import { ProjectFolder } from './projects/ProjectFolder'
import { NewProjectDialog } from './projects/NewProjectDialog'
import { ConversationTransferProvider, useConversationTransfer } from './projects/use-conversation-transfer'

const isApple = () => typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent)

const railRowClassName = [
  'group flex h-8 min-w-0 items-center gap-2.5 rounded-md px-2 text-sm text-foreground-secondary transition-colors',
  'hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
  '[&.active]:bg-accent [&.active]:font-medium [&.active]:text-foreground',
].join(' ')

/**
 * The free chat rail (docs/design/free-chat/04 §4.1): the way back to the workspace, a new
 * conversation and the prompt library on top, then the conversations — pinned, then today /
 * yesterday / this week / earlier.
 */
export function ConversationSidebar({ className, onNavigate }: { className?: string; onNavigate(): void }) {
  const m = useMessages()
  const navigate = useNavigate()
  const { toggleSidebar } = useFreeChatLayout()
  const [q, setQ] = useState('')
  const [settled, setSettled] = useState('')
  const [creating, setCreating] = useState(false)
  const [newProjectId, setNewProjectId] = useState<string>()
  const projects = useProjects()
  useEffect(() => {
    const timer = setTimeout(() => setSettled(q.trim()), 200)
    return () => clearTimeout(timer)
  }, [q])
  const list = useConversationList(settled, { unfiled: !settled })
  const activeId = useParams({ strict: false }).conversationId
  const activeConversation = useConversation(activeId)
  const params = useParams({ strict: false })
  const search = useSearch({ strict: false })
  const activeProjectId = activeConversation.data?.projectId ?? params.projectId ?? search.project
  const sentinel = useRef<HTMLDivElement>(null)
  const pages = list.data?.pages ?? []
  const pinned = (pages[0]?.pinned ?? []).filter(item => settled || !item.projectId)
  const groups = groupConversations(pages.flatMap(page => page.items).filter(item => settled || !item.projectId))
  const groupLabel: Record<ConversationGroupKey, string> = {
    today: m.free_chat_group_today(), yesterday: m.free_chat_group_yesterday(), week: m.free_chat_group_week(), earlier: m.free_chat_group_earlier(),
  }

  useEffect(() => {
    const node = sentinel.current
    if (!node || !list.hasNextPage) return
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting) && !list.isFetchingNextPage) void list.fetchNextPage() })
    observer.observe(node)
    return () => observer.disconnect()
  }, [list])

  const empty = !list.isLoading && !list.isError && !pinned.length && !groups.length
  return <aside className={cn('flex w-64 flex-none flex-col border-r border-border bg-sidebar', className)} aria-label={m.free_chat_list_label()}>
    <div className="flex h-12 flex-none items-center gap-1 px-2">
      <HoverTooltip label={m.free_chat_back_workspace()} side="bottom">
        <Button aria-label={m.free_chat_back_workspace()} size="icon-sm" variant="ghost" className="text-muted-foreground"
          onClick={() => void navigate({ href: workspaceReturnPath() })}><ArrowLeft /></Button>
      </HoverTooltip>
      <span className="min-w-0 flex-1 truncate px-1 text-sm font-semibold">{m.free_chat_title()}</span>
      <HoverTooltip label={m.free_chat_sidebar_hide()} side="bottom">
        <Button aria-label={m.free_chat_sidebar_hide()} size="icon-sm" variant="ghost" className="text-muted-foreground" onClick={toggleSidebar}><PanelLeftClose /></Button>
      </HoverTooltip>
    </div>
    <nav aria-label={m.free_chat_rail_label()} className="grid flex-none gap-0.5 px-2 pb-3">
      <RailLink to="/chat" exact icon={SquarePen} label={m.free_chat_new()} shortcut={isApple() ? '⌘⇧O' : 'Ctrl⇧O'} onNavigate={onNavigate} />
      <RailLink to="/chat/presets" icon={Library} label={m.free_chat_presets_nav()} onNavigate={onNavigate} />
    </nav>
    <div className="flex-none px-2 pb-1">
      <ListSearchField fill className="w-full" label={m.free_chat_search_label()} placeholder={m.free_chat_search_placeholder()} value={q} onChange={setQ} />
    </div>
    <ConversationTransferProvider projectIds={projects.data?.map(project => project.id) ?? []}>
    <nav aria-label={m.free_chat_list_label()} className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-3 [scrollbar-gutter:stable]">
      {!settled ? <section className="pt-3 pb-2" aria-label={m.free_chat_projects()}>
        <div className="flex h-7 items-center justify-between pr-1 pl-2">
          <h3 className="text-micro font-medium text-muted-foreground">{m.free_chat_projects()}</h3>
          <HoverTooltip label={m.free_chat_project_new()}><Button variant="ghost" size="icon-xs" aria-label={m.free_chat_project_new()} className="text-muted-foreground" onClick={() => setCreating(true)}><Plus /></Button></HoverTooltip>
        </div>
        {projects.isLoading ? <div className="h-8 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />
          : projects.isError ? <Button variant="ghost" size="sm" onClick={() => void projects.refetch()}>{m.free_chat_retry()}</Button>
          : projects.data?.length ? <ul className="grid grid-cols-1 gap-px">{projects.data.map(project => <ProjectFolder key={project.id} project={project} initialOpen={project.id === newProjectId} activeProjectId={activeProjectId} activeId={activeId} onNavigate={onNavigate} />)}</ul>
          : <Button variant="ghost" size="sm" className="w-full justify-start gap-2 px-2 text-xs text-muted-foreground" onClick={() => setCreating(true)}><Plus />{m.free_chat_project_new()}</Button>}
      </section> : null}
      <UnfiledDropArea>
        {pinned.length ? <ConversationGroup label={m.free_chat_group_pinned()} items={pinned} activeId={activeId} onNavigate={onNavigate} /> : null}
        {groups.map(group => <ConversationGroup key={group.key} label={groupLabel[group.key]} items={group.items} activeId={activeId} onNavigate={onNavigate} />)}
      </UnfiledDropArea>
      {list.isLoading ? <div className="grid gap-1 px-2 pt-3">{[0, 1, 2, 3].map(index => <div key={index} className="h-8 rounded-md bg-muted" />)}</div> : null}
      {list.isError ? <Button variant="ghost" size="sm" className="w-full justify-start text-muted-foreground" onClick={() => void list.refetch()}>{m.free_chat_retry()}</Button> : null}
      {empty ? <p className="px-2 pt-4 text-xs leading-5 text-muted-foreground">{settled ? m.free_chat_search_empty() : m.free_chat_list_empty()}</p> : null}
      <div ref={sentinel} className="h-px" />
      {list.isFetchingNextPage ? <div className="flex justify-center py-2"><Spinner className="size-3.5 text-muted-foreground" /></div> : null}
    </nav>
    </ConversationTransferProvider>
    {creating ? <NewProjectDialog onClose={() => setCreating(false)} onCreated={project => {
      setNewProjectId(project.id)
    }} /> : null}
  </aside>
}

function RailLink({ to, exact = false, icon: Icon, label, shortcut, onNavigate }: {
  to: '/chat' | '/chat/projects' | '/chat/presets'
  exact?: boolean
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
  label: string
  shortcut?: string
  onNavigate(): void
}) {
  return <Link to={to} activeOptions={{ exact }} onClick={onNavigate} className={railRowClassName}>
    <Icon aria-hidden className="size-4 flex-none text-muted-foreground group-hover:text-foreground-secondary" />
    <span className="min-w-0 flex-1 truncate">{label}</span>
    {shortcut ? <kbd className="flex-none font-sans text-micro text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 max-lg:hidden">{shortcut}</kbd> : null}
  </Link>
}

/**
 * The history below the projects takes a conversation out of its project. While a filed row is
 * being dragged, a dashed hint says so; the whole history area accepts the drop.
 */
function UnfiledDropArea({ children }: { children: ReactNode }) {
  const m = useMessages()
  const transfer = useConversationTransfer()
  const offered = transfer?.canDrop(null) ?? false
  const dropping = transfer?.active(null) ?? false
  return <div {...transfer?.targetProps(null)} data-drop-target={dropping || undefined} className={cn('rounded-md pb-1 transition-colors', dropping && 'bg-accent ring-1 ring-border')}>
    {offered || transfer?.moving(null) ? <div role="status" className={cn('mt-3 flex h-9 items-center justify-center gap-2 rounded-md border border-dashed text-xs transition-colors',
      dropping ? 'border-input text-foreground' : 'border-border text-muted-foreground')}>
      {transfer?.moving(null) ? <Spinner className="size-3.5" /> : <FolderMinus aria-hidden="true" className="size-3.5" />}{m.free_chat_drop_unfile()}
    </div> : null}
    {children}
  </div>
}

function ConversationGroup({ label, items, activeId, onNavigate }: { label: string; items: FreeChatConversationSummary[]; activeId: string | undefined; onNavigate(): void }) {
  return <section className="pt-4 first:pt-1">
    <h3 className="px-2 pb-1 text-micro font-medium text-muted-foreground">{label}</h3>
    <ul className="grid grid-cols-1 gap-px">
      {items.map(item => <ConversationListItem key={item.id} item={item} active={item.id === activeId} onNavigate={onNavigate} />)}
    </ul>
  </section>
}
