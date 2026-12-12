import { useState } from 'react'
import { Check, ChevronDown, Library } from 'lucide-react'
import type { FreeChatPack } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@mina/ui/components/command'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'

import { useMessages } from '../../../app/i18n-provider'
import { packName } from '../domain/preset-label'

/** Selects the prompt set that scopes the prompts offered for this conversation. */
export function PackPicker({ packs, value, onChange, disabled = false }: {
  packs: FreeChatPack[]
  value: string | null
  onChange(value: string | null): void
  disabled?: boolean
}) {
  const m = useMessages()
  const [open, setOpen] = useState(false)
  const current = packs.find(pack => pack.id === value)
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button variant="ghost" size="sm" disabled={disabled} className="min-w-0 gap-1.5 px-2 text-muted-foreground" aria-label={m.free_chat_pack_pick()}>
        <Library aria-hidden="true" className="size-4 flex-none" />
        <span className="max-w-40 truncate">{current ? packName(current, m) : m.free_chat_pack_none()}</span>
        <ChevronDown aria-hidden="true" className="size-3" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" side="top" className="w-72 p-0">
      <Command loop>
        <CommandInput placeholder={m.free_chat_pack_search()} />
        <CommandList className="max-h-80">
          <CommandEmpty>{m.free_chat_pack_search_empty()}</CommandEmpty>
          <CommandGroup>
            {packs.map(pack => <CommandItem key={pack.id} value={`${packName(pack, m)} ${pack.description}`} onSelect={() => { onChange(pack.id); setOpen(false) }}>
              <span className="w-4 flex-none">{pack.id === value ? <Check className="size-4" /> : null}</span>
              <span className="grid min-w-0 flex-1">
                <span className="truncate">{packName(pack, m)}</span>
                {pack.description ? <span className="truncate text-xs text-muted-foreground">{pack.description}</span> : null}
              </span>
              <span className="flex-none text-xs tabular-nums text-muted-foreground">{pack.presets.length}</span>
            </CommandItem>)}
          </CommandGroup>
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>
}
