import { useState } from 'react'
import { Check, ChevronDown, Library } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import type { FreeChatPack } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@mina/ui/components/command'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'

import { useMessages } from '../../../app/i18n-provider'
import { packName } from '../domain/preset-label'

/** One searchable prompt picker; prompt sets are headings that help people find a prompt. */
export function PresetPicker({ packs, value, onChange, fieldId }: { packs: FreeChatPack[]; value: string | null; onChange(value: string | null, packId?: string): void; fieldId?: string }) {
  const m = useMessages()
  const [open, setOpen] = useState(false)
  const current = packs.flatMap(pack => pack.presets).find(item => item.id === value)
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button id={fieldId} role={fieldId ? "combobox" : undefined} aria-expanded={open} variant="ghost" size="sm" className={fieldId ? 'h-auto min-h-8 w-full justify-between gap-2 bg-muted px-3 py-2 text-left' : 'min-w-0 max-w-40 gap-1.5 max-sm:max-w-28 text-muted-foreground'} aria-label={fieldId ? m.free_chat_lane_preset() : m.free_chat_preset_pick()} title={current ? packName(packs.find(pack => pack.id === current.packId)!, m) : undefined}>
        {fieldId ? <span className="grid min-w-0 gap-0.5">
          <span className="truncate">{current?.name ?? m.free_chat_no_preset()}</span>
          {current ? <span className="truncate text-xs font-normal text-muted-foreground">{packName(packs.find(pack => pack.id === current.packId)!, m)}</span> : null}
        </span> : <span className="min-w-0 truncate">{current?.name ?? m.free_chat_no_preset()}</span>}
        <ChevronDown aria-hidden="true" className="size-3 flex-none text-muted-foreground" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" side={fieldId ? 'bottom' : 'top'} className="w-80 max-w-[calc(100vw-2rem)] p-0">
      <Command loop>
        <CommandInput placeholder={m.free_chat_presets_search()} />
        <CommandList className="max-h-[min(24rem,var(--radix-popover-content-available-height))] overscroll-contain">
          <CommandEmpty>{m.free_chat_presets_search_empty()}</CommandEmpty>
          <CommandGroup heading={m.free_chat_lane_group_new()}>
            <CommandItem value={`no preset ${m.free_chat_no_preset()}`} onSelect={() => { onChange(null); setOpen(false) }}>
              <span className="w-4 flex-none">{value === null ? <Check className="size-4" /> : null}</span>{m.free_chat_no_preset()}
            </CommandItem>
          </CommandGroup>
          {packs.map(pack => <CommandGroup key={pack.id} heading={packName(pack, m)}>
            {pack.presets.map(item => <CommandItem key={item.id} value={`${packName(pack, m)} ${item.name} ${item.summary}`} onSelect={() => { onChange(item.id, pack.id); setOpen(false) }}>
              <span className="w-4 flex-none">{item.id === value ? <Check className="size-4" /> : null}</span>
              <span className="grid min-w-0"><span className="truncate">{item.name}</span>{item.summary ? <span className="truncate text-xs text-muted-foreground">{item.summary}</span> : null}</span>
            </CommandItem>)}
            {!pack.presets.length ? <p className="px-2 py-1.5 text-xs text-muted-foreground">{m.free_chat_presets_empty()}</p> : null}
          </CommandGroup>)}
        </CommandList>
        {!fieldId ? <><CommandSeparator />
        <div className="p-1">
          <Link to="/chat/presets" onClick={() => setOpen(false)} className="flex h-8 items-center gap-2 rounded-sm px-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground">
            <Library className="size-4" aria-hidden="true" />{m.free_chat_presets_manage()}
          </Link>
        </div></> : null}
      </Command>
    </PopoverContent>
  </Popover>
}
