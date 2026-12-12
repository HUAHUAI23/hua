import { useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import type { ScriptEpisode, ScriptRevisionDocumentState, ScriptDocumentSummary } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@mina/ui/components/command'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'

import { useMessages } from '../../../app/i18n-provider'
import { scriptDocumentLabel } from '../domain/document-presentation'
import { StatusDot } from './revision-ui'

/** Which manuscript a message revises. Follows the open manuscript; any other is one search away. */
export function RevisionTargetPicker({ target, options, episodes, states = [], disabled, onChange }: {
  target: ScriptDocumentSummary | undefined
  options: readonly ScriptDocumentSummary[]
  episodes: readonly ScriptEpisode[]
  states?: readonly ScriptRevisionDocumentState[]
  disabled?: boolean | undefined
  onChange(documentId: string): void
}) {
  const m = useMessages()
  const [open, setOpen] = useState(false)
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button variant="ghost" size="xs" disabled={disabled} aria-label={m.script_revision_target_choose()}
        className="h-6 min-w-0 max-w-72 gap-1.5 rounded-md bg-muted px-2 font-normal hover:bg-accent">
        <span className="flex-none text-muted-foreground">{m.script_revision_target_label()}</span>
        <span className="min-w-0 truncate font-medium text-foreground">{target ? scriptDocumentLabel(m, target, episodes) : m.script_revision_target_choose()}</span>
        <ChevronDown aria-hidden="true" className="size-3 flex-none text-muted-foreground" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" side="top" className="w-80 gap-0 p-0">
      <p className="m-0 border-b border-border px-3 py-2.5 text-xs leading-5 text-muted-foreground">{m.script_revision_composer_hint()}</p>
      <Command loop>
        <CommandInput placeholder={m.script_revision_target_search()} />
        <CommandList className="max-h-80">
          <CommandEmpty>{m.script_revision_target_empty()}</CommandEmpty>
          <CommandGroup>
            {options.map(document => {
              const label = scriptDocumentLabel(m, document, episodes)
              const state = states.find(item => item.id === document.id)
              return <CommandItem key={document.id} value={`${label} ${document.id}`} onSelect={() => { onChange(document.id); setOpen(false) }}>
                <span className="grid w-4 flex-none place-items-center">{document.id === target?.id ? <Check className="size-4" />
                  : state?.stale.length ? <StatusDot tone="attention" label={m.script_sync_badge_title({ count: 1 })} />
                  : state?.workingChanges ? <StatusDot tone="draft" label={m.script_revision_working_title()} /> : null}</span>
                <span className="min-w-0 flex-1 truncate">{label}</span>
              </CommandItem>
            })}
          </CommandGroup>
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>
}
