import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../../app/i18n-provider'
import { applyNumberingRepair, getNumberingRepair } from '../../api/studio-workbench.client'
import { refreshStudioExceptBodies, studioKeys } from '../../api/studio-keys'

export function NumberingRepairDialog({ projectId, open, onOpenChange }: { projectId: string; open: boolean; onOpenChange(open: boolean): void }) {
  const m = useMessages(), client = useQueryClient()
  const [acknowledged, setAcknowledged] = useState(false)
  const query = useQuery({ queryKey: studioKeys.numbering(projectId), queryFn: () => getNumberingRepair(projectId), enabled: open, staleTime: 0 })
  const repair = useMutation({ mutationFn: () => applyNumberingRepair(projectId, query.data!.fingerprint, acknowledged), onSuccess: async () => {
    await refreshStudioExceptBodies(client); onOpenChange(false)
  } })
  useEffect(() => setAcknowledged(false), [query.data?.fingerprint, open])
  const needsAcknowledgment = query.data?.batches.some(batch => batch.changesExistingEpisodes)
  const blockerText = (blocker: string) => {
    const [code, batchId] = blocker.split(':')
    const label = query.data?.batches.find(batch => batch.batchId === batchId)?.label ?? ''
    return code === 'active_operation' ? m.studio_repair_busy()
      : code === 'unassigned_episodes' ? m.studio_repair_unassigned()
        : code === 'episode_limit' ? m.studio_repair_limit()
          : code === 'episode_range_mismatch' ? m.studio_repair_range({ label }) : m.studio_repair_analysis({ label })
  }
  return <Dialog open={open} onOpenChange={value => { setAcknowledged(false); repair.reset(); onOpenChange(value) }}>
    <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader><DialogTitle>{m.studio_repair_title()}</DialogTitle><DialogDescription>{m.studio_repair_body()}</DialogDescription></DialogHeader>
      {query.isLoading ? <p role="status">{m.studio_loading()}</p> : null}
      {query.data ? <div className="overflow-x-auto"><table className="w-full text-left text-sm">
        <thead><tr className="border-b border-border text-muted-foreground"><th className="py-2 font-medium">{m.studio_batches()}</th><th className="px-2 font-medium">{m.studio_repair_before()}</th><th className="px-2 font-medium">{m.studio_repair_after()}</th></tr></thead>
        <tbody>{query.data.batches.map(batch => <tr className="border-b border-border" key={batch.batchId}>
          <td className="py-3 pr-2">{batch.label}<span className="block text-xs text-muted-foreground">{m.studio_repair_existing({ count: batch.createdEpisodeCount })}</span></td>
          <td className="whitespace-nowrap px-2">{batch.beforeStart}–{batch.beforeEnd ?? '…'}</td>
          <td className={`whitespace-nowrap px-2 ${batch.changesExistingEpisodes ? 'font-medium text-warning' : ''}`}>{batch.afterStart}–{batch.afterEnd}</td>
        </tr>)}</tbody>
      </table></div> : null}
      {query.data && !query.data.canApply ? <p className="text-sm text-warning" role="alert">{m.studio_repair_blocked()}</p> : null}
      {query.data?.blockers.length ? <ul className="list-disc space-y-2 pl-5 text-sm">{query.data.blockers.map(blocker => <li key={blocker}>{blockerText(blocker)}</li>)}</ul> : null}
      {needsAcknowledgment ? <label className="flex items-start gap-2 text-sm"><input className="mt-1 size-4 accent-primary" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} type="checkbox" />{m.studio_repair_ack()}</label> : null}
      {query.isError || repair.isError ? <p className="text-sm text-destructive" role="alert">{m.studio_repair_failed()}</p> : null}
      <DialogFooter><Button variant="outline" onClick={() => { setAcknowledged(false); void query.refetch() }}>{m.studio_reload()}</Button>
        <Button disabled={!query.data?.canApply || (needsAcknowledgment && !acknowledged) || repair.isPending} onClick={() => repair.mutate()}>{m.studio_repair_apply()}</Button></DialogFooter>
    </DialogContent>
  </Dialog>
}
