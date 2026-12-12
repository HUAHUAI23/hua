import { useMemo, useState } from 'react'
import { useDraggable } from '@dnd-kit/core'
import type { Take } from '@mina/contracts/modules/production/edit-protocol'
import { Check, GripVertical, Play, Plus } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Spinner } from '@mina/ui/components/spinner'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../../app/i18n-provider'
import { MediaVideo } from '../../../../components/media/MediaVideo'
import { getErrorMessage } from '../../../../lib/http'
import { useTakes } from './use-edit-document'
import { SpriteStrip } from './EditTimeline'
import { takeResource, timecode } from './timeline'

function TakeRow({ take, label, selected, onChoose, onPreview, draggable, choosing, disabled }: { take: Take; label: string; selected: boolean; onChoose(): void; onPreview(): void; draggable: boolean; choosing: boolean; disabled: boolean }) {
  const m = useMessages(), unavailable = Boolean(take.missing), drag = useDraggable({ id: `take:${take.id}`, data: { kind: 'take', take }, disabled: !draggable || unavailable })
  return <div ref={drag.setNodeRef} className={cn('flex items-center gap-2 rounded-md px-1 py-1.5 hover:bg-accent', drag.isDragging && 'opacity-50')}>
    {draggable ? <Button {...drag.listeners} {...drag.attributes} variant="ghost" size="icon-sm" className="cursor-grab touch-none" aria-label={m.agent_edit_drag_take()} disabled={unavailable}><GripVertical /></Button> : null}
    <Button variant="ghost" className="h-10 w-16 flex-none overflow-hidden rounded-sm p-0" aria-label={m.agent_edit_preview_take({ version: take.index })} onClick={onPreview} disabled={unavailable}>
      {unavailable ? <span className="px-1 text-center text-micro leading-tight text-muted-foreground">{m.agent_edit_take_missing()}</span> : take.spriteMediaObjectId ? <span className="w-full"><SpriteStrip take={take} from={0} to={0} count={1} /></span> : <Play className="size-4" />}
    </Button>
    <div className="min-w-0 flex-1">
      <div className="truncate text-xs font-medium">{label} · {m.agent_edit_take_version({ version: take.index })}</div>
      <div className="flex flex-wrap gap-x-2 text-micro text-muted-foreground">
        {take.durationMs ? <span className="tabular-nums">{timecode(take.durationMs)}</span> : null}
        {unavailable ? <span className="text-destructive">{m.agent_edit_take_missing()}</span> : null}
        {take.current ? <span>{m.agent_edit_take_current()}</span> : null}
        {take.stale ? <span className="text-warning">{m.agent_edit_take_stale()}</span> : null}
        {!unavailable && (!take.proxyMediaObjectId || !take.spriteMediaObjectId) ? <span>{m.agent_edit_take_preview_pending()}</span> : null}
        <span>{take.viewed ? m.agent_edit_take_viewed() : m.agent_edit_take_unviewed()}</span>
      </div>
    </div>
    <Button size="icon-sm" variant={choosing && selected ? 'secondary' : 'ghost'} disabled={disabled || unavailable || !take.durationMs} aria-label={choosing ? m.agent_edit_use_take({ version: take.index }) : m.agent_edit_add_take({ version: take.index })} aria-pressed={choosing ? selected : undefined} onClick={onChoose}>{choosing && selected ? <Check /> : <Plus />}</Button>
  </div>
}

export function TakePreview({ take, onClose }: { take: Take | null; onClose(): void }) {
  const m = useMessages(), resource = useMemo(() => take ? takeResource(take.proxyMediaObjectId ?? take.mediaObjectId) : null, [take])
  return <Dialog open={Boolean(take)} onOpenChange={open => { if (!open) onClose() }}><DialogContent className="sm:max-w-2xl">
    <DialogHeader><DialogTitle>{m.agent_edit_take_version({ version: take?.index ?? 1 })}</DialogTitle><DialogDescription className="sr-only">{m.agent_edit_preview()}</DialogDescription></DialogHeader>
    {resource ? <MediaVideo resource={resource} controls playsInline preload="metadata" className="aspect-video w-full rounded-md bg-media-viewer object-contain" /> : null}
  </DialogContent></Dialog>
}

export function TakeBin({ sessionId, labels, onChoose, shotId, selectedMediaId, draggable = true, disabled = false }: { sessionId: string; labels: ReadonlyMap<string, string>; onChoose(take: Take): void; shotId?: string; selectedMediaId?: string; draggable?: boolean; disabled?: boolean }) {
  const m = useMessages(), query = useTakes(sessionId, shotId), [preview, setPreview] = useState<Take | null>(null)
  const takes = useMemo(() => query.data?.pages.flatMap(page => page.items) ?? [], [query.data])
  return <div className="grid min-w-0 gap-2" data-testid="take-bin">
    {query.isPending ? <div className="grid h-16 place-items-center"><Spinner className="size-4 text-muted-foreground" /></div> : null}
    {query.error ? <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive"><span>{getErrorMessage(query.error, m.agent_action_failed())}</span><Button size="xs" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{query.isFetching ? <Spinner className="size-3" /> : null}{m.settings_retry()}</Button></div> : null}
    {!query.isPending && !takes.length ? <p className="m-0 py-4 text-center text-xs text-muted-foreground">{m.agent_edit_no_takes()}</p> : null}
    <div className="max-h-72 overflow-y-auto overscroll-contain">
      {takes.map(take => <TakeRow key={take.id} take={take} label={labels.get(take.shotId) ?? m.agent_edit_source()} selected={take.mediaObjectId === selectedMediaId} onChoose={() => onChoose(take)} onPreview={() => setPreview(take)} draggable={draggable && !disabled} choosing={Boolean(shotId)} disabled={disabled} />)}
    </div>
    {query.hasNextPage ? <Button size="sm" variant="ghost" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? <Spinner className="size-3" /> : null}{m.agent_edit_load_more()}</Button> : null}
    <TakePreview take={preview} onClose={() => setPreview(null)} />
  </div>
}

export function TakePicker({ sessionId, labels, shotId, selectedMediaId, onChoose, onClose }: { sessionId: string; labels: ReadonlyMap<string, string>; shotId: string | null; selectedMediaId?: string; onChoose(take: Take): void; onClose(): void }) {
  const m = useMessages()
  return <Dialog open={Boolean(shotId)} onOpenChange={open => { if (!open) onClose() }}><DialogContent className="sm:max-w-lg">
    <DialogHeader><DialogTitle>{m.agent_edit_replace_take()}</DialogTitle><DialogDescription className="sr-only">{m.agent_edit_source()}</DialogDescription></DialogHeader>
    {shotId ? <TakeBin sessionId={sessionId} shotId={shotId} labels={labels} {...(selectedMediaId ? { selectedMediaId } : {})} draggable={false} onChoose={take => { onChoose(take); onClose() }} /> : null}
  </DialogContent></Dialog>
}
