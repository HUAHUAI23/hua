import { useState, type ReactNode } from 'react'
import { useForm } from '@tanstack/react-form'
import { CreateKnowledgeEntitySchema, KnowledgeEntityContentSchema, KnowledgeEntityKindSchema, KnowledgeStageSchema, type KnowledgeCandidatePayload, type KnowledgeDocumentVersion, type KnowledgeEntityVersion, type KnowledgeCondition, type KnowledgeBase, type KnowledgeEntityContent, type KnowledgeEntityKind } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'
import { useMessages } from '../../../../app/i18n-provider'
import { ApplicabilityBuilder } from './ApplicabilityBuilder'
import { KnowledgeError, KnowledgeField, KnowledgeListInput, knowledgeLabel, KnowledgeOption, KnowledgeSelect } from './KnowledgeShared'
import { UnsavedKnowledgeGuard } from './UnsavedKnowledgeGuard'
import { KnowledgeCandidateEvidence } from './KnowledgeCandidateEvidence'
import { SourcePicker } from './SourcePicker'
import { Checkbox } from '@mina/ui/components/checkbox'

// Parse a valid baseline once, then leave title empty for the new-entry form.
export const newKnowledgeContent = (): KnowledgeEntityContent => ({ ...KnowledgeEntityContentSchema.parse({ title: 'Draft', content: {}, applicability: { stages: ['video_prompt'] }, provenanceKind: 'inferred', projections: [] }), title: '' })
type CandidateFields = { evidence: KnowledgeCandidatePayload['evidence']; notes: string }
type EntryInput = { primaryBaseId: string; kind: KnowledgeEntityKind; content: KnowledgeEntityContent }
// The condition editor owns recursive values. Keep them opaque to TanStack's
// deep field-path expansion; the shared schema validates the complete payload.
type FormEntry = CandidateFields & Omit<EntryInput, 'content'> & { content: Omit<KnowledgeEntityContent, 'applicability' | 'projections'> & {
  applicability: Omit<KnowledgeEntityContent['applicability'], 'when' | 'unless'> & { when: unknown; unless: unknown }
  projections: (Omit<KnowledgeEntityContent['projections'][number], 'when'> & { when: unknown })[]
} }
export function KnowledgeEntryForm({ initial, bases, editing, onSave, onClose, conflict, saveBlocked, initialSources, candidate, localDraft = false, saveLabel, onDiscardNavigation }: { initial?: EntryInput; bases: KnowledgeBase[]; editing: boolean; onSave(value: EntryInput, candidate: CandidateFields): Promise<unknown>; onClose(): void; conflict?: ReactNode; saveBlocked?: boolean; initialSources?: KnowledgeEntityVersion['sources']; candidate?: CandidateFields & { spans: KnowledgeDocumentVersion['spans'] }; localDraft?: boolean; saveLabel?: string; onDiscardNavigation?(): void }) {
  const m = useMessages(), [error, setError] = useState<unknown>(), [closing, setClosing] = useState(false)
  const defaults: FormEntry = { ...(initial ?? { primaryBaseId: bases[0]?.id ?? '', kind: 'method' as const, content: newKnowledgeContent() }), evidence: candidate?.evidence ?? [], notes: candidate?.notes ?? '' }
  const form = useForm({ defaultValues: defaults, onSubmit: async ({ value, formApi }) => {
    setError(undefined)
    try { await onSave(CreateKnowledgeEntitySchema.parse({ primaryBaseId: value.primaryBaseId, kind: value.kind, content: value.content }), { evidence: value.evidence, notes: value.notes }); formApi.reset(value) }
    catch (error) { setError(error); throw error }
  } })
  const save = async () => { if (saveBlocked) return false; try { await form.handleSubmit(); return form.state.isSubmitSuccessful } catch { return false } }
  return <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void save() }}>
    <form.Subscribe selector={state => ({ value: state.values, dirty: state.isDirty, busy: state.isSubmitting })}>{({ value, dirty, busy }) => <>
      <UnsavedKnowledgeGuard dirty={dirty && !busy && !localDraft} save={save} closing={closing} discard={onClose} stay={() => setClosing(false)} discardOnNavigation={() => { form.reset(defaults); setError(undefined); onDiscardNavigation?.() }} />
      <fieldset className="grid min-w-0 gap-4" disabled={busy}>
        <div className="grid gap-3 sm:grid-cols-2"><KnowledgeField label={m.knowledge_base()}><KnowledgeSelect disabled={editing} value={value.primaryBaseId} onValueChange={picked => form.setFieldValue('primaryBaseId', picked)}>{bases.map(base => <KnowledgeOption key={base.id} value={base.id}>{base.content.name}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField>
          <KnowledgeField label={m.knowledge_kind()}><KnowledgeSelect disabled={editing} value={value.kind} onValueChange={picked => form.setFieldValue('kind', picked as KnowledgeEntityKind)}>{KnowledgeEntityKindSchema.options.map(kind => <KnowledgeOption key={kind} value={kind}>{knowledgeLabel(m, kind)}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField></div>
        <KnowledgeField label={m.knowledge_entry_title()}><Input className="h-8" required maxLength={240} value={value.content.title} onChange={event => form.setFieldValue('content.title', event.target.value)} /></KnowledgeField>
        <KnowledgeField label={m.knowledge_aliases()}><KnowledgeListInput value={value.content.aliases} onChange={value => form.setFieldValue('content.aliases', value)} /></KnowledgeField>
        <KnowledgeField label={m.knowledge_summary()}><Textarea maxLength={2000} value={value.content.summary} onChange={event => form.setFieldValue('content.summary', event.target.value)} /></KnowledgeField>
        <KnowledgeField label={m.knowledge_principle()}><Textarea maxLength={24000} value={value.content.content.principle} onChange={event => form.setFieldValue('content.content.principle', event.target.value)} /></KnowledgeField>
        {(['steps', 'positiveExamples', 'negativeExamples', 'failureModes'] as const).map(key => <KnowledgeField key={key} label={({ steps: m.knowledge_steps(), positiveExamples: m.knowledge_positive_examples(), negativeExamples: m.knowledge_negative_examples(), failureModes: m.knowledge_failures() })[key]}><Textarea value={value.content.content[key].join('\n')} onChange={event => form.setFieldValue(`content.content.${key}`, event.target.value.split('\n'))} /></KnowledgeField>)}
        <fieldset className="grid gap-2"><legend className="mb-2 text-sm">{m.knowledge_stages()}</legend><div className="flex flex-wrap gap-4">{KnowledgeStageSchema.options.map(stage => <label key={stage} className="flex items-center gap-2 text-sm"><Checkbox checked={value.content.applicability.stages.includes(stage)} onCheckedChange={picked => {
          form.setFieldValue('content.applicability.stages', picked === true ? [...value.content.applicability.stages, stage] : value.content.applicability.stages.filter(item => item !== stage))
          if (!picked === true) form.setFieldValue('content.projections', value.content.projections.filter(item => item.stage !== stage))
        }} />{knowledgeLabel(m, stage)}</label>)}</div></fieldset>
        <KnowledgeField label={m.knowledge_models_hint()}><KnowledgeListInput value={value.content.applicability.modelIds} onChange={value => form.setFieldValue('content.applicability.modelIds', value)} /></KnowledgeField>
        <section className="grid gap-2"><h3 className="m-0 text-sm font-medium">{m.knowledge_when()}</h3><ApplicabilityBuilder value={value.content.applicability.when as KnowledgeCondition | null} onChange={next => form.setFieldValue('content.applicability.when', next)} /></section>
        <section className="grid gap-2"><h3 className="m-0 text-sm font-medium">{m.knowledge_unless()}</h3><ApplicabilityBuilder value={value.content.applicability.unless as KnowledgeCondition | null} onChange={next => form.setFieldValue('content.applicability.unless', next)} /></section>
        <div className="grid gap-3 sm:grid-cols-2"><KnowledgeField label={m.knowledge_strength()}><KnowledgeSelect value={value.content.strength} onValueChange={picked => form.setFieldValue('content.strength', picked as 'guidance' | 'constraint')}><KnowledgeOption value="guidance">{m.knowledge_guidance()}</KnowledgeOption><KnowledgeOption value="constraint">{m.knowledge_constraint()}</KnowledgeOption></KnowledgeSelect></KnowledgeField>
          <KnowledgeField label={m.knowledge_provenance()}><KnowledgeSelect value={value.content.provenanceKind} onValueChange={picked => form.setFieldValue('content.provenanceKind', picked as KnowledgeEntityContent['provenanceKind'])}>{['documented', 'anecdotal', 'inferred'].map(kind => <KnowledgeOption value={kind} key={kind}>{knowledgeLabel(m, kind)}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField></div>
        <section className="grid gap-3"><h3 className="m-0 text-sm font-medium">{m.knowledge_projections()}</h3>{value.content.projections.map((projection, i) => <div key={i} className="grid gap-2 rounded-md border p-3">
          <div className="grid gap-2 sm:grid-cols-2"><KnowledgeField label={m.knowledge_stage()}><KnowledgeSelect value={projection.stage} onValueChange={picked => form.setFieldValue('content.projections', value.content.projections.map((item, index) => index === i ? { ...item, stage: picked as typeof projection.stage } : item))}>{value.content.applicability.stages.map(stage => <KnowledgeOption key={stage} value={stage}>{knowledgeLabel(m, stage)}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField>
            <KnowledgeField label={m.knowledge_slot()}><KnowledgeSelect value={projection.slot} onValueChange={picked => form.setFieldValue('content.projections', value.content.projections.map((item, index) => index === i ? { ...item, slot: picked as typeof projection.slot } : item))}>{['visual', 'performance', 'sound', 'camera', 'action', 'composition', 'structure'].filter(slot => projection.stage !== 'image_prompt' || slot !== 'sound').map(slot => <KnowledgeOption key={slot} value={slot}>{knowledgeLabel(m, slot)}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField></div>
          <KnowledgeField label={m.knowledge_instruction()}><Textarea required value={projection.text} maxLength={12000} onChange={event => form.setFieldValue('content.projections', value.content.projections.map((item, index) => index === i ? { ...item, text: event.target.value } : item))} /></KnowledgeField>
          <ApplicabilityBuilder value={projection.when as KnowledgeCondition | null} onChange={next => form.setFieldValue('content.projections', value.content.projections.map((item, index) => index === i ? { ...item, when: next } : item))} />
          <Button type="button" className="w-fit" variant="ghost" size="sm" onClick={() => form.setFieldValue('content.projections', value.content.projections.filter((_, index) => index !== i))}>{m.knowledge_remove()}</Button>
        </div>)}<Button className="w-fit" type="button" size="sm" variant="outline" disabled={!value.content.applicability.stages.length || value.content.projections.length >= 21} onClick={() => form.pushFieldValue('content.projections', { stage: value.content.applicability.stages[0]!, slot: 'visual', text: '', when: null })}>{m.knowledge_add_projection()}</Button></section>
        {candidate ? <><KnowledgeCandidateEvidence value={value.evidence} spans={candidate.spans} onChange={value => form.setFieldValue('evidence', value)} /><KnowledgeField label={m.knowledge_candidate_notes()}><Textarea maxLength={4000} value={value.notes} onChange={event => form.setFieldValue('notes', event.target.value)} /></KnowledgeField></> : <SourcePicker {...(initialSources ? { initialSources } : {})} selected={value.content.sources} onChange={next => form.setFieldValue('content.sources', next)} />}
        <section className="grid gap-3 rounded-md border p-3"><h3 className="m-0 text-sm font-medium">{m.knowledge_empirical_validation()}</h3>
          <KnowledgeField label={m.knowledge_empirical_validation()}><KnowledgeSelect disabled={Boolean(candidate)} value={value.content.validation.level} onValueChange={picked => form.setFieldValue('content.validation.level', picked as KnowledgeEntityContent['validation']['level'])}>{(['unverified', 'text_checked', 'image_observed', 'video_observed'] as const).map(level => <KnowledgeOption key={level} value={level}>{knowledgeLabel(m, level)}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField>
          {value.content.validation.level !== 'unverified' ? <>
            <KnowledgeField label={m.knowledge_model()}><Input required value={value.content.validation.modelId ?? ''} onChange={event => form.setFieldValue('content.validation.modelId', event.target.value)} /></KnowledgeField>
            <KnowledgeField label={m.knowledge_observation_time()}><Input type="datetime-local" required value={value.content.validation.observedAt?.slice(0, 16) ?? ''} onChange={event => form.setFieldValue('content.validation.observedAt', event.target.value ? `${event.target.value}:00.000Z` : undefined)} /></KnowledgeField>
            <KnowledgeField label={m.knowledge_validation_task()}><Textarea required maxLength={4000} value={value.content.validation.taskDescription ?? ''} onChange={event => form.setFieldValue('content.validation.taskDescription', event.target.value)} /></KnowledgeField>
            <KnowledgeField label={m.knowledge_artifact_refs()}><KnowledgeListInput value={value.content.validation.artifactRefs} onChange={refs => form.setFieldValue('content.validation.artifactRefs', refs)} /></KnowledgeField>
          </> : null}
          <KnowledgeField label={m.knowledge_validation_notes()}><Textarea maxLength={4000} value={value.content.validation.notes} onChange={event => form.setFieldValue('content.validation.notes', event.target.value)} /></KnowledgeField>
        </section>
        <p className="m-0 text-xs text-muted-foreground">{m.knowledge_validation_separate()}</p>
      </fieldset>
      <KnowledgeError error={error} />{conflict}
      <div className="sticky bottom-0 flex justify-end gap-2 border-t bg-background py-3"><Button type="button" variant="outline" disabled={busy} onClick={() => dirty ? setClosing(true) : onClose()}>{m.knowledge_cancel()}</Button><Button type="submit" disabled={busy || saveBlocked}>{busy ? m.knowledge_saving() : saveLabel ?? m.knowledge_save_draft()}</Button></div>
    </>}</form.Subscribe>
  </form>
}
