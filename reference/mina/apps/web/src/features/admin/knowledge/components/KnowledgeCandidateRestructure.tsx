import { useEffect, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { Link } from '@tanstack/react-router'
import { KnowledgeRestructureRequestSchema, type KnowledgeBase, type KnowledgeDocumentVersion, type KnowledgeImportCandidate, type KnowledgeRestructureOutput, type KnowledgeRestructurePreview, type KnowledgeRestructureRelation, type KnowledgeRestructureRequest } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { useMessages } from '../../../../app/i18n-provider'
import { ApiClientError } from '../../../../lib/http'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation, useKnowledgeQuery } from '../hooks/use-knowledge'
import { KnowledgeEntryForm } from './KnowledgeEntryForm'
import { KnowledgeCandidateIssues, KnowledgeCandidateView } from './KnowledgeCandidateView'
import { KnowledgeConditionView } from './KnowledgeConditionView'
import { KnowledgeError, KnowledgeField, knowledgeLabel, KnowledgeOption, KnowledgeSelect } from './KnowledgeShared'
import { UnsavedKnowledgeGuard } from './UnsavedKnowledgeGuard'

type Props = { importId: string; kind: 'split' | 'merge'; selected: { id: string; expectedRevision: number }[]; source: KnowledgeDocumentVersion; baseId: string; bases: KnowledgeBase[]; onClose(): void; requestClose?: number }
export function KnowledgeCandidateRestructure(props: Props) {
  const m = useMessages(), [selection] = useState(() => props.selected.map(({ id, expectedRevision }) => ({ id, expectedRevision })))
  const originals = useKnowledgeQuery(['restructure-sources', props.importId, selection], signal => Promise.all(selection.map(item => knowledgeApi.candidate(props.importId, item.id, signal))))
  return <section className="grid min-w-0 gap-3" aria-label={m.knowledge_restructure_title()}><KnowledgeError error={originals.error} retry={() => void originals.refetch()} />{originals.data ? <RestructureEditor {...props} selected={selection} initial={originals.data} /> : <p role="status">{m.knowledge_loading()}</p>}</section>
}
function outputFrom(candidate: KnowledgeImportCandidate, baseId: string): KnowledgeRestructureOutput {
  if (candidate.proposal?.kind !== 'entity') throw new Error('Entity candidate required')
  const { key: _key, kind: _kind, ...fields } = candidate.proposal
  return { ...fields, primaryBaseId: candidate.primaryBaseId ?? baseId, content: { ...fields.content, extractorConfidence: null, validation: { level: 'unverified', artifactRefs: [], notes: '' } } }
}
function RestructureEditor(props: Props & { initial: KnowledgeImportCandidate[] }) {
  // The selection and its revisions stay fixed while the local proposal is edited.
  const [originals] = useState(props.initial)
  const m = useMessages()
  return originals.some(item => item.proposal?.kind !== 'entity' || item.decision === 'accepted' || item.supersededByRestructureId) ? <><p role="alert">{m.knowledge_restructure_choose_current()}</p><Button variant="outline" onClick={props.onClose}>{m.knowledge_close()}</Button></> : <RestructureForm {...props} originals={originals} />
}
function RestructureForm({ importId, kind, selected, source, baseId, bases, onClose, requestClose, originals: initialOriginals }: Props & { originals: KnowledgeImportCandidate[] }) {
  const m = useMessages(), [operationKey] = useState(() => crypto.randomUUID()), [originals, setOriginals] = useState(initialOriginals), [sourceRefs, setSourceRefs] = useState(selected), [editing, setEditing] = useState<number>(), [closing, setClosing] = useState(false), [request, setRequest] = useState<KnowledgeRestructureRequest>(), [impact, setImpact] = useState<KnowledgeRestructurePreview>(), [error, setError] = useState<unknown>(), [refreshKey, setRefreshKey] = useState(0)
  const [defaults] = useState(() => {
    const first = outputFrom(initialOriginals[0]!, baseId)
    if (kind === 'merge') first.evidence = [...new Map(initialOriginals.flatMap(item => item.proposal!.evidence).map(item => [`${item.spanId}:${item.role}:${item.quote}`, item])).values()]
    // Keep recursive conditions opaque to form field-path expansion.
    return { reason: '', outputs: (kind === 'split' ? [first, structuredClone(first)] : [first]) as unknown[], relations: [] as KnowledgeRestructureRelation[] }
  })
  const form = useForm({ defaultValues: defaults })
  const preview = useKnowledgeQuery(['restructure-preview', importId, request], signal => knowledgeApi.restructurePreview(importId, request!, signal), Boolean(request))
  useEffect(() => { if (preview.data) setImpact(preview.data) }, [preview.data])
  const current = useKnowledgeQuery(['restructure-current-sources', importId, operationKey, refreshKey], signal => Promise.all(selected.map(item => knowledgeApi.candidate(importId, item.id, signal))), refreshKey > 0)
  const apply = useKnowledgeMutation(() => knowledgeApi.restructureCandidates(importId, { request: preview.data!.request, fingerprint: preview.data!.fingerprint }))
  useEffect(() => { if (requestClose) { if (apply.data) onClose(); else setClosing(true) } }, [requestClose])
  const invalidate = () => { setRequest(undefined); setError(undefined) }
  const review = (refs = sourceRefs, relations = form.state.values.relations) => {
    setError(undefined)
    try { setRequest(KnowledgeRestructureRequestSchema.parse({ operationKey, kind, sources: refs, outputs: form.state.values.outputs, relations, reason: form.state.values.reason })) } catch (cause) { setError(cause) }
  }
  const close = () => apply.data ? onClose() : setClosing(true)
  const link = (candidate: KnowledgeImportCandidate, index: number) => <Link className="underline" key={candidate.id} to="/admin/knowledge/imports" search={{ page: 1, pageSize: 25, q: '', sort: 'updated_desc', archive: 'active', view: 'candidates', import: importId, candidate: candidate.id }}>{index + 1}. {candidate.proposal?.kind === 'entity' ? candidate.proposal.content.title : candidate.temporaryKey}</Link>
  const concurrent = [error, preview.error].some(cause => cause instanceof ApiClientError && cause.status === 409)
  return <div className="grid min-w-0 gap-4"><UnsavedKnowledgeGuard description={m.knowledge_restructure_unsaved()} dirty={!apply.data && !apply.isPending} closing={closing && !apply.data} discard={onClose} discardOnNavigation={onClose} stay={() => setClosing(false)} />
    <header className="flex justify-between gap-2"><h2 className="m-0 text-base font-semibold">{kind === 'split' ? m.knowledge_restructure_split() : m.knowledge_restructure_merge()}</h2><Button type="button" variant="ghost" disabled={apply.isPending} onClick={close}>{m.knowledge_close()}</Button></header>
    {apply.data ? <><p role="status">{m.knowledge_restructure_saved()}</p>{apply.data.preview.outputs.map(link)}</> : <form.Subscribe selector={state => state.values}>{value => {
      const outputs = value.outputs as KnowledgeRestructureOutput[], edit = editing === undefined ? undefined : outputs[editing]
      const assignment = (id: string, next: KnowledgeRestructureRelation | undefined) => { form.setFieldValue('relations', [...value.relations.filter(item => item.id !== id), ...(next ? [next] : [])]); invalidate() }
      const incomplete = impact?.relations.some(relation => { const chosen = value.relations.find(item => item.id === relation.candidateId); return chosen?.action === 'rewrite' && (relation.fromAffected && chosen.fromOutput === null || relation.toAffected && chosen.toOutput === null) })
      return edit ? <><p className="m-0 text-sm text-muted-foreground">{m.knowledge_restructure_local_hint()}</p><KnowledgeEntryForm key={editing} localDraft saveLabel={m.knowledge_restructure_use_text()} initial={{ primaryBaseId: edit.primaryBaseId, kind: edit.entityKind, content: edit.content }} bases={bases.filter(base => !base.archivedAt)} editing={false} candidate={{ evidence: edit.evidence, notes: edit.notes, spans: source.spans }} onSave={async (entry, fields) => { form.setFieldValue('outputs', outputs.map((item, index) => index === editing ? { ...item, primaryBaseId: entry.primaryBaseId, entityKind: entry.kind, content: entry.content, ...fields } : item)); invalidate(); setEditing(undefined) }} onClose={() => setEditing(undefined)} /></> : <>
        <p className="m-0 text-sm text-muted-foreground">{m.knowledge_restructure_hint()}</p><p className="m-0 text-sm text-muted-foreground">{kind === 'merge' ? m.knowledge_restructure_merge_start() : m.knowledge_restructure_split_start()}</p><details className="rounded-md border p-3"><summary className="cursor-pointer text-sm">{m.knowledge_restructure_originals()}</summary><div className="mt-3 grid gap-4">{originals.map(item => <KnowledgeCandidateView key={item.id} candidate={item} source={source} />)}</div></details>
        <fieldset className="grid min-w-0 gap-3" disabled={apply.isPending}><h3 className="m-0 text-sm font-medium">{m.knowledge_restructure_outputs()}</h3>{outputs.map((output, index) => <section className="grid gap-2 rounded-md border p-3" key={index} aria-label={m.knowledge_restructure_output({ index: index + 1 })}><h4 className="m-0 text-sm font-medium">{index + 1}. {output.content.title}</h4><p className="m-0 whitespace-pre-wrap text-sm">{output.content.content.principle}</p><div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant="outline" onClick={() => setEditing(index)}>{m.knowledge_edit()}</Button>{kind === 'split' && outputs.length > 2 ? <Button type="button" size="sm" variant="ghost" onClick={() => { form.setFieldValue('outputs', outputs.filter((_, i) => i !== index)); form.setFieldValue('relations', []); invalidate() }}>{m.knowledge_remove()}</Button> : null}</div></section>)}
          {kind === 'split' ? <Button type="button" variant="outline" disabled={outputs.length >= 10} onClick={() => { form.pushFieldValue('outputs', structuredClone(outputs[0]!)); invalidate() }}>{m.knowledge_restructure_add_output()}</Button> : null}
          <KnowledgeField label={m.knowledge_reason()}><Textarea maxLength={2000} value={value.reason} onChange={event => { form.setFieldValue('reason', event.target.value); invalidate() }} /></KnowledgeField>
          {impact?.relations.length ? <section className="grid gap-3" aria-label={m.knowledge_restructure_relations()}><h3 className="m-0 text-sm font-medium">{m.knowledge_restructure_relations()}</h3>{impact.relations.map(relation => {
            const chosen = value.relations.find(item => item.id === relation.candidateId)
            return <div className="grid min-w-0 gap-2 rounded-md border p-3" key={relation.candidateId}><p className="m-0 text-sm">{knowledgeLabel(m, relation.before.relationType)} · {relation.before.rationale}</p><p className="m-0 break-all text-xs text-muted-foreground">{relation.before.fromKey} → {relation.before.toKey}</p><KnowledgeConditionView value={relation.before.condition} />
              {request && preview.data && !preview.error ? <KnowledgeCandidateIssues issues={relation.issues} /> : null}
              <KnowledgeField label={m.knowledge_restructure_relation_action()}><KnowledgeSelect value={chosen?.action ?? ''} onValueChange={picked => assignment(relation.candidateId, picked === 'reject' ? { id: relation.candidateId, expectedRevision: relation.expectedRevision, action: 'reject' } : picked === 'rewrite' ? { id: relation.candidateId, expectedRevision: relation.expectedRevision, action: 'rewrite', fromOutput: null, toOutput: null } : undefined)}><KnowledgeOption value="">{m.knowledge_restructure_choose_action()}</KnowledgeOption><KnowledgeOption value="rewrite">{m.knowledge_restructure_rewrite()}</KnowledgeOption><KnowledgeOption value="reject">{m.knowledge_reject()}</KnowledgeOption></KnowledgeSelect></KnowledgeField>
              {chosen?.action === 'rewrite' ? (['fromOutput', 'toOutput'] as const).filter(key => key === 'fromOutput' ? relation.fromAffected : relation.toAffected).map(key => <KnowledgeField key={key} label={key === 'fromOutput' ? m.knowledge_restructure_from_output() : m.knowledge_restructure_to_output()}><KnowledgeSelect value={String(chosen[key] ?? '')} onValueChange={picked => assignment(relation.candidateId, { ...chosen, [key]: picked === '' ? null : Number(picked) })}><KnowledgeOption value="">{m.knowledge_restructure_choose_output()}</KnowledgeOption>{outputs.map((output, index) => <KnowledgeOption key={index} value={String(index)}>{index + 1}. {output.content.title}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField>) : null}
            </div>
          })}</section> : null}
          <Button type="button" variant="outline" disabled={preview.isFetching || incomplete} onClick={() => review()}>{m.knowledge_restructure_preview()}</Button>
        </fieldset><KnowledgeError error={error ?? preview.error ?? current.error} />
        {concurrent ? <Button type="button" variant="outline" disabled={current.isFetching} onClick={() => setRefreshKey(key => key + 1)}>{m.knowledge_restructure_load_current()}</Button> : null}
        {refreshKey && current.data ? <section className="grid gap-3 rounded-md border p-3"><p>{m.knowledge_restructure_conflict_hint()}</p>{current.data.map(item => <details key={item.id}><summary className="cursor-pointer text-sm">{item.proposal?.kind === 'entity' ? item.proposal.content.title : item.temporaryKey}</summary><KnowledgeCandidateView candidate={item} source={source} /></details>)}<Button type="button" variant="outline" disabled={current.data.some(item => item.decision === 'accepted' || item.supersededByRestructureId)} onClick={() => { const refs = current.data!.map(item => ({ id: item.id, expectedRevision: item.revision })); setOriginals(current.data!); setSourceRefs(refs); form.setFieldValue('relations', []); setImpact(undefined); setRefreshKey(0); review(refs, []) }}>{m.knowledge_restructure_use_current()}</Button></section> : null}
        {preview.isFetching ? <p role="status">{m.knowledge_loading()}</p> : request && preview.data && !preview.error ? <section className="grid gap-3" aria-label={m.knowledge_restructure_preview()}><p className="m-0 text-sm">{m.knowledge_restructure_apply_hint()}</p>{preview.data.outputs.map((output, index) => <details key={output.id} className="rounded-md border p-3"><summary className="cursor-pointer text-sm">{m.knowledge_restructure_output({ index: index + 1 })}: {output.proposal?.kind === 'entity' ? output.proposal.content.title : output.temporaryKey}</summary><KnowledgeCandidateView candidate={output} source={source} /></details>)}
          {preview.data.blockers.length ? <ul role="alert" className="m-0 pl-4 text-sm text-destructive">{preview.data.blockers.map((blocker, index) => <li key={index}>{({ missing_assignment: m.knowledge_restructure_missing_assignment(), invalid_output: m.knowledge_restructure_invalid_output(), invalid_relation: m.knowledge_restructure_invalid_relation(), duplicate_relation: m.knowledge_restructure_duplicate_relation() })[blocker.code]}{blocker.outputIndex === null ? '' : ` · ${m.knowledge_restructure_output({ index: blocker.outputIndex + 1 })}`}</li>)}</ul> : null}
          <Button type="button" disabled={!preview.data.canApply || apply.isPending} onClick={async () => { setError(undefined); try { await apply.mutateAsync(undefined) } catch (cause) { setError(cause); setRequest(undefined) } }}>{m.knowledge_restructure_apply()}</Button>
        </section> : null}
      </>
    }}</form.Subscribe>}
  </div>
}
