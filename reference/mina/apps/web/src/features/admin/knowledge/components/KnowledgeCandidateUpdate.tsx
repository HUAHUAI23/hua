import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import type { KnowledgeCandidateUpdateRequest, KnowledgeEntityKind, KnowledgeImportCandidate } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../../app/i18n-provider'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation, useKnowledgeQuery, useKnowledgeRefresh } from '../hooks/use-knowledge'
import { KnowledgeCandidateSemanticMatches } from './KnowledgeCandidateSemanticMatches'
import { KnowledgeContentComparison } from './KnowledgeContentComparison'
import { KnowledgeConditionView } from './KnowledgeConditionView'
import { KnowledgeEntityPicker } from './KnowledgeEntityPicker'
import { KnowledgeError, KnowledgeField, knowledgeLabel, KnowledgeOption, KnowledgeSelect } from './KnowledgeShared'

export function KnowledgeCandidateUpdate({ candidate, disabled }: { candidate: KnowledgeImportCandidate; disabled: boolean }) {
  const m = useMessages(), [open, setOpen] = useState(false)
  if (candidate.proposal?.kind !== 'entity') return null
  return <section className="grid gap-3 rounded-md border p-3" aria-label={m.knowledge_update_existing()}><Button type="button" variant="outline" disabled={disabled} onClick={() => setOpen(!open)} aria-expanded={open}>{m.knowledge_update_existing()}</Button>{open ? <CandidateUpdateForm key={`${candidate.id}:${candidate.revision}`} candidate={candidate} kind={candidate.proposal.entityKind} disabled={disabled} /> : null}</section>
}
function CandidateUpdateForm({ candidate, kind, disabled }: { candidate: KnowledgeImportCandidate; kind: KnowledgeEntityKind; disabled: boolean }) {
  const m = useMessages(), [selected, setSelected] = useState<{ id: string; title: string }>(), [sourcePolicy, setSourcePolicy] = useState<KnowledgeCandidateUpdateRequest['sourcePolicy']>('retain_existing'), [request, setRequest] = useState<KnowledgeCandidateUpdateRequest>(), [error, setError] = useState<unknown>()
  const refresh = useKnowledgeRefresh()
  const matches = useKnowledgeQuery(['candidate-matches', candidate.importId, candidate.id, candidate.revision], signal => knowledgeApi.candidateMatches(candidate.importId, candidate.id, signal))
  const target = useKnowledgeQuery(['candidate-update-target', selected?.id], signal => knowledgeApi.entity(selected!.id, signal), Boolean(selected))
  const preview = useKnowledgeQuery(['candidate-update-preview', candidate.id, request], signal => knowledgeApi.candidateUpdatePreview(candidate.importId, candidate.id, request!, signal), Boolean(request))
  const apply = useKnowledgeMutation(async () => knowledgeApi.updateCandidateExisting(candidate.importId, candidate.id, { ...preview.data!.request, fingerprint: preview.data!.fingerprint }))
  const busy = disabled || apply.isPending
  const select = (value: { id: string; title: string }) => { setSelected(value); setRequest(undefined); setError(undefined) }
  const review = () => { setError(undefined); if (target.data) setRequest({ expectedRevision: candidate.revision, targetEntityId: target.data.id, expectedTargetRevision: target.data.revision, sourcePolicy }) }
  return <div className="grid min-w-0 gap-3 text-sm"><p className="m-0 text-muted-foreground">{m.knowledge_update_hint()}</p><KnowledgeError error={matches.error} retry={() => void matches.refetch()} />
    <h3 className="m-0 text-sm font-medium">{m.knowledge_update_matches()}</h3>{matches.isLoading ? <p role="status">{m.knowledge_loading()}</p> : !matches.data?.items.length ? <p className="m-0">{m.knowledge_update_no_matches()}</p> : <div className="grid gap-2">{matches.data.items.map(item => <button type="button" key={item.entityId} disabled={busy} className="grid gap-1 rounded-md border p-2 text-left hover:bg-accent disabled:opacity-50" onClick={() => select({ id: item.entityId, title: item.title })}><span>{item.title} · {item.baseName}</span><span className="text-xs">{({ exact_content: m.knowledge_update_exact(), title_or_alias: m.knowledge_update_title_match(), related_words: m.knowledge_update_words_match() })[item.match]} · {item.matchedTerms.join(', ')}</span><span className="break-all text-xs text-muted-foreground">{item.entityId}</span></button>)}</div>}
    {matches.data?.truncated ? <p>{m.knowledge_update_truncated({ count: matches.data.examined })}</p> : null}
    <KnowledgeCandidateSemanticMatches candidate={candidate} disabled={busy} select={select} />
    <KnowledgeEntityPicker label={m.knowledge_update_target()} {...(selected ? { selected } : {})} kind={kind} disabled={busy} onSelect={select} />
    <KnowledgeError error={target.error} retry={() => void target.refetch()} />
    {target.isLoading ? <p role="status">{m.knowledge_loading()}</p> : target.data ? <p className="m-0 break-words">{m.knowledge_update_target()}: {target.data.title} · {target.data.baseName} · {m.knowledge_version_label({ version: target.data.version.version })} · {knowledgeLabel(m, target.data.version.reviewState)}</p> : null}
    <KnowledgeField label={m.knowledge_update_sources()}><KnowledgeSelect value={sourcePolicy} disabled={busy} onValueChange={picked => { setSourcePolicy(picked as typeof sourcePolicy); setRequest(undefined); setError(undefined) }}><KnowledgeOption value="retain_existing">{m.knowledge_update_retain_sources()}</KnowledgeOption><KnowledgeOption value="candidate_only">{m.knowledge_update_candidate_sources()}</KnowledgeOption></KnowledgeSelect></KnowledgeField>
    <Button type="button" variant="outline" disabled={busy || !target.data || target.isFetching || preview.isFetching} onClick={() => { if (request) void preview.refetch(); else review() }}>{m.knowledge_update_preview()}</Button>
    <KnowledgeError error={error ?? preview.error} retry={() => { setRequest(undefined); setError(undefined); void target.refetch(); void matches.refetch() }} />
    {preview.isFetching ? <p role="status">{m.knowledge_loading()}</p> : preview.data && !preview.error ? <section className="grid min-w-0 gap-3" aria-label={m.knowledge_update_preview()}><p className="m-0">{m.knowledge_update_destination({ base: preview.data.target.baseName, version: preview.data.target.version + 1 })}</p><KnowledgeContentComparison preview={preview.data} />
      <h4 className="m-0 text-sm font-medium">{m.knowledge_update_relations()}</h4><p className="m-0 text-muted-foreground">{m.knowledge_update_relations_hint()}</p>{preview.data.relations.length ? <ul className="m-0 grid gap-2 pl-4">{preview.data.relations.map(relation => <li key={relation.id}><Link className="underline" to="/admin/knowledge/relations" search={{ page: 1, pageSize: 25, q: '', sort: 'updated_desc', archive: 'active', mode: 'list', stale: 'all', roots: [], direction: 'both', depth: 1, expanded: false, relation: relation.id, version: relation.headVersionId }}>{relation.fromTitle} → {relation.toTitle} · {knowledgeLabel(m, relation.type)}</Link><KnowledgeConditionView value={relation.condition} /></li>)}</ul> : <p className="m-0">{m.knowledge_none()}</p>}
      <p className="m-0">{m.knowledge_update_frozen_hint()}</p>{([[m.knowledge_update_releases(), preview.data.releaseIds], [m.knowledge_update_evaluations(), preview.data.evaluationCaseIds]] as const).map(([label, ids]) => ids.length ? <details key={label}><summary className="cursor-pointer">{label} · {ids.length}</summary><ul className="m-0 break-all pl-4">{ids.map(id => <li key={id}>{id}</li>)}</ul></details> : <p className="m-0" key={label}>{label}: {m.knowledge_none()}</p>)}
      <h4 className="m-0 text-sm font-medium">{m.knowledge_update_pending_relations()}</h4>{preview.data.candidateRelationIds.length ? <ul className="m-0 pl-4">{preview.data.candidateRelationIds.map((id, index) => <li key={id}><Link className="underline" to="/admin/knowledge/imports" search={{ page: 1, pageSize: 25, q: '', sort: 'updated_desc', archive: 'active', view: 'candidates', import: candidate.importId, candidate: id }}>{m.knowledge_candidate_details()} · {index + 1}</Link></li>)}</ul> : <p className="m-0">{m.knowledge_none()}</p>}
      <p className="m-0 text-muted-foreground">{m.knowledge_update_review_hint()}</p><Button type="button" disabled={busy} onClick={async () => { setError(undefined); try { await apply.mutateAsync(undefined) } catch (cause) { setError(cause); setRequest(undefined); void target.refetch(); void refresh(['candidate', 'candidates']) } }}>{m.knowledge_update_apply()}</Button>
    </section> : null}
  </div>
}
