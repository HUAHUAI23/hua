import { useEffect, useState } from 'react'
import { ArrowDown, ArrowLeft, ArrowUp, ChevronRight, Copy, Download, FolderClosed, FolderInput, FolderOpen, MoreHorizontal, Plus, SquarePen, Trash2, Type, Upload } from 'lucide-react'
import type { FreeChatPack, FreeChatPresetSummary } from '@mina/contracts/modules/free-chat'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Spinner } from '@mina/ui/components/spinner'
import { cn } from '@mina/ui/lib/utils'
import { toast } from 'sonner'

import { useAuth } from '../../../auth/components/auth-provider'
import { useMessages } from '../../../../app/i18n-provider'
import { RenameDialog } from '../../../../components/form/RenameDialog'
import { ListSearchField } from '../../../../components/search/ListSearchField'
import { getErrorMessage } from '../../../../lib/http'
import { freeChatClient } from '../../api/free-chat-client'
import { packName } from '../../domain/preset-label'
import { useDragOrder } from './use-drag-order'
import { MovePresetDialog } from './MovePresetDialog'
import { usePresetTransfer, type PresetTransfer } from './use-preset-transfer'

interface RailProps {
  packs: FreeChatPack[]
  loading: boolean
  selectedId: string | undefined
  onSelect(id: string): void
  onBack(): void
  onImport(): void
  onCreatePreset(packId?: string): void
  onExport(pack: FreeChatPack): void
  beforeChange(): Promise<boolean>
  onChanged(): Promise<unknown>
  className?: string
}

