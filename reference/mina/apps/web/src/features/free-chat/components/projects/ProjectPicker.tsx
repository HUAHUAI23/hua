import { useState } from 'react'
import { Check, ChevronDown, FolderClosed, FolderMinus, FolderOpen, FolderPlus } from 'lucide-react'
import type { FreeChatProject } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@mina/ui/components/command'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { Spinner } from '@mina/ui/components/spinner'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import { useProjects } from '../../api/use-free-chat'
import { NewProjectDialog } from './NewProjectDialog'

/** The composer's project chip: file the new conversation in a project, or in none. */
export function ProjectPicker({ value, onChange }: { value: string | null; onChange(projectId: string | null): void }) {
  const m = useMessages()
  const projects = useProjects()
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const current = projects.data?.find(project => project.id === value)
  return <>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className={cn('min-w-0 max-w-44 gap-1.5 px-2 max-sm:max-w-28', current ? 'text-foreground-secondary' : 'text-muted-foreground')} aria-label={m.free_chat_project_pick()}>
          <FolderClosed aria-hidden="true" />
          <span className="max-w-32 min-w-0 truncate">{current?.name ?? m.free_chat_project_none()}</span>
          <ChevronDown aria-hidden="true" className="size-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-72 p-0">
        <ProjectCommand projects={projects.data ?? []} value={value}
          onSelect={projectId => { onChange(projectId); setOpen(false) }} onCreate={() => { setOpen(false); setCreating(true) }} />
      </PopoverContent>
    </Popover>
    {creating ? <NewProjectDialog onClose={() => setCreating(false)} onCreated={project => onChange(project.id)} /> : null}
  </>
}

/**
 * Projects to choose from, each with its folder icon and size; the current place is marked.
 * `pick` (the composer chip) leads with "no project"; `move` lists projects first and offers
 * "remove from project" only when the conversation is in one. Both end with "new project".
 */
export function ProjectCommand({ projects, value, onSelect, onCreate, noneLabel, disabled = false, variant = 'pick', pendingId }: {
  projects: readonly FreeChatProject[]
  value: string | null
  onSelect(projectId: string | null): void
  onCreate(): void
  noneLabel?: string
  disabled?: boolean
  variant?: 'pick' | 'move'
  /** The destination being saved, shown with a spinner in place of its count. */
  pendingId?: string | null | undefined
}) {
  const m = useMessages()
  const none = <CommandItem disabled={disabled} value={`none ${noneLabel ?? m.free_chat_project_none()}`} onSelect={() => onSelect(null)} className="h-9 gap-2.5">
    <FolderMinus className="size-4 text-muted-foreground" />
    <span className="min-w-0 flex-1 truncate">{variant === 'move' ? m.free_chat_project_move_out() : noneLabel ?? m.free_chat_project_none()}</span>
    {pendingId === null ? <Spinner className="size-3.5 text-muted-foreground" /> : variant === 'pick' && value === null ? <Check className="size-4" /> : null}
  </CommandItem>
  return <Command loop>
    <CommandInput placeholder={m.free_chat_project_search()} />
    <CommandList className="max-h-80">
      <CommandEmpty>{m.free_chat_project_search_empty()}</CommandEmpty>
      {variant === 'pick' ? <CommandGroup>{none}</CommandGroup> : null}
      {projects.length ? <CommandGroup heading={m.free_chat_project_group()}>
        {projects.map(project => {
          const current = project.id === value
          return <CommandItem disabled={disabled} key={project.id} value={`${project.name} ${project.id}`} onSelect={() => onSelect(project.id)} className="h-9 gap-2.5">
            {current ? <FolderOpen className="size-4 text-foreground-secondary" /> : <FolderClosed className="size-4 text-muted-foreground" />}
            <span className={cn('min-w-0 flex-1 truncate', current && 'font-medium')}>{project.name}</span>
            {pendingId === project.id ? <Spinner className="size-3.5 text-muted-foreground" />
              : current ? (variant === 'move' ? <span className="flex-none rounded-sm bg-accent px-1.5 text-micro leading-4 text-foreground-secondary">{m.free_chat_project_current()}</span> : <Check className="size-4" />)
              : <span className="flex-none text-xs text-muted-foreground tabular-nums" aria-hidden="true" title={m.free_chat_project_count({ count: project.conversationCount })}>{project.conversationCount}</span>}
          </CommandItem>
        })}
      </CommandGroup> : null}
      <CommandSeparator />
      <CommandGroup>
        {variant === 'move' && value !== null ? none : null}
        <CommandItem disabled={disabled} value="new project" onSelect={onCreate} className="h-9 gap-2.5"><FolderPlus className="size-4 text-muted-foreground" />{m.free_chat_project_new()}</CommandItem>
      </CommandGroup>
    </CommandList>
  </Command>
}
