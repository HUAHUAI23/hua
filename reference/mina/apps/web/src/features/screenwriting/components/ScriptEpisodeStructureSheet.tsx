import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, Combine, GripVertical, ListOrdered, Loader2, MoreHorizontal, Plus, Split, Trash2 } from 'lucide-react'
import type { ScriptEpisode, ScriptDocumentSummary } from '@mina/contracts/modules/screenwriting'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { Item, ItemGroup } from '@mina/ui/components/item'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@mina/ui/components/sheet'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { useEpisodeStructure } from '../hooks/use-screenwriting'
import { episodePreview } from '../domain/revision-presentation'
import { QuietAction, StatusDot } from './revision-ui'

type Pending = { kind: 'insert' | 'split' | 'merge' | 'remove'; episode: ScriptEpisode }

/**
 * The episode list as one ordered set. Every structural change says what moves
 * before it happens; written work always travels with its episode.
 */
export function ScriptEpisodeStructureSheet({ scriptId, episodes, documents, stages, busy, onNotice, onOpenDraft, openRequest = 0 }: {
  scriptId: string
  episodes: readonly ScriptEpisode[]
  documents: readonly ScriptDocumentSummary[]
  /** The episode stages, in order, with a short name for their status column. */
  stages: readonly { number: number; title: string; docTypes: readonly string[] }[]
  busy: boolean
  onNotice(text: string): void
  onOpenDraft(documentId: string, proposalId: string): void
  /** Bumped by other surfaces (the outline's episode-count hint) to open the sheet. */
  openRequest?: number
}) {
  const m = useMessages()
  const [open, setOpen] = useState(false)
  useEffect(() => { if (openRequest) { setError(''); setOpen(true) } }, [openRequest])
  const structure = useEpisodeStructure(scriptId, open)
  const [pending, setPending] = useState<Pending>()
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState<string>()
  const [over, setOver] = useState<number>()
  const working = structure.insert.isPending || structure.move.isPending || structure.change.isPending
  const locked = busy || working
  const fail = (failure: unknown) => setError(getErrorMessage(failure, m.script_workbench_action_failed()))
  const move = (episodeId: string, position: number) => { setError(''); structure.move.mutate({ episodeId, position }, { onError: fail }) }
  const status = (episode: ScriptEpisode, docTypes: readonly string[]) => {
    const document = documents.find(item => item.episodeId === episode.id && docTypes.includes(item.docType))
    return document?.finalizedVersion ? 'adopted' as const : document?.hasContent ? 'draft' as const : 'empty' as const
  }
  // The first line of an episode's earliest written manuscript, so a row is recognisable while reordering.
  const preview = (episode: ScriptEpisode) => {
    const source = stages.map(stage => documents.find(item => item.episodeId === episode.id && stage.docTypes.includes(item.docType) && item.hasContent)).find(Boolean)
    // Lists carry a short excerpt instead of the body; the first line is all a row shows.
    return source ? episodePreview(source.excerpt) : undefined
  }
  const confirm = () => {
    if (!pending) return
    setError('')
    const { kind, episode } = pending
    setPending(undefined)
    if (kind === 'insert') { structure.insert.mutate(episode.number + 1, { onError: fail }); return }
    structure.change.mutate({ episodeId: episode.id, operation: kind }, { onError: fail, onSuccess: result => {
      if (result.proposalId && result.documentId) { onNotice(m.script_structure_drafted({ number: episode.number })); setOpen(false); onOpenDraft(result.documentId, result.proposalId) }
    } })
  }
  const next = pending ? episodes[episodes.findIndex(item => item.id === pending.episode.id) + 1] : undefined
  const copy = pending ? {
    insert: [m.script_structure_insert_title(), m.script_structure_insert_body({ number: pending.episode.number, from: pending.episode.number + 1 }), m.script_structure_confirm_insert()],
    split: [m.script_structure_split_title({ number: pending.episode.number }), m.script_structure_split_body({ number: pending.episode.number, next: pending.episode.number + 1 }), m.script_structure_confirm_split()],
    merge: [m.script_structure_merge_title({ number: pending.episode.number, next: next?.number ?? pending.episode.number + 1 }), m.script_structure_merge_body({ number: pending.episode.number, next: next?.number ?? pending.episode.number + 1 }), m.script_structure_confirm_merge()],
    remove: [m.script_structure_remove_title({ number: pending.episode.number }), m.script_structure_remove_body(), m.script_structure_confirm_remove()],
  }[pending.kind] : undefined

  return <>
    <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setError(''); setOpen(true) }} aria-label={m.script_structure_open()}>
      <ListOrdered aria-hidden="true" /><span className="max-lg:sr-only">{m.script_structure_open()}</span>
    </Button>
    <Sheet open={open} onOpenChange={next => { if (!working) setOpen(next) }}>
      {/* A floating card inset from the edges, like the session panel; never a full-height wall. */}
      <SheetContent side="right" closeLabel={m.script_sync_close()} className="flex flex-col gap-0 overflow-hidden rounded-md border border-border p-0
        data-[side=right]:inset-y-3 data-[side=right]:right-3 data-[side=right]:h-auto data-[side=right]:w-[calc(100vw-1.5rem)] data-[side=right]:sm:w-96 data-[side=right]:sm:max-w-none">
        <SheetHeader className="gap-1.5 px-5 pt-5 pb-3 pr-12 text-left">
          <SheetTitle className="flex items-baseline gap-2 text-sm font-semibold">{m.script_structure_title()}
            <span className="text-xs font-normal tabular-nums text-muted-foreground">{m.script_structure_count({ count: episodes.length })}</span></SheetTitle>
          <SheetDescription className="text-xs leading-5">{m.script_structure_description()}</SheetDescription>
        </SheetHeader>
        {busy ? <p role="status" className="m-0 flex items-center gap-2 px-5 pb-3 text-xs text-muted-foreground"><StatusDot tone="attention" />{m.script_structure_busy()}</p> : null}
        {error ? <p role="alert" className="m-0 px-5 pb-3 text-xs text-destructive">{error}</p> : null}
        <ItemGroup className="min-h-0 flex-1 gap-0 overflow-y-auto overscroll-contain border-t border-border px-2 py-2" aria-label={m.script_structure_title()}>
          {episodes.map((episode, index) => <Item key={episode.id} role="listitem" size="xs"
            draggable={!locked} onDragStart={() => setDragging(episode.id)} onDragEnd={() => { setDragging(undefined); setOver(undefined) }}
            onDragOver={event => { if (dragging) { event.preventDefault(); setOver(index) } }}
            onDrop={event => { event.preventDefault(); if (dragging && dragging !== episode.id) move(dragging, index + 1); setDragging(undefined); setOver(undefined) }}
            className={cn('group min-h-14 flex-nowrap gap-3 px-3 py-2 hover:bg-accent', !locked && 'cursor-grab active:cursor-grabbing', dragging === episode.id && 'opacity-45',
              over === index && dragging && dragging !== episode.id && 'bg-accent')}>
            {/* The number gives way to a grip on hover: the row itself is the handle. */}
            <span className="relative grid w-5 flex-none place-items-center">
              <span className="text-xs tabular-nums text-foreground-quaternary group-hover:invisible">{episode.number}</span>
              <GripVertical aria-label={m.script_structure_drag()} className="invisible absolute size-3.5 text-foreground-quaternary group-hover:visible" />
            </span>
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate text-sm">{episode.title}</span>
              {preview(episode) ? <span className="truncate text-xs text-muted-foreground">{preview(episode)}</span> : null}
            </span>
            <Pipeline steps={stages.map(stage => ({ tone: status(episode, stage.docTypes), label: `${stage.title} · ${statusLabel(m, status(episode, stage.docTypes))}` }))} />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon-sm" variant="ghost" disabled={locked} aria-label={m.script_structure_row_actions({ number: episode.number })}
                  className="-mr-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100"><MoreHorizontal aria-hidden="true" /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem onSelect={() => setPending({ kind: 'insert', episode })}><Plus aria-hidden="true" />{m.script_structure_insert_after()}</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setPending({ kind: 'split', episode })}><Split aria-hidden="true" />{m.script_structure_split()}</DropdownMenuItem>
                <DropdownMenuItem disabled={index === episodes.length - 1} onSelect={() => setPending({ kind: 'merge', episode })}><Combine aria-hidden="true" />{m.script_structure_merge()}</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={index === 0} onSelect={() => move(episode.id, index)}><ArrowUp aria-hidden="true" />{m.script_structure_move_up()}</DropdownMenuItem>
                <DropdownMenuItem disabled={index === episodes.length - 1} onSelect={() => move(episode.id, index + 2)}><ArrowDown aria-hidden="true" />{m.script_structure_move_down()}</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" disabled={episodes.length <= 1} onSelect={() => setPending({ kind: 'remove', episode })}><Trash2 aria-hidden="true" />{m.script_structure_remove()}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </Item>)}
        </ItemGroup>
        <Collapsible className="flex-none border-t border-border">
          {structure.removed.data?.length ? <CollapsibleContent className="max-h-44 overflow-y-auto border-b border-border px-2 py-1.5">
            {structure.removed.data.map(item => <div key={item.id} className="flex min-h-9 items-center gap-3 rounded-md px-3 text-sm hover:bg-accent">
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{item.title}</span>
              <span className="flex-none text-xs text-foreground-quaternary">{m.script_structure_removed_meta({ number: item.number })}</span>
              <QuietAction disabled={locked} onClick={() => { setError(''); structure.change.mutate({ episodeId: item.id, operation: 'restore' }, { onError: fail }) }}>
                {m.script_structure_restore()}
              </QuietAction>
            </div>)}
          </CollapsibleContent> : null}
          <div className="flex min-h-11 items-center gap-1 px-3">
            <QuietAction disabled={locked || !episodes.length} onClick={() => { const last = episodes.at(-1); if (last) setPending({ kind: 'insert', episode: last }) }}>
              {m.script_structure_add_end()}
            </QuietAction>
            {working ? <span role="status" className="ml-auto flex items-center gap-2 px-2 text-xs text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-3 motion-safe:animate-spin" />{m.script_structure_working()}</span>
              : structure.removed.data?.length ? <CollapsibleTrigger asChild><QuietAction className="ml-auto gap-1.5">
                {m.script_structure_removed()}<span className="tabular-nums text-foreground-quaternary">{structure.removed.data.length}</span>
              </QuietAction></CollapsibleTrigger> : null}
          </div>
        </Collapsible>
      </SheetContent>
    </Sheet>
    <AlertDialog open={Boolean(pending)} onOpenChange={next => { if (!next) setPending(undefined) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{copy?.[0]}</AlertDialogTitle>
          <AlertDialogDescription>{copy?.[1]}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{m.script_revision_cancel()}</AlertDialogCancel>
          <AlertDialogAction {...(pending?.kind === 'remove' ? { variant: 'destructive' as const } : {})} onClick={confirm}>{copy?.[2]}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}

type Tone = 'adopted' | 'draft' | 'empty'

/** An episode's way through the stages: one dot per stage on a hairline, read left to right. */
function Pipeline({ steps }: { steps: Array<{ tone: Tone; label: string }> }) {
  return <span className="flex flex-none items-center">
    {steps.map((step, index) => <span key={index} className="flex items-center">
      {index ? <span aria-hidden="true" className={cn('h-px w-4', step.tone === 'empty' ? 'bg-border' : 'bg-foreground-quaternary')} /> : null}
      <span className="grid size-4 place-items-center"><StatusDot tone={step.tone} label={step.label} /></span>
    </span>)}
  </span>
}
const statusLabel = (m: ReturnType<typeof useMessages>, tone: Tone) =>
  tone === 'adopted' ? m.script_structure_status_adopted() : tone === 'draft' ? m.script_structure_status_draft() : m.script_structure_status_empty()
