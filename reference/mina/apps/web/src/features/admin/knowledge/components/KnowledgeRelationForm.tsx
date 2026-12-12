import { useRef, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { CreateKnowledgeRelationSchema, KnowledgeRelationTypeSchema, knowledgeRelationEndpoints, type KnowledgeCondition, type KnowledgeEntitySummary, type KnowledgeRelationDetail, type KnowledgeRelationValidation } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { useMessages } from '../../../../app/i18n-provider'
import { ApiClientError } from '../../../../lib/http'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation } from '../hooks/use-knowledge'
import { KnowledgeEntityPicker } from './KnowledgeEntityPicker'
import { ApplicabilityBuilder } from './ApplicabilityBuilder'
import { KnowledgeConditionView } from './KnowledgeConditionView'
import { SourcePicker } from './SourcePicker'
import { UnsavedKnowledgeGuard } from './UnsavedKnowledgeGuard'
import { KnowledgeError, KnowledgeField, knowledgeLabel, KnowledgeOption, KnowledgeSelect } from './KnowledgeShared'

export function KnowledgeRelationForm({ initial, from, to, onClose, onSaved }: { initial?: KnowledgeRelationDetail; from?: KnowledgeEntitySummary; to?: KnowledgeEntitySummary; onClose(): void; onSaved(relation: KnowledgeRelationDetail): void }) {
  const m = useMessages(), [source, setSource] = useState(from), [target, setTarget] = useState(to), [closing, setClosing] = useState(false), [error, setError] = useState<unknown>()
  const [validation, setValidation] = useState<KnowledgeRelationValidation>(), [validating, setValidating] = useState(false), generation = useRef(0), validated = useRef<KnowledgeRelationValidation | undefined>(undefined), [revision, setRevision] = useState(initial?.revision), [latest, setLatest] = useState<KnowledgeRelationDetail>()
  const defaults = { type: initial?.type ?? '' as '' | typeof KnowledgeRelationTypeSchema.options[number], fromVersionId: initial?.version.content.fromVersionId ?? from?.headVersionId ?? '', toVersionId: initial?.version.content.toVersionId ?? to?.headVersionId ?? '', condition: initial?.version.content.condition as unknown ?? null, origin: initial?.version.content.origin ?? 'curator_assertion' as const, rationale: initial?.version.content.rationale ?? '', evidenceSpanIds: initial?.version.content.evidenceSpanIds ?? [], extractorConfidence: initial?.version.content.extractorConfidence ?? null }
  const mutation = useKnowledgeMutation(async (value: ReturnType<typeof CreateKnowledgeRelationSchema.parse>) => {
    if (!initial) return knowledgeApi.createRelation(value)
    const { type: _type, ...content } = value
    return knowledgeApi.saveRelation(initial.id, { ...content, expectedRevision: revision!, expectedGraphRevision: validated.current!.graphRevision })
  })
  const form = useForm({ defaultValues: defaults, onSubmit: async ({ value, formApi }) => {
    if (!validated.current?.valid || latest) return
    setError(undefined)
    try { const parsed = CreateKnowledgeRelationSchema.parse({ ...value, expectedGraphRevision: validated.current.graphRevision }); const relation = await mutation.mutateAsync(parsed); formApi.reset(value); onSaved(relation) }
    catch (cause) { setError(cause); validated.current = undefined; setValidation(undefined); if (initial && cause instanceof ApiClientError && cause.status === 409) setLatest(await knowledgeApi.relation(initial.id, new AbortController().signal)); throw cause }
  } })
  const change = (callback: () => void) => { generation.current++; validated.current = undefined; setValidation(undefined); setValidating(false); callback() }
  const validate = async () => {
    const request = ++generation.current; setValidating(true); setError(undefined)
    try { const input = CreateKnowledgeRelationSchema.parse({ ...form.state.values, expectedGraphRevision: 0 }); const result = await knowledgeApi.validateRelation({ ...input, ...(initial ? { relationId: initial.id } : {}) }); if (request === generation.current) { validated.current = result; setValidation(result); return result.valid } }
    catch (cause) { if (request === generation.current) setError(cause) } finally { if (request === generation.current) setValidating(false) }
  }
  const save = async () => { if (latest || !validated.current?.valid && !await validate()) return false; try { await form.handleSubmit(); return form.state.isSubmitSuccessful } catch { return false } }
  return <form className="grid gap-4 rounded-md border p-4" onSubmit={event => { event.preventDefault(); void save() }}><form.Subscribe selector={state => ({ value: state.values, dirty: state.isDirty, busy: state.isSubmitting })}>{({ value, dirty, busy }) => <>
    <UnsavedKnowledgeGuard dirty={dirty && !busy} save={save} closing={closing} discard={onClose} stay={() => setClosing(false)} />
    <fieldset disabled={busy} className="grid min-w-0 gap-3"><div className="grid gap-3 md:grid-cols-2"><KnowledgeEntityPicker label={m.knowledge_from_entry()} {...(initial ? { selected: { title: initial.fromTitle } } : source ? { selected: source } : {})} disabled={Boolean(initial)} onSelect={entity => change(() => { setSource(entity); form.setFieldValue('fromVersionId', entity.headVersionId) })} /><KnowledgeEntityPicker label={m.knowledge_to_entry()} {...(initial ? { selected: { title: initial.toTitle } } : target ? { selected: target } : {})} disabled={Boolean(initial)} onSelect={entity => change(() => { setTarget(entity); form.setFieldValue('toVersionId', entity.headVersionId) })} /></div>
      <KnowledgeField label={m.knowledge_relation_type()}><KnowledgeSelect required value={value.type} disabled={Boolean(initial)} onValueChange={picked => change(() => form.setFieldValue('type', picked as typeof value.type))}><KnowledgeOption value="">{m.knowledge_select_relation()}</KnowledgeOption>{KnowledgeRelationTypeSchema.options.filter(type => (!source || knowledgeRelationEndpoints[type].from.includes(source.kind)) && (!target || knowledgeRelationEndpoints[type].to.includes(target.kind))).map(type => <KnowledgeOption key={type} value={type}>{knowledgeLabel(m, type)}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField>
      <section className="grid gap-2"><h3 className="m-0 text-sm font-medium">{m.knowledge_when()}</h3><ApplicabilityBuilder value={value.condition as KnowledgeCondition | null} onChange={value => change(() => form.setFieldValue('condition', value))} /></section>
      <KnowledgeField label={m.knowledge_relation_origin()}><KnowledgeSelect value={value.origin} onValueChange={picked => change(() => form.setFieldValue('origin', picked as typeof value.origin))}>{(['documented', 'inferred', 'curator_assertion'] as const).map(origin => <KnowledgeOption key={origin} value={origin}>{knowledgeLabel(m, origin)}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField>
      <KnowledgeField label={m.knowledge_relation_rationale()}><Textarea required maxLength={4000} value={value.rationale} onChange={event => change(() => form.setFieldValue('rationale', event.target.value))} /></KnowledgeField>
      <SourcePicker roles={false} initialSources={initial?.version.evidence ?? []} selected={value.evidenceSpanIds.map(spanId => ({ spanId, role: 'support' }))} onChange={sources => change(() => form.setFieldValue('evidenceSpanIds', sources.map(source => source.spanId)))} />
    </fieldset><KnowledgeError error={error} />
    {latest ? <section className="grid gap-2 rounded-md border p-3"><p>{m.knowledge_conflict_hint()}</p><p>{latest.version.content.rationale}</p><KnowledgeConditionView value={latest.version.content.condition} /><Button type="button" onClick={() => { setRevision(latest.revision); setLatest(undefined); setValidation(undefined) }}>{m.knowledge_confirm_merge()}</Button></section> : null}
    {validation ? <div className="grid gap-2 text-sm" role={validation.valid ? 'status' : 'alert'}>{validation.valid ? m.knowledge_graph_valid() : validation.issues.map((issue, index) => <p className="m-0" key={index}>{knowledgeLabel(m, issue.code)}{issue.path ? `: ${issue.path.map(id => source?.id === id ? source.title : target?.id === id ? target.title : id).join(' → ')}` : ''}</p>)}</div> : null}
    <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => dirty ? setClosing(true) : onClose()}>{m.knowledge_cancel()}</Button><Button type="button" variant="outline" disabled={busy || validating || Boolean(latest)} onClick={() => void validate()}>{validating ? m.knowledge_loading() : m.knowledge_validate_graph()}</Button><Button type="submit" disabled={busy || !validation?.valid || Boolean(latest)}>{busy ? m.knowledge_saving() : m.knowledge_save_draft()}</Button></div>
  </>}</form.Subscribe></form>
}
