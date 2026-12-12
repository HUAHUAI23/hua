import { useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Check, CircleDashed, Library, Plus } from 'lucide-react'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@mina/ui/components/command'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { Spinner } from '@mina/ui/components/spinner'

import { useMessages } from '../../../app/i18n-provider'
import { usePacks } from '../api/use-free-chat'
import { laneTitle } from '../domain/lane-label'
import { packName } from '../domain/preset-label'
import { useConversationController } from './conversation-context'

/** Lanes of this conversation, then every preset to open a new lane with (docs/design/free-chat/04 §4.4). */
export function LaneSwitcherPopover({ children, align = 'start', side = 'bottom' }: { children: ReactNode; align?: 'start' | 'end'; side?: 'top' | 'bottom' }) {
  const [open, setOpen] = useState(false)
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>{children}</PopoverTrigger>
    <PopoverContent align={align} side={side} className="w-80 max-w-[calc(100vw-2rem)] p-0">
      {open ? <LaneSwitcherMenu onDone={() => setOpen(false)} /> : null}
    </PopoverContent>
  </Popover>
}

export function LaneSwitcherMenu({ onDone }: { onDone(): void }) {
  const m = useMessages()
  const controller = useConversationController()
  const packs = usePacks()
  const activeId = controller.activeLane?.id
  return <Command loop>
    <CommandInput placeholder={m.free_chat_lane_search()} />
    <CommandList className="max-h-[min(28rem,var(--radix-popover-content-available-height))] overscroll-contain">
      <CommandEmpty>{m.free_chat_lane_search_empty()}</CommandEmpty>
      <CommandGroup heading={m.free_chat_lane_group_existing()}>
        {[...controller.lanes].reverse().map(lane => <CommandItem key={lane.id} value={`lane ${lane.ordinal} ${lane.name}`}
          onSelect={() => { if (lane.id !== activeId) controller.activateLane(lane.id); onDone() }}>
          <span className="w-4 flex-none">{lane.id === activeId ? <Check className="size-4" /> : null}</span>
          <span className="min-w-0 flex-1 truncate">{laneTitle(lane, m.free_chat_lane_word())}</span>
          {lane.status === 'preparing' ? <Spinner className="size-3.5 text-muted-foreground" />
            : lane.preset?.outdated ? <span className="flex-none text-xs text-muted-foreground">{m.free_chat_lane_outdated_short()}</span> : null}
        </CommandItem>)}
      </CommandGroup>
      <CommandSeparator />
      <CommandGroup heading={m.free_chat_lane_group_new()}>
        <CommandItem value={`new lane without preset ${m.free_chat_no_preset()}`} onSelect={() => { controller.openNewLane({ presetId: null }); onDone() }}>
          <CircleDashed className="size-4 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{m.free_chat_no_preset()}</span>
          <Plus className="size-3.5 text-muted-foreground" />
        </CommandItem>
      </CommandGroup>
      {(packs.data ?? []).map(pack => <CommandGroup key={pack.id} heading={packName(pack, m)}>
        {pack.presets.map(preset => <CommandItem key={preset.id} value={`preset ${packName(pack, m)} ${preset.name} ${preset.summary}`}
          onSelect={() => { controller.openNewLane({ presetId: preset.id }); onDone() }}>
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="truncate">{preset.name}</span>
            {preset.summary ? <span className="truncate text-xs text-muted-foreground">{preset.summary}</span> : null}
          </span>
          <Plus aria-hidden="true" className="size-3.5 text-muted-foreground" />
        </CommandItem>)}
      </CommandGroup>)}
      {packs.isLoading ? <div className="flex justify-center py-3"><Spinner className="size-4 text-muted-foreground" /></div> : null}
    </CommandList>
    <div className="border-t border-border p-1">
      <Link to="/chat/presets" onClick={onDone} className="flex h-8 items-center gap-2 rounded-sm px-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground">
        <Library className="size-4" aria-hidden="true" />{m.free_chat_presets_manage()}
      </Link>
    </div>
  </Command>
}
