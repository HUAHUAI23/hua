import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, FileDiff, FileText } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import type { ScriptBatchListItem } from '@mina/contracts/modules/series/script-batch'
import { StageActionError } from '../StageActionError'
import { useMessages } from '../../../../app/i18n-provider'
import { getSplitConfirmation, confirmSplit } from '../../api/studio-workbench.client'
import { refreshStudioExceptBodies } from '../../api/studio-keys'
import { useDocumentReviewStore } from '../../store/document-review'
import { readableSplitSummary, splitResultVersion } from '../../domain/split-result'

/** Each turn adopts its own immutable draft, never whichever version happens to be current. */
export function SplitDraftCard({ batch, version, fromVersion, summary, count, busy, projectId, onView }: {
  batch: ScriptBatchListItem; version: number; fromVersion?: number; summary?: string; count?: number;
  busy: boolean; projectId: string; onView(): void
}) {
  const m = useMessages(), client = useQueryClient()
  const latest = version === batch.document.version
  const currentResult = version === splitResultVersion(batch)
  const confirmed = batch.status === 'locked' && currentResult
  const episodeCount = count ?? (currentResult ? batch.summary?.episodes.length : undefined)
  const reviewable = latest && batch.status === 'ready' && batch.analysisVersion === version
  const [acknowledged, setAcknowledged] = useState(false)
  const preview = useQuery({ queryKey: ['studio-split-confirmation', projectId, batch.id, version],
    queryFn: () => getSplitConfirmation(projectId, batch.id), enabled: reviewable && !busy, staleTime: 0, refetchOnWindowFocus: true })
  useEffect(() => setAcknowledged(false), [preview.data?.fingerprint])
  const confirm = useMutation({ mutationFn: () => confirmSplit(projectId, batch.id, version, preview.data!.fingerprint),
    onSuccess: async () => { await refreshStudioExceptBodies(client) },
    onError: () => { void preview.refetch() } })
  const changes = preview.data?.batches.filter(row => row.beforeStart !== row.afterStart || row.beforeEnd !== row.afterEnd) ?? []
  const affectsProduction = changes.some(row => row.changesExistingEpisodes)
  return <section data-testid="studio-split-draft-card" data-split-version={version} data-result-state={confirmed ? 'confirmed' : reviewable ? 'review' : 'superseded'} className="grid gap-3 rounded-lg border border-border bg-background p-4 sm:p-5">
    <div className="flex items-center gap-2 text-sm font-medium">
      <span className={`flex size-6 shrink-0 items-center justify-center rounded-full ${confirmed ? 'bg-success/10 text-success' : 'bg-muted text-muted-foreground'}`}><Check aria-hidden className="size-3.5" /></span>
      <span>{confirmed ? m.studio_split_done({ count: episodeCount ?? 0 }) : currentResult && episodeCount !== undefined ? m.studio_draft_ready({ count: episodeCount }) : m.studio_result_saved()}</span>
      <span className="ml-auto font-mono text-xs font-normal text-muted-foreground">v{version}</span>
    </div>
    <p className="whitespace-pre-wrap text-sm leading-6 text-foreground/85">{readableSplitSummary(summary ?? (currentResult ? batch.summary?.changeSummary : undefined) ?? m.studio_draft_generated(), m.studio_source_boundaries())}</p>
    <div className="flex flex-wrap items-center gap-2">
      {currentResult ? <Button className="md:hidden" variant="outline" size="sm" onClick={onView}><FileText aria-hidden />{m.studio_read_draft()}</Button> : null}
      <Button variant="ghost" className="-ml-2 text-muted-foreground" size="sm" onClick={() => useDocumentReviewStore.getState().open({ documentId: batch.document.id, view: 'changes', fromVersion: fromVersion ?? Math.max(0, version - 1), toVersion: version })}><FileDiff aria-hidden />{m.studio_compare_split_turn()}</Button>
      {!currentResult ? <span className="text-xs text-muted-foreground">{m.studio_draft_superseded()}</span> : null}
    </div>
    {reviewable ? <div className="grid gap-3 border-t border-border-subtle pt-3">
      <p className="text-xs leading-5 text-muted-foreground">{busy ? m.studio_draft_redo_wait() : m.studio_draft_review_hint()}</p>
      {!busy && changes.length > 0 ? <div className="grid gap-2 rounded-md bg-muted/40 p-3 text-xs"><p className="font-medium">{m.studio_draft_numbering_preview()}</p>
        {changes.map(row => <p key={row.batchId}>{row.label}：{row.beforeStart}–{row.beforeEnd ?? '…'} → {row.afterStart}–{row.afterEnd}{row.changesExistingEpisodes ? ` · ${m.studio_draft_keeps_production()}` : ''}</p>)}
        {affectsProduction ? <label className="flex items-start gap-2 leading-5"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} />{m.studio_repair_ack()}</label> : null}
      </div> : null}
      {!busy && preview.data && !preview.data.canApply ? <p role="status" className="text-xs text-warning">{m.studio_draft_blocked()}</p> : null}
      <Button data-testid="studio-confirm-split" className="justify-self-start" size="sm" disabled={busy || confirm.isPending || !preview.data?.canApply || preview.data.version !== version || (affectsProduction && !acknowledged)} onClick={() => confirm.mutate()}>{confirm.isPending ? m.studio_draft_confirming() : m.studio_confirm_split()}</Button>
      {confirm.error || preview.error ? <div className="text-xs text-destructive"><StageActionError error={confirm.error ?? preview.error} /><Button size="xs" variant="ghost" onClick={() => void preview.refetch()}>{m.studio_reload()}</Button></div> : null}
    </div> : null}
  </section>
}
