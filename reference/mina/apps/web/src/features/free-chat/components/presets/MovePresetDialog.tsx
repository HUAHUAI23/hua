import { FolderClosed } from 'lucide-react'
import type { FreeChatPack } from '@mina/contracts/modules/free-chat'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@mina/ui/components/command'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Spinner } from '@mina/ui/components/spinner'

import { useMessages } from '../../../../app/i18n-provider'
import { useMovePreset } from '../../api/use-move-preset'
import { packName } from '../../domain/preset-label'

/** A destination picker follows the same interaction as filing a conversation in a project. */
export function MovePresetDialog({ presetId, targets, onClose }: { presetId: string; targets: FreeChatPack[]; onClose(): void }) {
  const m = useMessages()
  const move = useMovePreset()
  return <Dialog open onOpenChange={open => { if (!open && !move.isPending) onClose() }}>
    <DialogContent aria-describedby={undefined} closeLabel={m.common_cancel()} className="gap-3 sm:max-w-sm">
      <DialogHeader><DialogTitle className="flex items-center gap-2">{m.free_chat_preset_move()}{move.isPending ? <Spinner aria-hidden="true" className="size-3.5" /> : null}</DialogTitle></DialogHeader>
      <Command>
        <CommandInput placeholder={m.free_chat_pack_search()} />
        <CommandList>
          <CommandEmpty>{m.free_chat_pack_search_empty()}</CommandEmpty>
          <CommandGroup>{targets.map(pack => <CommandItem key={pack.id} value={packName(pack, m)} disabled={move.isPending} onSelect={() => { if (!move.isPending) move.mutate({ presetId, packId: pack.id }, { onSuccess: onClose }) }}><FolderClosed /><span className="truncate">{packName(pack, m)}</span></CommandItem>)}</CommandGroup>
        </CommandList>
      </Command>
    </DialogContent>
  </Dialog>
}
