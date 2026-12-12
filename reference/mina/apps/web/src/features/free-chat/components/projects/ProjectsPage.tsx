import { useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { FolderClosed, FolderPlus } from 'lucide-react'
import { formatRelativeTime } from '@mina/i18n'
import type { FreeChatProject } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@mina/ui/components/empty'
import { Spinner } from '@mina/ui/components/spinner'

import { useI18n, useMessages } from '../../../../app/i18n-provider'
import { useProjects } from '../../api/use-free-chat'
import { RailControls } from '../ConversationHeader'
import { useFreeChatLayout } from '../FreeChatLayout'
import { NewProjectDialog } from './NewProjectDialog'

/** Every project, most recently active first (docs/design/free-chat/04 §4.9). */
export function ProjectsPage() {
  const m = useMessages()
  const navigate = useNavigate()
  const { sidebarOpen, toggleSidebar } = useFreeChatLayout()
  const projects = useProjects()
  const [creating, setCreating] = useState(false)
  const items = projects.data ?? []

  return <div className="flex h-full min-h-0 flex-col">
    <header className="flex h-12 flex-none items-center gap-1 border-b border-border px-3">
      <RailControls sidebarOpen={sidebarOpen} onToggle={toggleSidebar} />
      <h1 className="min-w-0 flex-1 truncate px-1 text-sm font-semibold">{m.free_chat_projects()}</h1>
      {items.length ? <Button size="sm" onClick={() => setCreating(true)}><FolderPlus />{m.free_chat_project_new()}</Button> : null}
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto">
      {projects.isLoading ? <div className="grid h-full place-items-center"><Spinner className="size-4 text-muted-foreground" /></div>
        : items.length ? <div className="mx-auto grid w-full max-w-4xl gap-4 px-4 py-8 sm:px-8">
          <p className="text-sm text-muted-foreground">{m.free_chat_projects_hint()}</p>
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{items.map(project => <li key={project.id}><ProjectCard project={project} /></li>)}</ul>
        </div>
        : <div className="grid h-full place-items-center p-6">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon"><FolderClosed /></EmptyMedia>
              <EmptyTitle>{m.free_chat_projects_empty_title()}</EmptyTitle>
              <EmptyDescription>{m.free_chat_projects_hint()}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent><Button onClick={() => setCreating(true)}><FolderPlus />{m.free_chat_project_new()}</Button></EmptyContent>
          </Empty>
        </div>}
    </div>
    {creating ? <NewProjectDialog onClose={() => setCreating(false)}
      onCreated={project => navigate({ to: '/chat/projects/$projectId', params: { projectId: project.id } })} /> : null}
  </div>
}

function ProjectCard({ project }: { project: FreeChatProject }) {
  const m = useMessages()
  const { locale } = useI18n()
  return <Link to="/chat/projects/$projectId" params={{ projectId: project.id }}
    className="flex min-w-0 items-start gap-3 rounded-md border border-border-subtle bg-background p-3.5 transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
    <span aria-hidden="true" className="grid size-8 flex-none place-items-center rounded-md bg-muted text-foreground-secondary"><FolderClosed className="size-4" /></span>
    <span className="grid min-w-0 gap-0.5">
      <span className="truncate text-sm font-medium text-foreground">{project.name}</span>
      <span className="truncate text-xs text-muted-foreground tabular-nums">
        {m.free_chat_project_count({ count: project.conversationCount })}
        {project.lastMessageAt ? ` · ${formatRelativeTime(project.lastMessageAt, locale)}` : ''}
      </span>
    </span>
  </Link>
}
