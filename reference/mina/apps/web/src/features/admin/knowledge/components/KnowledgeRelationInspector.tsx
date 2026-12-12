import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import type { KnowledgeRelationDetail } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { useMessages } from '../../../../app/i18n-provider'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation, useKnowledgeQuery } from '../hooks/use-knowledge'
import { KnowledgeConditionView } from './KnowledgeConditionView'
import { KnowledgeRelationForm } from './KnowledgeRelationForm'
import { KnowledgeError, KnowledgeField, knowledgeLabel, KnowledgeOption, KnowledgeSelect } from './KnowledgeShared'

export function KnowledgeRelationInspector({ relation, onClose, onSaved, readOnly = false, selectedVersionId, onVersion }: { relation: KnowledgeRelationDetail; onClose(): void; onSaved(relation: KnowledgeRelationDetail): void; readOnly?: boolean; selectedVersionId?: string; onVersion?(id: string): void }) {
  const m = useMessages(), [editing, setEditing] = useState<KnowledgeRelationDetail>(), [archive, setArchive] = useState(false), [reason, setReason] = useState(''), [localVersionId, setLocalVersionId] = useState(relation.headVersionId)
  const versionId = selectedVersionId ?? localVersionId
  const setVersionId = (id: string) => { setLocalVersionId(id); onVersion?.(id) }
  const version = useKnowledgeQuery(['relation-version', relation.id, versionId], signal => knowledgeApi.relationVersion(relation.id, versionId, signal), versionId !== relation.headVersionId)
  const viewed = versionId === relation.headVersionId ? relation.version : version.data
  const review = useKnowledgeMutation((decision: 'approve' | 'reject' | 'request_changes' | 'withdraw') => knowledgeApi.review({ target: { kind: 'relation', versionId }, decision, reason }))
  const rebase = useKnowledgeMutation(() => knowledgeApi.rebaseRelation(relation.id))
  return <aside className="grid gap-3 rounded-md border bg-background p-4" aria-label={m.knowledge_relation_details()}>
    <header className="flex justify-between gap-2"><h2 className="m-0 text-sm font-semibold">{relation.fromTitle} → {knowledgeLabel(m, relation.type)} → {relation.toTitle}</h2>{!editing ? <Button variant="ghost" size="sm" onClick={onClose}>{m.knowledge_close()}</Button> : null}</header>
    {editing ? <KnowledgeRelationForm initial={editing} onClose={() => setEditing(undefined)} onSaved={value => { setEditing(undefined); setVersionId(value.headVersionId); onSaved(value) }} /> : <>
      {relation.endpointStale ? <p role="status" className="m-0 rounded-md border p-3 text-sm">{m.knowledge_endpoint_updated_hint()}</p> : null}
      <KnowledgeField label={m.knowledge_history()}><KnowledgeSelect value={versionId} onValueChange={picked => setVersionId(picked)}>{relation.versions.map(version => <KnowledgeOption key={version.id} value={version.id}>{m.knowledge_version_label({ version: version.version })}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField>
      <KnowledgeError error={version.error ?? review.error ?? rebase.error} />
      {viewed ? <><p className="m-0 text-sm">{knowledgeLabel(m, viewed.reviewState)} · {knowledgeLabel(m, viewed.content.origin)}</p><p className="m-0 whitespace-pre-wrap text-sm">{viewed.content.rationale}</p><KnowledgeConditionView value={viewed.content.condition} /><section className="grid gap-2"><h3 className="m-0 text-sm font-medium">{m.knowledge_sources()}</h3>{viewed.evidence.map(span => <div key={span.id} className="grid gap-2"><Link className="text-sm underline" to="/admin/knowledge/imports" search={{ page: 1, pageSize: 25, q: '', sort: 'updated_desc', archive: 'active', document: span.documentId, version: span.documentVersionId, span: span.id }}>{span.documentTitle}</Link><blockquote className="m-0 whitespace-pre-wrap border-l-2 pl-3 text-sm">{span.quote}</blockquote></div>)}</section><section className="grid gap-2"><h3 className="m-0 text-sm font-medium">{m.knowledge_review_history()}</h3>{viewed.reviews.map(event => <p className="m-0 text-sm" key={event.id}>{knowledgeLabel(m, event.decision)} · {event.reason}</p>)}</section></> : <p>{m.knowledge_loading()}</p>}
      {!readOnly && !relation.archivedAt ? <><div className="flex flex-wrap gap-2"><Button size="sm" onClick={() => setEditing(relation)}>{m.knowledge_edit()}</Button><Button variant="outline" size="sm" onClick={() => rebase.mutate(undefined)} disabled={!relation.endpointStale || rebase.isPending}>{m.knowledge_rebase_preview()}</Button><Button variant="outline" size="sm" onClick={() => setArchive(true)}>{m.knowledge_archive()}</Button></div>
        {rebase.data ? <section className="grid gap-2 rounded-md border p-3"><p className="m-0 text-sm">{m.knowledge_rebase_hint()}</p>{rebase.data.validation.issues.map((issue, index) => <p className="m-0 text-sm" key={index}>{knowledgeLabel(m, issue.code)}</p>)}<Button size="sm" disabled={!rebase.data.validation.valid} onClick={() => { const preview = rebase.data!; setEditing({ ...preview.relation, version: { ...preview.relation.version, content: preview.proposed } }); rebase.reset() }}>{m.knowledge_edit_rebase()}</Button></section> : null}
        <KnowledgeField label={m.knowledge_review_reason()}><Textarea maxLength={4000} value={reason} onChange={event => setReason(event.target.value)} /></KnowledgeField><div className="flex flex-wrap gap-2">{(['approve', 'request_changes', 'reject', 'withdraw'] as const).map(decision => <Button size="sm" variant="outline" disabled={!reason.trim() || review.isPending || decision === 'approve' && relation.endpointStale} key={decision} onClick={() => review.mutate(decision, { onSuccess: () => setReason('') })}>{knowledgeLabel(m, decision)}</Button>)}</div>
      </> : null}
      {relation.releaseIds.length ? <p className="m-0 text-xs text-muted-foreground">{m.knowledge_impact_releases({ count: relation.releaseIds.length })}</p> : null}
    </>}
    {archive ? <RelationArchive relation={relation} close={() => setArchive(false)} /> : null}
  </aside>
}

function RelationArchive({ relation, close }: { relation: KnowledgeRelationDetail; close(): void }) {
  const m = useMessages(), [reason, setReason] = useState('')
  const current = useKnowledgeQuery(['relation', relation.id], signal => knowledgeApi.relation(relation.id, signal))
  const snapshot = current.data ?? relation
  const impact = useKnowledgeQuery(['relation-impact', relation.id], signal => knowledgeApi.relationImpact(relation.id, signal))
  const save = useKnowledgeMutation(() => knowledgeApi.archiveRelation(relation.id, { expectedRevision: snapshot.revision, expectedGraphRevision: snapshot.graphRevision, impactHash: impact.data!.fingerprint, reason }))
  return <Dialog open onOpenChange={open => { if (!open && !save.isPending) close() }}><DialogContent><DialogHeader><DialogTitle>{m.knowledge_archive()}</DialogTitle><DialogDescription>{m.knowledge_archive_hint()}</DialogDescription></DialogHeader><KnowledgeError error={current.error ?? impact.error ?? save.error} retry={() => { void Promise.all([impact.refetch(), current.refetch()]).then(() => save.reset()) }} />{impact.data ? <p className="text-sm">{relation.fromTitle} → {relation.toTitle} · {m.knowledge_impact_releases({ count: impact.data.releaseIds.length })}</p> : null}<KnowledgeField label={m.knowledge_reason()}><Textarea value={reason} onChange={event => setReason(event.target.value)} maxLength={2000} /></KnowledgeField><div className="flex justify-end gap-2"><Button variant="outline" disabled={save.isPending} onClick={close}>{m.knowledge_cancel()}</Button><Button disabled={save.isPending || impact.isFetching || current.isFetching || Boolean(save.error) || !impact.data || !reason.trim()} onClick={() => save.mutate(undefined, { onSuccess: close })}>{m.knowledge_archive()}</Button></div></DialogContent></Dialog>
}
