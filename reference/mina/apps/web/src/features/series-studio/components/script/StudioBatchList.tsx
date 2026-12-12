import { useEffect, useRef } from 'react'
import { AlertCircle, Check, Circle, Loader2 } from 'lucide-react'
import type { StudioBatchOverview, StudioOperation } from '@mina/contracts/modules/series/studio'
import { useMessages } from '../../../../app/i18n-provider'
import { studioBatchPending, studioRunBusy } from '../../domain/studio-flow'

export function StudioBatchList({ batches, operation, selectedBatchId, onSelect }: { batches: StudioBatchOverview[]; operation?: StudioOperation; selectedBatchId?: string; onSelect(id: string): void }) {
  const m = useMessages()
  const listRef = useRef<HTMLElement>(null)
  useEffect(() => {
    listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selectedBatchId])
  return <nav ref={listRef} aria-label={m.studio_batches()} className="flex min-w-0 shrink-0 items-center gap-1 overflow-x-auto px-2 py-1.5">
    {batches.map(batch => {
      const item = operation?.items.find(item => item.batchId === batch.id)
      const queued = item?.state === 'queued'
      const busy = !queued && (item?.state === 'running' || studioRunBusy(batch)), conflict = batch.conflictingBatchIds.length > 0
      const failed = !queued && (batch.run?.status === 'failed' || batch.status === 'failed')
      const incomplete = batch.status === 'locked' && studioBatchPending(batch)
      const selected = batch.id === selectedBatchId
      const Icon = busy ? Loader2 : conflict || failed || incomplete ? AlertCircle : batch.status === 'locked' ? Check : Circle
      return <button key={batch.id} aria-current={selected ? 'true' : undefined} onClick={() => onSelect(batch.id)} type="button"
        className={`flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-primary ${selected ? 'bg-primary/10 text-foreground' : 'hover:bg-accent'}`}>
        <span className="flex items-center gap-1.5"><Icon aria-hidden="true" size={15} className={busy ? 'animate-spin text-primary' : conflict || failed || incomplete ? 'text-destructive' : batch.status === 'locked' ? 'text-success' : 'text-muted-foreground'} /><span className="truncate font-medium">{batch.label}</span><span className="text-xs text-muted-foreground">{batch.endEpisodeNumber ? m.studio_batch_range({ start: batch.startEpisodeNumber, end: batch.endEpisodeNumber }) : ''}</span></span>
        <span className={`text-xs ${conflict || failed || incomplete ? 'text-destructive' : 'text-muted-foreground'}`}>
          {conflict ? m.studio_numbering_conflict() : queued ? m.studio_waiting() : busy ? m.studio_working({ label: '' }) : incomplete ? m.studio_split_incomplete({ done: batch.createdEpisodeCount, total: batch.episodeCount }) : batch.status === 'locked' ? m.studio_split_done({ count: batch.createdEpisodeCount }) : batch.analysisCurrent ? m.studio_pending_split() : batch.status === 'ready' ? m.studio_needs_refresh() : m.studio_needs_normalize()}
        </span>
      </button>
    })}
  </nav>
}
