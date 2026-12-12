import { useState } from 'react'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { useMessages } from '../../../../app/i18n-provider'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation, useKnowledgeQuery } from '../hooks/use-knowledge'
import { KnowledgeError } from './KnowledgeShared'
import { Checkbox } from '@mina/ui/components/checkbox'

const usd = (value: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 6 }).format(value)
export function KnowledgeRetryDialog({ id, close }: { id: string; close(): void }) {
  const m = useMessages(), [acknowledgedHash, setAcknowledgedHash] = useState<string | null>(null)
  const preview = useKnowledgeQuery(['retry-preview', id], signal => knowledgeApi.retryPreview(id, signal))
  const current = preview.data, acknowledged = Boolean(current && acknowledgedHash === current.fingerprint)
  const mutation = useKnowledgeMutation(() => knowledgeApi.retryJob(id, { previewHash: current!.fingerprint, acknowledgePossibleDuplicateCost: acknowledged }))
  const reload = () => { setAcknowledgedHash(null); mutation.reset(); void preview.refetch() }
  return <Dialog open onOpenChange={open => { if (!open && !mutation.isPending) close() }}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" closeLabel={m.knowledge_cancel()}><DialogHeader><DialogTitle>{m.knowledge_retry_job()}</DialogTitle><DialogDescription>{m.knowledge_retry_description()}</DialogDescription></DialogHeader>
    <KnowledgeError error={preview.error ?? mutation.error} retry={reload} />
    {current ? <>
      <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 text-sm">
        <dt>{m.knowledge_retry_completed()}</dt><dd className="m-0 text-right tabular-nums">{current.completedUnitKeys.length}</dd>
        <dt>{m.knowledge_retry_resume()}</dt><dd className="m-0 text-right tabular-nums">{current.resumeUnitKeys.length}</dd>
        <dt>{m.knowledge_retry_new_calls()}</dt><dd className="m-0 text-right tabular-nums">{current.newRequestUnitKeys.length}</dd>
        <dt>{m.knowledge_retry_recorded_cost()}</dt><dd className="m-0 text-right tabular-nums">{usd(current.previousKnownCostUsd)}</dd>
        <dt>{m.knowledge_retry_additional_cost()}</dt><dd className="m-0 text-right tabular-nums">{current.maximumAdditionalUsd === null ? m.knowledge_retry_cost_unavailable() : usd(current.maximumAdditionalUsd)}</dd>
      </dl>
      {current.uncertainCalls.length ? <div className="grid gap-3 rounded-md border p-3 text-sm"><p className="m-0">{m.knowledge_retry_unknown_cost({ count: current.uncertainCalls.length, amount: usd(current.uncertainCalls.reduce((sum, call) => sum + call.reservedUsd, 0)) })}</p><label className="flex items-start gap-2"><Checkbox checked={acknowledged} onCheckedChange={picked => setAcknowledgedHash(picked === true ? current.fingerprint : null)} className="mt-1 size-4 shrink-0" />{m.knowledge_retry_acknowledge()}</label></div> : null}
    </> : preview.isLoading ? <p>{m.knowledge_loading()}</p> : null}
    <div className="flex justify-end gap-2"><Button variant="outline" disabled={mutation.isPending} onClick={close}>{m.knowledge_cancel()}</Button><Button disabled={!current || preview.isFetching || Boolean(preview.error || mutation.error) || mutation.isPending || Boolean(current.uncertainCalls.length && !acknowledged)} onClick={() => mutation.mutate(undefined, { onSuccess: close })}>{m.knowledge_retry_confirm()}</Button></div>
  </DialogContent></Dialog>
}
