import { useState } from 'react'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { useMessages } from '../../../../app/i18n-provider'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation, useKnowledgeQuery } from '../hooks/use-knowledge'
import { KnowledgeError, KnowledgeField } from './KnowledgeShared'

export function KnowledgeArchiveDialog({ kind, id, revision, onClose }: { kind: 'base' | 'entity'; id: string; revision: number; onClose(): void }) {
  const m = useMessages(), [reason, setReason] = useState('')
  const impact = useKnowledgeQuery(['impact', kind, id], signal => kind === 'base' ? knowledgeApi.baseImpact(id, signal) : knowledgeApi.entityImpact(id, signal))
  const mutation = useKnowledgeMutation(async () => {
    const input = { expectedRevision: revision, reason, impactHash: impact.data!.fingerprint }
    return kind === 'base' ? knowledgeApi.archiveBase(id, input) : knowledgeApi.archiveEntity(id, input)
  })
  return <Dialog open onOpenChange={open => { if (!open && !mutation.isPending) onClose() }}><DialogContent><DialogHeader><DialogTitle>{m.knowledge_archive()}</DialogTitle><DialogDescription>{m.knowledge_archive_hint()}</DialogDescription></DialogHeader>
    <KnowledgeError error={impact.error ?? mutation.error} retry={() => { void impact.refetch() }} />
    {impact.data ? <ul className="m-0 grid gap-1 pl-5 text-sm"><li>{m.knowledge_impact_entries({ count: impact.data.entityIds.length })}</li><li>{m.knowledge_impact_relations({ count: new Set([...impact.data.incomingRelationIds, ...impact.data.outgoingRelationIds]).size })}</li><li>{m.knowledge_impact_dependents({ count: impact.data.dependentEntityIds.length })}</li><li>{m.knowledge_impact_releases({ count: impact.data.releaseIds.length })}</li>{impact.data.activeReleaseId ? <li>{m.knowledge_active_preserved()}</li> : null}</ul> : <p>{m.knowledge_loading()}</p>}
    <KnowledgeField label={m.knowledge_reason()}><Textarea value={reason} maxLength={2000} onChange={event => setReason(event.target.value)} /></KnowledgeField>
    <div className="flex justify-end gap-2"><Button variant="outline" disabled={mutation.isPending} onClick={onClose}>{m.knowledge_cancel()}</Button><Button disabled={!reason.trim() || !impact.data || mutation.isPending} onClick={() => mutation.mutate(undefined, { onSuccess: onClose })}>{m.knowledge_archive()}</Button></div>
  </DialogContent></Dialog>
}
