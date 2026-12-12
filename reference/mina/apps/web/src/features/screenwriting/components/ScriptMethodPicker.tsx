import { useEffect, useId, useState } from 'react'
import { ChevronDown, Lock } from 'lucide-react'
import type { ScriptPlaybookChoice } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Command, CommandInput, CommandItem, CommandList } from '@mina/ui/components/command'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'

import { useMessages } from '../../../app/i18n-provider'
import { useScriptPlaybookChoices } from '../hooks/use-screenwriting'

/** The method picker used when creating a script. */
export function ScriptMethodPicker({ disabled = false, id, loadWhileClosed = false, onSelect, selectedId, selectedName, selectedOption }: {
  disabled?: boolean
  id?: string
  loadWhileClosed?: boolean
  onSelect(choice: ScriptPlaybookChoice): void
  selectedId: string
  selectedName?: string
  selectedOption?: ScriptPlaybookChoice
}) {
  const m = useMessages()
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 200)
    return () => window.clearTimeout(timer)
  }, [search])
  const choices = useScriptPlaybookChoices(debouncedSearch, open || loadWhileClosed)
  const defaultItem = choices.data?.pages[0]?.defaultItem
  const pageItems = choices.data?.pages.flatMap(page => page.items) ?? []
  const pageIds = new Set(pageItems.map(item => item.id))
  const pinnedItems = !debouncedSearch
    ? [defaultItem, selectedOption].filter((item, index, all): item is ScriptPlaybookChoice =>
      Boolean(item && !pageIds.has(item.id) && all.findIndex(candidate => candidate?.id === item.id) === index))
    : []
  const items = [...pinnedItems, ...pageItems]
  const effectiveSelectedId = selectedId || defaultItem?.id || ''
  const selectedChoice = items.find(item => item.id === effectiveSelectedId)
    ?? (selectedOption?.id === effectiveSelectedId ? selectedOption : undefined)
    ?? (defaultItem?.id === effectiveSelectedId ? defaultItem : undefined)

  const name = selectedChoice?.name ?? selectedName ?? m.script_playbook_default_builtin()

  return <Popover modal open={open} onOpenChange={next => { setOpen(next); if (!next) setSearch('') }}>
    <PopoverTrigger asChild>
      <Button aria-controls={listId} aria-expanded={open} aria-label={`${m.script_playbook_label()} · ${name}`} className="h-8 w-full min-w-0 justify-between bg-muted pr-2 pl-2.5 font-normal hover:bg-accent"
        disabled={disabled} id={id} role="combobox" type="button" variant="ghost">
        <span className="min-w-0 truncate" title={name}>{name}</span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-64 max-w-[calc(100vw-2rem)] gap-0 p-0" sideOffset={4}>
      <Command shouldFilter={false}>
        <CommandInput aria-label={m.script_playbook_search()} maxLength={200} onValueChange={setSearch} placeholder={m.script_playbook_search()} value={search} />
        <CommandList aria-label={m.script_playbook_label()} id={listId}>
          {choices.isLoading ? <p className="m-0 px-3 py-5 text-center text-xs text-muted-foreground">{m.script_workbench_loading()}</p> : null}
          {!choices.isLoading && !choices.isError && debouncedSearch && pageItems.length === 0
            ? <p className="m-0 px-3 py-5 text-center text-xs text-muted-foreground" role="status">{m.script_playbook_no_matches()}</p>
            : null}
          {items.map(choice => <CommandItem key={choice.id} data-checked={effectiveSelectedId === choice.id} disabled={!choice.available}
            onSelect={() => { onSelect(choice); setOpen(false); setSearch('') }} value={choice.id}>
            <span className="grid min-w-0 flex-1">
              <span className="truncate" title={choice.name}>{choice.name}</span>
              {choice.description ? <span className="truncate text-xs text-muted-foreground" title={choice.description}>{choice.description}</span> : null}
            </span>
            <span className="flex max-w-[48%] flex-wrap items-center justify-end gap-x-2 gap-y-0.5 text-right text-xs">
              {choice.id === defaultItem?.id ? <span className="text-muted-foreground">{m.script_playbook_new_default()}</span> : null}
              {choice.privatePrompts ? <span className="inline-flex items-center gap-1 text-muted-foreground"><Lock aria-hidden="true" className="size-3" />{m.script_playbook_private_prompts()}</span> : null}
              {!choice.available ? <span className="text-destructive">{m.script_playbook_unavailable()}</span> : null}
            </span>
          </CommandItem>)}
        </CommandList>
      </Command>
      {choices.isError ? <p className="m-0 border-t border-border px-3 py-2 text-xs text-destructive" role="alert">{m.script_playbook_choices_failed()}</p> : null}
      {choices.hasNextPage ? <div className="border-t border-border p-1">
        <Button className="h-8 w-full" disabled={choices.isFetchingNextPage} onClick={() => void choices.fetchNextPage()} size="sm" type="button" variant="ghost">
          {choices.isFetchingNextPage ? m.script_workbench_loading() : m.script_playbook_load_more()}
        </Button>
      </div> : null}
    </PopoverContent>
  </Popover>
}