/** Navigation and creation belong to the rail. Expanding a folder preserves the open document. */
export function PresetRail({ packs, loading, selectedId, onSelect, onBack, onImport, onCreatePreset, onExport, beforeChange, onChanged, className }: RailProps) {
  const m = useMessages()
  const transfer = usePresetTransfer(packs, beforeChange)
  const [q, setQ] = useState('')
  const [naming, setNaming] = useState(false)
  const [newPackId, setNewPackId] = useState<string>()
  const query = q.trim().toLowerCase()
  const matches = query ? packs.flatMap(pack => pack.presets.filter(preset => `${preset.name} ${preset.summary}`.toLowerCase().includes(query)).map(preset => ({ pack, preset }))) : []
  const exportable = packs.filter(pack => pack.exportable && pack.presets.length)
  const groupDrag = useDragOrder(packs.filter(pack => pack.source === 'user').map(pack => pack.id), ids => freeChatClient.packs.reorder(ids).then(onChanged)
    .catch(error => toast.error(getErrorMessage(error, m.free_chat_action_failed()))))

  return <aside aria-label={m.free_chat_presets_list()} className={cn('flex min-h-0 flex-col overflow-hidden border-r border-border bg-sidebar', className)}>
    <div className="flex h-12 flex-none items-center gap-1 px-2">
      <HoverTooltip label={m.free_chat_back_to_chat()}><Button aria-label={m.free_chat_back_to_chat()} size="icon-sm" variant="ghost" className="text-muted-foreground" onClick={onBack}><ArrowLeft /></Button></HoverTooltip>
      <h1 className="min-w-0 flex-1 truncate px-1 text-base font-semibold tracking-tight">{m.free_chat_presets_nav()}</h1>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button aria-label={m.free_chat_more()} size="icon-sm" variant="ghost" className="text-muted-foreground"><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-52">
          <DropdownMenuItem onSelect={onImport}><Upload />{m.free_chat_import()}</DropdownMenuItem>
          {exportable.length ? <><DropdownMenuSeparator /><DropdownMenuLabel>{m.free_chat_export()}</DropdownMenuLabel>
            {exportable.map(pack => <DropdownMenuItem key={pack.id} onSelect={() => onExport(pack)}><Download /><span className="truncate">{packName(pack, m)}</span></DropdownMenuItem>)}
          </> : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    <div className="grid flex-none gap-3 px-2 pt-1 pb-2">
      <Button variant="ghost" disabled={!packs.length} className="w-full justify-start gap-2.5 px-2 text-foreground-secondary" onClick={() => onCreatePreset()}><SquarePen className="text-muted-foreground" />{m.free_chat_preset_new()}</Button>
      <ListSearchField fill className="w-full" label={m.free_chat_presets_search()} placeholder={m.free_chat_presets_search()} value={q} onChange={setQ} />
    </div>
    <nav onDragOver={transfer.scroll} aria-label={m.free_chat_presets_list()} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3 [scrollbar-gutter:stable]">
      <div className="flex h-9 items-center justify-between pr-1 pl-2">
        <h2 className="text-xs font-medium tracking-wide text-muted-foreground">{m.free_chat_packs()}</h2>
        <HoverTooltip label={m.free_chat_pack_new()}><Button aria-label={m.free_chat_pack_new()} size="icon-xs" variant="ghost" className="text-muted-foreground" onClick={() => setNaming(true)}><Plus /></Button></HoverTooltip>
      </div>
      {loading ? <div className="grid gap-1">{[0, 1, 2].map(index => <div key={index} className="h-8 rounded-md bg-muted" />)}</div> : null}
      {query
        ? matches.length
          ? <ul className="grid gap-px">{matches.map(({ pack, preset }) => <li key={preset.id}><PresetRow preset={preset} selected={preset.id === selectedId} onSelect={() => onSelect(preset.id)} detail={packName(pack, m)} /></li>)}</ul>
          : <p className="px-2 pt-3 text-xs text-muted-foreground">{m.free_chat_presets_search_empty()}</p>
        : [...packs.filter(pack => pack.source === 'system'), ...groupDrag.ordered(packs.filter(pack => pack.source !== 'system'), pack => pack.id)].map(pack => <PackFolder key={pack.id} pack={pack} packs={packs} selectedId={selectedId} initiallyOpen={pack.id === newPackId || pack.id === transfer.revealedPackId} transfer={transfer}
          onSelect={onSelect} onCreatePreset={onCreatePreset} onExport={onExport} beforeChange={beforeChange} onChanged={onChanged}
          canMove={delta => groupDrag.canMove(pack.id, delta)} onMove={delta => groupDrag.move(pack.id, delta)} />)}
    </nav>
    {naming ? <RenameDialog name="" title={m.free_chat_pack_new()} submitLabel={m.free_chat_pack_new()} placeholder={m.free_chat_pack_new_name()} maxLength={80} onClose={() => setNaming(false)}
      onSave={async name => { const created = await freeChatClient.packs.create({ name }); setNewPackId(created.id); setQ(''); await onChanged() }} /> : null}
  </aside>
}

function PackFolder({ pack, packs, selectedId, initiallyOpen, transfer, onSelect, onCreatePreset, onExport, beforeChange, onChanged, canMove, onMove }: {
  pack: FreeChatPack
  packs: FreeChatPack[]
  selectedId: string | undefined
  initiallyOpen: boolean
  transfer: PresetTransfer
  onSelect(id: string): void
  onCreatePreset(packId: string): void
  onExport(pack: FreeChatPack): void
  beforeChange(): Promise<boolean>
  onChanged(): Promise<unknown>
  canMove(delta: -1 | 1): boolean
  onMove(delta: -1 | 1): void
}) {
  const m = useMessages()
  const { user } = useAuth()
  const system = pack.source === 'system'
  const containsSelected = pack.presets.some(preset => preset.id === selectedId)
  const [open, setOpen] = useState(containsSelected || initiallyOpen)
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const fail = (error: unknown) => toast.error(getErrorMessage(error, m.free_chat_action_failed()))
  const drag = useDragOrder(pack.presets.map(preset => preset.id), ids => freeChatClient.packs.reorderPresets(pack.id, ids).then(onChanged).catch(fail))
  const name = packName(pack, m)
  const copySystemPack = () => void beforeChange().then(async ready => {
    if (!ready) return
    const data = await freeChatClient.packs.export(pack.id)
    await freeChatClient.packs.import({ ...data, pack: { ...data.pack, name: m.free_chat_system_copy_name() } })
    await onChanged()
  }).catch(fail)
  const remove = () => void beforeChange().then(ready => ready ? freeChatClient.packs.remove(pack.id).then(onChanged) : undefined).catch(fail)
  useEffect(() => { if (containsSelected || initiallyOpen) setOpen(true) }, [containsSelected, initiallyOpen])

  const dropping = transfer.overPackId === pack.id || transfer.movingToId === pack.id
  return <section {...transfer.targetProps(pack.id)} aria-label={name} aria-busy={transfer.movingToId === pack.id} data-drop-target={dropping || undefined}
    className={cn('rounded-md pb-0.5 transition-colors', dropping && 'bg-accent ring-1 ring-border')}>
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="group/folder relative flex h-8 min-w-0 items-center rounded-md hover:bg-accent">
        <CollapsibleTrigger asChild>
          <Button variant="ghost" aria-label={name} className="h-8 min-w-0 flex-1 justify-start gap-2 pr-14 pl-2 font-medium text-foreground-secondary">
            <ChevronRight aria-hidden="true" className={cn('size-3 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
            {open ? <FolderOpen aria-hidden="true" className="size-4 text-muted-foreground" /> : <FolderClosed aria-hidden="true" className="size-4 text-muted-foreground" />}
            <span className="min-w-0 truncate">{name}</span>
            {transfer.movingToId === pack.id ? <Spinner aria-label={m.free_chat_preset_moving()} className="size-3.5 text-muted-foreground" /> : null}
          </Button>
        </CollapsibleTrigger>
        {!system ? <div className="absolute right-0.5 flex items-center opacity-0 group-hover/folder:opacity-100 group-focus-within/folder:opacity-100 has-[[data-state=open]]:opacity-100 max-lg:opacity-100">
          <HoverTooltip label={m.free_chat_preset_new()}><Button aria-label={m.free_chat_preset_new_in({ pack: name })} size="icon-xs" variant="ghost" className="text-muted-foreground" onClick={() => onCreatePreset(pack.id)}><Plus /></Button></HoverTooltip>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button aria-label={m.free_chat_pack_menu({ name })} size="icon-xs" variant="ghost" className="text-muted-foreground"><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
              <DropdownMenuItem onSelect={() => onCreatePreset(pack.id)}><Plus />{m.free_chat_preset_new()}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setRenaming(true)}><Type />{m.common_rename()}</DropdownMenuItem>
              {pack.exportable ? <DropdownMenuItem onSelect={() => onExport(pack)}><Download />{m.free_chat_export()}</DropdownMenuItem> : null}
              <DropdownMenuItem disabled={!canMove(-1)} onSelect={() => onMove(-1)}><ArrowUp />{m.free_chat_move_up()}</DropdownMenuItem>
              <DropdownMenuItem disabled={!canMove(1)} onSelect={() => onMove(1)}><ArrowDown />{m.free_chat_move_down()}</DropdownMenuItem>
              {!pack.isDefault ? <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={() => pack.presets.length ? setDeleting(true) : remove()}><Trash2 />{m.free_chat_delete()}</DropdownMenuItem></> : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div> : user?.role === 'admin' ? <div className="absolute right-0.5">
          <HoverTooltip label={m.free_chat_system_copy()}><Button aria-label={m.free_chat_system_copy()} size="icon-xs" variant="ghost" className="text-muted-foreground" onClick={copySystemPack}><Copy /></Button></HoverTooltip>
        </div> : null}
      </div>
      <CollapsibleContent>
        <ul className="ml-5 grid gap-px pt-0.5 pb-1">
          {drag.ordered(pack.presets, preset => preset.id).map(preset => {
            const reorder = drag.itemProps(preset.id)
            const draggable = pack.source === 'user' && !preset.hidden && !transfer.movingToId
            return <li key={preset.id} {...reorder} draggable={draggable} title={draggable ? m.free_chat_preset_drag_hint() : undefined}
              onDragStart={event => { reorder.onDragStart(event); transfer.start(event, preset.id, pack.id) }}
              onDragEnd={() => { reorder.onDragEnd(); transfer.end() }}
              className={cn('group/row relative', drag.over === preset.id && 'before:absolute before:inset-x-2 before:-top-px before:h-0.5 before:bg-primary')}>
              <PresetRow preset={preset} selected={preset.id === selectedId} onSelect={() => onSelect(preset.id)} />
              {!system ? <PresetMenu preset={preset} pack={pack} packs={packs} onSelect={onSelect} beforeChange={beforeChange} onChanged={onChanged}
                canMove={delta => drag.canMove(preset.id, delta)} onMove={delta => drag.move(preset.id, delta)} /> : null}
            </li>
          })}
          {!system && !pack.presets.length ? <li><Button variant="ghost" size="sm" className="w-full justify-start gap-2 px-2 text-xs text-muted-foreground" onClick={() => onCreatePreset(pack.id)}><Plus />{m.free_chat_preset_new()}</Button></li> : null}
        </ul>
      </CollapsibleContent>
    </Collapsible>
    {renaming ? <RenameDialog name={pack.name} maxLength={80} onClose={() => setRenaming(false)} onSave={next => freeChatClient.packs.update(pack.id, { name: next }).then(onChanged)} /> : null}
    <AlertDialog open={deleting} onOpenChange={setDeleting}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{m.free_chat_group_delete_title({ name })}</AlertDialogTitle><AlertDialogDescription>{m.free_chat_group_delete_hint({ count: pack.presets.length })}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{m.common_cancel()}</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={remove}>{m.free_chat_delete()}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
}

function PresetRow({ preset, selected, onSelect, detail }: { preset: FreeChatPresetSummary; selected: boolean; onSelect(): void; detail?: string }) {
  return <Button variant="ghost" onClick={onSelect} aria-current={selected ? 'true' : undefined}
    className={cn('h-8 w-full min-w-0 justify-start gap-2 px-2 pr-8 text-left font-normal text-foreground-secondary', selected && 'bg-accent font-medium text-foreground')}>
    <span className="min-w-0 flex-1 truncate">{preset.name}</span>
    {detail ? <span className="max-w-20 truncate text-xs text-muted-foreground">{detail}</span> : null}
  </Button>
}

function PresetMenu({ preset, pack, packs, onSelect, beforeChange, onChanged, canMove, onMove }: {
  preset: FreeChatPresetSummary
  pack: FreeChatPack
  packs: FreeChatPack[]
  onSelect(id: string): void
  beforeChange(): Promise<boolean>
  onChanged(): Promise<unknown>
  canMove(delta: -1 | 1): boolean
  onMove(delta: -1 | 1): void
}) {
  const m = useMessages()
  const [moving, setMoving] = useState(false)
  const fail = (error: unknown) => toast.error(getErrorMessage(error, m.free_chat_action_failed()))
  const targets = packs.filter(item => item.id !== pack.id && item.source === 'user')
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label={m.free_chat_preset_menu({ name: preset.name })} size="icon-xs" variant="ghost"
          className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 data-[state=open]:opacity-100 max-lg:opacity-100"><MoreHorizontal /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        <DropdownMenuItem onSelect={() => void beforeChange().then(ready => { if (!ready) return; return freeChatClient.presets.duplicate(preset.id).then(async copy => { await onChanged(); onSelect(copy.id) }) }).catch(fail)}><Copy />{m.free_chat_preset_duplicate()}</DropdownMenuItem>
        {targets.length ? <DropdownMenuItem onSelect={() => void beforeChange().then(ready => { if (ready) setMoving(true) }).catch(fail)}><FolderInput />{m.free_chat_preset_move()}</DropdownMenuItem> : null}
        <DropdownMenuItem disabled={!canMove(-1)} onSelect={() => onMove(-1)}><ArrowUp />{m.free_chat_move_up()}</DropdownMenuItem>
        <DropdownMenuItem disabled={!canMove(1)} onSelect={() => onMove(1)}><ArrowDown />{m.free_chat_move_down()}</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => void beforeChange().then(ready => ready ? freeChatClient.presets.remove(preset.id).then(onChanged) : undefined).catch(fail)}><Trash2 />{m.free_chat_delete()}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {moving ? <MovePresetDialog presetId={preset.id} targets={targets} onClose={() => setMoving(false)} /> : null}
  </>
}
