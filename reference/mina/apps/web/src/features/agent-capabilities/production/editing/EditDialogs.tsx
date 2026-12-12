import { useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { editDurationMs, type Edit, type EditConflict } from '@mina/contracts/modules/production/edit-protocol'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Spinner } from '@mina/ui/components/spinner'
import { useMessages } from '../../../../app/i18n-provider'
import { editingClient, editingKeys } from '../api/editing-client'
import { timecode } from './timeline'
import type { EditCollision } from './use-edit-document'

function conflictText(conflict: EditConflict, value: unknown, m: ReturnType<typeof useMessages>): string {
  if (value === undefined || value === null) return m.agent_edit_removed()
  if ((conflict.field === 'in' || conflict.field === 'out') && typeof value === 'number') return timecode(value)
  if (conflict.field === 'take') return m.agent_edit_source()
  if (conflict.field === 'audio') return value === 'mute' ? m.agent_edit_muted() : m.agent_edit_sound()
  if (conflict.field === 'speed' && typeof value === 'number') return `${value}×`
  if ((conflict.field === 'holdMs' || conflict.field === 'audioShiftMs' || conflict.field === 'dissolveMs') && typeof value === 'number') return `${value / 1000}${m.agent_edit_seconds_unit()}`
  if (conflict.field === 'reframe' && typeof value === 'object' && 'zoom' in value) { const frame = value as { zoom: number; x: number; y: number }; return `${frame.zoom}× (${frame.x}, ${frame.y})` }
  if (Array.isArray(value)) return m.agent_edit_order_count({ count: value.length })
  if (typeof value === 'object' && 'in' in value && 'out' in value) return `${timecode(Number(value.in))} – ${timecode(Number(value.out))}`
  return String(value).slice(0, 300)
}
export function EditConflictDialog({ collision, onResolve }: { collision: EditCollision; onResolve(choices: boolean[]): void }) {
  const m = useMessages(), [choices, setChoices] = useState<Record<number, boolean>>({})
  const fields: Record<string, string> = { in: m.agent_edit_in(), out: m.agent_edit_out(), take: m.agent_edit_source(), audio: m.agent_edit_audio(), note: m.agent_edit_note(), order: m.agent_edit_order(), clip: m.agent_edit_clip_change(), mode: m.agent_edit_mode(), notes: m.agent_edit_note(),
    reframe: m.agent_edit_reframe_zoom(), speed: m.agent_edit_speed(), holdMs: m.agent_edit_hold(), audioShiftMs: m.agent_edit_audio_shift(), dissolveMs: m.agent_edit_dissolve() }
  return <Dialog open><DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl" showCloseButton={false}>
    <DialogHeader><DialogTitle>{m.agent_edit_conflict_title()}</DialogTitle><DialogDescription>{m.agent_edit_conflict_description()}</DialogDescription></DialogHeader>
    <div className="grid gap-4">{collision.conflicts.map((conflict, index) => {
      const clipIndex = collision.current.edit.clips.findIndex(clip => clip.id === conflict.clipId)
      return <div key={`${conflict.clipId}:${conflict.field}`} className="grid gap-2">
        <span className="text-xs font-medium">{clipIndex >= 0 ? `${m.agent_edit_clip({ index: clipIndex + 1 })} · ` : ''}{fields[conflict.field] ?? m.agent_edit_clip_change()}</span>
        <div className="grid grid-cols-2 gap-2">{([false, true] as const).map(mine => <Button key={String(mine)} variant={choices[index] === mine ? 'secondary' : 'outline'} aria-pressed={choices[index] === mine} className="h-auto min-h-16 flex-col items-start gap-1 whitespace-normal px-3 py-2 text-left" onClick={() => setChoices(old => ({ ...old, [index]: mine }))}>
          <span className="text-xs font-medium">{mine ? m.agent_edit_yours() : m.agent_edit_latest()}</span><span className="text-xs text-muted-foreground">{conflictText(conflict, mine ? conflict.incoming : conflict.current, m)}</span>
        </Button>)}</div>
      </div>
    })}</div>
    <DialogFooter><Button disabled={Object.keys(choices).length !== collision.conflicts.length} onClick={() => onResolve(collision.conflicts.map((_, index) => choices[index] ?? false))}>{m.agent_edit_resolve()}</Button></DialogFooter>
  </DialogContent></Dialog>
}

export function EditHistoryDialog({ sessionId, open, onClose, onRestore }: { sessionId: string; open: boolean; onClose(): void; onRestore(edit: Edit): void }) {
  const m = useMessages(), [selected, setSelected] = useState<number>()
  const history = useInfiniteQuery({ queryKey: editingKeys.history(sessionId), enabled: open, initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => editingClient.history(sessionId, pageParam), getNextPageParam: page => page.nextBefore })
  const version = useQuery({ queryKey: [...editingKeys.history(sessionId), selected], enabled: open && Boolean(selected), queryFn: () => editingClient.version(sessionId, selected!) })
  return <Dialog open={open} onOpenChange={next => { if (!next) onClose() }}><DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
    <DialogHeader><DialogTitle>{m.agent_edit_history()}</DialogTitle><DialogDescription className="sr-only">{m.agent_edit_restore()}</DialogDescription></DialogHeader>
    <div className="grid max-h-64 gap-1 overflow-y-auto">
      {history.isPending ? <Spinner className="mx-auto size-4" /> : null}
      {history.data?.pages.flatMap(page => page.items).map(item => <Button key={item.version} size="sm" variant={selected === item.version ? 'secondary' : 'ghost'} className="w-full justify-start gap-3" onClick={() => setSelected(item.version)}>
        <span className="font-medium tabular-nums">v{item.version}</span><span className="text-xs text-muted-foreground">{item.by === 'person' ? m.agent_edit_author_person() : item.by === 'agent' ? 'Agent' : m.agent_edit_author_system()}</span><span className="ml-auto text-micro text-muted-foreground">{new Date(item.at).toLocaleString()}</span>
      </Button>)}
      {history.hasNextPage ? <Button size="sm" variant="ghost" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>{m.agent_edit_load_more()}</Button> : null}
    </div>
    {version.data?.current ? <p className="m-0 text-xs text-muted-foreground">{m.agent_edit_summary({ count: version.data.current.edit.clips.length, duration: timecode(editDurationMs(version.data.current.edit)) })}</p> : null}
    <DialogFooter><Button variant="outline" onClick={onClose}>{m.common_cancel()}</Button><Button disabled={!version.data?.current || version.isFetching} onClick={() => { if (version.data?.current) { onRestore(version.data.current.edit); onClose() } }}>{m.agent_edit_restore()}</Button></DialogFooter>
  </DialogContent></Dialog>
}
